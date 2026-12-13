import { after, before, beforeEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { AddressInfo } from "node:net";
import bcrypt from "bcryptjs";

import app from "../src/app/app.js";
import {
  DeliveryZone,
  ExpenseCategory,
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
import { completeLoginWithOtpViaHttp } from "./test-isolation.helper.js";

const TEST_EMAIL_SUFFIX = "@exp-test.ozyin.local";
const TEST_SLUG_PREFIX = "test-exp-";
const TEST_SKU_PREFIX = "TEST-EXP-";
const TEST_EXPENSE_PREFIX = "[TEST-EXP] ";
const TEST_PASSWORD = "StrongPassword123!";

let server: http.Server;
let baseUrl: string;

const makeEmail = (tag: string): string =>
  `${tag.toLowerCase()}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}${TEST_EMAIL_SUFFIX}`;

const cleanupTestData = async (): Promise<void> => {
  await prisma.expense.deleteMany({
    where: { title: { startsWith: TEST_EXPENSE_PREFIX } },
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

  const { body: loginJson } = await completeLoginWithOtpViaHttp(baseUrl, {
    email,
    password: TEST_PASSWORD,
  });

  return { user, token: loginJson.data!.accessToken! };
};

const createTestVariant = async (
  tag: string,
  price: string,
  costPrice: string | null,
  qty: number,
) => {
  const unique = `${tag}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const cat = await prisma.category.create({
    data: {
      name: `Exp Cat ${unique}`,
      slug: `${TEST_SLUG_PREFIX}cat-${unique}`,
    },
  });

  const product = await prisma.product.create({
    data: {
      name: `Exp Product ${unique}`,
      slug: `${TEST_SLUG_PREFIX}prod-${unique}`,
      status: ProductStatus.ACTIVE,
      categoryId: cat.id,
      variants: {
        create: {
          name: "Standard",
          sku: `${TEST_SKU_PREFIX}${unique}`,
          price,
          ...(costPrice !== null ? { costPrice } : {}),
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
    include: { variants: { include: { inventory: true } } },
  });

  return { product, variant: product.variants[0] };
};

describe("Expenses Ledger, Admin Manual Orders & True Net Profit Suite", () => {
  before(async () => {
    mock.method(
      otpDeliveryService,
      "sendOtp",
      async (_channel: OtpChannel, _input: OtpDeliveryInput) => {
        // Silence outbound OTP/mail delivery during tests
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
    await cleanupTestData();
  });

  after(async () => {
    await cleanupTestData();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("enforces ADMIN RBAC and supports full CRUD on Business Expenses", async () => {
    const admin = await createAccountAndLogin(UserRole.ADMIN, "exp-admin");
    const moderator = await createAccountAndLogin(UserRole.MODERATOR, "exp-mod");
    const customer = await createAccountAndLogin(UserRole.USER, "exp-user");

    // Non-admins must receive 403
    for (const actorToken of [moderator.token, customer.token]) {
      const forbiddenCreate = await fetch(`${baseUrl}/expenses`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${actorToken}`,
        },
        body: JSON.stringify({
          title: `${TEST_EXPENSE_PREFIX}Denied`,
          category: ExpenseCategory.MARKETING,
          amount: 500,
        }),
      });
      assert.equal(forbiddenCreate.status, 403);

      const forbiddenList = await fetch(`${baseUrl}/expenses`, {
        headers: { Authorization: `Bearer ${actorToken}` },
      });
      assert.equal(forbiddenList.status, 403);
    }

    // Admin creates MARKETING and PACKAGING expenses
    const createAdRes = await fetch(`${baseUrl}/expenses`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${admin.token}`,
      },
      body: JSON.stringify({
        title: `${TEST_EXPENSE_PREFIX}Meta Boost Campaign`,
        category: ExpenseCategory.MARKETING,
        amount: 1500,
        note: "Winter jacket boost",
      }),
    });
    assert.equal(createAdRes.status, 201);
    const adJson = (await createAdRes.json()) as {
      data: { expense: { id: string; title: string; amount: string; category: string } };
    };
    assert.equal(adJson.data.expense.category, ExpenseCategory.MARKETING);
    assert.equal(adJson.data.expense.amount, "1500.00");

    const createPackRes = await fetch(`${baseUrl}/expenses`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${admin.token}`,
      },
      body: JSON.stringify({
        title: `${TEST_EXPENSE_PREFIX}Poly Mailers`,
        category: ExpenseCategory.PACKAGING,
        amount: 350,
      }),
    });
    assert.equal(createPackRes.status, 201);
    const packJson = (await createPackRes.json()) as {
      data: { expense: { id: string } };
    };

    // Search & aggregate totalAmount
    const listRes = await fetch(
      `${baseUrl}/expenses?search=${encodeURIComponent(TEST_EXPENSE_PREFIX)}`,
      {
        headers: { Authorization: `Bearer ${admin.token}` },
      },
    );
    assert.equal(listRes.status, 200);
    const listJson = (await listRes.json()) as {
      data: { expenses: Array<{ id: string }>; totalAmount: string };
    };
    assert.equal(listJson.data.expenses.length, 2);
    assert.equal(listJson.data.totalAmount, "1850.00");

    // Update packaging amount
    const patchRes = await fetch(`${baseUrl}/expenses/${packJson.data.expense.id}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${admin.token}`,
      },
      body: JSON.stringify({ amount: 425 }),
    });
    assert.equal(patchRes.status, 200);
    const patchJson = (await patchRes.json()) as {
      data: { expense: { amount: string } };
    };
    assert.equal(patchJson.data.expense.amount, "425.00");

    // Delete packaging expense
    const delRes = await fetch(`${baseUrl}/expenses/${packJson.data.expense.id}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${admin.token}` },
    });
    assert.equal(delRes.status, 200);

    const afterDelPatch = await fetch(`${baseUrl}/expenses/${packJson.data.expense.id}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${admin.token}`,
      },
      body: JSON.stringify({ amount: 500 }),
    });
    assert.equal(afterDelPatch.status, 404);
  });

  it("creates Admin manual phone/Facebook order with stock reservation, salesCount update & paid settlement", async () => {
    const moderator = await createAccountAndLogin(UserRole.MODERATOR, "manual-mod");
    const customer = await createAccountAndLogin(UserRole.USER, "manual-cust");
    const { product, variant } = await createTestVariant("manual", "1800", "1050", 10);

    // Regular customer cannot create manual admin orders
    const forbiddenRes = await fetch(`${baseUrl}/orders/admin`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${customer.token}`,
      },
      body: JSON.stringify({
        customerName: "Walk-in Buyer",
        customerEmail: makeEmail("walkin-blocked"),
        customerPhone: "01711223344",
        deliveryZone: DeliveryZone.INSIDE_DHAKA,
        shippingAddress: {
          division: "Dhaka",
          district: "Dhaka",
          area: "Mirpur",
          street: "Road 12, Block C",
        },
        paymentMethod: PaymentMethod.BKASH,
        items: [{ variantId: variant.id, quantity: 1 }],
      }),
    });
    assert.equal(forbiddenRes.status, 403);

    // Moderator creates confirmed Facebook Inbox order marked as paid with free delivery & 200 BDT discount
    const buyerEmail = makeEmail("fb-buyer");
    const createOrderRes = await fetch(`${baseUrl}/orders/admin`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${moderator.token}`,
      },
      body: JSON.stringify({
        customerName: "Farhan Ahmed",
        customerEmail: buyerEmail,
        customerPhone: "01711223344",
        deliveryZone: DeliveryZone.INSIDE_DHAKA,
        shippingAddress: {
          division: "Dhaka",
          district: "Dhaka",
          area: "Banani",
          street: "House 24, Road 11, Banani",
        },
        paymentMethod: PaymentMethod.BKASH,
        markAsPaid: true,
        customerTransactionRef: "TRX998877",
        freeDelivery: true,
        discountAmount: 200,
        initialStatus: OrderStatus.CONFIRMED,
        internalNote: "Facebook Messenger campaign order",
        items: [{ variantId: variant.id, quantity: 2 }],
      }),
    });
    assert.equal(createOrderRes.status, 201);
    const orderJson = (await createOrderRes.json()) as {
      data: {
        order: {
          id: string;
          orderNumber: string;
          status: string;
          subtotalAmount: string;
          discountAmount: string;
          deliveryCharge: string;
          freeDeliveryApplied: boolean;
          totalAmount: string;
          payment: { status: string; amount: string } | null;
        };
      };
    };

    const createdOrder = orderJson.data.order;
    assert.equal(createdOrder.status, OrderStatus.CONFIRMED);
    assert.ok(createdOrder.payment);
    assert.equal(createdOrder.payment.status, PaymentStatus.PAID);
    assert.equal(createdOrder.subtotalAmount, "3600.00");
    assert.equal(createdOrder.discountAmount, "200.00");
    assert.equal(createdOrder.deliveryCharge, "0.00");
    assert.equal(createdOrder.freeDeliveryApplied, true);
    assert.equal(createdOrder.totalAmount, "3400.00");

    // Verify customer user account auto-created ACTIVE
    const createdBuyer = await prisma.user.findUnique({ where: { email: buyerEmail } });
    assert.ok(createdBuyer);
    assert.equal(createdBuyer.status, UserStatus.ACTIVE);

    // Verify inventory decremented and salesCount incremented
    const updatedInv = await prisma.inventory.findUnique({
      where: { variantId: variant.id },
    });
    assert.ok(updatedInv);
    assert.equal(updatedInv.reservedQuantity, 2);

    const updatedProd = await prisma.product.findUnique({
      where: { id: product.id },
    });
    assert.ok(updatedProd);
    assert.equal(updatedProd.salesCount, 2);
  });

  it("excludes RETURNED orders from revenue, warns on missing COGS, and computes Net Profit & Marketing ROAS", async () => {
    const admin = await createAccountAndLogin(UserRole.ADMIN, "pnl-admin");
    const costed = await createTestVariant("costed", "2000", "1200", 10);
    const uncosted = await createTestVariant("uncosted", "1000", null, 10);

    // 1. Place paid costed order (2000 * 2 = 4000, cost = 2400)
    const order1Res = await fetch(`${baseUrl}/orders/admin`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${admin.token}`,
      },
      body: JSON.stringify({
        customerName: "Pnl Buyer 1",
        customerEmail: makeEmail("pnl1"),
        customerPhone: "01811223344",
        deliveryZone: DeliveryZone.INSIDE_DHAKA,
        shippingAddress: {
          division: "Dhaka",
          district: "Dhaka",
          street: "House 10, Gulshan 1",
        },
        paymentMethod: PaymentMethod.BKASH,
        markAsPaid: true,
        freeDelivery: true,
        initialStatus: OrderStatus.CONFIRMED,
        items: [{ variantId: costed.variant.id, quantity: 2 }],
      }),
    });
    assert.equal(order1Res.status, 201);

    // 2. Place paid uncosted order (1000 * 1 = 1000, missing costPrice)
    const order2Res = await fetch(`${baseUrl}/orders/admin`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${admin.token}`,
      },
      body: JSON.stringify({
        customerName: "Pnl Buyer 2",
        customerEmail: makeEmail("pnl2"),
        customerPhone: "01811223345",
        deliveryZone: DeliveryZone.INSIDE_DHAKA,
        shippingAddress: {
          division: "Dhaka",
          district: "Dhaka",
          street: "House 11, Gulshan 2",
        },
        paymentMethod: PaymentMethod.COD,
        freeDelivery: true,
        initialStatus: OrderStatus.CONFIRMED,
        items: [{ variantId: uncosted.variant.id, quantity: 1 }],
      }),
    });
    assert.equal(order2Res.status, 201);

    // 3. Place order that will later be marked RETURNED (2000 * 1 = 2000)
    const order3Res = await fetch(`${baseUrl}/orders/admin`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${admin.token}`,
      },
      body: JSON.stringify({
        customerName: "Returned Buyer",
        customerEmail: makeEmail("pnl-ret"),
        customerPhone: "01811223346",
        deliveryZone: DeliveryZone.INSIDE_DHAKA,
        shippingAddress: {
          division: "Dhaka",
          district: "Dhaka",
          street: "House 12, Uttara",
        },
        paymentMethod: PaymentMethod.COD,
        freeDelivery: true,
        initialStatus: OrderStatus.CONFIRMED,
        items: [{ variantId: costed.variant.id, quantity: 1 }],
      }),
    });
    assert.equal(order3Res.status, 201);
    const order3Json = (await order3Res.json()) as {
      data: { order: { id: string } };
    };

    // Record marketing expense (500 BDT)
    const expRes = await fetch(`${baseUrl}/expenses`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${admin.token}`,
      },
      body: JSON.stringify({
        title: `${TEST_EXPENSE_PREFIX}Google Search Ads`,
        category: ExpenseCategory.MARKETING,
        amount: 500,
      }),
    });
    assert.equal(expRes.status, 201);

    // Snapshot financial analytics before return
    const beforeRetRes = await fetch(`${baseUrl}/analytics/financial?range=30d`, {
      headers: { Authorization: `Bearer ${admin.token}` },
    });
    assert.equal(beforeRetRes.status, 200);
    const beforeJson = (await beforeRetRes.json()) as {
      data: {
        financial: {
          summary: {
            grossRevenue: string;
            grossSales: string;
            returnedOrderCount: number;
            uncostedUnits: number;
            costCoveragePercent: number;
            totalExpenses: string;
            marketingExpenses: string;
            estimatedGrossProfit: string;
            estimatedNetProfit: string;
            marketingRoas: number | null;
          };
        };
      };
    };

    const beforeSummary = beforeJson.data.financial.summary;
    assert.ok(beforeSummary.uncostedUnits >= 1);
    assert.ok(beforeSummary.costCoveragePercent < 100);
    assert.ok(Number(beforeSummary.totalExpenses) >= 500);
    assert.ok(Number(beforeSummary.marketingExpenses) >= 500);
    assert.ok(beforeSummary.marketingRoas !== null && beforeSummary.marketingRoas > 0);
    const expectedNet =
      Number(beforeSummary.estimatedGrossProfit) - Number(beforeSummary.totalExpenses);
    assert.ok(Math.abs(Number(beforeSummary.estimatedNetProfit) - expectedNet) < 0.02);

    // Mark Order 3 as RETURNED (must traverse CONFIRMED -> PACKED -> SHIPPED -> RETURNED or check valid transition)
    for (const nextStatus of [
      OrderStatus.PACKED,
      OrderStatus.SHIPPED,
      OrderStatus.RETURNED,
    ]) {
      const stepRes = await fetch(
        `${baseUrl}/orders/admin/${order3Json.data.order.id}/status`,
        {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${admin.token}`,
          },
          body: JSON.stringify({
            status: nextStatus,
            ...(nextStatus === OrderStatus.RETURNED ? { restockOnReturn: true } : {}),
          }),
        },
      );
      assert.equal(stepRes.status, 200);
    }

    // Re-check financial analytics: RETURNED order must be excluded from grossSales & counted in returnedOrderCount
    const afterRetRes = await fetch(`${baseUrl}/analytics/financial?range=30d`, {
      headers: { Authorization: `Bearer ${admin.token}` },
    });
    assert.equal(afterRetRes.status, 200);
    const afterJson = (await afterRetRes.json()) as typeof beforeJson;
    const afterSummary = afterJson.data.financial.summary;

    assert.ok(afterSummary.returnedOrderCount >= beforeSummary.returnedOrderCount + 1);
    assert.ok(Number(afterSummary.grossSales) <= Number(beforeSummary.grossSales) - 2000 + 0.01);
  });
});
