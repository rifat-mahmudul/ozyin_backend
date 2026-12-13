import { after, before, beforeEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { AddressInfo } from "node:net";
import bcrypt from "bcryptjs";

import app from "../src/app/app.js";
import { env } from "../src/config/env.config.js";
import {
  DeliveryZone,
  OrderStatus,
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
  isolateCheckoutBaseline,
} from "./test-isolation.helper.js";

const TEST_EMAIL_SUFFIX = "@bkash-sms-test.ozyin.local";
const TEST_SLUG_PREFIX = "test-bkash-";
const TEST_SKU_PREFIX = "TEST-BKS-";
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

const createUserAndLogin = async (role: UserRole, tag: string) => {
  const email = makeEmail(tag);
  const passwordHash = await bcrypt.hash(TEST_PASSWORD, 10);
  const phone = `018${Math.floor(10000000 + Math.random() * 89999999)}`;
  const user = await prisma.user.create({
    data: {
      name: `${role} ${tag}`,
      email,
      phone,
      password: passwordHash,
      role,
      status: UserStatus.ACTIVE,
      emailVerifiedAt: new Date(),
    },
  });

  const { body } = await completeLoginWithOtpViaHttp(baseUrl, {
    email,
    password: TEST_PASSWORD,
  });
  return { user, token: body.data!.accessToken! };
};

const createVariant = async (tag: string, price = "1500.00") => {
  const category = await prisma.category.create({
    data: {
      name: `Cat ${tag}`,
      slug: `${TEST_SLUG_PREFIX}cat-${tag.toLowerCase()}-${Date.now()}`,
      isActive: true,
    },
  });

  const product = await prisma.product.create({
    data: {
      name: `Gear ${tag}`,
      slug: `${TEST_SLUG_PREFIX}prod-${tag.toLowerCase()}-${Date.now()}`,
      categoryId: category.id,
      status: ProductStatus.ACTIVE,
    },
  });

  const variant = await prisma.productVariant.create({
    data: {
      productId: product.id,
      name: "Default",
      sku: `${TEST_SKU_PREFIX}${tag.toUpperCase()}-${Date.now()}`,
      price,
      isDefault: true,
      isActive: true,
      inventory: {
        create: {
          quantity: 10,
          reservedQuantity: 0,
          trackInventory: true,
        },
      },
    },
  });

  return variant;
};

describe("bKash Tokenized Checkout & SMS Integration Tests", () => {
  const mutableEnv = env as Record<string, unknown>;
  let prevEnvSnapshot: Record<string, unknown>;
  let prevFetch: typeof globalThis.fetch;

  before(async () => {
    restoreBaseline = await isolateCheckoutBaseline();
    await cleanupTestData();

    prevEnvSnapshot = {
      BKASH_ENABLED: mutableEnv.BKASH_ENABLED,
      BKASH_SANDBOX: mutableEnv.BKASH_SANDBOX,
      BKASH_BASE_URL_RESOLVED: mutableEnv.BKASH_BASE_URL_RESOLVED,
      BKASH_APP_KEY: mutableEnv.BKASH_APP_KEY,
      BKASH_APP_SECRET: mutableEnv.BKASH_APP_SECRET,
      BKASH_USERNAME: mutableEnv.BKASH_USERNAME,
      BKASH_PASSWORD: mutableEnv.BKASH_PASSWORD,
      SMS_OTP_ENABLED: mutableEnv.SMS_OTP_ENABLED,
      SMS_ORDER_UPDATES_ENABLED: mutableEnv.SMS_ORDER_UPDATES_ENABLED,
      SMS_PROVIDER: mutableEnv.SMS_PROVIDER,
      SMS_API_KEY: mutableEnv.SMS_API_KEY,
      SMS_SENDER_ID: mutableEnv.SMS_SENDER_ID,
    };
    prevFetch = globalThis.fetch;

    mock.method(otpDeliveryService, "sendOtp", async (_channel: unknown, input: OtpDeliveryInput) => {
      sentOtps.push(input);
    });

    await new Promise<void>((resolve) => {
      server = app.listen(0, () => {
        const addr = server.address() as AddressInfo;
        baseUrl = `http://127.0.0.1:${addr.port}/api/v1`;
        resolve();
      });
    });
  });

  beforeEach(() => {
    sentOtps = [];
    mutableEnv.BKASH_ENABLED = true;
    mutableEnv.BKASH_SANDBOX = true;
    mutableEnv.BKASH_BASE_URL_RESOLVED =
      "https://tokenized.sandbox.bka.sh/v1.2.0-beta";
    mutableEnv.BKASH_APP_KEY = "test_app_key";
    mutableEnv.BKASH_APP_SECRET = "test_app_secret";
    mutableEnv.BKASH_USERNAME = "test_user";
    mutableEnv.BKASH_PASSWORD = "test_password";
    mutableEnv.SMS_OTP_ENABLED = true;
    mutableEnv.SMS_ORDER_UPDATES_ENABLED = true;
    mutableEnv.SMS_PROVIDER = "bulksmsbd";
    mutableEnv.SMS_API_KEY = "test_sms_key";
    mutableEnv.SMS_SENDER_ID = "OZYIN";
  });

  after(async () => {
    globalThis.fetch = prevFetch;
    Object.assign(mutableEnv, prevEnvSnapshot);
    await cleanupTestData();
    if (restoreBaseline) {
      await restoreBaseline();
    }
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
    mock.restoreAll();
  });

  it("creates, executes, guards amount/paymentID tampering, and reconciles bKash payments", async () => {
    const admin = await createUserAndLogin(UserRole.ADMIN, "bks-admin");
    const buyer = await createUserAndLogin(UserRole.USER, "bks-buyer");
    const variant = await createVariant("MAIN");

    // 1. Place OTP-verified BKASH order (returns bkashPayToken cleanly)
    const initRes = await prevFetch(`${baseUrl}/checkout/initiate`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${buyer.token}`,
      },
      body: JSON.stringify({
        deliveryZone: DeliveryZone.INSIDE_DHAKA,
        paymentMethod: PaymentMethod.BKASH,
        items: [{ variantId: variant.id, quantity: 1 }],
        shippingAddress: {
          fullName: "bKash Tester",
          phone: "01711223344",
          division: "Dhaka",
          district: "Dhaka",
          street: "Road 12, Banani",
        },
      }),
    });
    assert.equal(initRes.status, 201);
    const initJson = (await initRes.json()) as {
      data: {
        checkoutSessionId: string;
        verification: { challengeId: string };
      };
    };

    const confirmRes = await prevFetch(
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
        order: {
          id: string;
          orderNumber: string;
          totalAmount: string;
          bkashPayToken?: string;
          payment?: { id: string; method: string; status: string };
        };
      };
    };
    const order = confirmJson.data.order;
    assert.ok(order.bkashPayToken, "Expected signed bkashPayToken");

    let mockedPaymentCounter = 1;
    let executeAmountOverride: string | null = null;
    const paymentIdToInvoice = new Map<string, string>();
    const smsCalls: string[] = [];

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();

      if (url.startsWith("http://127.0.0.1")) {
        return prevFetch(input, init);
      }

      if (url.includes("bulksmsbd.net")) {
        smsCalls.push(String(init?.body ?? ""));
        return new Response(JSON.stringify({ response_code: "202" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }

      if (url.endsWith("/tokenized/checkout/token/grant")) {
        return new Response(
          JSON.stringify({
            statusCode: "0000",
            id_token: "bkash_id_token_demo",
            refresh_token: "bkash_refresh_demo",
            expires_in: 3600,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      if (url.endsWith("/tokenized/checkout/create")) {
        const parsed = JSON.parse(String(init?.body ?? "{}")) as {
          merchantInvoiceNumber?: string;
        };
        const paymentID = `TR0011TEST_${mockedPaymentCounter++}`;
        paymentIdToInvoice.set(
          paymentID,
          parsed.merchantInvoiceNumber ?? order.orderNumber,
        );
        return new Response(
          JSON.stringify({
            statusCode: "0000",
            paymentID,
            bkashURL: `https://sandbox.bka.sh/pay/${paymentID}`,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      if (url.endsWith("/tokenized/checkout/execute")) {
        const parsed = JSON.parse(String(init?.body ?? "{}")) as {
          paymentID: string;
        };
        return new Response(
          JSON.stringify({
            statusCode: "0000",
            paymentID: parsed.paymentID,
            trxID: "9AB123XYZ",
            transactionStatus: "Completed",
            amount: executeAmountOverride ?? order.totalAmount,
            currency: "BDT",
            merchantInvoiceNumber:
              paymentIdToInvoice.get(parsed.paymentID) ?? order.orderNumber,
            customerMsisdn: "01711223344",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      if (url.endsWith("/tokenized/checkout/payment/status")) {
        const parsed = JSON.parse(String(init?.body ?? "{}")) as {
          paymentID: string;
        };
        return new Response(
          JSON.stringify({
            statusCode: "0000",
            paymentID: parsed.paymentID,
            trxID: "SYNC999TRX",
            transactionStatus: "Completed",
            amount: order.totalAmount,
            currency: "BDT",
            merchantInvoiceNumber:
              paymentIdToInvoice.get(parsed.paymentID) ?? order.orderNumber,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      return prevFetch(input, init);
    }) as typeof globalThis.fetch;

    // 2. Create bKash payment URL using signed guest/order token
    const createRes = await prevFetch(`${baseUrl}/payments/bkash/create`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        orderNumber: order.orderNumber,
        token: order.bkashPayToken,
      }),
    });
    assert.equal(createRes.status, 200);
    const createJson = (await createRes.json()) as {
      data: { paymentID: string; bkashURL: string; amount: string };
    };
    assert.ok(createJson.data.bkashURL.includes(createJson.data.paymentID));
    assert.equal(createJson.data.amount, order.totalAmount);

    // 3. Mismatched paymentID rejected with 409 Conflict
    const mismatchRes = await prevFetch(`${baseUrl}/payments/bkash/execute`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        paymentID: "WRONG_PAYMENT_ID",
        orderNumber: order.orderNumber,
        token: order.bkashPayToken,
      }),
    });
    assert.equal(mismatchRes.status, 409);

    // 4. Tampered gateway amount rejected with 409 Conflict
    executeAmountOverride = "10.00";
    const tamperRes = await prevFetch(`${baseUrl}/payments/bkash/execute`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        paymentID: createJson.data.paymentID,
        orderNumber: order.orderNumber,
        token: order.bkashPayToken,
      }),
    });
    assert.equal(tamperRes.status, 409);

    // 5. Valid Execute marks Payment PAID, transitions Order CONFIRMED, and triggers SMS
    executeAmountOverride = null;
    const execRes = await prevFetch(`${baseUrl}/payments/bkash/execute`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        paymentID: createJson.data.paymentID,
        orderNumber: order.orderNumber,
        token: order.bkashPayToken,
      }),
    });
    assert.equal(execRes.status, 200);
    const execJson = (await execRes.json()) as {
      data: { trxID: string; paymentStatus: string; orderStatus: string };
    };
    assert.equal(execJson.data.trxID, "9AB123XYZ");
    assert.equal(execJson.data.paymentStatus, PaymentStatus.PAID);
    assert.equal(execJson.data.orderStatus, OrderStatus.CONFIRMED);

    // 6. Idempotent repeat execute succeeds cleanly
    const repeatRes = await prevFetch(`${baseUrl}/payments/bkash/execute`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        paymentID: createJson.data.paymentID,
        orderNumber: order.orderNumber,
        token: order.bkashPayToken,
      }),
    });
    assert.equal(repeatRes.status, 200);
    const repeatJson = (await repeatRes.json()) as {
      data: { alreadyPaid: boolean };
    };
    assert.equal(repeatJson.data.alreadyPaid, true);

    // 6b. Cross-order paymentID replay before /bkash/create is blocked with 409 Conflict
    const initReplayOrder = await prevFetch(`${baseUrl}/checkout/initiate`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${buyer.token}`,
      },
      body: JSON.stringify({
        deliveryZone: DeliveryZone.INSIDE_DHAKA,
        paymentMethod: PaymentMethod.BKASH,
        items: [{ variantId: variant.id, quantity: 1 }],
        shippingAddress: {
          fullName: "Replay Guard",
          phone: "01711223344",
          division: "Dhaka",
          district: "Dhaka",
          street: "Road 12, Banani",
        },
      }),
    });
    const initReplayJson = (await initReplayOrder.json()) as {
      data: { checkoutSessionId: string; verification: { challengeId: string } };
    };
    const confirmReplayOrder = await prevFetch(
      `${baseUrl}/checkout/${initReplayJson.data.checkoutSessionId}/confirm`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${buyer.token}`,
        },
        body: JSON.stringify({
          challengeId: initReplayJson.data.verification.challengeId,
          otp: sentOtps[sentOtps.length - 1].otp,
        }),
      },
    );
    const confirmReplayJson = (await confirmReplayOrder.json()) as {
      data: { order: { orderNumber: string; bkashPayToken?: string } };
    };
    const replayAttempt = await prevFetch(`${baseUrl}/payments/bkash/execute`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        paymentID: createJson.data.paymentID,
        orderNumber: confirmReplayJson.data.order.orderNumber,
        token: confirmReplayJson.data.order.bkashPayToken,
      }),
    });
    assert.equal(replayAttempt.status, 409);

    // 7. Admin Test SMS endpoint works with string response_code "202"
    const testSmsRes = await prevFetch(`${baseUrl}/settings/test-sms`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${admin.token}`,
      },
      body: JSON.stringify({
        phone: "01831794709",
        message: "OZYIN Gateway Verification",
      }),
    });
    assert.equal(testSmsRes.status, 200);
    assert.ok(smsCalls.length >= 1, "Expected BulkSMSBD HTTP call");

    // 8. Admin live query reconciliation test on an interrupted order
    const initRes2 = await prevFetch(`${baseUrl}/checkout/initiate`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${buyer.token}`,
      },
      body: JSON.stringify({
        deliveryZone: DeliveryZone.INSIDE_DHAKA,
        paymentMethod: PaymentMethod.BKASH,
        items: [{ variantId: variant.id, quantity: 1 }],
        shippingAddress: {
          fullName: "bKash Sync Tester",
          phone: "01711223344",
          division: "Dhaka",
          district: "Dhaka",
          street: "Road 12, Banani",
        },
      }),
    });
    const initJson2 = (await initRes2.json()) as {
      data: {
        checkoutSessionId: string;
        verification: { challengeId: string };
      };
    };
    const confirmRes2 = await prevFetch(
      `${baseUrl}/checkout/${initJson2.data.checkoutSessionId}/confirm`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${buyer.token}`,
        },
        body: JSON.stringify({
          challengeId: initJson2.data.verification.challengeId,
          otp: sentOtps[sentOtps.length - 1].otp,
        }),
      },
    );
    const confirmJson2 = (await confirmRes2.json()) as {
      data: {
        order: {
          orderNumber: string;
          payment: { id: string };
        };
      };
    };
    const order2 = confirmJson2.data.order;

    await prevFetch(`${baseUrl}/payments/bkash/create`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${buyer.token}`,
      },
      body: JSON.stringify({ orderNumber: order2.orderNumber }),
    });

    await prevFetch(`${baseUrl}/payments/bkash/cancel`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${buyer.token}`,
      },
      body: JSON.stringify({
        orderNumber: order2.orderNumber,
        status: "failure",
      }),
    });

    // Staff hits Sync to recover completed transaction via live bKash Query API
    const syncRes = await prevFetch(
      `${baseUrl}/payments/${order2.payment.id}/bkash-query`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${admin.token}` },
      },
    );
    assert.equal(syncRes.status, 200);
    const syncJson = (await syncRes.json()) as {
      data: { synced: boolean; trxID: string; paymentStatus: string };
    };
    assert.equal(syncJson.data.synced, true);
    assert.equal(syncJson.data.trxID, "SYNC999TRX");
    assert.equal(syncJson.data.paymentStatus, PaymentStatus.PAID);
  });
});
