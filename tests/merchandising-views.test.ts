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
import { smsDeliveryService } from "../src/modules/notifications/sms.service.js";
import { otpDeliveryService } from "../src/modules/otp/otp-delivery.config.js";
import { OtpDeliveryInput } from "../src/modules/otp/providers/otp-delivery.provider.js";
import {
  completeLoginWithOtpViaHttp,
  isolateCheckoutBaseline,
} from "./test-isolation.helper.js";

const TEST_EMAIL_SUFFIX = "@merch-test.ozyin.local";
const TEST_SLUG_PREFIX = "test-merch-";
const TEST_SKU_PREFIX = "TEST-MRCH-";
const TEST_COUPON_PREFIX = "MRCHCPN";
const TEST_PASSWORD = "StrongPassword123!";

let server: http.Server;
let baseUrl: string;
let sentOtps: OtpDeliveryInput[] = [];
let sentSmsMessages: Array<{ to: string; message: string }> = [];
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
  await prisma.productView.deleteMany({
    where: { user: { email: { endsWith: TEST_EMAIL_SUFFIX } } },
  });
  await prisma.productBundle.deleteMany({
    where: { slug: { startsWith: TEST_SLUG_PREFIX } },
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
      phone: `017${Math.floor(10000000 + Math.random() * 89999999)}`,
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

const createTestVariant = async (
  tag: string,
  price: string,
  qty: number,
  categoryId?: string,
) => {
  const cat = categoryId
    ? { id: categoryId }
    : await prisma.category.create({
        data: {
          name: `Merch Cat ${tag}`,
          slug: `${TEST_SLUG_PREFIX}cat-${tag}-${Date.now()}`,
        },
      });

  const product = await prisma.product.create({
    data: {
      name: `Merch Gadget ${tag}`,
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

  return { variant: product.variants[0], product, categoryId: cat.id };
};

describe("Selling Algorithm, Recommendations, Product Views & Marketing Suite", () => {
  before(async () => {
    restoreBaseline = await isolateCheckoutBaseline();
    mock.method(
      otpDeliveryService,
      "sendOtp",
      async (_channel: OtpChannel, input: OtpDeliveryInput) => {
        sentOtps.push(input);
      },
    );
    restoreBaseline = await isolateCheckoutBaseline();
    mock.method(
      smsDeliveryService,
      "sendSms",
      async (input: { to: string; message: string }) => {
        sentSmsMessages.push({ to: input.to, message: input.message });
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
    sentSmsMessages = [];
    await cleanupTestData();
  });

  after(async () => {
    await cleanupTestData();
    if (restoreBaseline) {
      await restoreBaseline();
    }
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
    mock.restoreAll();
  });

  it("tracks authenticated product views, distinguishes purchased vs hot leads, and sends SMS/Email marketing", async () => {
    const admin = await createAccountAndLogin(UserRole.ADMIN, "pv-admin");
    const mod = await createAccountAndLogin(UserRole.MODERATOR, "pv-mod");
    const shopper = await createAccountAndLogin(UserRole.USER, "pv-buyer");
    const { product, variant } = await createTestVariant("EARBUD", "2450.00", 15);

    const couponCode = `${TEST_COUPON_PREFIX}${Date.now().toString().slice(-4)}`;
    await prisma.coupon.create({
      data: {
        code: couponCode,
        discountType: DiscountType.FIXED,
        discountValue: "150.00",
        isActive: true,
      },
    });

    // 1. Anonymous view increments global viewCount only
    const anonRes = await fetch(`${baseUrl}/products/${product.slug}/view`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ source: "catalog" }),
    });
    assert.equal(anonRes.status, 200);
    const anonJson = (await anonRes.json()) as {
      data: { tracked: boolean; authenticated: boolean; viewId: string | null };
    };
    assert.equal(anonJson.data.authenticated, false);
    assert.equal(anonJson.data.viewId, null);

    // 2. Authenticated shopper views product twice
    for (let i = 0; i < 2; i += 1) {
      const authViewRes = await fetch(`${baseUrl}/products/${product.id}/view`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${shopper.token}`,
        },
        body: JSON.stringify({ variantId: variant.id, source: "product_page" }),
      });
      assert.equal(authViewRes.status, 200);
    }

    const updatedProd = await prisma.product.findUnique({
      where: { id: product.id },
      select: { viewCount: true },
    });
    assert.equal(updatedProd?.viewCount, 3);

    // Shopper's recently viewed history includes the gadget with viewCount = 2
    const myViewsRes = await fetch(`${baseUrl}/products/views/me`, {
      headers: { Authorization: `Bearer ${shopper.token}` },
    });
    assert.equal(myViewsRes.status, 200);
    const myViewsJson = (await myViewsRes.json()) as {
      data: { views: Array<{ viewCount: number; product: { id: string } }> };
    };
    assert.equal(myViewsJson.data.views[0].product.id, product.id);
    assert.equal(myViewsJson.data.views[0].viewCount, 2);

    // 3. Admin queries unpurchased hot leads
    const adminListRes = await fetch(
      `${baseUrl}/product-views?purchaseStatus=NOT_PURCHASED&minViews=2&search=${encodeURIComponent(shopper.email)}`,
      { headers: { Authorization: `Bearer ${admin.token}` } },
    );
    assert.equal(adminListRes.status, 200);
    const adminListJson = (await adminListRes.json()) as {
      data: {
        views: Array<{
          id: string;
          viewCount: number;
          hasPurchasedProduct: boolean;
          user: { email: string };
          product: { id: string };
        }>;
      };
    };
    assert.equal(adminListJson.data.views.length, 1);
    const viewLeadId = adminListJson.data.views[0].id;
    assert.equal(adminListJson.data.views[0].hasPurchasedProduct, false);
    assert.equal(adminListJson.data.views[0].viewCount, 2);

    // Moderator blocked from sending marketing (Admin only)
    const modForbiddenRes = await fetch(
      `${baseUrl}/product-views/${viewLeadId}/marketing`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${mod.token}`,
        },
        body: JSON.stringify({ channel: "SMS", couponCode }),
      },
    );
    assert.equal(modForbiddenRes.status, 403);

    // Admin dispatches BOTH (SMS + Email) marketing outreach with coupon code
    const sendRes = await fetch(
      `${baseUrl}/product-views/${viewLeadId}/marketing`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${admin.token}`,
        },
        body: JSON.stringify({
          channel: "BOTH",
          couponCode,
          customMessage: "Special offer on your viewed earbuds!",
        }),
      },
    );
    assert.equal(sendRes.status, 200);
    assert.equal(sentSmsMessages.length, 1);
    assert.match(sentSmsMessages[0].message, new RegExp(couponCode));

    // 4. Shopper buys the product -> NOT_PURCHASED excludes, PURCHASED includes
    const initRes = await fetch(`${baseUrl}/checkout/initiate`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${shopper.token}`,
      },
      body: JSON.stringify({
        deliveryZone: DeliveryZone.INSIDE_DHAKA,
        paymentMethod: PaymentMethod.COD,
        items: [{ variantId: variant.id, quantity: 1 }],
        shippingAddress: {
          fullName: "Shopper Buyer",
          phone: "01755667788",
          division: "Dhaka",
          district: "Dhaka",
          street: "Road 3, Gulshan",
        },
      }),
    });
    assert.equal(initRes.status, 201);
    const initJson = (await initRes.json()) as {
      data: { checkoutSessionId: string; verification: { challengeId: string } };
    };
    const confirmRes = await fetch(
      `${baseUrl}/checkout/${initJson.data.checkoutSessionId}/confirm`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${shopper.token}`,
        },
        body: JSON.stringify({
          challengeId: initJson.data.verification.challengeId,
          otp: sentOtps[0].otp,
        }),
      },
    );
    assert.equal(confirmRes.status, 201);

    const afterPurchaseHot = await fetch(
      `${baseUrl}/product-views?purchaseStatus=NOT_PURCHASED&search=${encodeURIComponent(shopper.email)}`,
      { headers: { Authorization: `Bearer ${admin.token}` } },
    );
    const afterHotJson = (await afterPurchaseHot.json()) as {
      data: { views: Array<unknown> };
    };
    assert.equal(afterHotJson.data.views.length, 0);

    const afterPurchaseBought = await fetch(
      `${baseUrl}/product-views?purchaseStatus=PURCHASED&search=${encodeURIComponent(shopper.email)}`,
      { headers: { Authorization: `Bearer ${admin.token}` } },
    );
    const afterBoughtJson = (await afterPurchaseBought.json()) as {
      data: { views: Array<{ hasPurchasedProduct: boolean }> };
    };
    assert.equal(afterBoughtJson.data.views.length, 1);
    assert.equal(afterBoughtJson.data.views[0].hasPurchasedProduct, true);
  });

  it("ranks trending products by selling algorithm, mines co-purchase recommendations & exposes Admin insights", async () => {
    const admin = await createAccountAndLogin(UserRole.ADMIN, "alg-admin");
    const buyer = await createAccountAndLogin(UserRole.USER, "alg-buyer");

    const itemA = await createTestVariant("ALG-A", "1500.00", 20);
    const itemB = await createTestVariant("ALG-B", "900.00", 20);
    const itemC = await createTestVariant(
      "ALG-C",
      "1600.00",
      15,
      itemA.categoryId,
    );
    const outOfStock = await createTestVariant("ALG-OOS", "1100.00", 0);

    // Record co-purchase order containing A + B
    const initRes = await fetch(`${baseUrl}/checkout/initiate`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${buyer.token}`,
      },
      body: JSON.stringify({
        deliveryZone: DeliveryZone.INSIDE_DHAKA,
        paymentMethod: PaymentMethod.COD,
        items: [
          { variantId: itemA.variant.id, quantity: 2 },
          { variantId: itemB.variant.id, quantity: 1 },
        ],
        shippingAddress: {
          fullName: "Alg Buyer",
          phone: "01712223334",
          division: "Dhaka",
          district: "Dhaka",
          street: "Road 12, Uttara",
        },
      }),
    });
    assert.equal(initRes.status, 201);
    const initJson = (await initRes.json()) as {
      data: { checkoutSessionId: string; verification: { challengeId: string } };
    };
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

    // 1. Trending sort places active ordered itemA above outOfStock
    const trendingRes = await fetch(`${baseUrl}/products/trending?limit=10`);
    assert.equal(trendingRes.status, 200);
    const trendingJson = (await trendingRes.json()) as {
      data: { products: Array<{ id: string; sellingScore: number }> };
    };
    const idxA = trendingJson.data.products.findIndex(
      (p) => p.id === itemA.product.id,
    );
    const idxOos = trendingJson.data.products.findIndex(
      (p) => p.id === outOfStock.product.id,
    );
    assert.ok(idxA >= 0);
    if (idxOos >= 0) {
      assert.ok(idxA < idxOos);
    }

    // 2. Recommendations for itemA returns co-purchased itemB and same-category itemC
    const recRes = await fetch(
      `${baseUrl}/products/${itemA.product.id}/recommendations`,
    );
    assert.equal(recRes.status, 200);
    const recJson = (await recRes.json()) as {
      data: {
        recommendations: {
          frequentlyBoughtTogether: Array<{ id: string }>;
          similarProducts: Array<{ id: string }>;
        };
      };
    };
    assert.ok(
      recJson.data.recommendations.frequentlyBoughtTogether.some(
        (p) => p.id === itemB.product.id,
      ),
    );
    assert.ok(
      recJson.data.recommendations.similarProducts.some(
        (p) => p.id === itemC.product.id,
      ),
    );

    // 3. Admin merchandising insights returns velocity & score breakdown (USER forbidden)
    const userInsightsRes = await fetch(
      `${baseUrl}/products/admin/merchandising-insights`,
      { headers: { Authorization: `Bearer ${buyer.token}` } },
    );
    assert.equal(userInsightsRes.status, 403);

    const adminInsightsRes = await fetch(
      `${baseUrl}/products/admin/merchandising-insights`,
      { headers: { Authorization: `Bearer ${admin.token}` } },
    );
    assert.equal(adminInsightsRes.status, 200);
    const insightsJson = (await adminInsightsRes.json()) as {
      data: {
        insights: Array<{
          id: string;
          sellingScore: number;
          recentUnits14d: number;
        }>;
      };
    };
    const rowA = insightsJson.data.insights.find(
      (r) => r.id === itemA.product.id,
    );
    assert.ok(rowA);
    assert.ok(rowA.recentUnits14d >= 2);
    assert.ok(rowA.sellingScore > 0);
  });
});
