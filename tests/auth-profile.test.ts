import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { AddressInfo } from "node:net";
import bcrypt from "bcryptjs";

import app from "../src/app/app.js";
import { UserRole, UserStatus } from "../src/generated/prisma/client.js";
import { prisma } from "../src/lib/prisma.js";
import { completeLoginWithOtpViaHttp } from "./test-isolation.helper.js";

const TEST_EMAIL_SUFFIX = "@profile-test.ozyin.local";
const TEST_PASSWORD = "ProfilePassword123!";

let server: http.Server;
let baseUrl: string;

const makeEmail = (tag: string): string =>
  `${tag}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}${TEST_EMAIL_SUFFIX}`;

const cleanupTestUsers = async (): Promise<void> => {
  await prisma.user.deleteMany({
    where: { email: { endsWith: TEST_EMAIL_SUFFIX } },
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

const createAndLoginStaff = async (
  tag: string,
  role: UserRole = UserRole.MODERATOR,
  phone?: string,
) => {
  const email = makeEmail(tag);
  const passwordHash = await bcrypt.hash(TEST_PASSWORD, 10);

  const user = await prisma.user.create({
    data: {
      name: "Staff Initial",
      email,
      phone: phone ?? null,
      role,
      password: passwordHash,
      status: UserStatus.ACTIVE,
      emailVerifiedAt: new Date(),
    },
  });

  const { body: loginJson, cookies } = await completeLoginWithOtpViaHttp(
    baseUrl,
    { email, password: TEST_PASSWORD },
  );
  return {
    user,
    cookies,
    csrfToken: loginJson.data?.csrfToken ?? cookies.OZYIN_csrf_token ?? "",
  };
};

describe("Staff & User Profile Update Suite (PATCH /auth/me & POST /media/avatar)", () => {
  before(async () => {
    server = app.listen(0);
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}/api/v1`;
  });

  beforeEach(async () => {
    await cleanupTestUsers();
  });

  after(async () => {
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

  it("requires authentication and CSRF protection on PATCH /auth/me", async () => {
    const unauth = await fetch(`${baseUrl}/auth/me`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Hacker" }),
    });
    assert.equal(unauth.status, 401);

    const session = await createAndLoginStaff("csrf");
    const noCsrf = await fetch(`${baseUrl}/auth/me`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Cookie: formatCookieHeader(session.cookies),
      },
      body: JSON.stringify({ name: "Updated Without CSRF" }),
    });
    assert.equal(noCsrf.status, 403);
  });

  it("allows moderator profile updates while preventing role escalation & invalid URLs", async () => {
    const session = await createAndLoginStaff("mod", UserRole.MODERATOR);
    await createAndLoginStaff("other", UserRole.USER, "01812345678");

    // Reject javascript: XSS avatar URL
    const badAvatar = await fetch(`${baseUrl}/auth/me`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Cookie: formatCookieHeader(session.cookies),
        "X-CSRF-Token": session.csrfToken,
      },
      body: JSON.stringify({ avatar: "javascript:alert(1)" }),
    });
    assert.equal(badAvatar.status, 400);

    // Reject duplicate phone
    const dupPhone = await fetch(`${baseUrl}/auth/me`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Cookie: formatCookieHeader(session.cookies),
        "X-CSRF-Token": session.csrfToken,
      },
      body: JSON.stringify({ phone: "+8801812345678" }),
    });
    assert.equal(dupPhone.status, 409);

    // Valid update + attempted role escalation ignored cleanly
    const okRes = await fetch(`${baseUrl}/auth/me`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Cookie: formatCookieHeader(session.cookies),
        "X-CSRF-Token": session.csrfToken,
      },
      body: JSON.stringify({
        name: "Rifat Moderator",
        phone: "+8801711223344",
        avatar: "https://res.cloudinary.com/demo/image/upload/sample.jpg",
        role: "ADMIN",
      }),
    });
    assert.equal(okRes.status, 200);
    const okJson = (await okRes.json()) as {
      data: {
        user: {
          name: string;
          phone: string | null;
          avatar: string | null;
          role: string;
        };
      };
    };
    assert.equal(okJson.data.user.name, "Rifat Moderator");
    assert.equal(okJson.data.user.phone, "01711223344");
    assert.equal(
      okJson.data.user.avatar,
      "https://res.cloudinary.com/demo/image/upload/sample.jpg",
    );
    assert.equal(okJson.data.user.role, UserRole.MODERATOR);
  });

  it("requires auth on POST /media/avatar", async () => {
    const unauth = await fetch(`${baseUrl}/media/avatar`, {
      method: "POST",
    });
    assert.equal(unauth.status, 401);
  });
});
