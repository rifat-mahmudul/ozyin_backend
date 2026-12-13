import { after, before, beforeEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { AddressInfo } from "node:net";
import bcrypt from "bcryptjs";

import app from "../src/app/app.js";
import {
  CheckoutStatus,
  DeliveryZone,
  DiscountType,
  ExpenseCategory,
  OrderStatus,
  OtpChannel,
  PaymentMethod,
  PaymentStatus,
  PhoneBlockMode,
  ProductStatus,
  ReviewStatus,
  UserRole,
  UserStatus,
} from "../src/generated/prisma/client.js";
import { prisma } from "../src/lib/prisma.js";
import { otpDeliveryService } from "../src/modules/otp/otp-delivery.config.js";
import { OtpDeliveryInput } from "../src/modules/otp/providers/otp-delivery.provider.js";
import { completeLoginWithOtpViaHttp } from "./test-isolation.helper.js";

const TEST_EMAIL_SUFFIX = "@rra-test.ozyin.local";
const TEST_SLUG_PREFIX = "test-rra-";
const TEST_SKU_PREFIX = "TEST-RRA-";
const TEST_PHONE_PREFIX = "01999";
const TEST_COUPON_PREFIX = "RRAREC";
const TEST_PASSWORD = "StrongPassword123!";

let server: http.Server;
let baseUrl: string;
let originalMetaPixelId: string | null = null;
let originalGa4Id: string | null = null;

const makeEmail = (tag: string): string =>
  `${tag.toLowerCase()}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}${TEST_EMAIL_SUFFIX}`;

const makeTestPhone = (seed: number): string => {
  const rand = Math.floor(10000 + Math.random() * 89999);
  return `${TEST_PHONE_PREFIX}${String(seed % 10)}${rand}`;
};

const cleanupTestData = async (): Promise<void> => {
  await prisma.auditLog.deleteMany({
    where: { actorEmail: { endsWith: TEST_EMAIL_SUFFIX } },
  });
  await prisma.blockedPhone.deleteMany({
    where: { phone: { startsWith: TEST_PHONE_PREFIX } },
  });
  await prisma.expense.deleteMany({
    where: {
      note: { contains: "was marked RETURNED" },
      recordedBy: { email: { endsWith: TEST_EMAIL_SUFFIX } },
    },
  });
  await prisma.productReview.deleteMany({
    where: { product: { slug: { startsWith: TEST_SLUG_PREFIX } } },
  });
  await prisma.order.deleteMany({
    where: { customerEmail: { endsWith: TEST_EMAIL_SUFFIX } },
  });
  await prisma.checkoutSession.deleteMany({
    where: { customerEmail: { endsWith: TEST_EMAIL_SUFFIX } },
  });
  await prisma.cart.deleteMany({
    where: { user: { email: { endsWith: TEST_EMAIL_SUFFIX } } },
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

const createAccountAndLogin = async (
  role: UserRole,
  tag: string,
  phone?: string,
) => {
  const email = makeEmail(`${role}-${tag}`);
  const passwordHash = await bcrypt.hash(TEST_PASSWORD, 10);
  const user = await prisma.user.create({
    data: {
      name: `${role} ${tag}`,
      email,
      ...(phone ? { phone } : {}),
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

const createTestVariant = async (tag: string, price = "1500", qty = 15) => {
  const unique = `${tag}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const cat = await prisma.category.create({
    data: {
      name: `RRA Cat ${unique}`,
      slug: `${TEST_SLUG_PREFIX}cat-${unique}`,
    },
  });

  const product = await prisma.product.create({
    data: {
      name: `RRA Product ${unique}`,
      slug: `${TEST_SLUG_PREFIX}prod-${unique}`,
      status: ProductStatus.ACTIVE,
      categoryId: cat.id,
      variants: {
        create: {
          name: "Default",
          sku: `${TEST_SKU_PREFIX}${unique}`,
          price,
          costPrice: "900",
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

describe("COD Risk/Blacklist, Verified Reviews, Abandoned Carts, Tracking & Audit Logs Suite", () => {
  before(async () => {
    mock.method(
      otpDeliveryService,
      "sendOtp",
      async (_channel: OtpChannel, _input: OtpDeliveryInput) => {
        // Ignore outbound OTP email/SMS in test suite
      },
    );

    const existingSettings = await prisma.storeSetting.findUnique({
      where: { key: "default" },
    });
    originalMetaPixelId = existingSettings?.metaPixelId ?? null;
    originalGa4Id = existingSettings?.ga4MeasurementId ?? null;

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
    await cleanupTestData();
  });

  after(async () => {
    await cleanupTestData();
    await prisma.storeSetting.updateMany({
      where: { key: "default" },
      data: {
        metaPixelId: originalMetaPixelId,
        ga4MeasurementId: originalGa4Id,
      },
    });
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("flags repeat-return phones as HIGH_RISK, logs return courier loss, and enforces BLOCKED/ADVANCE_ONLY at checkout", async () => {
    const admin = await createAccountAndLogin(UserRole.ADMIN, "risk-admin");
    const riskPhone = makeTestPhone(1);
    const { variant } = await createTestVariant("risk");

    // Seed two RETURNED orders for the same phone number
    const buyer1 = await prisma.user.create({
      data: {
        name: "Repeat Returner",
        email: makeEmail("ret1"),
        role: UserRole.USER,
        status: UserStatus.ACTIVE,
        emailVerifiedAt: new Date(),
      },
    });

    for (let i = 1; i <= 2; i++) {
      await prisma.order.create({
        data: {
          orderNumber: `OZY-RRA-${Date.now()}-${i}`,
          userId: buyer1.id,
          status: OrderStatus.RETURNED,
          deliveryZone: DeliveryZone.INSIDE_DHAKA,
          customerName: "Repeat Returner",
          customerEmail: buyer1.email,
          customerPhone: riskPhone,
          shippingAddress: { division: "Dhaka", district: "Dhaka", street: "Street 1" },
          subtotalAmount: "1500.00",
          deliveryCharge: "60.00",
          discountAmount: "0.00",
          totalAmount: "1560.00",
        },
      });
    }

    // Create a manual order and mark it RETURNED with courierLossAmount: 130
    const manualRes = await fetch(`${baseUrl}/orders/admin`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${admin.token}`,
      },
      body: JSON.stringify({
        customerName: "Repeat Returner",
        customerEmail: makeEmail("ret2"),
        customerPhone: riskPhone,
        deliveryZone: DeliveryZone.OUTSIDE_DHAKA,
        shippingAddress: {
          division: "Chattogram",
          district: "Chattogram",
          street: "Agrabad Road 5",
        },
        paymentMethod: PaymentMethod.COD,
        initialStatus: OrderStatus.CONFIRMED,
        items: [{ variantId: variant.id, quantity: 1 }],
      }),
    });
    assert.equal(manualRes.status, 201);
    const manualJson = (await manualRes.json()) as {
      data: { order: { id: string } };
    };

    // Inspect order list -> must show HIGH_RISK badge on customerRisk
    const detailRes = await fetch(
      `${baseUrl}/orders/admin/${manualJson.data.order.id}`,
      { headers: { Authorization: `Bearer ${admin.token}` } },
    );
    assert.equal(detailRes.status, 200);
    const detailJson = (await detailRes.json()) as {
      data: {
        order: {
          customerRisk: { riskLevel: string; returnedCount: number } | null;
        };
      };
    };
    assert.ok(detailJson.data.order.customerRisk);
    assert.equal(detailJson.data.order.customerRisk.riskLevel, "HIGH_RISK");
    assert.ok(detailJson.data.order.customerRisk.returnedCount >= 2);

    // Transition to SHIPPED -> RETURNED with courierLossAmount: 130
    const shipRes = await fetch(
      `${baseUrl}/orders/admin/${manualJson.data.order.id}/status`,
      {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${admin.token}`,
        },
        body: JSON.stringify({ status: OrderStatus.SHIPPED }),
      },
    );
    assert.equal(shipRes.status, 200);

    const retRes = await fetch(
      `${baseUrl}/orders/admin/${manualJson.data.order.id}/status`,
      {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${admin.token}`,
        },
        body: JSON.stringify({
          status: OrderStatus.RETURNED,
          restockOnReturn: true,
          courierLossAmount: 130,
        }),
      },
    );
    assert.equal(retRes.status, 200);

    const loggedLoss = await prisma.expense.findFirst({
      where: {
        recordedById: admin.user.id,
        category: ExpenseCategory.COURIER_LOSS,
      },
    });
    assert.ok(loggedLoss);
    assert.equal(loggedLoss.amount.toFixed(2), "130.00");

    // Put guestRiskPhone into ADVANCE_ONLY mode
    const guestRiskPhone = makeTestPhone(5);
    const advRuleRes = await fetch(`${baseUrl}/risk/blocked-phones`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${admin.token}`,
      },
      body: JSON.stringify({
        phone: guestRiskPhone,
        mode: PhoneBlockMode.ADVANCE_ONLY,
        reason: "Returned 3 parcels",
      }),
    });
    assert.equal(advRuleRes.status, 201);
    const advRuleJson = (await advRuleRes.json()) as {
      data: { blockedPhone: { id: string } };
    };

    // Guest checkout with COD must fail (400), bKash must pass (201)
    const codBlockedRes = await fetch(`${baseUrl}/checkout/initiate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        customer: {
          name: "COD Blocked",
          email: makeEmail("cod-try"),
          phone: guestRiskPhone,
        },
        shippingAddress: {
          fullName: "COD Blocked",
          phone: guestRiskPhone,
          division: "Dhaka",
          district: "Dhaka",
          street: "House 2, Road 3",
        },
        deliveryZone: DeliveryZone.INSIDE_DHAKA,
        paymentMethod: PaymentMethod.COD,
        items: [{ variantId: variant.id, quantity: 1 }],
      }),
    });
    assert.equal(codBlockedRes.status, 400);

    const bkashAllowedRes = await fetch(`${baseUrl}/checkout/initiate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        customer: {
          name: "Prepaid Allowed",
          email: makeEmail("bkash-ok"),
          phone: guestRiskPhone,
        },
        shippingAddress: {
          fullName: "Prepaid Allowed",
          phone: guestRiskPhone,
          division: "Dhaka",
          district: "Dhaka",
          street: "House 2, Road 3",
        },
        deliveryZone: DeliveryZone.INSIDE_DHAKA,
        paymentMethod: PaymentMethod.BKASH,
        customerTransactionRef: "BKASH12345",
        items: [{ variantId: variant.id, quantity: 1 }],
      }),
    });
    assert.equal(bkashAllowedRes.status, 201);

    // Upgrade rule to BLOCKED -> checkout rejected with 403
    const fullBlockRes = await fetch(`${baseUrl}/risk/blocked-phones`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${admin.token}`,
      },
      body: JSON.stringify({
        phone: guestRiskPhone,
        mode: PhoneBlockMode.BLOCKED,
        reason: "Abusive COD behavior",
      }),
    });
    assert.equal(fullBlockRes.status, 201);

    const fullBlockedCheckout = await fetch(`${baseUrl}/checkout/initiate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        customer: {
          name: "Blocked Buyer",
          email: makeEmail("full-block"),
          phone: guestRiskPhone,
        },
        shippingAddress: {
          fullName: "Blocked Buyer",
          phone: guestRiskPhone,
          division: "Dhaka",
          district: "Dhaka",
          street: "House 2, Road 3",
        },
        deliveryZone: DeliveryZone.INSIDE_DHAKA,
        paymentMethod: PaymentMethod.BKASH,
        customerTransactionRef: "BKASH99999",
        items: [{ variantId: variant.id, quantity: 1 }],
      }),
    });
    assert.equal(fullBlockedCheckout.status, 403);

    // Unblock via DELETE
    const delRes = await fetch(
      `${baseUrl}/risk/blocked-phones/${advRuleJson.data.blockedPhone.id}`,
      {
        method: "DELETE",
        headers: { Authorization: `Bearer ${admin.token}` },
      },
    );
    assert.equal(delRes.status, 200);
  });

  it("enforces verified-purchase reviews, calculates product rating summary, and supports staff moderation", async () => {
    const admin = await createAccountAndLogin(UserRole.ADMIN, "rev-admin");
    const nonBuyer = await createAccountAndLogin(UserRole.USER, "non-buyer");
    const verifiedBuyer = await createAccountAndLogin(
      UserRole.USER,
      "verified-buyer",
    );
    const { product, variant } = await createTestVariant("reviews");

    // Non-buyer cannot submit review
    const deniedRes = await fetch(`${baseUrl}/reviews`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${nonBuyer.token}`,
      },
      body: JSON.stringify({
        productId: product.id,
        rating: 5,
        comment: "Did not actually buy this product.",
      }),
    });
    assert.equal(deniedRes.status, 403);

    // Create DELIVERED order for verifiedBuyer
    await prisma.order.create({
      data: {
        orderNumber: `OZY-REV-${Date.now()}`,
        userId: verifiedBuyer.user.id,
        status: OrderStatus.DELIVERED,
        deliveryZone: DeliveryZone.INSIDE_DHAKA,
        customerName: verifiedBuyer.user.name,
        customerEmail: verifiedBuyer.user.email,
        customerPhone: makeTestPhone(2),
        shippingAddress: { division: "Dhaka", district: "Dhaka", street: "Banani" },
        subtotalAmount: "1500.00",
        deliveryCharge: "60.00",
        discountAmount: "0.00",
        totalAmount: "1560.00",
        items: {
          create: {
            variantId: variant.id,
            productName: product.name,
            variantName: variant.name,
            sku: variant.sku,
            unitPrice: "1500.00",
            quantity: 1,
            lineTotal: "1500.00",
          },
        },
      },
    });

    // Verified buyer submits 5-star review
    const submitRes = await fetch(`${baseUrl}/reviews`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${verifiedBuyer.token}`,
      },
      body: JSON.stringify({
        productId: product.id,
        rating: 5,
        title: "Solid build quality",
        comment: "Fast delivery inside Dhaka and original packaging.",
      }),
    });
    assert.equal(submitRes.status, 201);
    const revJson = (await submitRes.json()) as {
      data: { review: { id: string; isVerifiedPurchase: boolean } };
    };
    assert.equal(revJson.data.review.isVerifiedPurchase, true);

    // Public reviews endpoint reflects 5.00 average
    const pubRes = await fetch(`${baseUrl}/reviews/product/${product.id}`);
    assert.equal(pubRes.status, 200);
    const pubJson = (await pubRes.json()) as {
      data: {
        reviews: Array<{ id: string }>;
        summary: { averageRating: number; reviewCount: number };
      };
    };
    assert.equal(pubJson.data.summary.averageRating, 5);
    assert.equal(pubJson.data.summary.reviewCount, 1);

    // Hide review & add reply -> summary updates to 0, then re-approve -> restores 5
    const hideRes = await fetch(
      `${baseUrl}/reviews/admin/${revJson.data.review.id}`,
      {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${admin.token}`,
        },
        body: JSON.stringify({
          status: ReviewStatus.REJECTED,
          adminReply: "Thank you for the feedback!",
        }),
      },
    );
    assert.equal(hideRes.status, 200);

    const hiddenPubRes = await fetch(`${baseUrl}/reviews/product/${product.id}`);
    const hiddenPubJson = (await hiddenPubRes.json()) as typeof pubJson;
    assert.equal(hiddenPubJson.data.summary.reviewCount, 0);

    const approveRes = await fetch(
      `${baseUrl}/reviews/admin/${revJson.data.review.id}`,
      {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${admin.token}`,
        },
        body: JSON.stringify({ status: ReviewStatus.APPROVED }),
      },
    );
    assert.equal(approveRes.status, 200);
  });

  it("recovers abandoned checkouts/carts with coupon reminders, saves tracking IDs, and records Admin audit logs", async () => {
    const admin = await createAccountAndLogin(UserRole.ADMIN, "audit-admin");
    const moderator = await createAccountAndLogin(UserRole.MODERATOR, "audit-mod");
    const shopper = await createAccountAndLogin(UserRole.USER, "abandoned-user");
    const { product, variant } = await createTestVariant("abandoned");

    const couponCode = `${TEST_COUPON_PREFIX}${Date.now().toString().slice(-4)}`;
    await prisma.coupon.create({
      data: {
        code: couponCode,
        discountType: DiscountType.FIXED,
        discountValue: "100.00",
        isActive: true,
      },
    });

    // Abandoned checkout session + saved user cart
    const session = await prisma.checkoutSession.create({
      data: {
        userId: shopper.user.id,
        status: CheckoutStatus.PENDING_OTP,
        customerName: shopper.user.name,
        customerEmail: shopper.user.email,
        customerPhone: makeTestPhone(3),
        deliveryZone: DeliveryZone.INSIDE_DHAKA,
        shippingAddress: { division: "Dhaka", district: "Dhaka", street: "Dhanmondi" },
        itemsSnapshot: [
          {
            variantId: variant.id,
            productName: product.name,
            variantName: variant.name,
            sku: variant.sku,
            unitPrice: "1500.00",
            quantity: 1,
            lineTotal: "1500.00",
          },
        ],
        paymentMethod: PaymentMethod.COD,
        subtotalAmount: "1500.00",
        deliveryCharge: "60.00",
        discountAmount: "0.00",
        totalAmount: "1560.00",
        expiresAt: new Date(Date.now() + 15 * 60_000),
      },
    });

    // List abandoned carts (minAgeMinutes=0)
    const listRes = await fetch(
      `${baseUrl}/abandoned-carts?minAgeMinutes=0&search=${encodeURIComponent(shopper.user.email)}`,
      { headers: { Authorization: `Bearer ${admin.token}` } },
    );
    assert.equal(listRes.status, 200);
    const listJson = (await listRes.json()) as {
      data: { abandonedCarts: Array<{ id: string; source: string }> };
    };
    assert.ok(listJson.data.abandonedCarts.some((r) => r.id === session.id));

    // Send recovery email with coupon code
    const remindRes = await fetch(
      `${baseUrl}/abandoned-carts/CHECKOUT/${session.id}/remind`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${moderator.token}`,
        },
        body: JSON.stringify({
          couponCode,
          customMessage: "Complete your checkout today for 100 BDT off!",
        }),
      },
    );
    assert.equal(remindRes.status, 200);
    const remindJson = (await remindRes.json()) as {
      data: { reminder: { recoveryCouponCode: string; recoveryEmailSentAt: string } };
    };
    assert.equal(remindJson.data.reminder.recoveryCouponCode, couponCode);
    assert.ok(remindJson.data.reminder.recoveryEmailSentAt);

    // Update StoreSettings with Meta Pixel & GA4 IDs -> generates SETTINGS_UPDATED audit log
    const settingsRes = await fetch(`${baseUrl}/settings`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${admin.token}`,
      },
      body: JSON.stringify({
        metaPixelId: "998877665544332",
        ga4MeasurementId: "G-OZYINTEST1",
      }),
    });
    assert.equal(settingsRes.status, 200);

    const pubSettingsRes = await fetch(`${baseUrl}/settings/public`);
    const pubSettingsJson = (await pubSettingsRes.json()) as {
      data: {
        settings: { metaPixelId: string | null; ga4MeasurementId: string | null };
      };
    };
    assert.equal(pubSettingsJson.data.settings.metaPixelId, "998877665544332");
    assert.equal(pubSettingsJson.data.settings.ga4MeasurementId, "G-OZYINTEST1");

    // Moderator must get 403 on GET /audit-logs; ADMIN can inspect logs
    const modForbiddenRes = await fetch(`${baseUrl}/audit-logs`, {
      headers: { Authorization: `Bearer ${moderator.token}` },
    });
    assert.equal(modForbiddenRes.status, 403);

    const auditRes = await fetch(`${baseUrl}/audit-logs?limit=20`, {
      headers: { Authorization: `Bearer ${admin.token}` },
    });
    assert.equal(auditRes.status, 200);
    const auditJson = (await auditRes.json()) as {
      data: { auditLogs: Array<{ action: string; entityId: string | null }> };
    };
    assert.ok(
      auditJson.data.auditLogs.some(
        (l) => l.action === "ABANDONED_CART_REMINDED" && l.entityId === session.id,
      ),
    );
    assert.ok(
      auditJson.data.auditLogs.some((l) => l.action === "SETTINGS_UPDATED"),
    );
  });
});
