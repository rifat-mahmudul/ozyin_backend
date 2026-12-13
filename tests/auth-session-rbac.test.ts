import { after, before, beforeEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { AddressInfo } from "node:net";
import express from "express";
import cookieParser from "cookie-parser";
import bcrypt from "bcryptjs";

import app from "../src/app/app.js";
import {
  OtpChannel,
  UserRole,
  UserStatus,
} from "../src/generated/prisma/client.js";
import { prisma } from "../src/lib/prisma.js";
import {
  optionalAuth,
  requireAuth,
  requireRole,
} from "../src/middlewares/auth.middleware.js";
import { globalErrorHandler } from "../src/middlewares/error.middleware.js";
import { otpDeliveryService } from "../src/modules/otp/otp-delivery.config.js";
import { OtpDeliveryInput } from "../src/modules/otp/providers/otp-delivery.provider.js";
import { completeLoginWithOtpViaHttp } from "./test-isolation.helper.js";

const TEST_EMAIL_SUFFIX = "@session-test.ozyin.local";
const TEST_PASSWORD = "StrongPassword123!";

let authServer: http.Server;
let authBaseUrl: string;
let rbacServer: http.Server;
let rbacBaseUrl: string;

const makeEmail = (tag: string): string =>
  `${tag}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}${TEST_EMAIL_SUFFIX}`;

const cleanupTestUsers = async (): Promise<void> => {
  await prisma.user.deleteMany({
    where: { email: { endsWith: TEST_EMAIL_SUFFIX } },
  });
};

const createTestUser = async (options?: {
  role?: UserRole;
  status?: UserStatus;
  email?: string;
  phone?: string;
}) => {
  const email = options?.email ?? makeEmail("user");
  const passwordHash = await bcrypt.hash(TEST_PASSWORD, 10);

  return prisma.user.create({
    data: {
      name: "Test User",
      email,
      ...(options?.phone ? { phone: options.phone } : {}),
      password: passwordHash,
      role: options?.role ?? UserRole.USER,
      status: options?.status ?? UserStatus.ACTIVE,
      emailVerifiedAt:
        options?.status === UserStatus.PENDING_VERIFICATION ? null : new Date(),
    },
  });
};

const extractCookies = (res: Response): Record<string, string> => {
  const setCookies = res.headers.getSetCookie();
  const jar: Record<string, string> = {};

  for (const header of setCookies) {
    const [pair] = header.split(";");
    const eqIndex = pair.indexOf("=");
    if (eqIndex > 0) {
      const name = pair.slice(0, eqIndex).trim();
      const value = pair.slice(eqIndex + 1).trim();
      jar[name] = value;
    }
  }

  return jar;
};

const formatCookieHeader = (jar: Record<string, string>): string =>
  Object.entries(jar)
    .filter(([, value]) => value.length > 0)
    .map(([key, value]) => `${key}=${value}`)
    .join("; ");

const loginViaHttp = async (identifier: string, password = TEST_PASSWORD) =>
  completeLoginWithOtpViaHttp(authBaseUrl, { identifier, password });

describe("Auth Session, Refresh Rotation, CSRF & RBAC Suite", () => {
  before(async () => {
    mock.method(
      otpDeliveryService,
      "sendOtp",
      async (_channel: OtpChannel, _input: OtpDeliveryInput) => undefined,
    );

    authServer = app.listen(0);
    await new Promise<void>((resolve) => authServer.once("listening", resolve));
    const authAddr = authServer.address() as AddressInfo;
    authBaseUrl = `http://127.0.0.1:${authAddr.port}/api/v1`;

    // Minimal RBAC test server using the exact real middlewares
    const rbacApp = express();
    rbacApp.use(cookieParser());
    rbacApp.get(
      "/admin-only",
      requireAuth,
      requireRole(UserRole.ADMIN),
      (req, res) => {
        res.json({ success: true, role: req.user?.role });
      },
    );
    rbacApp.get(
      "/staff-only",
      requireAuth,
      requireRole(UserRole.MODERATOR, UserRole.ADMIN),
      (req, res) => {
        res.json({ success: true, role: req.user?.role });
      },
    );
    rbacApp.get("/optional", optionalAuth, (req, res) => {
      res.json({ success: true, userId: req.user?.id ?? null });
    });
    rbacApp.use(globalErrorHandler);

    rbacServer = rbacApp.listen(0);
    await new Promise<void>((resolve) => rbacServer.once("listening", resolve));
    const rbacAddr = rbacServer.address() as AddressInfo;
    rbacBaseUrl = `http://127.0.0.1:${rbacAddr.port}`;
  });

  beforeEach(async () => {
    await cleanupTestUsers();
  });

  after(async () => {
    mock.restoreAll();
    try {
      await cleanupTestUsers();
    } finally {
      if (authServer) {
        authServer.closeAllConnections?.();
        await new Promise<void>((resolve) =>
          authServer.close(() => resolve()),
        );
      }
      if (rbacServer) {
        rbacServer.closeAllConnections?.();
        await new Promise<void>((resolve) =>
          rbacServer.close(() => resolve()),
        );
      }
      await prisma.$disconnect();
    }
  });

  it("blocks login for unverified/wrong-password users without leaking status before password check", async () => {
    const pendingUser = await createTestUser({
      status: UserStatus.PENDING_VERIFICATION,
    });

    // Wrong password on pending account must return 401 (not 403)
    const wrongPass = await loginViaHttp(pendingUser.email, "WrongPass123!");
    assert.equal(wrongPass.res.status, 401);

    // Correct password on pending account returns 403
    const rightPass = await loginViaHttp(pendingUser.email, TEST_PASSWORD);
    assert.equal(rightPass.res.status, 403);

    // Non-existent user returns 401
    const missing = await loginViaHttp(makeEmail("nobody"), TEST_PASSWORD);
    assert.equal(missing.res.status, 401);
  });

  it("logs in active user, sets HttpOnly + CSRF cookies, and serves /auth/me via Bearer and Cookie", async () => {
    const user = await createTestUser();
    const { res, body, cookies } = await loginViaHttp(user.email);

    assert.equal(res.status, 200);
    assert.equal(body.success, true);
    assert.ok(body.data?.accessToken);
    assert.ok(body.data?.csrfToken);
    assert.equal(body.data?.user.password, undefined);

    assert.ok(cookies.OZYIN_access_token);
    assert.ok(cookies.OZYIN_refresh_token);
    assert.equal(cookies.OZYIN_csrf_token, body.data?.csrfToken);

    const rawSetCookies = res.headers.getSetCookie().join(" | ");
    assert.match(rawSetCookies, /OZYIN_access_token=[^;]+;.*HttpOnly/i);
    assert.match(rawSetCookies, /OZYIN_refresh_token=[^;]+;.*HttpOnly/i);

    // /me via Bearer
    const meBearer = await fetch(`${authBaseUrl}/auth/me`, {
      headers: { Authorization: `Bearer ${body.data!.accessToken}` },
    });
    assert.equal(meBearer.status, 200);
    const meBearerJson = (await meBearer.json()) as {
      data: { user: { id: string; email: string } };
    };
    assert.equal(meBearerJson.data.user.id, user.id);

    // /me via Cookie
    const meCookie = await fetch(`${authBaseUrl}/auth/me`, {
      headers: { Cookie: formatCookieHeader(cookies) },
    });
    assert.equal(meCookie.status, 200);

    // /me without auth
    const meUnauth = await fetch(`${authBaseUrl}/auth/me`);
    assert.equal(meUnauth.status, 401);
  });

  it("enforces CSRF on cookie-authenticated mutations while allowing Bearer auth", async () => {
    const user = await createTestUser();
    const { body, cookies } = await loginViaHttp(user.email);

    // Refresh via cookie WITHOUT CSRF header -> 403
    const refreshNoCsrf = await fetch(`${authBaseUrl}/auth/refresh`, {
      method: "POST",
      headers: { Cookie: formatCookieHeader(cookies) },
    });
    assert.equal(refreshNoCsrf.status, 403);

    // Logout-all via cookie WITHOUT CSRF header -> 403
    const logoutAllNoCsrf = await fetch(`${authBaseUrl}/auth/logout-all`, {
      method: "POST",
      headers: { Cookie: formatCookieHeader(cookies) },
    });
    assert.equal(logoutAllNoCsrf.status, 403);

    // Logout-all via Bearer token does NOT require CSRF -> 200
    const logoutAllBearer = await fetch(`${authBaseUrl}/auth/logout-all`, {
      method: "POST",
      headers: { Authorization: `Bearer ${body.data!.accessToken}` },
    });
    assert.equal(logoutAllBearer.status, 200);
  });

  it("rotates refresh tokens and revokes entire family on reuse detection", async () => {
    const user = await createTestUser();
    const login = await loginViaHttp(user.email);
    const initialCookies = login.cookies;

    // 1st valid refresh
    const refreshRes1 = await fetch(`${authBaseUrl}/auth/refresh`, {
      method: "POST",
      headers: {
        Cookie: formatCookieHeader(initialCookies),
        "X-CSRF-Token": initialCookies.OZYIN_csrf_token,
      },
    });
    assert.equal(refreshRes1.status, 200);
    const rotatedCookies = extractCookies(refreshRes1);
    assert.ok(rotatedCookies.OZYIN_refresh_token);
    assert.notEqual(
      rotatedCookies.OZYIN_refresh_token,
      initialCookies.OZYIN_refresh_token,
    );

    // Replay OLD refresh token (reuse attack!) -> 401
    const replayRes = await fetch(`${authBaseUrl}/auth/refresh`, {
      method: "POST",
      headers: {
        Cookie: formatCookieHeader(initialCookies),
        "X-CSRF-Token": initialCookies.OZYIN_csrf_token,
      },
    });
    assert.equal(replayRes.status, 401);

    // Even the legitimate NEW rotated token in the same family must now be revoked -> 401
    const postReuseRes = await fetch(`${authBaseUrl}/auth/refresh`, {
      method: "POST",
      headers: {
        Cookie: formatCookieHeader(rotatedCookies),
        "X-CSRF-Token": rotatedCookies.OZYIN_csrf_token,
      },
    });
    assert.equal(postReuseRes.status, 401);
  });

  it("supports single-session logout and multi-session logout-all", async () => {
    const user = await createTestUser();

    const sessionA = await loginViaHttp(user.email);
    const sessionB = await loginViaHttp(user.email);

    // Logout session A only
    const logoutA = await fetch(`${authBaseUrl}/auth/logout`, {
      method: "POST",
      headers: {
        Cookie: formatCookieHeader(sessionA.cookies),
        "X-CSRF-Token": sessionA.cookies.OZYIN_csrf_token,
      },
    });
    assert.equal(logoutA.status, 200);

    // Session A refresh must fail, Session B refresh still works
    const refreshA = await fetch(`${authBaseUrl}/auth/refresh`, {
      method: "POST",
      headers: {
        Cookie: formatCookieHeader(sessionA.cookies),
        "X-CSRF-Token": sessionA.cookies.OZYIN_csrf_token,
      },
    });
    assert.equal(refreshA.status, 401);

    const refreshB = await fetch(`${authBaseUrl}/auth/refresh`, {
      method: "POST",
      headers: {
        Cookie: formatCookieHeader(sessionB.cookies),
        "X-CSRF-Token": sessionB.cookies.OZYIN_csrf_token,
      },
    });
    assert.equal(refreshB.status, 200);
    const rotatedB = extractCookies(refreshB);

    // Now logout-all from Session B -> revokes all sessions
    const logoutAll = await fetch(`${authBaseUrl}/auth/logout-all`, {
      method: "POST",
      headers: {
        Cookie: formatCookieHeader(rotatedB),
        "X-CSRF-Token": rotatedB.OZYIN_csrf_token,
      },
    });
    assert.equal(logoutAll.status, 200);

    const refreshBAfter = await fetch(`${authBaseUrl}/auth/refresh`, {
      method: "POST",
      headers: {
        Cookie: formatCookieHeader(rotatedB),
        "X-CSRF-Token": rotatedB.OZYIN_csrf_token,
      },
    });
    assert.equal(refreshBAfter.status, 401);
  });

  it("immediately blocks access and refresh when a user becomes BLOCKED", async () => {
    const user = await createTestUser();
    const { body, cookies } = await loginViaHttp(user.email);

    await prisma.user.update({
      where: { id: user.id },
      data: { status: UserStatus.BLOCKED },
    });

    const meRes = await fetch(`${authBaseUrl}/auth/me`, {
      headers: { Authorization: `Bearer ${body.data!.accessToken}` },
    });
    assert.equal(meRes.status, 403);

    const refreshRes = await fetch(`${authBaseUrl}/auth/refresh`, {
      method: "POST",
      headers: {
        Cookie: formatCookieHeader(cookies),
        "X-CSRF-Token": cookies.OZYIN_csrf_token,
      },
    });
    assert.equal(refreshRes.status, 403);
  });

  it("enforces RBAC for USER, MODERATOR, and ADMIN roles and allows optionalAuth for guests", async () => {
    const guestRes = await fetch(`${rbacBaseUrl}/optional`);
    assert.equal(guestRes.status, 200);
    const guestJson = (await guestRes.json()) as { userId: string | null };
    assert.equal(guestJson.userId, null);

    const customer = await createTestUser({ role: UserRole.USER });
    const moderator = await createTestUser({ role: UserRole.MODERATOR });
    const admin = await createTestUser({ role: UserRole.ADMIN });

    const customerLogin = await loginViaHttp(customer.email);
    const modLogin = await loginViaHttp(moderator.email);
    const adminLogin = await loginViaHttp(admin.email);

    const custToken = customerLogin.body.data!.accessToken;
    const modToken = modLogin.body.data!.accessToken;
    const adminToken = adminLogin.body.data!.accessToken;

    // Customer cannot access staff or admin
    assert.equal(
      (
        await fetch(`${rbacBaseUrl}/staff-only`, {
          headers: { Authorization: `Bearer ${custToken}` },
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await fetch(`${rbacBaseUrl}/admin-only`, {
          headers: { Authorization: `Bearer ${custToken}` },
        })
      ).status,
      403,
    );

    // Moderator can access staff-only, NOT admin-only
    assert.equal(
      (
        await fetch(`${rbacBaseUrl}/staff-only`, {
          headers: { Authorization: `Bearer ${modToken}` },
        })
      ).status,
      200,
    );
    assert.equal(
      (
        await fetch(`${rbacBaseUrl}/admin-only`, {
          headers: { Authorization: `Bearer ${modToken}` },
        })
      ).status,
      403,
    );

    // Admin can access both
    assert.equal(
      (
        await fetch(`${rbacBaseUrl}/staff-only`, {
          headers: { Authorization: `Bearer ${adminToken}` },
        })
      ).status,
      200,
    );
    assert.equal(
      (
        await fetch(`${rbacBaseUrl}/admin-only`, {
          headers: { Authorization: `Bearer ${adminToken}` },
        })
      ).status,
      200,
    );

    // optionalAuth attaches user when valid Bearer provided
    const optUserRes = await fetch(`${rbacBaseUrl}/optional`, {
      headers: { Authorization: `Bearer ${custToken}` },
    });
    assert.equal(optUserRes.status, 200);
    const optUserJson = (await optUserRes.json()) as { userId: string | null };
    assert.equal(optUserJson.userId, customer.id);
  });

  it("enforces mandatory OTP verification on login for Customer, Moderator & Admin via both email and BD phone", async () => {
    const modPhone = `017${Math.floor(10000000 + Math.random() * 89999999)}`;
    const adminPhone = `018${Math.floor(10000000 + Math.random() * 89999999)}`;
    const buyerPhone = `019${Math.floor(10000000 + Math.random() * 89999999)}`;

    const buyer = await createTestUser({
      role: UserRole.USER,
      phone: buyerPhone,
    });
    const mod = await createTestUser({
      role: UserRole.MODERATOR,
      phone: modPhone,
    });
    const admin = await createTestUser({
      role: UserRole.ADMIN,
      phone: adminPhone,
    });

    // Step 1 on /auth/login MUST return requiresOtp without issuing tokens or cookies
    let capturedOtp = "";
    const prevSendOtp = otpDeliveryService.sendOtp;
    otpDeliveryService.sendOtp = async (_channel, input) => {
      capturedOtp = input.otp;
    };

    try {
      const step1 = await fetch(`${authBaseUrl}/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          identifier: `+880${buyerPhone.slice(1)}`,
          password: TEST_PASSWORD,
        }),
      });
      assert.equal(step1.status, 200);
      assert.equal(step1.headers.getSetCookie().length, 0);

      const step1Json = (await step1.json()) as {
        data: { requiresOtp: boolean; challengeId: string };
      };
      assert.equal(step1Json.data.requiresOtp, true);
      assert.ok(step1Json.data.challengeId);
      assert.match(capturedOtp, /^\d{6}$/);

      // Wrong OTP is rejected cleanly
      const wrongOtpRes = await fetch(`${authBaseUrl}/auth/login/verify-otp`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          challengeId: step1Json.data.challengeId,
          otp: capturedOtp === "000000" ? "111111" : "000000",
        }),
      });
      assert.equal(wrongOtpRes.status, 401);

      // Valid OTP succeeds and logs in Buyer
      const okBuyerRes = await fetch(`${authBaseUrl}/auth/login/verify-otp`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          challengeId: step1Json.data.challengeId,
          otp: capturedOtp,
        }),
      });
      assert.equal(okBuyerRes.status, 200);
      const okBuyerJson = (await okBuyerRes.json()) as {
        data: { user: { id: string; phone: string }; accessToken: string };
      };
      assert.equal(okBuyerJson.data.user.id, buyer.id);
      assert.equal(okBuyerJson.data.user.phone, buyerPhone);
      assert.ok(okBuyerJson.data.accessToken);
    } finally {
      otpDeliveryService.sendOtp = prevSendOtp;
    }

    // Moderator logs in via phone number + OTP
    const modSession = await loginViaHttp(modPhone, TEST_PASSWORD);
    assert.equal(modSession.res.status, 200);
    assert.equal(modSession.body.data?.user?.id, mod.id);

    // Admin logs in via phone number (+880 format) + OTP
    const adminSession = await loginViaHttp(
      `+88${adminPhone}`,
      TEST_PASSWORD,
    );
    assert.equal(adminSession.res.status, 200);
    assert.equal(adminSession.body.data?.user?.id, admin.id);
  });
});
