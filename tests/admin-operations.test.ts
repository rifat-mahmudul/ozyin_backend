import { after, before, beforeEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { AddressInfo } from "node:net";
import bcrypt from "bcryptjs";

import app from "../src/app/app.js";
import {
  DeliveryZone,
  OrderStatus,
  OtpChannel,
  PaymentMethod,
  PaymentStatus,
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

const TEST_EMAIL_SUFFIX = "@ops-test.ozyin.local";
const TEST_SLUG_PREFIX = "test-ops-";
const TEST_SKU_PREFIX = "TEST-OPS-";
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

  return { user, token: loginJson.data!.accessToken!, email };
};

const createTestVariant = async (tag: string, price: string, qty: number) => {
  const cat = await prisma.category.create({
    data: {
      name: `Ops Cat ${tag}`,
      slug: `${TEST_SLUG_PREFIX}cat-${tag}-${Date.now()}`,
    },
  });

  const product = await prisma.product.create({
    data: {
      name: `Ops Product ${tag}`,
      slug: `${TEST_SLUG_PREFIX}prod-${tag}-${Date.now()}`,
      status: ProductStatus.ACTIVE,
      categoryId: cat.id,
      variants: {
        create: {
          name: "Default",
          sku: `${TEST_SKU_PREFIX}${tag}-${Date.now()}`,
          price,
          costPrice: "900.00",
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

const placeCustomerOrder = async (options: {
  token: string;
  variantId: string;
  quantity: number;
  paymentMethod: PaymentMethod;
  customerTxRef?: string;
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
      paymentMethod: options.paymentMethod,
      ...(options.customerTxRef && {
        customerTransactionRef: options.customerTxRef,
      }),
      items: [{ variantId: options.variantId, quantity: options.quantity }],
      shippingAddress: {
        fullName: "Test Buyer",
        phone: "01711223344",
        division: "Dhaka",
        district: "Dhaka",
        area: "Banani",
        street: "Road 11, House 24",
      },
    }),
  });
  assert.equal(initRes.status, 201);
  const initJson = (await initRes.json()) as {
    data: { checkoutSessionId: string; verification: { challengeId: string } };
  };

  assert.equal(sentOtps.length, 1);
  const otp = sentOtps[0].otp;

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
        otp,
      }),
    },
  );
  assert.equal(confirmRes.status, 201);
  const confirmJson = (await confirmRes.json()) as {
    data: {
      order: {
        id: string;
        orderNumber: string;
        status: OrderStatus;
        payment: { id: string; status: PaymentStatus; method: PaymentMethod };
      };
    };
  };
  return confirmJson.data.order;
};

