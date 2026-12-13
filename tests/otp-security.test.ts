import { after, before, beforeEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { AddressInfo } from "node:net";

import app from "../src/app/app.js";
import { OtpChannel, OtpPurpose, UserStatus } from "../src/generated/prisma/client.js";
import { prisma } from "../src/lib/prisma.js";
import {
  registerUser,
  resendEmailVerification,
  verifyAccountEmail,
} from "../src/modules/auth/auth.service.js";
import { otpDeliveryService } from "../src/modules/otp/otp-delivery.config.js";
import { OtpDeliveryInput } from "../src/modules/otp/providers/otp-delivery.provider.js";
import { createOtpChallenge, verifyOtp } from "../src/modules/otp/otp.service.js";
import { ApiError } from "../src/utils/ApiError.js";

const TEST_EMAIL_SUFFIX = "@test.ozyin.local";
const TEST_PASSWORD = "StrongPassword123!";

let server: http.Server;
let baseUrl: string;
let sentOtps: OtpDeliveryInput[] = [];
let deliveryFailureNext = false;

const makePhone = (seed: number): string =>
  `017${String(10000000 + ((seed * 7919) % 89999999)).slice(0, 8)}`;

const makeEmail = (tag: string): string =>
  `${tag}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}${TEST_EMAIL_SUFFIX}`;

const getWrongOtp = (validOtp: string): string =>
  validOtp === "000000" ? "111111" : "000000";

const cleanupTestUsers = async (): Promise<void> => {
  await prisma.user.deleteMany({
    where: {
      email: { endsWith: TEST_EMAIL_SUFFIX },
    },
  });
};

describe("Auth & OTP Security Suite", () => {
  before(async () => {
    mock.method(
      otpDeliveryService,
      "sendOtp",
      async (_channel: OtpChannel, input: OtpDeliveryInput) => {
        if (deliveryFailureNext) {
          throw new ApiError(503, "OTP delivery failed. Please try again later.");
        }
        sentOtps.push(input);
      },
    );

    server = app.listen(0);
    await new Promise<void>((resolve) => {
      server.once("listening", resolve);
    });
    const address = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${address.port}/api/v1`;
  });

  beforeEach(async () => {
    sentOtps = [];
    deliveryFailureNext = false;
    await cleanupTestUsers();
  });

  after(async () => {
    mock.restoreAll();
    try {
      await cleanupTestUsers();
    } finally {
      if (server) {
        server.closeAllConnections?.();
        await new Promise<void>((resolve) => {
          server.close(() => resolve());
        });
      }
      await prisma.$disconnect();
    }
  });

  it("rejects HTTP registration when mobile phone is missing", async () => {
    const email = makeEmail("nophone");
    const regRes = await fetch(`${baseUrl}/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "No Phone Buyer",
        email,
        password: TEST_PASSWORD,
      }),
    });
    assert.equal(regRes.status, 400);
  });

  it("HTTP register -> verify-email -> rejects OTP reuse", async () => {
    const email = makeEmail("reuse");

    const regRes = await fetch(`${baseUrl}/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Test Buyer",
        email,
        phone: "+880 1999-112233",
        password: TEST_PASSWORD,
      }),
    });

    assert.equal(regRes.status, 201);
    const regJson = (await regRes.json()) as {
      success: boolean;
      data: {
        user: {
          id: string;
          email: string;
          phone: string;
          status: string;
          password?: string;
        };
        verification: {
          challengeId: string;
          otp?: string;
        };
      };
    };

    assert.equal(regJson.success, true);
    assert.equal(regJson.data.user.status, UserStatus.PENDING_VERIFICATION);
    assert.equal(regJson.data.user.phone, "01999112233");
    assert.equal(regJson.data.user.password, undefined);
    assert.equal(regJson.data.verification.otp, undefined);

    const challengeId = regJson.data.verification.challengeId;
    assert.equal(sentOtps.length, 1);
    const otp = sentOtps[0].otp;

    const verifyRes = await fetch(`${baseUrl}/auth/verify-email`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ challengeId, otp }),
    });

    assert.equal(verifyRes.status, 200);
    const verifyJson = (await verifyRes.json()) as {
      success: boolean;
      data: { status: string; emailVerifiedAt: string };
    };
    assert.equal(verifyJson.success, true);
    assert.equal(verifyJson.data.status, UserStatus.ACTIVE);
    assert.ok(verifyJson.data.emailVerifiedAt);

    // Attempt to reuse consumed OTP
    const reuseRes = await fetch(`${baseUrl}/auth/verify-email`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ challengeId, otp }),
    });

    assert.equal(reuseRes.status, 409);
  });

  it("HTTP resend-verification invalidates old challenge and allows verify via email + new OTP", async () => {
    const email = makeEmail("resend");

    const registered = await registerUser({
      name: "Resend User",
      email,
      phone: makePhone(1),
      password: TEST_PASSWORD,
    });
    const firstChallengeId = registered.verification.challengeId;
    const firstOtp = sentOtps[0].otp;

    // Bypass 60s cooldown deterministically in DB
    await prisma.otpChallenge.update({
      where: { id: firstChallengeId },
      data: { sentAt: new Date(Date.now() - 61_000) },
    });

    const resendRes = await fetch(`${baseUrl}/auth/resend-verification`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email }),
    });
    assert.equal(resendRes.status, 200);
    assert.equal(sentOtps.length, 2);
    const secondOtp = sentOtps[1].otp;

    // Old challenge must no longer work
    await assert.rejects(
      () => verifyAccountEmail({ challengeId: firstChallengeId, otp: firstOtp }),
      (err: ApiError) => err.statusCode === 401,
    );

    // Verify using email + resent OTP via HTTP
    const verifyRes = await fetch(`${baseUrl}/auth/verify-email`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, otp: secondOtp }),
    });

    assert.equal(verifyRes.status, 200);
    const verifyJson = (await verifyRes.json()) as {
      data: { status: string };
    };
    assert.equal(verifyJson.data.status, UserStatus.ACTIVE);
  });

  it("rejects expired OTP and keeps user PENDING_VERIFICATION", async () => {
    const email = makeEmail("expired");
    const registered = await registerUser({
      name: "Expired User",
      email,
      phone: makePhone(2),
      password: TEST_PASSWORD,
    });

    await prisma.otpChallenge.update({
      where: { id: registered.verification.challengeId },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });

    await assert.rejects(
      () =>
        verifyAccountEmail({
          challengeId: registered.verification.challengeId,
          otp: sentOtps[0].otp,
        }),
      (err: ApiError) => err.statusCode === 401,
    );

    const user = await prisma.user.findUnique({ where: { email } });
    assert.equal(user?.status, UserStatus.PENDING_VERIFICATION);
  });

  it("increments attempts on wrong OTP and locks out after max attempts", async () => {
    const email = makeEmail("attempts");
    const registered = await registerUser({
      name: "Attempts User",
      email,
      phone: makePhone(3),
      password: TEST_PASSWORD,
    });

    const challengeId = registered.verification.challengeId;
    const validOtp = sentOtps[0].otp;
    const wrongOtp = getWrongOtp(validOtp);

    for (let i = 1; i <= 5; i++) {
      await assert.rejects(
        () => verifyAccountEmail({ challengeId, otp: wrongOtp }),
        (err: ApiError) => err.statusCode === 401,
      );

      const challenge = await prisma.otpChallenge.findUnique({
        where: { id: challengeId },
      });
      assert.equal(challenge?.attempts, i);
    }

    // 6th attempt even with valid OTP must fail with 429
    await assert.rejects(
      () => verifyAccountEmail({ challengeId, otp: validOtp }),
      (err: ApiError) => err.statusCode === 429,
    );

    const user = await prisma.user.findUnique({ where: { email } });
    assert.equal(user?.status, UserStatus.PENDING_VERIFICATION);
  });

  it("enforces resend cooldown within 60 seconds", async () => {
    const email = makeEmail("cooldown");
    await registerUser({
      name: "Cooldown User",
      email,
      phone: makePhone(4),
      password: TEST_PASSWORD,
    });

    await assert.rejects(
      () => resendEmailVerification(email),
      (err: ApiError) => err.statusCode === 429,
    );
  });

  it("rolls back newly created pending user if OTP delivery fails and allows retry", async () => {
    const email = makeEmail("delivery-fail");
    deliveryFailureNext = true;

    await assert.rejects(
      () =>
        registerUser({
          name: "Delivery Fail User",
          email,
          phone: makePhone(5),
          password: TEST_PASSWORD,
        }),
      (err: ApiError) => err.statusCode === 503,
    );

    const orphanedUser = await prisma.user.findUnique({ where: { email } });
    assert.equal(orphanedUser, null);

    // Retry once delivery recovers
    deliveryFailureNext = false;
    const retry = await registerUser({
      name: "Delivery Fail User",
      email,
      phone: makePhone(6),
      password: TEST_PASSWORD,
    });
    assert.equal(retry.user.status, UserStatus.PENDING_VERIFICATION);
  });

  it("allows re-registering an unverified email after cooldown, but blocks verified account conflicts", async () => {
    const email = makeEmail("reregister");
    const first = await registerUser({
      name: "First Attempt",
      email,
      phone: "01711000111",
      password: TEST_PASSWORD,
    });

    await prisma.otpChallenge.update({
      where: { id: first.verification.challengeId },
      data: { sentAt: new Date(Date.now() - 61_000) },
    });

    const second = await registerUser({
      name: "Updated Name",
      email,
      phone: "+8801711000111",
      password: "NewStrongPassword123!",
    });

    assert.equal(second.user.id, first.user.id);
    assert.equal(second.user.name, "Updated Name");
    assert.equal(second.user.phone, "01711000111");

    await verifyAccountEmail({
      challengeId: second.verification.challengeId,
      otp: sentOtps[1].otp,
    });

    await assert.rejects(
      () =>
        registerUser({
          name: "Duplicate",
          email,
          phone: makePhone(7),
          password: TEST_PASSWORD,
        }),
      (err: ApiError) => err.statusCode === 409,
    );

    await assert.rejects(
      () =>
        registerUser({
          name: "Duplicate Phone",
          email: makeEmail("other"),
          phone: "8801711000111",
          password: TEST_PASSWORD,
        }),
      (err: ApiError) => err.statusCode === 409,
    );
  });

  it("prevents concurrent double-verification race condition", async () => {
    const email = makeEmail("race");
    const registered = await registerUser({
      name: "Race User",
      email,
      phone: makePhone(8),
      password: TEST_PASSWORD,
    });

    const payload = {
      challengeId: registered.verification.challengeId,
      otp: sentOtps[0].otp,
    };

    const results = await Promise.allSettled([
      verifyAccountEmail(payload),
      verifyAccountEmail(payload),
    ]);

    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");

    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);
    assert.equal((rejected[0].reason as ApiError).statusCode, 409);
  });

  it("binds CHECKOUT_VERIFICATION OTP strictly to its contextId and consumes atomically", async () => {
    const email = makeEmail("checkout-ctx");
    const reg = await registerUser({
      name: "Checkout User",
      email,
      phone: makePhone(9),
      password: TEST_PASSWORD,
    });

    const challenge = await createOtpChallenge({
      userId: reg.user.id,
      purpose: OtpPurpose.CHECKOUT_VERIFICATION,
      channel: OtpChannel.EMAIL,
      destination: email,
      contextId: "checkout-session-1",
    });

    // Wrong contextId must fail without consuming
    await assert.rejects(
      () =>
        verifyOtp({
          challengeId: challenge.challengeId,
          userId: reg.user.id,
          purpose: OtpPurpose.CHECKOUT_VERIFICATION,
          otp: challenge.otp,
          contextId: "checkout-session-2",
        }),
      (err: ApiError) => err.statusCode === 401,
    );

    // Matching contextId must succeed and consume
    const verified = await verifyOtp({
      challengeId: challenge.challengeId,
      userId: reg.user.id,
      purpose: OtpPurpose.CHECKOUT_VERIFICATION,
      otp: challenge.otp,
      contextId: "checkout-session-1",
    });
    assert.ok(verified.verifiedAt);

    // Reusing for same or another context must fail
    await assert.rejects(
      () =>
        verifyOtp({
          challengeId: challenge.challengeId,
          userId: reg.user.id,
          purpose: OtpPurpose.CHECKOUT_VERIFICATION,
          otp: challenge.otp,
          contextId: "checkout-session-1",
        }),
      (err: ApiError) => err.statusCode === 409,
    );
  });
});
