import { after, before, beforeEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { AddressInfo } from "node:net";
import bcrypt from "bcryptjs";

import app from "../src/app/app.js";
import {
  DeliveryZone,
  OtpChannel,
  PaymentMethod,
  ProductStatus,
  UserRole,
  UserStatus,
} from "../src/generated/prisma/client.js";
import { prisma } from "../src/lib/prisma.js";
import {
  invalidateTorSettingCache,
  setTestTorExitIps,
} from "../src/middlewares/torBlocker.middleware.js";
import { otpDeliveryService } from "../src/modules/otp/otp-delivery.config.js";
import { OtpDeliveryInput } from "../src/modules/otp/providers/otp-delivery.provider.js";
import { getStoreSettings } from "../src/modules/settings/setting.service.js";
import {
  completeLoginWithOtpViaHttp,
  isolateCheckoutBaseline,
} from "./test-isolation.helper.js";

const TEST_EMAIL_SUFFIX = "@shield-test.ozyin.local";
const TEST_SLUG_PREFIX = "test-shield-";
const TEST_SKU_PREFIX = "TEST-SHD-";
const TEST_PASSWORD = "StrongPassword123!";

let server: http.Server;
let baseUrl: string;
let sentOtps: Array<{ channel: OtpChannel; input: OtpDeliveryInput }> = [];
let initialSettingsSnapshot: Awaited<ReturnType<typeof getStoreSettings>>;
let restoreBaseline: (() => Promise<void>) | undefined;

const makeEmail = (tag: string): string =>
  `${tag.toLowerCase()}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}${TEST_EMAIL_SUFFIX}`;

const cleanupTestData = async (): Promise<void> => {
  await prisma.coupon.deleteMany({
    where: { code: { startsWith: "TEST_SHD_" } },
  });
  await prisma.order.deleteMany({
    where: { customerEmail: { endsWith: TEST_EMAIL_SUFFIX } },
  });
  await prisma.checkoutSession.deleteMany({
    where: { customerEmail: { endsWith: TEST_EMAIL_SUFFIX } },
  });
  await prisma.productBundle.deleteMany({
    where: { slug: { startsWith: TEST_SLUG_PREFIX } },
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
      phone: `018${Math.floor(10000000 + Math.random() * 89999999)}`,
      password: passwordHash,
      role,
      status: UserStatus.ACTIVE,
      emailVerifiedAt: new Date(),
    },
  });

  const { body: loginJson } = await completeLoginWithOtpViaHttp(baseUrl, {
    email,
    password: TEST_PASSWORD,
  });
  return { user, token: loginJson.data!.accessToken!, email };
};

const createTestVariant = async (tag: string, price: string, qty: number) => {
  const cat = await prisma.category.create({
    data: {
      name: `Shield Cat ${tag}`,
      slug: `${TEST_SLUG_PREFIX}cat-${tag}-${Date.now()}`,
    },
  });
  const product = await prisma.product.create({
    data: {
      name: `Shield Product ${tag}`,
      slug: `${TEST_SLUG_PREFIX}prod-${tag}-${Date.now()}`,
      status: ProductStatus.ACTIVE,
      categoryId: cat.id,
      variants: {
        create: {
          name: "Default",
          sku: `${TEST_SKU_PREFIX}${tag}-${Date.now()}`,
          price,
          isDefault: true,
          isActive: true,
          inventory: {
            create: { quantity: qty, trackInventory: true },
          },
        },
      },
    },
    include: { variants: true },
  });
  return product.variants[0];
};

