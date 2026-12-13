import { after, before, beforeEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { AddressInfo } from "node:net";
import bcrypt from "bcryptjs";

import app from "../src/app/app.js";
import {
  DeliveryZone,
  DiscountType,
  OtpChannel,
  PaymentMethod,
  ProductStatus,
  UserRole,
  UserStatus,
} from "../src/generated/prisma/client.js";
import { prisma } from "../src/lib/prisma.js";
import { otpDeliveryService } from "../src/modules/otp/otp-delivery.config.js";
import { OtpDeliveryInput } from "../src/modules/otp/providers/otp-delivery.provider.js";
import {
  completeLoginWithOtpViaHttp,
  isolateCheckoutBaseline,
} from "./test-isolation.helper.js";

const TEST_EMAIL_SUFFIX = "@cpn-test.ozyin.local";
const TEST_SLUG_PREFIX = "test-cpn-";
const TEST_SKU_PREFIX = "TEST-CPN-";
const TEST_COUPON_PREFIX = "CPNTST";
const TEST_PASSWORD = "StrongPassword123!";

let server: http.Server;
let baseUrl: string;
let sentOtps: OtpDeliveryInput[] = [];
let restoreBaseline: (() => Promise<void>) | undefined;

const makeEmail = (tag: string): string =>
  `${tag.toLowerCase()}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}${TEST_EMAIL_SUFFIX}`;

const cleanupTestData = async (): Promise<void> => {
  await prisma.order.deleteMany({
    where: { customerEmail: { endsWith: TEST_EMAIL_SUFFIX } },
  });
  await prisma.checkoutSession.deleteMany({
    where: { customerEmail: { endsWith: TEST_EMAIL_SUFFIX } },
  });
  await prisma.coupon.deleteMany({
    where: { code: { startsWith: TEST_COUPON_PREFIX } },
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

  const { body: loginJson } = await completeLoginWithOtpViaHttp(baseUrl, {
    email,
    password: TEST_PASSWORD,
  });

  return { user, token: loginJson.data!.accessToken! };
};

const createTestVariant = async (
  tag: string,
  price: string,
  costPrice: string,
  qty: number,
) => {
  const cat = await prisma.category.create({
    data: {
      name: `Coupon Cat ${tag}`,
      slug: `${TEST_SLUG_PREFIX}cat-${tag}-${Date.now()}`,
    },
  });

  const product = await prisma.product.create({
    data: {
      name: `Coupon Product ${tag}`,
      slug: `${TEST_SLUG_PREFIX}prod-${tag}-${Date.now()}`,
      status: ProductStatus.ACTIVE,
      categoryId: cat.id,
      variants: {
        create: {
          name: "Edition",
          sku: `${TEST_SKU_PREFIX}${tag}-${Date.now()}`,
          price,
          costPrice,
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

  return product.variants[0];
};

describe("Coupons, Financial Profit Analytics & CSV Export Suite", () => {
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
    if (restoreBaseline) await restoreBaseline();
    mock.restoreAll();
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  });

  it("manages coupon CRUD RBAC, validates caps, consumes atomically on checkout, and enforces usage limits", async () => {
    const admin = await createAccountAndLogin(UserRole.ADMIN, "cpn");
    const mod = await createAccountAndLogin(UserRole.MODERATOR, "cpn");
    const buyer = await createAccountAndLogin(UserRole.USER, "cpn");
    const variant = await createTestVariant("cpn", "2000.00", "1200.00", 10);

    const code = `${TEST_COUPON_PREFIX}${Date.now().toString().slice(-6)}`;

    // Moderator cannot create coupon
    const modCreate = await fetch(`${baseUrl}/coupons`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${mod.token}`,
      },
      body: JSON.stringify({
        code,
        discountType: DiscountType.PERCENTAGE,
        discountValue: 20,
      }),
    });
    assert.equal(modCreate.status, 403);

    // Admin creates 20% off capped at BDT 300, min order 1000, usageLimit 1
    const adminCreate = await fetch(`${baseUrl}/coupons`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${admin.token}`,
      },
      body: JSON.stringify({
        code: code.toLowerCase(),
        description: "Test capped promo",
        discountType: DiscountType.PERCENTAGE,
        discountValue: 20,
        maxDiscountAmount: 300,
        minOrderAmount: 1000,
        usageLimit: 1,
        perUserLimit: 1,
      }),
    });
    assert.equal(adminCreate.status, 201);
    const createdJson = (await adminCreate.json()) as {
      data: { coupon: { id: string; code: string } };
    };
    assert.equal(createdJson.data.coupon.code, code);
    const couponId = createdJson.data.coupon.id;

    // Preview validation on 2000 -> 20% = 400 capped to 300.00
    const previewRes = await fetch(`${baseUrl}/coupons/validate`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${buyer.token}`,
      },
      body: JSON.stringify({ code, subtotal: 2000 }),
    });
    assert.equal(previewRes.status, 200);
    const previewJson = (await previewRes.json()) as {
      data: { discountAmount: string };
    };
    assert.equal(previewJson.data.discountAmount, "300.00");

    const beforeFinRes = await fetch(`${baseUrl}/analytics/financial?range=30d`, {
      headers: { Authorization: `Bearer ${admin.token}` },
    });
    assert.equal(beforeFinRes.status, 200);
    const beforeFinJson = (await beforeFinRes.json()) as {
      data: { financial: { summary: { cogs: string } } };
    };

    // Checkout with coupon
    sentOtps = [];
    const initRes = await fetch(`${baseUrl}/checkout/initiate`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${buyer.token}`,
      },
      body: JSON.stringify({
        deliveryZone: DeliveryZone.INSIDE_DHAKA,
        paymentMethod: PaymentMethod.BKASH,
        customerTransactionRef: "CPN-TRX-1234",
        couponCode: code,
        items: [{ variantId: variant.id, quantity: 1 }],
        shippingAddress: {
          fullName: "=CMD('calc')",
          phone: "01711223344",
          division: "Dhaka",
          district: "Dhaka",
          street: "House 10, Dhanmondi",
        },
      }),
    });
    assert.equal(initRes.status, 201);
    const initJson = (await initRes.json()) as {
      data: {
        checkoutSessionId: string;
        summary: { discountAmount: string; couponCode: string };
        verification: { challengeId: string };
      };
    };
    assert.equal(initJson.data.summary.discountAmount, "300.00");
    assert.equal(initJson.data.summary.couponCode, code);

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
          otp: sentOtps[0].otp,
        }),
      },
    );
    assert.equal(confirmRes.status, 201);
    const confirmJson = (await confirmRes.json()) as {
      data: {
        order: { id: string; orderNumber: string; discountAmount: string };
      };
    };
    assert.equal(confirmJson.data.order.discountAmount, "300.00");

    // Usage limit exhausted -> second validation rejected with 409
    const secondPreview = await fetch(`${baseUrl}/coupons/validate`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${buyer.token}`,
      },
      body: JSON.stringify({ code, subtotal: 2000 }),
    });
    assert.equal(secondPreview.status, 409);

    // Used coupon cannot be hard-deleted
    const deleteUsedRes = await fetch(`${baseUrl}/coupons/${couponId}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${admin.token}` },
    });
    assert.equal(deleteUsedRes.status, 409);

    // Unused coupon CAN be deleted
    const unusedCreate = await fetch(`${baseUrl}/coupons`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${admin.token}`,
      },
      body: JSON.stringify({
        code: `${TEST_COUPON_PREFIX}DEL1`,
        discountType: DiscountType.FIXED,
        discountValue: 100,
      }),
    });
    const unusedJson = (await unusedCreate.json()) as {
      data: { coupon: { id: string } };
    };
    const deleteUnused = await fetch(
      `${baseUrl}/coupons/${unusedJson.data.coupon.id}`,
      {
        method: "DELETE",
        headers: { Authorization: `Bearer ${admin.token}` },
      },
    );
    assert.equal(deleteUnused.status, 200);

    // Verify ADMIN-only financial analytics & CSV export formula injection protection
    const modFinancial = await fetch(`${baseUrl}/analytics/financial`, {
      headers: { Authorization: `Bearer ${mod.token}` },
    });
    assert.equal(modFinancial.status, 403);

    const adminFinancial = await fetch(
      `${baseUrl}/analytics/financial?range=30d`,
      {
        headers: { Authorization: `Bearer ${admin.token}` },
      },
    );
    assert.equal(adminFinancial.status, 200);
    const finJson = (await adminFinancial.json()) as {
      data: {
        financial: {
          summary: { cogs: string; estimatedGrossProfit: string };
          topVariants: Array<{ sku: string }>;
        };
      };
    };
    assert.ok(Number(finJson.data.financial.summary.cogs) >= 1200);
    assert.equal(
      Number(finJson.data.financial.summary.cogs) -
        Number(beforeFinJson.data.financial.summary.cogs),
      1200,
    );
    assert.ok(
      finJson.data.financial.topVariants.some((v) => v.sku === variant.sku) ||
        finJson.data.financial.topVariants.length === 10,
    );

    const csvRes = await fetch(
      `${baseUrl}/orders/admin/export?search=${encodeURIComponent(confirmJson.data.order.orderNumber)}`,
      {
        headers: { Authorization: `Bearer ${mod.token}` },
      },
    );
    assert.equal(csvRes.status, 200);
    assert.match(csvRes.headers.get("content-type") ?? "", /text\/csv/);
    const csvText = await csvRes.text();
    assert.ok(csvText.includes(confirmJson.data.order.orderNumber));
    // Verify leading '=' was neutralized to `'=`
    assert.ok(csvText.includes("'=CMD('calc')"));
  });
});
