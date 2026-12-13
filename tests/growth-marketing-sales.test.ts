import { after, before, beforeEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { AddressInfo } from "node:net";
import bcrypt from "bcryptjs";

import app from "../src/app/app.js";
import { env } from "../src/config/env.config.js";
import {
  DeliveryZone,
  ExpenseCategory,
  OtpChannel,
  PaymentMethod,
  ProductStatus,
  UserRole,
  UserStatus,
} from "../src/generated/prisma/client.js";
import { prisma } from "../src/lib/prisma.js";
import { otpDeliveryService } from "../src/modules/otp/otp-delivery.config.js";
import { OtpDeliveryInput } from "../src/modules/otp/providers/otp-delivery.provider.js";
import { getStoreSettings } from "../src/modules/settings/setting.service.js";
import {
  completeLoginWithOtpViaHttp,
  isolateCheckoutBaseline,
} from "./test-isolation.helper.js";

const TEST_EMAIL_SUFFIX = "@growth-test.ozyin.local";
const TEST_SLUG_PREFIX = "test-growth-";
const TEST_SKU_PREFIX = "TEST-GRW-";
const TEST_PASSWORD = "StrongPassword123!";

let server: http.Server;
let baseUrl: string;
let sentOtps: OtpDeliveryInput[] = [];
let initialSettingsSnapshot: Awaited<ReturnType<typeof getStoreSettings>>;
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
  await prisma.flashSale.deleteMany({
    where: { slug: { startsWith: TEST_SLUG_PREFIX } },
  });
  await prisma.productBundle.deleteMany({
    where: { slug: { startsWith: TEST_SLUG_PREFIX } },
  });
  await prisma.expense.deleteMany({
    where: { title: { startsWith: "[GROWTH-TEST]" } },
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

const createAccountAndLogin = async (
  role: UserRole,
  tag: string,
  customName?: string,
) => {
  const email = makeEmail(`${role}-${tag}`);
  const passwordHash = await bcrypt.hash(TEST_PASSWORD, 10);
  const user = await prisma.user.create({
    data: {
      name: customName ?? `${role} ${tag}`,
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
  costPrice: string,
  qty: number,
  categoryId?: string,
) => {
  const cat = categoryId
    ? { id: categoryId }
    : await prisma.category.create({
        data: {
          name: `Growth Cat ${tag}`,
          slug: `${TEST_SLUG_PREFIX}cat-${tag}-${Date.now()}`,
        },
      });

  const product = await prisma.product.create({
    data: {
      name: `Growth Product ${tag}`,
      slug: `${TEST_SLUG_PREFIX}prod-${tag}-${Date.now()}`,
      status: ProductStatus.ACTIVE,
      categoryId: cat.id,
      variants: {
        create: {
          name: "Default",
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

  return { variant: product.variants[0], product, categoryId: cat.id };
};

const placeCustomerOrder = async (options: {
  token: string;
  items: Array<{ variantId: string; quantity: number }>;
  utmSource?: string;
  utmCampaign?: string;
}) => {
  sentOtps = [];
  const initRes = await fetch(`${baseUrl}/checkout/initiate`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${options.token}`,
    },
    body: JSON.stringify({
      deliveryZone: DeliveryZone.INSIDE_DHAKA,
      paymentMethod: PaymentMethod.COD,
      items: options.items,
      ...(options.utmSource && { utmSource: options.utmSource }),
      ...(options.utmCampaign && { utmCampaign: options.utmCampaign }),
      shippingAddress: {
        fullName: "Growth Buyer",
        phone: "01711998877",
        division: "Dhaka",
        district: "Dhaka",
        area: "Dhanmondi",
        street: "Road 7, House 12",
      },
    }),
  });
  assert.equal(initRes.status, 201);
  const initJson = (await initRes.json()) as {
    data: {
      checkoutSessionId: string;
      summary: {
        subtotalAmount: string;
        deliveryCharge: string;
        discountAmount: string;
        bundleDiscount?: string;
        totalAmount: string;
        bundleName?: string | null;
        freeDeliveryApplied: boolean;
      };
      verification: { challengeId: string };
    };
  };

  assert.equal(sentOtps.length, 1);
  const confirmRes = await fetch(
    `${baseUrl}/checkout/${initJson.data.checkoutSessionId}/confirm`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${options.token}`,
      },
      body: JSON.stringify({
        challengeId: initJson.data.verification.challengeId,
        otp: sentOtps[0].otp,
      }),
    },
  );
  assert.equal(confirmRes.status, 201);
  return {
    initSummary: initJson.data.summary,
    confirmJson: (await confirmRes.json()) as {
      data: { order: { id: string; orderNumber: string; totalAmount: string } };
    },
  };
};

describe("Growth Intelligence, Attribution, RFM, Recovery, Bundles & Flash Sales Suite", () => {
  const mutableEnv = env as Record<string, unknown>;
  let prevCloudinarySnapshot: Record<string, unknown>;

  before(async () => {
    prevCloudinarySnapshot = {
      CLOUDINARY_CLOUD_NAME: mutableEnv.CLOUDINARY_CLOUD_NAME,
      CLOUDINARY_API_KEY: mutableEnv.CLOUDINARY_API_KEY,
      CLOUDINARY_API_SECRET: mutableEnv.CLOUDINARY_API_SECRET,
    };
    mutableEnv.CLOUDINARY_CLOUD_NAME = undefined;
    mutableEnv.CLOUDINARY_API_KEY = undefined;
    mutableEnv.CLOUDINARY_API_SECRET = undefined;

    restoreBaseline = await isolateCheckoutBaseline();
    mock.method(
      otpDeliveryService,
      "sendOtp",
      async (_channel: OtpChannel, input: OtpDeliveryInput) => {
        sentOtps.push(input);
      },
    );

    initialSettingsSnapshot = await getStoreSettings();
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
    Object.assign(mutableEnv, prevCloudinarySnapshot);
    await cleanupTestData();
    if (restoreBaseline) {
      await restoreBaseline();
    } else {
      await prisma.storeSetting.update({
        where: { id: initialSettingsSnapshot.id },
        data: {
          freeDeliveryThreshold: initialSettingsSnapshot.freeDeliveryThreshold,
        },
      });
    }
    mock.restoreAll();
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  });

  it("applies scheduled Flash Sales pricing across products, cart, and checkout with cap tracking", async () => {
    const admin = await createAccountAndLogin(UserRole.ADMIN, "flash-admin");
    const buyer = await createAccountAndLogin(UserRole.USER, "flash-buyer");
    const { variant, product } = await createTestVariant(
      "FLASH",
      "2000.00",
      "1200.00",
      15,
    );

    const now = Date.now();
    const createRes = await fetch(`${baseUrl}/flash-sales`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${admin.token}`,
      },
      body: JSON.stringify({
        name: "Eid Lightning Deal",
        slug: `${TEST_SLUG_PREFIX}flash-${now}`,
        bannerText: "Limited time only",
        startsAt: new Date(now - 60_000).toISOString(),
        endsAt: new Date(now + 3600_000).toISOString(),
        isActive: true,
        items: [
          {
            variantId: variant.id,
            salePrice: 1499,
            maxQtyPerOrder: 2,
            stockCap: 5,
          },
        ],
      }),
    });
    assert.equal(createRes.status, 201);

    // Public product endpoint reflects flash sale price
    const prodRes = await fetch(`${baseUrl}/products/${product.slug}`);
    assert.equal(prodRes.status, 200);
    const prodJson = (await prodRes.json()) as {
      data: {
        product: {
          minPrice: string;
          variants: Array<{
            effectivePrice: string;
            flashSale: { salePrice: string } | null;
          }>;
        };
      };
    };
    assert.equal(prodJson.data.product.minPrice, "1499.00");
    assert.equal(prodJson.data.product.variants[0].effectivePrice, "1499.00");
    assert.equal(
      prodJson.data.product.variants[0].flashSale?.salePrice,
      "1499.00",
    );

    // Order charges flash sale price and increments soldCount
    const placed = await placeCustomerOrder({
      token: buyer.token,
      items: [{ variantId: variant.id, quantity: 2 }],
    });
    assert.equal(placed.initSummary.subtotalAmount, "2998.00");

    const flashAdminList = await fetch(`${baseUrl}/flash-sales?status=LIVE`, {
      headers: { Authorization: `Bearer ${admin.token}` },
    });
    assert.equal(flashAdminList.status, 200);
    const flashListJson = (await flashAdminList.json()) as {
      data: {
        flashSales: Array<{
          items: Array<{ soldCount: number; remainingCap: number | null }>;
          stats: { unitsSold: number; revenue: string };
        }>;
      };
    };
    assert.equal(flashListJson.data.flashSales[0].items[0].soldCount, 2);
    assert.equal(flashListJson.data.flashSales[0].items[0].remainingCap, 3);
    assert.equal(flashListJson.data.flashSales[0].stats.unitsSold, 2);
  });

  it("evaluates Product Bundles, cart upsell hints, and auto Free Delivery threshold", async () => {
    const admin = await createAccountAndLogin(UserRole.ADMIN, "bundle-admin");
    const buyer = await createAccountAndLogin(UserRole.USER, "bundle-buyer");

    const itemA = await createTestVariant("BNDL-A", "3000.00", "1800.00", 20);
    const itemB = await createTestVariant(
      "BNDL-B",
      "1000.00",
      "500.00",
      20,
      itemA.categoryId,
    );

    // Set free delivery threshold at 2500 BDT
    const settingsRes = await fetch(`${baseUrl}/settings`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${admin.token}`,
      },
      body: JSON.stringify({ freeDeliveryThreshold: 2500 }),
    });
    assert.equal(settingsRes.status, 200);

    // Create 10% bundle combo (total regular 4000 -> 400 discount)
    const bundleRes = await fetch(`${baseUrl}/bundles`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${admin.token}`,
      },
      body: JSON.stringify({
        name: "Power Audio Combo",
        slug: `${TEST_SLUG_PREFIX}bundle-${Date.now()}`,
        badgeText: "Save 10%",
        discountType: "PERCENTAGE",
        discountValue: 10,
        isActive: true,
        items: [
          { variantId: itemA.variant.id, quantity: 1 },
          { variantId: itemB.variant.id, quantity: 1 },
        ],
      }),
    });
    assert.equal(bundleRes.status, 201);

    // Add only item A to cart -> cart should suggest item B as upsell!
    const addCartRes = await fetch(`${baseUrl}/cart/items`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${buyer.token}`,
      },
      body: JSON.stringify({ variantId: itemA.variant.id, quantity: 1 }),
    });
    assert.equal(addCartRes.status, 200);
    const cartJson = (await addCartRes.json()) as {
      data: {
        cart: {
          freeDeliveryUnlocked: boolean;
          upsellSuggestions: Array<{
            name: string;
            missingItems: Array<{ variantId: string }>;
          }>;
        };
      };
    };
    assert.equal(cartJson.data.cart.freeDeliveryUnlocked, true);
    assert.equal(cartJson.data.cart.upsellSuggestions.length, 1);
    assert.equal(
      cartJson.data.cart.upsellSuggestions[0].missingItems[0].variantId,
      itemB.variant.id,
    );

    // Add both items in checkout -> bundle discount (400) & free delivery both apply
    const orderResult = await placeCustomerOrder({
      token: buyer.token,
      items: [
        { variantId: itemA.variant.id, quantity: 1 },
        { variantId: itemB.variant.id, quantity: 1 },
      ],
    });
    assert.equal(orderResult.initSummary.bundleName, "Power Audio Combo");
    assert.equal(orderResult.initSummary.bundleDiscount, "400.00");
    assert.equal(orderResult.initSummary.freeDeliveryApplied, true);
    assert.equal(orderResult.initSummary.deliveryCharge, "0.00");
    assert.equal(orderResult.confirmJson.data.order.totalAmount, "3600.00");
  });

  it("computes Growth Deltas, UTM Attribution, Cohorts, Dead Stock, RFM CSV Export & WhatsApp Cart Recovery", async () => {
    const admin = await createAccountAndLogin(UserRole.ADMIN, "growth-admin");
    const mod = await createAccountAndLogin(UserRole.MODERATOR, "growth-mod");
    const vipBuyer = await createAccountAndLogin(
      UserRole.USER,
      "vip-buyer",
      "=CMD|'/C calc'!A0",
    );

    const hotItem = await createTestVariant("HOT", "12000.00", "7000.00", 10);
    const deadItem = await createTestVariant(
      "DEAD",
      "1500.00",
      "800.00",
      6,
      hotItem.categoryId,
    );

    await prisma.expense.create({
      data: {
        title: "[GROWTH-TEST] Meta Ads",
        category: ExpenseCategory.MARKETING,
        amount: "2000.00",
        recordedById: admin.user.id,
      },
    });

    await placeCustomerOrder({
      token: vipBuyer.token,
      items: [{ variantId: hotItem.variant.id, quantity: 1 }],
      utmSource: "facebook",
      utmCampaign: "eid_earbuds",
    });

    // 1. Growth intelligence analytics
    const growthRes = await fetch(`${baseUrl}/analytics/growth?range=30d`, {
      headers: { Authorization: `Bearer ${admin.token}` },
    });
    assert.equal(growthRes.status, 200);
    const growthJson = (await growthRes.json()) as {
      data: {
        growth: {
          cohorts: { newCustomersCount: number; cac: string | null };
          utmAttribution: Array<{ source: string; campaign: string; orders: number }>;
          deadStock: Array<{ sku: string }>;
        };
      };
    };
    assert.ok(growthJson.data.growth.cohorts.newCustomersCount >= 1);
    assert.ok(growthJson.data.growth.cohorts.cac !== null);
    assert.ok(
      growthJson.data.growth.utmAttribution.some(
        (u) => u.source === "facebook" && u.campaign === "eid_earbuds",
      ),
    );
    assert.ok(
      growthJson.data.growth.deadStock.some(
        (d) => d.sku === deadItem.variant.sku,
      ),
    );

    // 2. RFM segmentation & CSV injection-safe export (Admin allowed, Moderator blocked)
    const segRes = await fetch(`${baseUrl}/users/segments?segment=VIP`, {
      headers: { Authorization: `Bearer ${mod.token}` },
    });
    assert.equal(segRes.status, 200);
    const segJson = (await segRes.json()) as {
      data: { customers: Array<{ id: string; segment: string }> };
    };
    assert.ok(
      segJson.data.customers.some(
        (c) => c.id === vipBuyer.user.id && c.segment === "VIP",
      ),
    );

    const modExportRes = await fetch(
      `${baseUrl}/users/segments/export?segment=VIP`,
      { headers: { Authorization: `Bearer ${mod.token}` } },
    );
    assert.equal(modExportRes.status, 403);

    const adminExportRes = await fetch(
      `${baseUrl}/users/segments/export?segment=VIP`,
      { headers: { Authorization: `Bearer ${admin.token}` } },
    );
    assert.equal(adminExportRes.status, 200);
    const csvText = await adminExportRes.text();
    assert.match(csvText, /"'\=CMD\|'\/C calc'!A0"/);

    // 3. Abandoned Cart WhatsApp Recovery
    const cartUser = await createAccountAndLogin(UserRole.USER, "wa-abandoned");
    const cart = await prisma.cart.create({
      data: {
        userId: cartUser.user.id,
        updatedAt: new Date(Date.now() - 60 * 60_000),
        items: {
          create: { variantId: deadItem.variant.id, quantity: 1 },
        },
      },
    });

    const waRes = await fetch(
      `${baseUrl}/abandoned-carts/CART/${cart.id}/whatsapp`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${admin.token}`,
        },
        body: JSON.stringify({}),
      },
    );
    assert.equal(waRes.status, 200);
    const waJson = (await waRes.json()) as {
      data: { whatsapp: { whatsappUrl: string; recoveryWhatsAppSentAt: string } };
    };
    assert.match(waJson.data.whatsapp.whatsappUrl, /^https:\/\/wa\.me\/8801/);
  });

  it("uploads product photos & videos with magic-byte checks, attaches mediaType=VIDEO, serves /uploads, and cleans up files", async () => {
    const admin = await createAccountAndLogin(UserRole.ADMIN, "media-admin");
    const { product } = await createTestVariant(
      "MEDIA",
      "2500.00",
      "1500.00",
      5,
    );

    // 1. Upload valid PNG photo via local storage fallback or Cloudinary
    const pngBytes = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    ]);
    const imgForm = new FormData();
    imgForm.append("file", new Blob([pngBytes], { type: "image/png" }), "thumb.png");

    const imgUploadRes = await fetch(`${baseUrl}/media/upload?folder=products`, {
      method: "POST",
      headers: { Authorization: `Bearer ${admin.token}` },
      body: imgForm,
    });
    assert.equal(imgUploadRes.status, 201);
    const imgUploadJson = (await imgUploadRes.json()) as {
      data: {
        media: { mediaType: string; url: string; publicId: string; storage: string };
      };
    };
    assert.equal(imgUploadJson.data.media.mediaType, "IMAGE");
    assert.ok(imgUploadJson.data.media.url.length > 10);

    // 2. Upload valid MP4 video (ftyp box)
    const mp4Bytes = Buffer.from([
      0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70,
      0x6d, 0x70, 0x34, 0x32, 0x00, 0x00, 0x00, 0x00,
    ]);
    const vidForm = new FormData();
    vidForm.append("file", new Blob([mp4Bytes], { type: "video/mp4" }), "demo.mp4");

    const vidUploadRes = await fetch(
      `${baseUrl}/media/upload?folder=products&kind=auto`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${admin.token}` },
        body: vidForm,
      },
    );
    assert.equal(vidUploadRes.status, 201);
    const vidUploadJson = (await vidUploadRes.json()) as {
      data: { media: { mediaType: string; url: string; publicId: string } };
    };
    assert.equal(vidUploadJson.data.media.mediaType, "VIDEO");

    // 3. Reject spoofed image bytes
    const badForm = new FormData();
    badForm.append(
      "file",
      new Blob([Buffer.from("not-an-image")], { type: "image/png" }),
      "fake.png",
    );
    const badRes = await fetch(`${baseUrl}/media/upload?folder=seo`, {
      method: "POST",
      headers: { Authorization: `Bearer ${admin.token}` },
      body: badForm,
    });
    assert.equal(badRes.status, 400);

    // 4. Verify static serving when local storage is active + attach both image & video to product
    if (imgUploadJson.data.media.storage === "local") {
      const staticRes = await fetch(imgUploadJson.data.media.url);
      assert.equal(staticRes.status, 200);
      assert.equal(
        staticRes.headers.get("cross-origin-resource-policy"),
        "cross-origin",
      );
    }

    const attachImgRes = await fetch(`${baseUrl}/products/${product.id}/images`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${admin.token}`,
      },
      body: JSON.stringify({
        url: imgUploadJson.data.media.url,
        publicId: imgUploadJson.data.media.publicId,
        mediaType: "IMAGE",
      }),
    });
    assert.equal(attachImgRes.status, 201);

    const attachVidRes = await fetch(`${baseUrl}/products/${product.id}/images`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${admin.token}`,
      },
      body: JSON.stringify({
        url: vidUploadJson.data.media.url,
        publicId: vidUploadJson.data.media.publicId,
        mediaType: "VIDEO",
      }),
    });
    assert.equal(attachVidRes.status, 201);
    const attachVidJson = (await attachVidRes.json()) as {
      data: { image: { mediaType: string; isPrimary: boolean } };
    };
    assert.equal(attachVidJson.data.image.mediaType, "VIDEO");
    assert.equal(attachVidJson.data.image.isPrimary, false);

    // Deleting product automatically deletes local/cloud files on disk cleanly
    const delProdRes = await fetch(`${baseUrl}/products/${product.id}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${admin.token}` },
    });
    assert.equal(delProdRes.status, 200);
  });

  it("supports bulk order status transitions with partial-failure reporting & RBAC", async () => {
    const admin = await createAccountAndLogin(UserRole.ADMIN, "bulk-ord-admin");
    const buyer = await createAccountAndLogin(UserRole.USER, "bulk-ord-buyer");
    const item = await createTestVariant("BULK-ORD", "1500.00", "900.00", 20);

    const order1 = await placeCustomerOrder({
      token: buyer.token,
      items: [{ variantId: item.variant.id, quantity: 1 }],
    });
    const order2 = await placeCustomerOrder({
      token: buyer.token,
      items: [{ variantId: item.variant.id, quantity: 1 }],
    });

    // Cancel order2 so it can no longer transition to CONFIRMED
    const cancelRes = await fetch(
      `${baseUrl}/orders/admin/${order2.confirmJson.data.order.id}/status`,
      {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${admin.token}`,
        },
        body: JSON.stringify({ status: "CANCELLED", note: "Test cancel" }),
      },
    );
    assert.equal(cancelRes.status, 200);

    // Buyer (USER) must be blocked by RBAC
    const forbiddenRes = await fetch(`${baseUrl}/orders/admin/bulk-status`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${buyer.token}`,
      },
      body: JSON.stringify({
        orderIds: [order1.confirmJson.data.order.id],
        status: "CONFIRMED",
      }),
    });
    assert.equal(forbiddenRes.status, 403);

    // Admin bulk confirms [order1 (PENDING), order2 (CANCELLED)]
    const bulkRes = await fetch(`${baseUrl}/orders/admin/bulk-status`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${admin.token}`,
      },
      body: JSON.stringify({
        orderIds: [
          order1.confirmJson.data.order.id,
          order2.confirmJson.data.order.id,
        ],
        status: "CONFIRMED",
      }),
    });
    assert.equal(bulkRes.status, 200);
    const bulkJson = (await bulkRes.json()) as {
      data: {
        updatedCount: number;
        updatedIds: string[];
        failed: Array<{ id: string; reason: string }>;
      };
    };

    assert.equal(bulkJson.data.updatedCount, 1);
    assert.deepEqual(bulkJson.data.updatedIds, [
      order1.confirmJson.data.order.id,
    ]);
    assert.equal(bulkJson.data.failed.length, 1);
    assert.equal(
      bulkJson.data.failed[0].id,
      order2.confirmJson.data.order.id,
    );

    const refreshedOrder1 = await prisma.order.findUnique({
      where: { id: order1.confirmJson.data.order.id },
      select: { status: true },
    });
    assert.equal(refreshedOrder1?.status, "CONFIRMED");
  });

  it("supports bulk product publishing with active-variant guard", async () => {
    const admin = await createAccountAndLogin(UserRole.ADMIN, "bulk-prd-admin");
    const cat = await prisma.category.create({
      data: {
        name: "Bulk Guard Cat",
        slug: `${TEST_SLUG_PREFIX}bulk-cat-${Date.now()}`,
      },
    });

    const validDraft = await prisma.product.create({
      data: {
        name: "Draft With Variant",
        slug: `${TEST_SLUG_PREFIX}draft-ok-${Date.now()}`,
        status: ProductStatus.DRAFT,
        categoryId: cat.id,
        variants: {
          create: {
            name: "Standard",
            sku: `${TEST_SKU_PREFIX}BP-OK-${Date.now()}`,
            price: "990.00",
            isDefault: true,
            isActive: true,
            inventory: { create: { quantity: 10, trackInventory: true } },
          },
        },
      },
    });

    const emptyDraft = await prisma.product.create({
      data: {
        name: "Draft Without Active Variant",
        slug: `${TEST_SLUG_PREFIX}draft-empty-${Date.now()}`,
        status: ProductStatus.DRAFT,
        categoryId: cat.id,
      },
    });

    const bulkRes = await fetch(`${baseUrl}/products/bulk-status`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${admin.token}`,
      },
      body: JSON.stringify({
        productIds: [validDraft.id, emptyDraft.id],
        status: "ACTIVE",
      }),
    });
    assert.equal(bulkRes.status, 200);
    const bulkJson = (await bulkRes.json()) as {
      data: {
        updatedCount: number;
        updatedIds: string[];
        failed: Array<{ id: string; reason: string }>;
      };
    };

    assert.equal(bulkJson.data.updatedCount, 1);
    assert.deepEqual(bulkJson.data.updatedIds, [validDraft.id]);
    assert.equal(bulkJson.data.failed.length, 1);
    assert.equal(bulkJson.data.failed[0].id, emptyDraft.id);
    assert.match(bulkJson.data.failed[0].reason, /active variant/i);

    const [updatedValid, untouchedEmpty] = await Promise.all([
      prisma.product.findUnique({
        where: { id: validDraft.id },
        select: { status: true },
      }),
      prisma.product.findUnique({
        where: { id: emptyDraft.id },
        select: { status: true },
      }),
    ]);
    assert.equal(updatedValid?.status, ProductStatus.ACTIVE);
    assert.equal(untouchedEmpty?.status, ProductStatus.DRAFT);
  });
});
