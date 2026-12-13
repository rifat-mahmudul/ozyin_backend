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
  isolateCheckoutBaseline,
} from "./test-isolation.helper.js";

const TEST_EMAIL_SUFFIX = "@chk-test.ozyin.local";
const TEST_SLUG_PREFIX = "test-chk-";
const TEST_SKU_PREFIX = "TEST-CHK-";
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

const extractCookies = (res: Response): Record<string, string> => {
  const jar: Record<string, string> = {};
  for (const header of res.headers.getSetCookie()) {
    const [pair] = header.split(";");
    const eqIndex = pair.indexOf("=");
    if (eqIndex > 0) {
      jar[pair.slice(0, eqIndex).trim()] = pair.slice(eqIndex + 1).trim();
    }
  }
  return jar;
};

const createActiveUserAndLogin = async (tag: string) => {
  const email = makeEmail(tag);
  const passwordHash = await bcrypt.hash(TEST_PASSWORD, 10);
  const user = await prisma.user.create({
    data: {
      name: `Buyer ${tag}`,
      email,
      password: passwordHash,
      role: UserRole.USER,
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

const createProductWithVariant = async (options: {
  tag: string;
  price: string;
  costPrice?: string;
  quantity: number;
}) => {
  const cat = await prisma.category.create({
    data: {
      name: `Chk Cat ${options.tag}`,
      slug: `${TEST_SLUG_PREFIX}cat-${options.tag}-${Date.now()}`,
    },
  });

  const product = await prisma.product.create({
    data: {
      name: `Chk Gadget ${options.tag}`,
      slug: `${TEST_SLUG_PREFIX}prod-${options.tag}-${Date.now()}`,
      status: ProductStatus.ACTIVE,
      categoryId: cat.id,
      variants: {
        create: {
          name: "Standard",
          sku: `${TEST_SKU_PREFIX}${options.tag}-${Date.now()}`,
          price: options.price,
          costPrice: options.costPrice ?? "1000.00",
          isDefault: true,
          inventory: {
            create: {
              quantity: options.quantity,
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

describe("Cart, Addresses, Guest/Logged-in Checkout & Orders Security Suite", () => {
  before(async () => {
    restoreBaseline = await isolateCheckoutBaseline();
    mock.method(
      otpDeliveryService,
      "sendOtp",
      async (_channel: OtpChannel, input: OtpDeliveryInput) => {
        sentOtps.push(input);
      },
    );

    server = app.listen(0);
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}/api/v1`;
  });

  beforeEach(async () => {
    sentOtps = [];
    await cleanupTestData();
  });

  after(async () => {
    mock.restoreAll();
    try {
      await cleanupTestData();
      if (restoreBaseline) await restoreBaseline();
    } finally {
      if (server) {
        server.closeAllConnections?.();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
      await prisma.$disconnect();
    }
  });

  it("supports guest cart, login cart merge, and live backend price recalculation", async () => {
    const variant = await createProductWithVariant({
      tag: "cart",
      price: "1900.00",
      quantity: 10,
    });

    // Guest adds 2 items
    const addRes = await fetch(`${baseUrl}/cart/items`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ variantId: variant.id, quantity: 2 }),
    });
    assert.equal(addRes.status, 200);
    const cookies = extractCookies(addRes);
    assert.ok(cookies.OZYIN_cart_token);
    const addJson = (await addRes.json()) as {
      data: { cart: { subtotal: string; itemCount: number } };
    };
    assert.equal(addJson.data.cart.subtotal, "3800.00");
    assert.equal(addJson.data.cart.itemCount, 2);

    // User logs in and merges guest cart
    const { token } = await createActiveUserAndLogin("merge");
    const mergeRes = await fetch(`${baseUrl}/cart/merge`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
        Cookie: `OZYIN_cart_token=${cookies.OZYIN_cart_token}`,
      },
    });
    assert.equal(mergeRes.status, 200);
    const mergeJson = (await mergeRes.json()) as {
      data: { cart: { subtotal: string; itemCount: number } };
    };
    assert.equal(mergeJson.data.cart.subtotal, "3800.00");

    // Admin updates variant price -> cart reflects live price
    await prisma.productVariant.update({
      where: { id: variant.id },
      data: { price: "2100.00" },
    });

    const getRes = await fetch(`${baseUrl}/cart`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const getJson = (await getRes.json()) as {
      data: { cart: { subtotal: string } };
    };
    assert.equal(getJson.data.cart.subtotal, "4200.00");
  });

  it("allows guest checkout without pre-existing account, requires OTP, creates order & activates user", async () => {
    const variant = await createProductWithVariant({
      tag: "guest",
      price: "1900.00",
      costPrice: "1200.00",
      quantity: 5,
    });
    const guestEmail = makeEmail("guestbuyer");

    // Guest adds to cart
    const addRes = await fetch(`${baseUrl}/cart/items`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ variantId: variant.id, quantity: 1 }),
    });
    const cartCookies = extractCookies(addRes);

    // Guest initiates checkout (no account exists yet)
    const initRes = await fetch(`${baseUrl}/checkout/initiate`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `OZYIN_cart_token=${cartCookies.OZYIN_cart_token}`,
      },
      body: JSON.stringify({
        customer: {
          name: "Rifat Guest",
          email: guestEmail,
          phone: "+880 1999-223344",
        },
        shippingAddress: {
          fullName: "Rifat Guest",
          phone: "01999223344",
          division: "Dhaka",
          district: "Dhaka",
          area: "Mirpur",
          street: "Road 10, House 4",
        },
        deliveryZone: DeliveryZone.INSIDE_DHAKA,
        paymentMethod: PaymentMethod.COD,
      }),
    });

    assert.equal(initRes.status, 201);
    const initJson = (await initRes.json()) as {
      data: {
        checkoutSessionId: string;
        summary: {
          subtotalAmount: string;
          deliveryCharge: string;
          totalAmount: string;
        };
        verification: { challengeId: string; otp?: string };
      };
    };

    assert.equal(initJson.data.summary.subtotalAmount, "1900.00");
    assert.equal(initJson.data.summary.deliveryCharge, "60.00");
    assert.equal(initJson.data.summary.totalAmount, "1960.00");
    assert.equal(initJson.data.verification.otp, undefined);

    assert.equal(sentOtps.length, 1);
    assert.equal(sentOtps[0].purpose, OtpPurpose.CHECKOUT_VERIFICATION);

    // Confirm checkout with OTP
    const confirmRes = await fetch(
      `${baseUrl}/checkout/${initJson.data.checkoutSessionId}/confirm`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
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
          orderNumber: string;
          status: OrderStatus;
          totalAmount: string;
          payment: { status: PaymentStatus; method: PaymentMethod };
          items: Array<{ costPrice?: string; unitPrice: string }>;
        };
      };
    };

    assert.ok(confirmJson.data.order.orderNumber.startsWith("OZY-"));
    assert.equal(confirmJson.data.order.status, OrderStatus.PENDING);
    assert.equal(confirmJson.data.order.totalAmount, "1960.00");
    assert.equal(confirmJson.data.order.payment.status, PaymentStatus.UNPAID);
    assert.equal(confirmJson.data.order.items[0].costPrice, undefined);

    // Guest account activated upon successful checkout OTP
    const createdUser = await prisma.user.findUnique({
      where: { email: guestEmail },
    });
    assert.equal(createdUser?.status, UserStatus.ACTIVE);
    assert.ok(createdUser?.emailVerifiedAt);

    // Stock reserved (5 on hand, 1 reserved)
    const inv = await prisma.inventory.findUnique({
      where: { variantId: variant.id },
    });
    assert.equal(inv?.reservedQuantity, 1);

    // Guest cart cleared
    const cartAfterRes = await fetch(`${baseUrl}/cart`, {
      headers: { Cookie: `OZYIN_cart_token=${cartCookies.OZYIN_cart_token}` },
    });
    const cartAfterJson = (await cartAfterRes.json()) as {
      data: { cart: { itemCount: number } };
    };
    assert.equal(cartAfterJson.data.cart.itemCount, 0);

    // Re-confirming completed session fails -> 409
    const dupConfirm = await fetch(
      `${baseUrl}/checkout/${initJson.data.checkoutSessionId}/confirm`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          challengeId: initJson.data.verification.challengeId,
          otp: sentOtps[0].otp,
        }),
      },
    );
    assert.equal(dupConfirm.status, 409);
  });

  it("requires OTP for logged-in customer, uses saved address, and keeps manual bKash payment PENDING", async () => {
    const { token } = await createActiveUserAndLogin("logged");
    const otherUser = await createActiveUserAndLogin("other");
    const variant = await createProductWithVariant({
      tag: "logged",
      price: "1500.00",
      quantity: 5,
    });

    // Save address
    const addrRes = await fetch(`${baseUrl}/addresses`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        fullName: "Logged Buyer",
        phone: "01711223344",
        division: "Chattogram",
        district: "Chattogram",
        street: "Agrabad C/A Road 2",
        isDefault: true,
      }),
    });
    assert.equal(addrRes.status, 201);
    const addrJson = (await addrRes.json()) as {
      data: { address: { id: string } };
    };

    // Initiate checkout with OUTSIDE_DHAKA + BKASH screenshot & TxRef
    const initRes = await fetch(`${baseUrl}/checkout/initiate`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        idempotencyKey: `idem-logged-${Date.now()}`,
        addressId: addrJson.data.address.id,
        deliveryZone: DeliveryZone.OUTSIDE_DHAKA,
        paymentMethod: PaymentMethod.BKASH,
        customerTransactionRef: "BKX9876543",
        paymentScreenshotUrl: "https://res.cloudinary.com/demo/image/upload/proof.png",
        items: [{ variantId: variant.id, quantity: 2 }],
      }),
    });
    assert.equal(initRes.status, 201);
    const initJson = (await initRes.json()) as {
      data: {
        checkoutSessionId: string;
        summary: { deliveryCharge: string; totalAmount: string };
        verification: { challengeId: string };
      };
    };
    assert.equal(initJson.data.summary.deliveryCharge, "120.00");
    assert.equal(initJson.data.summary.totalAmount, "3120.00");

    // Wrong OTP fails with 401
    const wrongOtp = sentOtps[0].otp === "000000" ? "111111" : "000000";
    const badConfirm = await fetch(
      `${baseUrl}/checkout/${initJson.data.checkoutSessionId}/confirm`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          challengeId: initJson.data.verification.challengeId,
          otp: wrongOtp,
        }),
      },
    );
    assert.equal(badConfirm.status, 401);

    // Valid OTP confirms order, payment stays PENDING (never auto-PAID!)
    const goodConfirm = await fetch(
      `${baseUrl}/checkout/${initJson.data.checkoutSessionId}/confirm`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          challengeId: initJson.data.verification.challengeId,
          otp: sentOtps[0].otp,
        }),
      },
    );
    assert.equal(goodConfirm.status, 201);
    const orderJson = (await goodConfirm.json()) as {
      data: {
        order: {
          orderNumber: string;
          payment: { status: PaymentStatus; customerTransactionRef: string };
        };
      };
    };
    assert.equal(orderJson.data.order.payment.status, PaymentStatus.PENDING);
    assert.equal(
      orderJson.data.order.payment.customerTransactionRef,
      "BKX9876543",
    );

    // Owner can view order; other user cannot
    const myOrderRes = await fetch(
      `${baseUrl}/orders/my/${orderJson.data.order.orderNumber}`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    assert.equal(myOrderRes.status, 200);

    const otherOrderRes = await fetch(
      `${baseUrl}/orders/my/${orderJson.data.order.orderNumber}`,
      { headers: { Authorization: `Bearer ${otherUser.token}` } },
    );
    assert.equal(otherOrderRes.status, 404);
  });

  it("blocks cross-checkout OTP transfer and prevents concurrent oversell & duplicate order race", async () => {
    const buyerA = await createActiveUserAndLogin("raceA");
    const buyerB = await createActiveUserAndLogin("raceB");
    const variant = await createProductWithVariant({
      tag: "race",
      price: "1000.00",
      quantity: 1,
    });

    const addressPayload = {
      fullName: "Race Buyer",
      phone: "01811000222",
      division: "Dhaka",
      district: "Dhaka",
      street: "Dhanmondi 27",
    };

    const initA = await fetch(`${baseUrl}/checkout/initiate`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${buyerA.token}`,
      },
      body: JSON.stringify({
        shippingAddress: addressPayload,
        deliveryZone: DeliveryZone.INSIDE_DHAKA,
        paymentMethod: PaymentMethod.COD,
        items: [{ variantId: variant.id, quantity: 1 }],
      }),
    });
    const jsonA = (await initA.json()) as {
      data: { checkoutSessionId: string; verification: { challengeId: string } };
    };
    const otpA = sentOtps[0].otp;

    const initB = await fetch(`${baseUrl}/checkout/initiate`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${buyerB.token}`,
      },
      body: JSON.stringify({
        shippingAddress: addressPayload,
        deliveryZone: DeliveryZone.INSIDE_DHAKA,
        paymentMethod: PaymentMethod.COD,
        items: [{ variantId: variant.id, quantity: 1 }],
      }),
    });
    const jsonB = (await initB.json()) as {
      data: { checkoutSessionId: string; verification: { challengeId: string } };
    };
    const otpB = sentOtps[1].otp;

    // Cross-checkout OTP attempt: OTP from A cannot authorize checkout B
    const crossRes = await fetch(
      `${baseUrl}/checkout/${jsonB.data.checkoutSessionId}/confirm`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${buyerB.token}`,
        },
        body: JSON.stringify({
          challengeId: jsonA.data.verification.challengeId,
          otp: otpA,
        }),
      },
    );
    assert.equal(crossRes.status, 401);

    // Simultaneous confirm for the last 1 unit in stock -> only ONE order can succeed
    const raceResults = await Promise.all([
      fetch(`${baseUrl}/checkout/${jsonA.data.checkoutSessionId}/confirm`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${buyerA.token}`,
        },
        body: JSON.stringify({
          challengeId: jsonA.data.verification.challengeId,
          otp: otpA,
        }),
      }),
      fetch(`${baseUrl}/checkout/${jsonB.data.checkoutSessionId}/confirm`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${buyerB.token}`,
        },
        body: JSON.stringify({
          challengeId: jsonB.data.verification.challengeId,
          otp: otpB,
        }),
      }),
    ]);

    const statuses = raceResults.map((r) => r.status).sort();
    assert.deepEqual(statuses, [201, 409]);
  });
});
