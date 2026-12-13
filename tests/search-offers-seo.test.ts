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
  ProductStatus,
  UserRole,
  UserStatus,
} from "../src/generated/prisma/client.js";
import { prisma } from "../src/lib/prisma.js";
import {
  buildOrderConfirmationEmailTemplate,
  buildOrderStatusUpdateEmailTemplate,
  buildOtpEmailTemplate,
} from "../src/modules/notifications/email-templates.js";
import { otpDeliveryService } from "../src/modules/otp/otp-delivery.config.js";
import { OtpDeliveryInput } from "../src/modules/otp/providers/otp-delivery.provider.js";
import { completeLoginWithOtpViaHttp } from "./test-isolation.helper.js";

const TEST_EMAIL_SUFFIX = "@seo-test.ozyin.local";
const TEST_SLUG_PREFIX = "test-seo-";
const TEST_SKU_PREFIX = "TEST-SEO-";
const TEST_OFFER_PREFIX = "[TEST-SEO]";
const TEST_PASSWORD = "StrongPassword123!";

let server: http.Server;
let baseUrl: string;
let sentOtps: OtpDeliveryInput[] = [];

const makeEmail = (tag: string): string =>
  `${tag.toLowerCase()}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}${TEST_EMAIL_SUFFIX}`;

const cleanupTestData = async (): Promise<void> => {
  await prisma.order.deleteMany({
    where: { customerEmail: { endsWith: TEST_EMAIL_SUFFIX } },
  });
  await prisma.checkoutSession.deleteMany({
    where: { customerEmail: { endsWith: TEST_EMAIL_SUFFIX } },
  });
  await prisma.offer.deleteMany({
    where: { title: { startsWith: TEST_OFFER_PREFIX } },
  });
  await prisma.product.deleteMany({
    where: {
      OR: [
        { slug: { startsWith: TEST_SLUG_PREFIX } },
        { slug: { startsWith: "ozyin-auto-earbud" } },
      ],
    },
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

describe("Advanced Search, Best-Seller Ranking, Auto-Slug, SEO, Offers & Email Suite", () => {
  before(async () => {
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
    mock.restoreAll();
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  });

  it("auto-generates unique collision-free slugs, persists SEO metadata, and ranks by search relevance + salesCount", async () => {
    const admin = await createAccountAndLogin(UserRole.ADMIN, "seo");

    const catRes = await fetch(`${baseUrl}/categories`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${admin.token}`,
      },
      body: JSON.stringify({
        name: "Test Audio Gear",
        slug: `${TEST_SLUG_PREFIX}audio-${Date.now()}`,
        metaTitle: "Best Wireless Audio Gear in Bangladesh",
        metaDescription: "Shop wireless earbuds and headphones at OZYIN BD.",
      }),
    });
    assert.equal(catRes.status, 201);
    const catJson = (await catRes.json()) as {
      data: { category: { id: string; metaTitle: string } };
    };
    assert.equal(
      catJson.data.category.metaTitle,
      "Best Wireless Audio Gear in Bangladesh",
    );

    // Create two products with identical names and NO manual slug -> auto-generates unique slugs
    const p1Res = await fetch(`${baseUrl}/products`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${admin.token}`,
      },
      body: JSON.stringify({
        name: "OZYIN Auto Earbud Nova",
        shortDescription: "ANC Bluetooth earbuds with fast charging",
        status: ProductStatus.ACTIVE,
        categoryId: catJson.data.category.id,
        metaTitle: "OZYIN Auto Earbud Nova Price in BD",
        metaDescription: "Buy OZYIN Nova ANC earbuds with official warranty.",
        metaKeywords: "earbuds, anc, wireless, bluetooth",
        variants: [
          {
            name: "Black",
            sku: `${TEST_SKU_PREFIX}NOVA-1-${Date.now()}`,
            price: "3200.00",
            inventory: { quantity: 20 },
          },
        ],
      }),
    });
    assert.equal(p1Res.status, 201);
    const p1Json = (await p1Res.json()) as {
      data: { product: { id: string; slug: string; metaTitle: string } };
    };
    assert.equal(p1Json.data.product.slug, "ozyin-auto-earbud-nova");
    assert.equal(
      p1Json.data.product.metaTitle,
      "OZYIN Auto Earbud Nova Price in BD",
    );

    const p2Res = await fetch(`${baseUrl}/products`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${admin.token}`,
      },
      body: JSON.stringify({
        name: "OZYIN Auto Earbud Nova",
        shortDescription: "Standard bluetooth headset",
        status: ProductStatus.ACTIVE,
        categoryId: catJson.data.category.id,
        variants: [
          {
            name: "White",
            sku: `${TEST_SKU_PREFIX}NOVA-2-${Date.now()}`,
            price: "2800.00",
            inventory: { quantity: 20 },
          },
        ],
      }),
    });
    assert.equal(p2Res.status, 201);
    const p2Json = (await p2Res.json()) as {
      data: { product: { id: string; slug: string } };
    };
    assert.match(p2Json.data.product.slug, /^ozyin-auto-earbud-nova-\d+$/);

    // Boost salesCount on p2 and verify best_selling places p2 ahead of p1
    await prisma.product.update({
      where: { id: p2Json.data.product.id },
      data: { salesCount: 15 },
    });

    const bestRes = await fetch(
      `${baseUrl}/products?category=${catJson.data.category.id}&sortBy=best_selling`,
    );
    assert.equal(bestRes.status, 200);
    const bestJson = (await bestRes.json()) as {
      data: { products: Array<{ id: string; salesCount: number }> };
    };
    assert.equal(bestJson.data.products[0].id, p2Json.data.product.id);
    assert.equal(bestJson.data.products[0].salesCount, 15);

    // Typo-tolerant trigram + FTS search ("earbd nov") still discovers products!
    const fuzzyRes = await fetch(
      `${baseUrl}/products?category=${catJson.data.category.id}&search=${encodeURIComponent("OZYIN earbd")}`,
    );
    assert.equal(fuzzyRes.status, 200);
    const fuzzyJson = (await fuzzyRes.json()) as {
      data: { products: Array<{ id: string }> };
    };
    assert.ok(fuzzyJson.data.products.length >= 2);
  });

  it("creates custom first-order offer (free delivery + 10% off), exposes homepage popup, auto-applies once, and updates salesCount", async () => {
    const admin = await createAccountAndLogin(UserRole.ADMIN, "offer");
    const buyer = await createAccountAndLogin(UserRole.USER, "offer");

    const cat = await prisma.category.create({
      data: {
        name: "Offer Gadgets",
        slug: `${TEST_SLUG_PREFIX}offer-cat-${Date.now()}`,
      },
    });
    const product = await prisma.product.create({
      data: {
        name: "OZYIN Flagship Watch Ultra",
        slug: `${TEST_SLUG_PREFIX}watch-${Date.now()}`,
        status: ProductStatus.ACTIVE,
        categoryId: cat.id,
        variants: {
          create: {
            name: "Titanium",
            sku: `${TEST_SKU_PREFIX}WATCH-${Date.now()}`,
            price: "6000.00",
            costPrice: "4000.00",
            isDefault: true,
            inventory: {
              create: {
                quantity: 10,
                trackInventory: true,
                allowBackorder: false,
              },
            },
          },
        },
      },
      include: { variants: true },
    });
    const variant = product.variants[0];

    // Admin creates custom popup + auto-apply first-order offer (minOrder 5000 so isolated from other test suites)
    const offerRes = await fetch(`${baseUrl}/offers`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${admin.token}`,
      },
      body: JSON.stringify({
        title: `${TEST_OFFER_PREFIX} Welcome First Order Deal`,
        subtitle: "Free Delivery + 10% OFF on your first order over BDT 5,000",
        badgeText: "FIRST ORDER",
        popupTitle: "Unlock Free Delivery + 10% Off!",
        popupDescription: "Valid automatically on your very first OZYIN order.",
        ctaText: "Shop Now",
        ctaUrl: "/products",
        showPopup: true,
        firstOrderOnly: true,
        autoApply: true,
        discountType: OfferDiscountType.PERCENTAGE,
        discountValue: 10,
        freeDelivery: true,
        minOrderAmount: 5000,
        priority: 100,
        isActive: true,
      }),
    });
    assert.equal(offerRes.status, 201);
    const offerJson = (await offerRes.json()) as {
      data: { offer: { id: string; showPopup: boolean } };
    };
    const offerId = offerJson.data.offer.id;

    // Public popup endpoint exposes active popup offers
    const popupRes = await fetch(`${baseUrl}/offers/popup`);
    assert.equal(popupRes.status, 200);
    const popupJson = (await popupRes.json()) as {
      data: { offers: Array<{ id: string; popupTitle: string }> };
    };
    assert.ok(popupJson.data.offers.some((o) => o.id === offerId));

    // Customer's FIRST order -> automatically gets free delivery (0.00) + 10% discount (600.00) = 5400.00!
    sentOtps = [];
    const init1 = await fetch(`${baseUrl}/checkout/initiate`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${buyer.token}`,
      },
      body: JSON.stringify({
        deliveryZone: DeliveryZone.OUTSIDE_DHAKA,
        paymentMethod: PaymentMethod.BKASH,
        customerTransactionRef: "OFFER-TRX-1",
        items: [{ variantId: variant.id, quantity: 1 }],
        shippingAddress: {
          fullName: "First Buyer",
          phone: "01711223344",
          division: "Sylhet",
          district: "Sylhet",
          street: "Zindabazar Point",
        },
      }),
    });
    assert.equal(init1.status, 201);
    const init1Json = (await init1.json()) as {
      data: {
        checkoutSessionId: string;
        summary: {
          deliveryCharge: string;
          discountAmount: string;
          totalAmount: string;
          freeDeliveryApplied: boolean;
          offerTitle: string;
        };
        verification: { challengeId: string };
      };
    };
    assert.equal(init1Json.data.summary.freeDeliveryApplied, true);
    assert.equal(init1Json.data.summary.deliveryCharge, "0.00");
    assert.equal(init1Json.data.summary.discountAmount, "600.00");
    assert.equal(init1Json.data.summary.totalAmount, "5400.00");

    const confirm1 = await fetch(
      `${baseUrl}/checkout/${init1Json.data.checkoutSessionId}/confirm`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${buyer.token}`,
        },
        body: JSON.stringify({
          challengeId: init1Json.data.verification.challengeId,
          otp: sentOtps[0].otp,
        }),
      },
    );
    assert.equal(confirm1.status, 201);
    const confirm1Json = (await confirm1.json()) as {
      data: { order: { id: string; totalAmount: string; freeDeliveryApplied: boolean } };
    };
    assert.equal(confirm1Json.data.order.freeDeliveryApplied, true);
    assert.equal(confirm1Json.data.order.totalAmount, "5400.00");

    // Verify Product.salesCount incremented atomically on checkout!
    const refreshedProduct = await prisma.product.findUniqueOrThrow({
      where: { id: product.id },
      select: { salesCount: true },
    });
    assert.equal(refreshedProduct.salesCount, 1);

    // Same buyer's SECOND order -> NOT eligible for firstOrderOnly offer (pays 120.00 delivery & 0.00 discount)
    sentOtps = [];
    const init2 = await fetch(`${baseUrl}/checkout/initiate`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${buyer.token}`,
      },
      body: JSON.stringify({
        deliveryZone: DeliveryZone.OUTSIDE_DHAKA,
        paymentMethod: PaymentMethod.BKASH,
        customerTransactionRef: "OFFER-TRX-2",
        items: [{ variantId: variant.id, quantity: 1 }],
        shippingAddress: {
          fullName: "Second Order Buyer",
          phone: "01711223344",
          division: "Sylhet",
          district: "Sylhet",
          street: "Zindabazar Point",
        },
      }),
    });
    assert.equal(init2.status, 201);
    const init2Json = (await init2.json()) as {
      data: {
        summary: {
          deliveryCharge: string;
          discountAmount: string;
          totalAmount: string;
          freeDeliveryApplied: boolean;
        };
      };
    };
    assert.equal(init2Json.data.summary.freeDeliveryApplied, false);
    assert.equal(init2Json.data.summary.deliveryCharge, "120.00");
    assert.equal(init2Json.data.summary.discountAmount, "0.00");
    assert.equal(init2Json.data.summary.totalAmount, "6120.00");

    // Cancelling order #1 reverses Product.salesCount back to 0 cleanly
    const cancelRes = await fetch(
      `${baseUrl}/orders/admin/${confirm1Json.data.order.id}/status`,
      {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${admin.token}`,
        },
        body: JSON.stringify({ status: OrderStatus.CANCELLED }),
      },
    );
    assert.equal(cancelRes.status, 200);
    const afterCancelProduct = await prisma.product.findUniqueOrThrow({
      where: { id: product.id },
      select: { salesCount: true },
    });
    assert.equal(afterCancelProduct.salesCount, 0);
  });

  it("renders responsive brand HTML templates for OTP, Order Confirmation, and Status Updates with XSS escaping", () => {
    const otpMail = buildOtpEmailTemplate({
      otp: "654321",
      purpose: OtpPurpose.CHECKOUT_VERIFICATION,
      expiresInMinutes: 10,
    });
    assert.ok(otpMail.html.includes("#fa5100"));
    assert.ok(otpMail.html.includes("654321"));

    const orderMail = buildOrderConfirmationEmailTemplate({
      orderNumber: "OZY-2026-999",
      customerName: "<script>alert(1)</script>Rifat",
      customerPhone: "01711223344",
      deliveryZone: "INSIDE_DHAKA",
      subtotalAmount: "6000.00",
      deliveryCharge: "0.00",
      discountAmount: "600.00",
      offerTitle: "First Order Deal",
      totalAmount: "5400.00",
      currency: "BDT",
      payment: { method: "BKASH", status: "PENDING" },
      shippingAddress: {
        street: "Road 12",
        district: "Dhaka",
        division: "Dhaka",
      },
      items: [
        {
          productName: "OZYIN Watch",
          variantName: "Black",
          sku: "WATCH-1",
          quantity: 1,
          lineTotal: "6000.00",
        },
      ],
    });
    assert.ok(!orderMail.html.includes("<script>"));
    assert.ok(orderMail.html.includes("&lt;script&gt;"));
    assert.ok(orderMail.html.includes("5400.00"));

    const statusMail = buildOrderStatusUpdateEmailTemplate({
      orderNumber: "OZY-2026-999",
      customerName: "Rifat",
      newStatus: OrderStatus.SHIPPED,
      totalAmount: "5400.00",
      note: "Steadfast Parcel #ST-900",
    });
    assert.ok(statusMail.html.includes("SHIPPED"));
    assert.ok(statusMail.html.includes("Steadfast Parcel #ST-900"));
  });
});