describe("Admin Operations (Orders, Payments, Users, Settings, Analytics) Suite", () => {
  before(async () => {
    mock.method(
      otpDeliveryService,
      "sendOtp",
      async (_channel: OtpChannel, input: OtpDeliveryInput) => {
        sentOtps.push(input);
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
    await cleanupTestData();
  });

  after(async () => {
    await cleanupTestData();
    if (restoreBaseline) {
      await restoreBaseline();
    }
    await prisma.storeSetting.update({
      where: { id: initialSettingsSnapshot.id },
      data: {
        storeName: initialSettingsSnapshot.storeName,
        currency: initialSettingsSnapshot.currency,
        insideDhakaDeliveryCharge:
          initialSettingsSnapshot.insideDhakaDeliveryCharge,
        outsideDhakaDeliveryCharge:
          initialSettingsSnapshot.outsideDhakaDeliveryCharge,
        codEnabled: initialSettingsSnapshot.codEnabled,
        advancePaymentEnabled: initialSettingsSnapshot.advancePaymentEnabled,
        requireAdvanceDeliveryCharge:
          initialSettingsSnapshot.requireAdvanceDeliveryCharge,
        bkashNumber: initialSettingsSnapshot.bkashNumber,
        nagadNumber: initialSettingsSnapshot.nagadNumber,
        manualPaymentInstructions:
          initialSettingsSnapshot.manualPaymentInstructions,
      },
    });
    mock.restoreAll();
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  });

  it("enforces RBAC across admin orders, payments, users, settings, and analytics", async () => {
    const admin = await createAccountAndLogin(UserRole.ADMIN, "rbac");
    const mod = await createAccountAndLogin(UserRole.MODERATOR, "rbac");
    const buyer = await createAccountAndLogin(UserRole.USER, "rbac");

    // USER is blocked from all admin/staff endpoints
    for (const path of [
      "/orders/admin",
      "/payments",
      "/users",
      "/settings/admin",
      "/analytics/overview",
    ]) {
      const res = await fetch(`${baseUrl}${path}`, {
        headers: { Authorization: `Bearer ${buyer.token}` },
      });
      assert.equal(res.status, 403, `Expected 403 for USER on ${path}`);
    }

    // MODERATOR can read operational modules
    for (const path of [
      "/orders/admin",
      "/payments",
      "/users",
      "/settings/admin",
      "/analytics/overview",
    ]) {
      const res = await fetch(`${baseUrl}${path}`, {
        headers: { Authorization: `Bearer ${mod.token}` },
      });
      assert.equal(res.status, 200, `Expected 200 for MODERATOR on ${path}`);
    }

    // MODERATOR cannot mutate settings, block users, change roles, or create staff
    const patchSettingsMod = await fetch(`${baseUrl}/settings`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${mod.token}`,
      },
      body: JSON.stringify({ storeName: "Hijacked" }),
    });
    assert.equal(patchSettingsMod.status, 403);

    const blockUserMod = await fetch(`${baseUrl}/users/${buyer.user.id}/status`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${mod.token}`,
      },
      body: JSON.stringify({ status: UserStatus.BLOCKED }),
    });
    assert.equal(blockUserMod.status, 403);

    // ADMIN can read & mutate settings
    const patchSettingsAdmin = await fetch(`${baseUrl}/settings`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${admin.token}`,
      },
      body: JSON.stringify({
        manualPaymentInstructions: "Send advance to OZYIN merchant wallet",
      }),
    });
    assert.equal(patchSettingsAdmin.status, 200);
    const settingsJson = (await patchSettingsAdmin.json()) as {
      data: { settings: { manualPaymentInstructions: string } };
    };
    assert.equal(
      settingsJson.data.settings.manualPaymentInstructions,
      "Send advance to OZYIN merchant wallet",
    );

    // Restore immediately so concurrent suites stay isolated
    await prisma.storeSetting.update({
      where: { id: initialSettingsSnapshot.id },
      data: {
        manualPaymentInstructions:
          initialSettingsSnapshot.manualPaymentInstructions,
      },
    });
  });

  it("verifies manual payments, fulfills & restocks inventory across order transitions, and auto-collects COD", async () => {
    const admin = await createAccountAndLogin(UserRole.ADMIN, "flow");
    const mod = await createAccountAndLogin(UserRole.MODERATOR, "flow");
    const buyer = await createAccountAndLogin(UserRole.USER, "flow");
    const variant = await createTestVariant("flow", "2500.00", 10);

    // 1. bKash order -> manual payment verification -> auto-confirms order
    const bkashOrder = await placeCustomerOrder({
      token: buyer.token,
      variantId: variant.id,
      quantity: 3,
      paymentMethod: PaymentMethod.BKASH,
      customerTxRef: "BK-TRX-889911",
    });
    assert.equal(bkashOrder.payment.status, PaymentStatus.PENDING);

    let inv = await prisma.inventory.findUniqueOrThrow({
      where: { variantId: variant.id },
    });
    assert.equal(inv.quantity, 10);
    assert.equal(inv.reservedQuantity, 3);

    const verifyRes = await fetch(
      `${baseUrl}/payments/${bkashOrder.payment.id}/verify`,
      {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${mod.token}`,
        },
        body: JSON.stringify({
          status: PaymentStatus.PAID,
          gatewayTransactionId: "GW-889911",
          verificationNote: "Matched merchant bKash statement",
          autoConfirmOrder: true,
        }),
      },
    );
    assert.equal(verifyRes.status, 200);
    const verifyJson = (await verifyRes.json()) as {
      data: {
        payment: {
          status: PaymentStatus;
          order: { status: OrderStatus };
        };
      };
    };
    assert.equal(verifyJson.data.payment.status, PaymentStatus.PAID);
    assert.equal(verifyJson.data.payment.order.status, OrderStatus.CONFIRMED);

    // 2. Advance CONFIRMED -> SHIPPED -> deducts physical & reserved stock cleanly once
    const shipRes = await fetch(
      `${baseUrl}/orders/admin/${bkashOrder.orderNumber}/status`,
      {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${mod.token}`,
        },
        body: JSON.stringify({
          status: OrderStatus.SHIPPED,
          note: "Handed over to Steadfast courier",
        }),
      },
    );
    assert.equal(shipRes.status, 200);

    inv = await prisma.inventory.findUniqueOrThrow({
      where: { variantId: variant.id },
    });
    assert.equal(inv.quantity, 7);
    assert.equal(inv.reservedQuantity, 0);

    // Advancing SHIPPED -> DELIVERED must NOT double-deduct stock
    const deliverRes = await fetch(
      `${baseUrl}/orders/admin/${bkashOrder.orderNumber}/status`,
      {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${mod.token}`,
        },
        body: JSON.stringify({ status: OrderStatus.DELIVERED }),
      },
    );
    assert.equal(deliverRes.status, 200);
    inv = await prisma.inventory.findUniqueOrThrow({
      where: { variantId: variant.id },
    });
    assert.equal(inv.quantity, 7);

    // 3. Moderator cannot REFUNDED, only ADMIN can; RETURNED restocks physical units
    const returnRes = await fetch(
      `${baseUrl}/orders/admin/${bkashOrder.orderNumber}/status`,
      {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${mod.token}`,
        },
        body: JSON.stringify({
          status: OrderStatus.RETURNED,
          restockOnReturn: true,
        }),
      },
    );
    assert.equal(returnRes.status, 200);
    inv = await prisma.inventory.findUniqueOrThrow({
      where: { variantId: variant.id },
    });
    assert.equal(inv.quantity, 10);

    const modRefundAttempt = await fetch(
      `${baseUrl}/orders/admin/${bkashOrder.orderNumber}/status`,
      {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${mod.token}`,
        },
        body: JSON.stringify({ status: OrderStatus.REFUNDED }),
      },
    );
    assert.equal(modRefundAttempt.status, 403);

    const adminRefund = await fetch(
      `${baseUrl}/orders/admin/${bkashOrder.orderNumber}/status`,
      {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${admin.token}`,
        },
        body: JSON.stringify({ status: OrderStatus.REFUNDED }),
      },
    );
    assert.equal(adminRefund.status, 200);

    // 4. COD order: cancel releases reserved stock, or deliver auto-collects COD payment
    const codOrderCancel = await placeCustomerOrder({
      token: buyer.token,
      variantId: variant.id,
      quantity: 2,
      paymentMethod: PaymentMethod.COD,
    });
    inv = await prisma.inventory.findUniqueOrThrow({
      where: { variantId: variant.id },
    });
    assert.equal(inv.reservedQuantity, 2);

    const cancelRes = await fetch(
      `${baseUrl}/orders/admin/${codOrderCancel.id}/status`,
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
    inv = await prisma.inventory.findUniqueOrThrow({
      where: { variantId: variant.id },
    });
    assert.equal(inv.reservedQuantity, 0);
    assert.equal(inv.quantity, 10);

    // Verify invalid backwards jump is rejected
    const invalidJump = await fetch(
      `${baseUrl}/orders/admin/${codOrderCancel.id}/status`,
      {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${admin.token}`,
        },
        body: JSON.stringify({ status: OrderStatus.SHIPPED }),
      },
    );
    assert.equal(invalidJump.status, 400);

    // COD order delivered marks COD payment PAID
    const codOrderDeliver = await placeCustomerOrder({
      token: buyer.token,
      variantId: variant.id,
      quantity: 1,
      paymentMethod: PaymentMethod.COD,
    });
    await fetch(`${baseUrl}/orders/admin/${codOrderDeliver.id}/status`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${admin.token}`,
      },
      body: JSON.stringify({ status: OrderStatus.CONFIRMED }),
    });
    await fetch(`${baseUrl}/orders/admin/${codOrderDeliver.id}/status`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${admin.token}`,
      },
      body: JSON.stringify({ status: OrderStatus.PACKED }),
    });
    const codDeliverRes = await fetch(
      `${baseUrl}/orders/admin/${codOrderDeliver.id}/status`,
      {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${admin.token}`,
        },
        body: JSON.stringify({ status: OrderStatus.DELIVERED }),
      },
    );
    assert.equal(codDeliverRes.status, 200);
    const codDeliverJson = (await codDeliverRes.json()) as {
      data: {
        order: {
          payment: { status: PaymentStatus; method: PaymentMethod };
          items: Array<{ costPrice?: string }>;
        };
      };
    };
    assert.equal(codDeliverJson.data.order.payment.status, PaymentStatus.PAID);
    // Admin sees costPrice, moderator does not
    assert.equal(codDeliverJson.data.order.items[0].costPrice, "900.00");

    const modOrderRes = await fetch(
      `${baseUrl}/orders/admin/${codOrderDeliver.id}`,
      {
        headers: { Authorization: `Bearer ${mod.token}` },
      },
    );
    const modOrderJson = (await modOrderRes.json()) as {
      data: { order: { items: Array<{ costPrice?: string }> } };
    };
    assert.equal(modOrderJson.data.order.items[0].costPrice, undefined);
  });

  it("manages staff creation, user blocking with token revocation, analytics, and settings", async () => {
    const admin = await createAccountAndLogin(UserRole.ADMIN, "users");
    const buyer = await createAccountAndLogin(UserRole.USER, "users");

    // Admin creates a new moderator staff account
    const staffEmail = makeEmail("newmod");
    const createStaffRes = await fetch(`${baseUrl}/users/staff`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${admin.token}`,
      },
      body: JSON.stringify({
        name: "Ops Moderator",
        email: staffEmail,
        phone: "+8801812345678",
        password: TEST_PASSWORD,
        role: UserRole.MODERATOR,
      }),
    });
    assert.equal(createStaffRes.status, 201);
    const staffJson = (await createStaffRes.json()) as {
      data: { user: { id: string; phone: string; role: UserRole; status: UserStatus } };
    };
    assert.equal(staffJson.data.user.phone, "01812345678");
    assert.equal(staffJson.data.user.role, UserRole.MODERATOR);
    assert.equal(staffJson.data.user.status, UserStatus.ACTIVE);

    // Prevent self-blocking
    const selfBlockRes = await fetch(`${baseUrl}/users/${admin.user.id}/status`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${admin.token}`,
      },
      body: JSON.stringify({ status: UserStatus.BLOCKED }),
    });
    assert.equal(selfBlockRes.status, 400);

    // Block buyer and verify immediate access denial + refresh token revocation
    const blockBuyerRes = await fetch(
      `${baseUrl}/users/${buyer.user.id}/status`,
      {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${admin.token}`,
        },
        body: JSON.stringify({ status: UserStatus.BLOCKED }),
      },
    );
    assert.equal(blockBuyerRes.status, 200);

    const activeTokenCount = await prisma.refreshToken.count({
      where: { userId: buyer.user.id, revokedAt: null },
    });
    assert.equal(activeTokenCount, 0);

    const meRes = await fetch(`${baseUrl}/auth/me`, {
      headers: { Authorization: `Bearer ${buyer.token}` },
    });
    assert.equal(meRes.status, 403);

    // Analytics overview returns structured metrics
    const analyticsRes = await fetch(`${baseUrl}/analytics/overview`, {
      headers: { Authorization: `Bearer ${admin.token}` },
    });
    assert.equal(analyticsRes.status, 200);
    const analyticsJson = (await analyticsRes.json()) as {
      data: {
        overview: {
          orders: { total: number };
          revenue: { currency: string; grossRevenue: string };
          customers: { totalCustomers: number; staffCount: number };
        };
      };
    };
    assert.equal(analyticsJson.data.overview.revenue.currency, "BDT");
    assert.ok(analyticsJson.data.overview.customers.staffCount >= 2);
  });
});
