import { after, before, beforeEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { AddressInfo } from "node:net";
import bcrypt from "bcryptjs";

import app from "../src/app/app.js";
import {
  OtpChannel,
  OtpPurpose,
  UserStatus,
} from "../src/generated/prisma/client.js";
import { prisma } from "../src/lib/prisma.js";
import { createOtpChallenge } from "../src/modules/otp/otp.service.js";
import { otpDeliveryService } from "../src/modules/otp/otp-delivery.config.js";
import { OtpDeliveryInput } from "../src/modules/otp/providers/otp-delivery.provider.js";
import { completeLoginWithOtpViaHttp } from "./test-isolation.helper.js";

const TEST_EMAIL_SUFFIX = "@pw-test.ozyin.local";
const INITIAL_PASSWORD = "InitialPassword123!";
const NEW_PASSWORD = "UpdatedPassword456!";

let server: http.Server;
let baseUrl: string;
let sentOtps: OtpDeliveryInput[] = [];

const makeEmail = (tag: string): string =>
  `${tag}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}${TEST_EMAIL_SUFFIX}`;

const cleanupTestUsers = async (): Promise<void> => {
  await prisma.user.deleteMany({
    where: { email: { endsWith: TEST_EMAIL_SUFFIX } },
  });
};

const createTestUser = async (status: UserStatus = UserStatus.ACTIVE) => {
  const email = makeEmail("pw");
  const passwordHash = await bcrypt.hash(INITIAL_PASSWORD, 10);

  return prisma.user.create({
    data: {
      name: "Password Test User",
      email,
      password: passwordHash,
      status,
      emailVerifiedAt:
        status === UserStatus.PENDING_VERIFICATION ? null : new Date(),
    },
  });
};

const extractCookies = (res: Response): Record<string, string> => {
  const jar: Record<string, string> = {};
  for (const header of res.headers.getSetCookie()) {
    const [pair] = header.split(";");
    const eqIndex = pair.indexOf("=");
    if (eqIndex > 0) {
      jar[pair.slice(0, eqIndex).trim()] = pair.slice(eqIndex + 1).trim();
    }
  }
  return jar;
};

const formatCookieHeader = (jar: Record<string, string>): string =>
  Object.entries(jar)
    .filter(([, value]) => value.length > 0)
    .map(([key, value]) => `${key}=${value}`)
    .join("; ");

const loginUserViaHttp = async (email: string, password: string) =>
  completeLoginWithOtpViaHttp(baseUrl, { email, password });

describe("Password Change & Forgot/Reset Password Suite", () => {
  before(async () => {
    mock.method(
      otpDeliveryService,
      "sendOtp",
      async (_channel: OtpChannel, input: OtpDeliveryInput) => {
        sentOtps.push(input);
      },
    );

    server = app.listen(0);
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}/api/v1`;
  });

  beforeEach(async () => {
    sentOtps = [];
    await cleanupTestUsers();
  });

  after(async () => {
    mock.restoreAll();
    try {
      await cleanupTestUsers();
    } finally {
      if (server) {
        server.closeAllConnections?.();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
      await prisma.$disconnect();
    }
  });

  it("validates current password, rejects identical password, and revokes all sessions on change-password", async () => {
    const user = await createTestUser();
    const sessionA = await loginUserViaHttp(user.email, INITIAL_PASSWORD);
    const sessionB = await loginUserViaHttp(user.email, INITIAL_PASSWORD);

    // Unauthenticated
    const unauth = await fetch(`${baseUrl}/auth/change-password`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        currentPassword: INITIAL_PASSWORD,
        newPassword: NEW_PASSWORD,
      }),
    });
    assert.equal(unauth.status, 401);

    // Same password -> 400
    const samePw = await fetch(`${baseUrl}/auth/change-password`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${sessionA.body.data!.accessToken}`,
      },
      body: JSON.stringify({
        currentPassword: INITIAL_PASSWORD,
        newPassword: INITIAL_PASSWORD,
      }),
    });
    assert.equal(samePw.status, 400);

    // Wrong currentPassword -> 401
    const wrongPw = await fetch(`${baseUrl}/auth/change-password`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${sessionA.body.data!.accessToken}`,
      },
      body: JSON.stringify({
        currentPassword: "WrongCurrentPassword1!",
        newPassword: NEW_PASSWORD,
      }),
    });
    assert.equal(wrongPw.status, 401);

    // Valid change-password using Cookie + CSRF
    const changed = await fetch(`${baseUrl}/auth/change-password`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: formatCookieHeader(sessionA.cookies),
        "X-CSRF-Token": sessionA.cookies.OZYIN_csrf_token,
      },
      body: JSON.stringify({
        currentPassword: INITIAL_PASSWORD,
        newPassword: NEW_PASSWORD,
      }),
    });
    assert.equal(changed.status, 200);

    // Session B refresh token must now be revoked -> 401
    const refreshB = await fetch(`${baseUrl}/auth/refresh`, {
      method: "POST",
      headers: {
        Cookie: formatCookieHeader(sessionB.cookies),
        "X-CSRF-Token": sessionB.cookies.OZYIN_csrf_token,
      },
    });
    assert.equal(refreshB.status, 401);

    // Old password rejected, new password succeeds
    const oldLogin = await loginUserViaHttp(user.email, INITIAL_PASSWORD);
    assert.equal(oldLogin.res.status, 401);

    const newLogin = await loginUserViaHttp(user.email, NEW_PASSWORD);
    assert.equal(newLogin.res.status, 200);
  });

  it("returns generic response on forgot-password for unknown/pending emails without sending OTP", async () => {
    const pendingUser = await createTestUser(UserStatus.PENDING_VERIFICATION);

    const unknownRes = await fetch(`${baseUrl}/auth/forgot-password`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: makeEmail("unknown") }),
    });
    assert.equal(unknownRes.status, 200);

    const pendingRes = await fetch(`${baseUrl}/auth/forgot-password`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: pendingUser.email }),
    });
    assert.equal(pendingRes.status, 200);
    assert.equal(sentOtps.length, 0);
  });

  it("completes forgot-password -> reset-password, revokes sessions, and prevents OTP reuse or cross-purpose abuse", async () => {
    const user = await createTestUser(UserStatus.ACTIVE);
    const activeSession = await loginUserViaHttp(user.email, INITIAL_PASSWORD);

    // Create an ACCOUNT_VERIFICATION OTP for the same user to verify purpose isolation
    const wrongPurposeChallenge = await createOtpChallenge({
      userId: user.id,
      purpose: OtpPurpose.ACCOUNT_VERIFICATION,
      channel: OtpChannel.EMAIL,
      destination: user.email,
    });

    const crossPurposeRes = await fetch(`${baseUrl}/auth/reset-password`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        challengeId: wrongPurposeChallenge.challengeId,
        email: user.email,
        otp: wrongPurposeChallenge.otp,
        newPassword: NEW_PASSWORD,
      }),
    });
    assert.equal(crossPurposeRes.status, 401);

    // Request real PASSWORD_RESET OTP
    const forgotRes = await fetch(`${baseUrl}/auth/forgot-password`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: user.email }),
    });
    assert.equal(forgotRes.status, 200);
    assert.equal(sentOtps.length, 1);
    assert.equal(sentOtps[0].purpose, OtpPurpose.PASSWORD_RESET);

    const otp = sentOtps[0].otp;

    // Reset password using email + otp
    const resetRes = await fetch(`${baseUrl}/auth/reset-password`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: user.email,
        otp,
        newPassword: NEW_PASSWORD,
      }),
    });
    assert.equal(resetRes.status, 200);

    // Reuse same OTP must fail
    const reuseRes = await fetch(`${baseUrl}/auth/reset-password`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: user.email,
        otp,
        newPassword: "AnotherPassword789!",
      }),
    });
    assert.equal(reuseRes.status, 401);

    // Existing refresh session must be revoked
    const refreshAfterReset = await fetch(`${baseUrl}/auth/refresh`, {
      method: "POST",
      headers: {
        Cookie: formatCookieHeader(activeSession.cookies),
        "X-CSRF-Token": activeSession.cookies.OZYIN_csrf_token,
      },
    });
    assert.equal(refreshAfterReset.status, 401);

    // Login with new password succeeds
    const newLogin = await loginUserViaHttp(user.email, NEW_PASSWORD);
    assert.equal(newLogin.res.status, 200);
  });

  it("lists active sessions with isCurrent marker and revokes a targeted session without killing others", async () => {
    const user = await createTestUser(UserStatus.ACTIVE);
    const sessionA = await loginUserViaHttp(user.email, INITIAL_PASSWORD);
    const sessionB = await loginUserViaHttp(user.email, INITIAL_PASSWORD);

    const listRes = await fetch(`${baseUrl}/auth/sessions`, {
      headers: {
        Cookie: formatCookieHeader(sessionA.cookies),
      },
    });
    assert.equal(listRes.status, 200);
    const listBody = (await listRes.json()) as {
      data: {
        sessions: Array<{
          familyId: string;
          isCurrent: boolean;
        }>;
      };
    };

    assert.equal(listBody.data.sessions.length, 2);
    const currentSession = listBody.data.sessions.find((s) => s.isCurrent);
    const otherSession = listBody.data.sessions.find((s) => !s.isCurrent);
    assert.ok(currentSession);
    assert.ok(otherSession);

    // Revoke sessionB using sessionA cookies + CSRF
    const revokeRes = await fetch(
      `${baseUrl}/auth/sessions/${otherSession!.familyId}`,
      {
        method: "DELETE",
        headers: {
          Cookie: formatCookieHeader(sessionA.cookies),
          "X-CSRF-Token": sessionA.cookies.OZYIN_csrf_token,
        },
      },
    );
    assert.equal(revokeRes.status, 200);
    const revokeBody = (await revokeRes.json()) as {
      data: { isCurrentRevoked: boolean };
    };
    assert.equal(revokeBody.data.isCurrentRevoked, false);

    // SessionB can no longer refresh
    const refreshB = await fetch(`${baseUrl}/auth/refresh`, {
      method: "POST",
      headers: {
        Cookie: formatCookieHeader(sessionB.cookies),
        "X-CSRF-Token": sessionB.cookies.OZYIN_csrf_token,
      },
    });
    assert.equal(refreshB.status, 401);

    // SessionA still refreshes cleanly
    const refreshA = await fetch(`${baseUrl}/auth/refresh`, {
      method: "POST",
      headers: {
        Cookie: formatCookieHeader(sessionA.cookies),
        "X-CSRF-Token": sessionA.cookies.OZYIN_csrf_token,
      },
    });
    assert.equal(refreshA.status, 200);
  });
});
