import { after, before, beforeEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { AddressInfo } from "node:net";
import bcrypt from "bcryptjs";

import app from "../src/app/app.js";
import {
  DeliveryZone,
  OfferDiscountType,
  OrderStatus,
  OtpChannel,
  OtpPurpose,
  PaymentMethod,
  PaymentStatus,
  ProductStatus,
  UserRole,
  UserStatus,
} from "../src/generated/prisma/client.js";
import { prisma } from "../src/lib/prisma.js";
import { otpDeliveryService } from "../src/modules/otp/otp-delivery.config.js";
import { OtpDeliveryInput } from "../src/modules/otp/providers/otp-delivery.provider.js";
import {
  completeLoginWithOtpViaHttp,
  formatCookieJar,
  isolateCheckoutBaseline,
} from "./test-isolation.helper.js";

const TEST_EMAIL_SUFFIX = "@sec-test.ozyin.local";
const TEST_SLUG_PREFIX = "test-sec-";
const TEST_SKU_PREFIX = "TEST-SEC-";
const TEST_OFFER_PREFIX = "[TEST-SEC] ";
const TEST_PASSWORD = "StrongPassword123!";

let server: http.Server;
let baseUrl: string;
let sentOtps: OtpDeliveryInput[] = [];
let restoreBaseline: (() => Promise<void>) | undefined;

const makeEmail = (tag: string): string =>
  `${tag.toLowerCase()}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}${TEST_EMAIL_SUFFIX}`;

const makePhone = (seed: number): string => {
  const suffix = String(Math.floor(100000 + Math.random() * 899999));
  return `016${seed % 10}9${suffix}`;
};

const cleanupTestData = async (): Promise<void> => {
  await prisma.auditLog.deleteMany({
    where: { actorEmail: { endsWith: TEST_EMAIL_SUFFIX } },
  });
  await prisma.offer.deleteMany({
    where: { title: { startsWith: TEST_OFFER_PREFIX } },
  });
  await prisma.order.deleteMany({
    where: { customerEmail: { endsWith: TEST_EMAIL_SUFFIX } },
  });
  await prisma.checkoutSession.deleteMany({
    where: { customerEmail: { endsWith: TEST_EMAIL_SUFFIX } },
  });
  await prisma.product.deleteMany({
    where: { slug: { startsWith: TEST_SLUG_PREFIX } },
  });
  await prisma.category.deleteMany({
    where: { slug: { startsWith: TEST_SLUG_PREFIX } },
  });
  await prisma.user.deleteMany({
    where: { email: { endsWith: TEST_EMAIL_SUFFIX } },
  });
};

const createAccountAndLogin = async (role: UserRole, tag: string) => {
  const email = makeEmail(`${role}-${tag}`);
  const passwordHash = await bcrypt.hash(TEST_PASSWORD, 10);
  const user = await prisma.user.create({
    data: {
      name: `${role} ${tag}`,
      email,
      password: passwordHash,
      role,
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
    token: loginJson.data!.accessToken!,
    csrfToken: loginJson.data!.csrfToken!,
    cookieHeader: formatCookieJar(cookies),
  };
};

const createTestVariant = async (tag: string, price = "1200", qty = 10) => {
  const unique = `${tag}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const cat = await prisma.category.create({
    data: {
      name: `Sec Cat ${unique}`,
      slug: `${TEST_SLUG_PREFIX}cat-${unique}`,
    },
  });

  const product = await prisma.product.create({
    data: {
      name: `Sec Product ${unique}`,
      slug: `${TEST_SLUG_PREFIX}prod-${unique}`,
      status: ProductStatus.ACTIVE,
      categoryId: cat.id,
      variants: {
        create: {
          name: "Standard",
          sku: `${TEST_SKU_PREFIX}${unique}`,
          price,
          costPrice: "700",
          isDefault: true,
          inventory: {
            create: {
              quantity: qty,
              trackInventory: true,
              allowBackorder: false,
            },
          },
        },
      },
    },
    include: { variants: true },
  });

  return { product, variant: product.variants[0] };
};

describe("Security Hardening & Concurrency Regression Suite", () => {
  before(async () => {
    restoreBaseline = await isolateCheckoutBaseline();
    mock.method(
      otpDeliveryService,
      "sendOtp",
      async (_channel: OtpChannel, input: OtpDeliveryInput) => {
        sentOtps.push(input);
      },
    );

    server = http.createServer(app);
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => {
        const addr = server.address() as AddressInfo;
        baseUrl = `http://127.0.0.1:${addr.port}/api/v1`;
        resolve();
      });
    });

    await cleanupTestData();
  });

  beforeEach(async () => {
    sentOtps = [];
    await cleanupTestData();
  });

  after(async () => {
    await cleanupTestData();
    if (restoreBaseline) {
      await restoreBaseline();
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("blocks cooldown password overwrite, guest phone squatting, and revokes access tokens on password change", async () => {
    const email = makeEmail("takeover");
    const phone = makePhone(1);

    // 1. Victim registers and gets OTP
    const reg1 = await fetch(`${baseUrl}/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Victim User",
        email,
        phone,
        password: TEST_PASSWORD,
      }),
    });
    assert.equal(reg1.status, 201);
    const reg1Json = (await reg1.json()) as {
      data: { user: { id: string }; verification: { challengeId: string } };
    };
    const victimOtp = sentOtps[0].otp;

    // 2. Attacker immediately re-registers with same email & new password during cooldown
    const reg2 = await fetch(`${baseUrl}/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Attacker Overwrite",
        email,
        phone,
        password: "AttackerPassword123!",
      }),
    });
    assert.equal(reg2.status, 429);

    // Verify victim's OTP activates with Victim's ORIGINAL password, NOT attacker's
    const verifyRes = await fetch(`${baseUrl}/auth/verify-email`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        challengeId: reg1Json.data.verification.challengeId,
        otp: victimOtp,
      }),
    });
    assert.equal(verifyRes.status, 200);

    const attackerLogin = await fetch(`${baseUrl}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password: "AttackerPassword123!" }),
    });
    assert.equal(attackerLogin.status, 401);

    const victimLogin = await completeLoginWithOtpViaHttp(baseUrl, {
      email,
      password: TEST_PASSWORD,
    });
    assert.equal(victimLogin.res.status, 200);
    const victimSession = victimLogin.body;

    // 3. Password change must immediately invalidate existing Bearer accessToken via tokenVersion
    const chgRes = await fetch(`${baseUrl}/auth/change-password`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${victimSession.data.accessToken}`,
      },
      body: JSON.stringify({
        currentPassword: TEST_PASSWORD,
        newPassword: "RotatedStrongPassword123!",
      }),
    });
    assert.equal(chgRes.status, 200);

    const oldTokenMe = await fetch(`${baseUrl}/auth/me`, {
      headers: { Authorization: `Bearer ${victimSession.data.accessToken}` },
    });
    assert.equal(oldTokenMe.status, 401);

    // 4. Guest checkout does NOT squat phone or allow /auth/register takeover
    const { variant } = await createTestVariant("guest-squat");
    const squatPhone = makePhone(2);
    const guestEmail = makeEmail("guest-no-squat");

    const guestInit = await fetch(`${baseUrl}/checkout/initiate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        customer: { name: "Guest", email: guestEmail, phone: squatPhone },
        shippingAddress: {
          fullName: "Guest",
          phone: squatPhone,
          division: "Dhaka",
          district: "Dhaka",
          street: "Road 4, Banani",
        },
        deliveryZone: DeliveryZone.INSIDE_DHAKA,
        paymentMethod: PaymentMethod.COD,
        items: [{ variantId: variant.id, quantity: 1 }],
      }),
    });
    assert.equal(guestInit.status, 201);

    // Victim can still register with squatPhone before guest verifies
    const victimRegWithPhone = await fetch(`${baseUrl}/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Real Owner",
        email: makeEmail("real-owner"),
        phone: squatPhone,
        password: TEST_PASSWORD,
      }),
    });
    assert.equal(victimRegWithPhone.status, 201);

    // Attacker cannot register over the guest-checkout pending email
    const hijackGuest = await fetch(`${baseUrl}/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Hijacker",
        email: guestEmail,
        phone: makePhone(9),
        password: TEST_PASSWORD,
      }),
    });
    assert.equal(hijackGuest.status, 409);
  });

  it("preserves offer rules on partial PATCH toggle and enforces checkout URL/CSRF/ownership guards", async () => {
    const admin = await createAccountAndLogin(UserRole.ADMIN, "offer-sec-admin");
    const buyer = await createAccountAndLogin(UserRole.USER, "offer-sec-buyer");
    const { variant } = await createTestVariant("offer-toggle");

    // Create offer with freeDelivery + 15% discount + firstOrderOnly + showPopup
    const createOfferRes = await fetch(`${baseUrl}/offers`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${admin.token}`,
      },
      body: JSON.stringify({
        title: `${TEST_OFFER_PREFIX}VIP First Order`,
        discountType: OfferDiscountType.PERCENTAGE,
        discountValue: 15,
        freeDelivery: true,
        firstOrderOnly: true,
        autoApply: false,
        showPopup: true,
        isActive: true,
      }),
    });
    assert.equal(createOfferRes.status, 201);
    const createdOffer = ((await createOfferRes.json()) as {
      data: { offer: { id: string } };
    }).data.offer;

    // Partial PATCH { isActive: false } must preserve all other flags & rules
    const toggleRes = await fetch(`${baseUrl}/offers/${createdOffer.id}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${admin.token}`,
      },
      body: JSON.stringify({ isActive: false }),
    });
    assert.equal(toggleRes.status, 200);
    const toggledOffer = ((await toggleRes.json()) as {
      data: {
        offer: {
          isActive: boolean;
          discountType: string;
          discountValue: string;
          freeDelivery: boolean;
          firstOrderOnly: boolean;
          showPopup: boolean;
        };
      };
    }).data.offer;
    assert.equal(toggledOffer.isActive, false);
    assert.equal(toggledOffer.discountType, OfferDiscountType.PERCENTAGE);
    assert.equal(toggledOffer.discountValue, "15.00");
    assert.equal(toggledOffer.freeDelivery, true);
    assert.equal(toggledOffer.firstOrderOnly, true);
    assert.equal(toggledOffer.showPopup, true);

    // Reject javascript: URL on paymentScreenshotUrl
    const xssCheckoutRes = await fetch(`${baseUrl}/checkout/initiate`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${buyer.token}`,
      },
      body: JSON.stringify({
        deliveryZone: DeliveryZone.INSIDE_DHAKA,
        paymentMethod: PaymentMethod.BKASH,
        customerTransactionRef: "TRX123",
        paymentScreenshotUrl: "javascript:alert(1)",
        items: [{ variantId: variant.id, quantity: 1 }],
        shippingAddress: {
          fullName: "Buyer",
          phone: makePhone(3),
          division: "Dhaka",
          district: "Dhaka",
          street: "House 1, Road 2",
        },
      }),
    });
    assert.equal(xssCheckoutRes.status, 400);

    // Empty Authorization: Bearer must NOT bypass CSRF when cookies are present
    const emptyBearerCsrf = await fetch(`${baseUrl}/auth/logout`, {
      method: "POST",
      headers: {
        Cookie: admin.cookieHeader,
        Authorization: "Bearer ",
      },
    });
    assert.equal(emptyBearerCsrf.status, 403);

    // Authenticated checkout session cannot be accessed by unauthenticated caller
    const authInit = await fetch(`${baseUrl}/checkout/initiate`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${buyer.token}`,
      },
      body: JSON.stringify({
        deliveryZone: DeliveryZone.INSIDE_DHAKA,
        paymentMethod: PaymentMethod.COD,
        items: [{ variantId: variant.id, quantity: 1 }],
        shippingAddress: {
          fullName: "Buyer",
          phone: makePhone(4),
          division: "Dhaka",
          district: "Dhaka",
          street: "House 5, Mirpur",
        },
      }),
    });
    assert.equal(authInit.status, 201);
    const authSession = (await authInit.json()) as {
      data: { checkoutSessionId: string; verification: { challengeId: string } };
    };

    const anonConfirm = await fetch(
      `${baseUrl}/checkout/${authSession.data.checkoutSessionId}/confirm`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          challengeId: authSession.data.verification.challengeId,
          otp: "000000",
        }),
      },
    );
    assert.equal(anonConfirm.status, 403);
  });

  it("prevents concurrent double-cancel stock corruption, blocks moderator refund tamper, and returns valid pagination meta", async () => {
    const admin = await createAccountAndLogin(UserRole.ADMIN, "race-admin");
    const moderator = await createAccountAndLogin(UserRole.MODERATOR, "race-mod");
    const { variant } = await createTestVariant("double-cancel", "1000", 5);

    // Place confirmed order for 2 units (available becomes 3, reserved becomes 2)
    const manualRes = await fetch(`${baseUrl}/orders/admin`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${admin.token}`,
      },
      body: JSON.stringify({
        customerName: "Race Customer",
        customerEmail: makeEmail("race-cust"),
        customerPhone: makePhone(5),
        deliveryZone: DeliveryZone.INSIDE_DHAKA,
        shippingAddress: {
          division: "Dhaka",
          district: "Dhaka",
          street: "Road 7, Dhanmondi",
        },
        paymentMethod: PaymentMethod.BKASH,
        markAsPaid: true,
        initialStatus: OrderStatus.CONFIRMED,
        items: [{ variantId: variant.id, quantity: 2 }],
      }),
    });
    assert.equal(manualRes.status, 201);
    const createdOrder = ((await manualRes.json()) as {
      data: { order: { id: string; payment: { id: string } } };
    }).data.order;

    // Concurrent CANCELLED calls must let only ONE succeed and leave reservedQuantity === 0
    const cancelRace = await Promise.all([
      fetch(`${baseUrl}/orders/admin/${createdOrder.id}/status`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${admin.token}`,
        },
        body: JSON.stringify({ status: OrderStatus.CANCELLED }),
      }),
      fetch(`${baseUrl}/orders/admin/${createdOrder.id}/status`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${admin.token}`,
        },
        body: JSON.stringify({ status: OrderStatus.CANCELLED }),
      }),
    ]);

    const cancelStatuses = cancelRace.map((r) => r.status).sort();
    assert.deepEqual(cancelStatuses, [200, 400]);

    const inv = await prisma.inventory.findUniqueOrThrow({
      where: { variantId: variant.id },
    });
    assert.equal(inv.reservedQuantity, 0);
    assert.equal(inv.quantity, 5);

    // Admin refunds payment -> Moderator cannot revert it back to PAID
    const refundRes = await fetch(
      `${baseUrl}/payments/${createdOrder.payment.id}/verify`,
      {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${admin.token}`,
        },
        body: JSON.stringify({ status: PaymentStatus.REFUNDED }),
      },
    );
    assert.equal(refundRes.status, 200);

    const modTamperRes = await fetch(
      `${baseUrl}/payments/${createdOrder.payment.id}/verify`,
      {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${moderator.token}`,
        },
        body: JSON.stringify({ status: PaymentStatus.PAID }),
      },
    );
    assert.equal(modTamperRes.status, 403);

    // Verify fixed buildPaginationMeta order on audit-logs
    const auditRes = await fetch(`${baseUrl}/audit-logs?page=1&limit=5`, {
      headers: { Authorization: `Bearer ${admin.token}` },
    });
    assert.equal(auditRes.status, 200);
    const auditJson = (await auditRes.json()) as {
      meta: { page: number; limit: number; total: number; totalPages: number };
    };
    assert.equal(auditJson.meta.page, 1);
    assert.equal(auditJson.meta.limit, 5);
    assert.ok(auditJson.meta.total >= 1);
    assert.equal(auditJson.meta.totalPages >= 1, true);
  });

  it("revokes refresh tokens on role change, blocks forgot-password cooldown enumeration, and locks OTP maxAttempts under concurrent guessing", async () => {
    const admin = await createAccountAndLogin(UserRole.ADMIN, "role-admin");
    const staffEmail = makeEmail("role-staff");
    const passwordHash = await bcrypt.hash(TEST_PASSWORD, 12);
    const staffUser = await prisma.user.create({
      data: {
        name: "Role Staff",
        email: staffEmail,
        password: passwordHash,
        role: UserRole.MODERATOR,
        status: UserStatus.ACTIVE,
        emailVerifiedAt: new Date(),
      },
    });

    const { res: staffRes, cookies: staffCookiesObj } =
      await completeLoginWithOtpViaHttp(baseUrl, {
        email: staffEmail,
        password: TEST_PASSWORD,
      });
    assert.equal(staffRes.status, 200);
    const refreshCookie = staffCookiesObj.OZYIN_refresh_token
      ? `OZYIN_refresh_token=${staffCookiesObj.OZYIN_refresh_token}`
      : undefined;
    const csrfValue = staffCookiesObj.OZYIN_csrf_token;
    const csrfPair = csrfValue ? `OZYIN_csrf_token=${csrfValue}` : undefined;
    assert.ok(refreshCookie);
    assert.ok(csrfPair);
    assert.ok(csrfValue);

    const rolePatch = await fetch(`${baseUrl}/users/${staffUser.id}/role`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${admin.token}`,
      },
      body: JSON.stringify({ role: UserRole.USER }),
    });
    assert.equal(rolePatch.status, 200);

    const refreshAfterDemote = await fetch(`${baseUrl}/auth/refresh`, {
      method: "POST",
      headers: {
        Cookie: `${refreshCookie}; ${csrfPair}`,
        "X-CSRF-Token": csrfValue,
      },
    });
    assert.equal(refreshAfterDemote.status, 401);

    // 2. Repeated forgot-password calls within cooldown must return identical 200 for existing & unknown emails
    const unknownEmail = makeEmail("unknown-enum");
    const forgotReal1 = await fetch(`${baseUrl}/auth/forgot-password`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: staffEmail }),
    });
    const forgotReal2 = await fetch(`${baseUrl}/auth/forgot-password`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: staffEmail }),
    });
    const forgotUnknown1 = await fetch(`${baseUrl}/auth/forgot-password`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: unknownEmail }),
    });
    const forgotUnknown2 = await fetch(`${baseUrl}/auth/forgot-password`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: unknownEmail }),
    });
    assert.equal(forgotReal1.status, 200);
    assert.equal(forgotReal2.status, 200);
    assert.equal(forgotUnknown1.status, 200);
    assert.equal(forgotUnknown2.status, 200);
    assert.equal(sentOtps.length, 1);

    // 3. Parallel bad OTP guesses must lock cleanly at maxAttempts === 5
    const createdChallenge = await prisma.otpChallenge.findFirstOrThrow({
      where: {
        destination: staffEmail,
        purpose: OtpPurpose.PASSWORD_RESET,
      },
      orderBy: { createdAt: "desc" },
    });
    const challengeId = createdChallenge.id;
    const realOtp = sentOtps[0].otp;
    await Promise.all(
      Array.from({ length: 10 }, (_, idx) =>
        fetch(`${baseUrl}/auth/reset-password`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            email: staffEmail,
            challengeId,
            otp: String(100000 + idx),
            newPassword: "NewStrongPassword123!",
          }),
        }),
      ),
    );

    const lockedChallenge = await prisma.otpChallenge.findUniqueOrThrow({
      where: { id: challengeId },
    });
    assert.equal(lockedChallenge.attempts, 5);

    const lateRealAttempt = await fetch(`${baseUrl}/auth/reset-password`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: staffEmail,
        challengeId,
        otp: realOtp,
        newPassword: "NewStrongPassword123!",
      }),
    });
    assert.equal(lateRealAttempt.status, 429);
  });
});