describe("Anti-Fake Order Shield (Limits, SMS OTP, Session/IP Resend Cap, Tor Block)", () => {
  before(async () => {
    mock.method(
      otpDeliveryService,
      "sendOtp",
      async (channel: OtpChannel, input: OtpDeliveryInput) => {
        sentOtps.push({ channel, input });
      },
    );

    initialSettingsSnapshot = await getStoreSettings();
    restoreBaseline = await isolateCheckoutBaseline();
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
    setTestTorExitIps([]);
    invalidateTorSettingCache();
    await cleanupTestData();
    await prisma.storeSetting.update({
      where: { key: "default" },
      data: {
        maxOrderQuantity: 10,
        maxCodOrderAmount: null,
        checkoutOtpChannel: OtpChannel.EMAIL,
        maxOtpResendsPerSession: 3,
        blockTorTraffic: true,
      },
    });
  });

  after(async () => {
    setTestTorExitIps([]);
    invalidateTorSettingCache();
    await cleanupTestData();
    await prisma.storeSetting.update({
      where: { key: "default" },
      data: {
        maxOrderQuantity: initialSettingsSnapshot.maxOrderQuantity,
        maxCodOrderAmount: initialSettingsSnapshot.maxCodOrderAmount,
        checkoutOtpChannel: initialSettingsSnapshot.checkoutOtpChannel,
        maxOtpResendsPerSession: initialSettingsSnapshot.maxOtpResendsPerSession,
        blockTorTraffic: initialSettingsSnapshot.blockTorTraffic,
      },
    });
    if (restoreBaseline) {
      await restoreBaseline();
    }
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
    mock.restoreAll();
  });

  it("enforces maxOrderQuantity (default 10) and optional maxCodOrderAmount", async () => {
    const admin = await createAccountAndLogin(UserRole.ADMIN, "limits-admin");
    const buyer = await createAccountAndLogin(UserRole.USER, "limits-buyer");
    const variant = await createTestVariant("LIM", "1000.00", 50);

    // 11 units exceeds default maxOrderQuantity (10)
    const overQtyRes = await fetch(`${baseUrl}/checkout/initiate`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${buyer.token}`,
      },
      body: JSON.stringify({
        deliveryZone: DeliveryZone.INSIDE_DHAKA,
        paymentMethod: PaymentMethod.COD,
        items: [{ variantId: variant.id, quantity: 11 }],
        shippingAddress: {
          fullName: "Limit Buyer",
          phone: "01711000111",
          division: "Dhaka",
          district: "Dhaka",
          street: "House 1, Road 1",
        },
      }),
    });
    assert.equal(overQtyRes.status, 400);

    // Set maxCodOrderAmount to 2500 BDT
    const setRes = await fetch(`${baseUrl}/settings`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${admin.token}`,
      },
      body: JSON.stringify({ maxCodOrderAmount: 2500 }),
    });
    assert.equal(setRes.status, 200);

    // 3 units = 3000 + delivery > 2500 -> blocked on COD
    const overCodRes = await fetch(`${baseUrl}/checkout/initiate`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${buyer.token}`,
      },
      body: JSON.stringify({
        deliveryZone: DeliveryZone.INSIDE_DHAKA,
        paymentMethod: PaymentMethod.COD,
        items: [{ variantId: variant.id, quantity: 3 }],
        shippingAddress: {
          fullName: "Limit Buyer",
          phone: "01711000111",
          division: "Dhaka",
          district: "Dhaka",
          street: "House 1, Road 1",
        },
      }),
    });
    assert.equal(overCodRes.status, 400);

    // Same 3000 order succeeds with advance BKASH payment
    const bkashRes = await fetch(`${baseUrl}/checkout/initiate`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${buyer.token}`,
      },
      body: JSON.stringify({
        deliveryZone: DeliveryZone.INSIDE_DHAKA,
        paymentMethod: PaymentMethod.BKASH,
        customerTransactionRef: "TRX99887766",
        items: [{ variantId: variant.id, quantity: 3 }],
        shippingAddress: {
          fullName: "Limit Buyer",
          phone: "01711000111",
          division: "Dhaka",
          district: "Dhaka",
          street: "House 1, Road 1",
        },
      }),
    });
    assert.equal(bkashRes.status, 201);
  });

  it("enforces mandatory SMS OTP channel on checkout initiate & confirm", async () => {
    const admin = await createAccountAndLogin(UserRole.ADMIN, "sms-admin");
    const buyer = await createAccountAndLogin(UserRole.USER, "sms-buyer");
    const variant = await createTestVariant("SMS", "1200.00", 20);

    const patchRes = await fetch(`${baseUrl}/settings`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${admin.token}`,
      },
      body: JSON.stringify({ checkoutOtpChannel: "SMS" }),
    });
    assert.equal(patchRes.status, 200);

    const initRes = await fetch(`${baseUrl}/checkout/initiate`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${buyer.token}`,
      },
      body: JSON.stringify({
        deliveryZone: DeliveryZone.INSIDE_DHAKA,
        paymentMethod: PaymentMethod.COD,
        items: [{ variantId: variant.id, quantity: 2 }],
        shippingAddress: {
          fullName: "SMS Buyer",
          phone: "+8801712345678",
          division: "Dhaka",
          district: "Dhaka",
          street: "Road 9, Mirpur",
        },
      }),
    });
    assert.equal(initRes.status, 201);
    const initJson = (await initRes.json()) as {
      data: {
        checkoutSessionId: string;
        verification: {
          channel: string;
          destination: string;
          challengeId: string;
        };
      };
    };

    assert.equal(initJson.data.verification.channel, "SMS");
    assert.equal(initJson.data.verification.destination, "01712345678");
    assert.equal(sentOtps.length, 1);
    assert.equal(sentOtps[0].channel, OtpChannel.SMS);
    assert.equal(sentOtps[0].input.destination, "01712345678");

    // Flip global setting to EMAIL while session is awaiting SMS -> active session must still verify via SMS
    await fetch(`${baseUrl}/settings`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${admin.token}`,
      },
      body: JSON.stringify({ checkoutOtpChannel: "EMAIL" }),
    });

    const confirmRes = await fetch(
      `${baseUrl}/checkout/${initJson.data.checkoutSessionId}/confirm`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${buyer.token}`,
        },
        body: JSON.stringify({
          challengeId: initJson.data.verification.challengeId,
          otp: sentOtps[0].input.otp,
        }),
      },
    );
    assert.equal(confirmRes.status, 201);
  });

  it("blocks Tor traffic on auth and checkout only via CF header & exit-node IP", async () => {
    const admin = await createAccountAndLogin(UserRole.ADMIN, "tor-admin");
    const buyer = await createAccountAndLogin(UserRole.USER, "tor-buyer");
    const variant = await createTestVariant("TOR", "800.00", 20);

    // 1. CF-IPCountry: T1 blocks /auth/login & /checkout/initiate
    const torAuthRes = await fetch(`${baseUrl}/auth/login`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "CF-IPCountry": "T1",
      },
      body: JSON.stringify({
        email: buyer.email,
        password: TEST_PASSWORD,
      }),
    });
    assert.equal(torAuthRes.status, 403);
    const torAuthJson = (await torAuthRes.json()) as { code: string };
    assert.equal(torAuthJson.code, "TOR_BLOCKED");

    const torCheckoutRes = await fetch(`${baseUrl}/checkout/initiate`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${buyer.token}`,
        "CF-IPCountry": "T1",
      },
      body: JSON.stringify({
        deliveryZone: DeliveryZone.INSIDE_DHAKA,
        paymentMethod: PaymentMethod.COD,
        items: [{ variantId: variant.id, quantity: 1 }],
        shippingAddress: {
          fullName: "Tor Buyer",
          phone: "01711112222",
          division: "Dhaka",
          district: "Dhaka",
          street: "Road 4, Banani",
        },
      }),
    });
    assert.equal(torCheckoutRes.status, 403);

    // Non-checkout/non-auth routes stay accessible even with T1 header
    const catalogRes = await fetch(`${baseUrl}/products`, {
      headers: { "CF-IPCountry": "T1" },
    });
    assert.equal(catalogRes.status, 200);

    // 2. Matching exit-node IP blocks /auth/login
    setTestTorExitIps(["127.0.0.1"]);
    const ipTorRes = await fetch(`${baseUrl}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: buyer.email, password: TEST_PASSWORD }),
    });
    assert.equal(ipTorRes.status, 403);

    // 3. Disabling blockTorTraffic in settings allows login through cleanly
    const toggleRes = await fetch(`${baseUrl}/settings`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${admin.token}`,
      },
      body: JSON.stringify({ blockTorTraffic: false }),
    });
    assert.equal(toggleRes.status, 200);

    const unblockedRes = await fetch(`${baseUrl}/auth/login`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "CF-IPCountry": "T1",
      },
      body: JSON.stringify({ email: buyer.email, password: TEST_PASSWORD }),
    });
    assert.equal(unblockedRes.status, 200);
  });

  it("enforces per-session and per-IP OTP resend limits", async () => {
    const admin = await createAccountAndLogin(UserRole.ADMIN, "resend-admin");
    const buyer = await createAccountAndLogin(UserRole.USER, "resend-buyer");
    const variant = await createTestVariant("RSD", "950.00", 20);

    // Configure max 2 resends per session
    await fetch(`${baseUrl}/settings`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${admin.token}`,
      },
      body: JSON.stringify({ maxOtpResendsPerSession: 2 }),
    });

    const init1 = await fetch(`${baseUrl}/checkout/initiate`, {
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
          fullName: "Resend Buyer",
          phone: "01713334444",
          division: "Dhaka",
          district: "Dhaka",
          street: "House 5, Uttara",
        },
      }),
    });
    assert.equal(init1.status, 201);
    const session1Id = ((await init1.json()) as { data: { checkoutSessionId: string } }).data
      .checkoutSessionId;

    // Immediate resend hits 60s cooldown and must NOT consume a resend slot
    const cooldownRes = await fetch(
      `${baseUrl}/checkout/${session1Id}/resend-otp`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${buyer.token}` },
      },
    );
    assert.equal(cooldownRes.status, 429);

    const twoMinAgo = new Date(Date.now() - 120 * 1000);
    await prisma.otpChallenge.updateMany({
      where: { contextId: session1Id },
      data: { sentAt: twoMinAgo },
    });

    // Valid resend #1 (IP call #2 of 5)
    const r1 = await fetch(`${baseUrl}/checkout/${session1Id}/resend-otp`, {
      method: "POST",
      headers: { Authorization: `Bearer ${buyer.token}` },
    });
    assert.equal(r1.status, 200);

    await prisma.otpChallenge.updateMany({
      where: { contextId: session1Id },
      data: { sentAt: twoMinAgo },
    });

    // Valid resend #2 (IP call #3 of 5)
    const r2 = await fetch(`${baseUrl}/checkout/${session1Id}/resend-otp`, {
      method: "POST",
      headers: { Authorization: `Bearer ${buyer.token}` },
    });
    assert.equal(r2.status, 200);

    await prisma.otpChallenge.updateMany({
      where: { contextId: session1Id },
      data: { sentAt: twoMinAgo },
    });

    // Resend #3 on same session rejected by per-session limit (IP call #4 of 5)
    const r3 = await fetch(`${baseUrl}/checkout/${session1Id}/resend-otp`, {
      method: "POST",
      headers: { Authorization: `Bearer ${buyer.token}` },
    });
    assert.equal(r3.status, 429);
    const r3Json = (await r3.json()) as { message: string };
    assert.match(r3Json.message, /session/i);

    // Start session 2 from SAME IP: IP call #5 passes, IP call #6 hits IP rate limit (429)
    const init2 = await fetch(`${baseUrl}/checkout/initiate`, {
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
          fullName: "Resend Buyer",
          phone: "01713334444",
          division: "Dhaka",
          district: "Dhaka",
          street: "House 5, Uttara",
        },
      }),
    });
    assert.equal(init2.status, 201);
    const session2Id = ((await init2.json()) as { data: { checkoutSessionId: string } }).data
      .checkoutSessionId;

    await prisma.otpChallenge.updateMany({
      where: { contextId: session2Id },
      data: { sentAt: twoMinAgo },
    });

    const ip5 = await fetch(`${baseUrl}/checkout/${session2Id}/resend-otp`, {
      method: "POST",
      headers: { Authorization: `Bearer ${buyer.token}` },
    });
    assert.equal(ip5.status, 200);

    const ip6 = await fetch(`${baseUrl}/checkout/${session2Id}/resend-otp`, {
      method: "POST",
      headers: { Authorization: `Bearer ${buyer.token}` },
    });
    assert.equal(ip6.status, 429);
    const ip6Json = (await ip6.json()) as { message: string };
    assert.match(ip6Json.message, /IP/i);
  });

  it("blocks guest checkout impersonation via SMS OTP, prevents pre-validation registration DoS, and does not forge emailVerifiedAt", async () => {
    const admin = await createAccountAndLogin(UserRole.ADMIN, "impers-admin");
    const victim = await createAccountAndLogin(UserRole.USER, "impers-victim");
    const variant = await createTestVariant("IMP", "1400.00", 20);

    await fetch(`${baseUrl}/settings`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${admin.token}`,
      },
      body: JSON.stringify({ checkoutOtpChannel: "SMS" }),
    });

    // 1. Unauthenticated caller attempting guest checkout with an active account email must be rejected
    const impersonateRes = await fetch(`${baseUrl}/checkout/initiate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        customer: {
          name: "Attacker",
          email: victim.email,
          phone: "01799998888",
        },
        shippingAddress: {
          fullName: "Attacker",
          phone: "01799998888",
          division: "Dhaka",
          district: "Dhaka",
          street: "Road 2, Mirpur",
        },
        deliveryZone: DeliveryZone.INSIDE_DHAKA,
        paymentMethod: PaymentMethod.COD,
        items: [{ variantId: variant.id, quantity: 1 }],
      }),
    });
    assert.equal(impersonateRes.status, 409);

    // 2. Failing coupon validation during guest checkout must NOT leave orphan User row blocking registration
    const targetEmail = makeEmail("orphan-guard");
    const failedCouponRes = await fetch(`${baseUrl}/checkout/initiate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        customer: {
          name: "Future User",
          email: targetEmail,
          phone: "01799997777",
        },
        shippingAddress: {
          fullName: "Future User",
          phone: "01799997777",
          division: "Dhaka",
          district: "Dhaka",
          street: "Road 2, Mirpur",
        },
        deliveryZone: DeliveryZone.INSIDE_DHAKA,
        paymentMethod: PaymentMethod.COD,
        couponCode: "NONEXISTENT_CODE",
        items: [{ variantId: variant.id, quantity: 1 }],
      }),
    });
    assert.equal(failedCouponRes.status, 400);

    const orphanRow = await prisma.user.findUnique({ where: { email: targetEmail } });
    assert.equal(orphanRow, null);

    // 3. Brand-new guest completing SMS OTP checkout activates without forging emailVerifiedAt
    const guestSmsRes = await fetch(`${baseUrl}/checkout/initiate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        customer: {
          name: "SMS Guest",
          email: targetEmail,
          phone: "01799996666",
        },
        shippingAddress: {
          fullName: "SMS Guest",
          phone: "01799996666",
          division: "Dhaka",
          district: "Dhaka",
          street: "House 8, Banani",
        },
        deliveryZone: DeliveryZone.INSIDE_DHAKA,
        paymentMethod: PaymentMethod.COD,
        items: [{ variantId: variant.id, quantity: 1 }],
      }),
    });
    assert.equal(guestSmsRes.status, 201);
    const guestJson = (await guestSmsRes.json()) as {
      data: { checkoutSessionId: string; verification: { challengeId: string } };
    };
    assert.equal(sentOtps.length, 1);

    const confirmRes = await fetch(
      `${baseUrl}/checkout/${guestJson.data.checkoutSessionId}/confirm`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          challengeId: guestJson.data.verification.challengeId,
          otp: sentOtps[0].input.otp,
        }),
      },
    );
    assert.equal(confirmRes.status, 201);

    const activatedGuest = await prisma.user.findUnique({
      where: { email: targetEmail },
      select: { status: true, emailVerifiedAt: true, phone: true },
    });
    assert.equal(activatedGuest?.status, UserStatus.ACTIVE);
    assert.equal(activatedGuest?.emailVerifiedAt, null);
    assert.equal(activatedGuest?.phone, "01799996666");
  });

  it("backfills CSRF cookie on cookie-auth /auth/me and rejects non-HTTP(S) URLs and inverted bundle schedules", async () => {
    const admin = await createAccountAndLogin(UserRole.ADMIN, "hardening-admin");
    const buyer = await createAccountAndLogin(UserRole.USER, "hardening-buyer");
    const cat = await prisma.category.create({
      data: {
        name: "Hardening Cat",
        slug: `${TEST_SLUG_PREFIX}hard-cat-${Date.now()}`,
      },
    });
    const varA = await createTestVariant("HRDA", "1000.00", 10);
    const varB = await createTestVariant("HRDB", "1000.00", 10);

    // 1. Login via cookies and strip CSRF cookie on /auth/me request -> backend should set-cookie OZYIN_csrf_token
    const { cookies } = await completeLoginWithOtpViaHttp(baseUrl, {
      email: buyer.email,
      password: TEST_PASSWORD,
    });
    const accessTokenCookie = cookies.OZYIN_access_token;
    assert.ok(accessTokenCookie);
    const accessPair = `OZYIN_access_token=${accessTokenCookie}`;

    const meRes = await fetch(`${baseUrl}/auth/me`, {
      headers: { Cookie: accessPair },
    });
    assert.equal(meRes.status, 200);
    const meCookies = meRes.headers.getSetCookie?.() ?? [];
    assert.ok(meCookies.some((c) => c.startsWith("OZYIN_csrf_token=")));

    // 2. Reject javascript: URI in catalog product validation
    const badBrandRes = await fetch(`${baseUrl}/brands`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${admin.token}`,
      },
      body: JSON.stringify({
        name: "Evil Brand",
        logo: "javascript:alert(1)",
      }),
    });
    assert.equal(badBrandRes.status, 400);

    // 3. Reject inverted endsAt <= startsAt on bundle PATCH
    const startsAt = new Date(Date.now() + 3600_000).toISOString();
    const endsAt = new Date(Date.now() + 7200_000).toISOString();
    const createBundleRes = await fetch(`${baseUrl}/bundles`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${admin.token}`,
      },
      body: JSON.stringify({
        name: "Date Guard Bundle",
        slug: `${TEST_SLUG_PREFIX}bundle-date-${Date.now()}`,
        discountType: "FIXED_AMOUNT",
        discountValue: 100,
        startsAt,
        endsAt,
        items: [
          { variantId: varA.id, quantity: 1 },
          { variantId: varB.id, quantity: 1 },
        ],
      }),
    });
    const bundlePayload = await createBundleRes.clone().json().catch(() => null);
    assert.equal(
      createBundleRes.status,
      201,
      `Expected 201 on POST /bundles, got ${createBundleRes.status}: ${JSON.stringify(bundlePayload)}`,
    );
    const createdBundle = (await createBundleRes.json()) as {
      data: { bundle: { id: string } };
    };

    const invertedPatch = await fetch(
      `${baseUrl}/bundles/${createdBundle.data.bundle.id}`,
      {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${admin.token}`,
        },
        body: JSON.stringify({
          endsAt: new Date(Date.now() + 1800_000).toISOString(),
        }),
      },
    );
    assert.equal(invertedPatch.status, 400);

    // Unused variable silence guard cleanup handled by cleanupTestData
    assert.ok(cat.id);
  });

  it("enforces coupon perUserLimit across guest email aliases sharing the same customer phone", async () => {
    const admin = await createAccountAndLogin(UserRole.ADMIN, "coupon-admin");
    const variant = await createTestVariant("CPNLIM", "2000.00", 20);
    const couponCode = `TEST_SHD_ONE_${Date.now()}`;

    await fetch(`${baseUrl}/settings`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${admin.token}`,
      },
      body: JSON.stringify({ checkoutOtpChannel: "EMAIL" }),
    });

    const createCouponRes = await fetch(`${baseUrl}/coupons`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${admin.token}`,
      },
      body: JSON.stringify({
        code: couponCode,
        discountType: "FIXED",
        discountValue: 200,
        perUserLimit: 1,
        isActive: true,
      }),
    });
    assert.equal(createCouponRes.status, 201);

    const sharedPhone = "01788881234";
    const guest1Email = makeEmail("cpn-g1");
    const init1 = await fetch(`${baseUrl}/checkout/initiate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        customer: { name: "Guest One", email: guest1Email, phone: sharedPhone },
        shippingAddress: {
          fullName: "Guest One",
          phone: sharedPhone,
          division: "Dhaka",
          district: "Dhaka",
          street: "Road 4, Banani",
        },
        deliveryZone: DeliveryZone.INSIDE_DHAKA,
        paymentMethod: PaymentMethod.COD,
        couponCode,
        items: [{ variantId: variant.id, quantity: 1 }],
      }),
    });
    assert.equal(init1.status, 201);
    const init1Json = (await init1.json()) as {
      data: { checkoutSessionId: string; verification: { challengeId: string } };
    };

    const confirm1 = await fetch(
      `${baseUrl}/checkout/${init1Json.data.checkoutSessionId}/confirm`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          challengeId: init1Json.data.verification.challengeId,
          otp: sentOtps[0].input.otp,
        }),
      },
    );
    assert.equal(confirm1.status, 201);

    // Different email alias + SAME phone must be blocked by perUserLimit: 1
    const guest2Email = makeEmail("cpn-g2");
    const init2 = await fetch(`${baseUrl}/checkout/initiate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        customer: { name: "Guest Two", email: guest2Email, phone: sharedPhone },
        shippingAddress: {
          fullName: "Guest Two",
          phone: sharedPhone,
          division: "Dhaka",
          district: "Dhaka",
          street: "Road 4, Banani",
        },
        deliveryZone: DeliveryZone.INSIDE_DHAKA,
        paymentMethod: PaymentMethod.COD,
        couponCode,
        items: [{ variantId: variant.id, quantity: 1 }],
      }),
    });
    assert.equal(init2.status, 409);
  });
});
