import { createHmac, timingSafeEqual } from "node:crypto";
import { env } from "../../config/env.config.js";
import { HTTP_STATUS } from "../../constants/http-status.constants.js";
import {
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
  UserRole,
} from "../../generated/prisma/client.js";
import { logger } from "../../lib/logger.js";
import { prisma } from "../../lib/prisma.js";
import { ApiError } from "../../utils/ApiError.js";
import { recordAuditLog } from "../audit-logs/audit-log.service.js";
import { sendOrderConfirmationEmail } from "../notifications/mailer.service.js";
import { publishRealtimeNotification } from "../notifications/realtime-notification.service.js";
import { sendPaymentConfirmedSms } from "../notifications/sms.service.js";

const BKASH_TOKEN_EXPIRY_BUFFER_MS = 60 * 1000;
const BKASH_ORDER_TOKEN_TTL_MS = 24 * 60 * 60 * 1000;

interface CachedBkashToken {
  idToken: string;
  refreshToken?: string;
  expiresAtMs: number;
}

let cachedToken: CachedBkashToken | null = null;
let inFlightTokenPromise: Promise<string> | null = null;
const inFlightCreateByOrder = new Map<
  string,
  Promise<{
    paymentID: string;
    bkashURL: string;
    amount: string;
    currency: string;
    orderNumber: string;
    chargeType: BkashChargeType;
  }>
>();

export type BkashChargeType = "FULL_ORDER" | "DELIVERY_CHARGE";

interface BkashOrderTokenPayload {
  orderId: string;
  orderNumber: string;
  chargeType: BkashChargeType;
  exp: number;
}

export const isBkashGatewayConfigured = (): boolean =>
  Boolean(
    env.BKASH_ENABLED &&
      env.BKASH_APP_KEY &&
      env.BKASH_APP_SECRET &&
      env.BKASH_USERNAME &&
      env.BKASH_PASSWORD,
  );

export const signBkashOrderToken = (input: {
  orderId: string;
  orderNumber: string;
  chargeType: BkashChargeType;
}): string => {
  const payload: BkashOrderTokenPayload = {
    orderId: input.orderId,
    orderNumber: input.orderNumber,
    chargeType: input.chargeType,
    exp: Date.now() + BKASH_ORDER_TOKEN_TTL_MS,
  };
  const encoded = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sig = createHmac("sha256", env.OTP_SECRET)
    .update(`bkash-order:${encoded}`)
    .digest("base64url");
  return `${encoded}.${sig}`;
};

export const verifyBkashOrderToken = (
  token: string,
  expectedOrderNumber: string,
): BkashOrderTokenPayload | null => {
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [encoded, providedSig] = parts;
  if (!encoded || !providedSig) return null;

  const expectedSig = createHmac("sha256", env.OTP_SECRET)
    .update(`bkash-order:${encoded}`)
    .digest("base64url");

  const a = Buffer.from(providedSig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return null;
  }

  try {
    const decoded = JSON.parse(
      Buffer.from(encoded, "base64url").toString("utf8"),
    ) as BkashOrderTokenPayload;
    if (
      !decoded ||
      decoded.orderNumber !== expectedOrderNumber ||
      typeof decoded.exp !== "number" ||
      decoded.exp < Date.now()
    ) {
      return null;
    }
    return decoded;
  } catch {
    return null;
  }
};

interface BkashGrantTokenResponse {
  statusCode?: string;
  statusMessage?: string;
  id_token?: string;
  refresh_token?: string;
  expires_in?: number | string;
}

interface BkashCreatePaymentResponse {
  statusCode?: string;
  statusMessage?: string;
  paymentID?: string;
  bkashURL?: string;
  amount?: string;
  currency?: string;
  merchantInvoiceNumber?: string;
}

interface BkashExecuteOrQueryResponse {
  statusCode?: string;
  statusMessage?: string;
  paymentID?: string;
  trxID?: string;
  transactionStatus?: string;
  amount?: string;
  currency?: string;
  merchantInvoiceNumber?: string;
  customerMsisdn?: string;
  paymentExecuteTime?: string;
}

const requestGrantOrRefreshToken = async (
  refreshToken?: string,
): Promise<CachedBkashToken> => {
  const baseUrl = env.BKASH_BASE_URL_RESOLVED;
  const endpoint = refreshToken
    ? `${baseUrl}/tokenized/checkout/token/refresh`
    : `${baseUrl}/tokenized/checkout/token/grant`;

  const res = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
      username: env.BKASH_USERNAME!,
      password: env.BKASH_PASSWORD!,
    },
    body: JSON.stringify({
      app_key: env.BKASH_APP_KEY!,
      app_secret: env.BKASH_APP_SECRET!,
      ...(refreshToken ? { refresh_token: refreshToken } : {}),
    }),
    signal: AbortSignal.timeout(15000),
  });

  const data = (await res.json().catch(() => null)) as
    | BkashGrantTokenResponse
    | null;

  if (!res.ok || !data?.id_token) {
    if (refreshToken) {
      return requestGrantOrRefreshToken(undefined);
    }
    logger.error({ status: res.status, data }, "bKash token grant failed");
    throw new ApiError(
      HTTP_STATUS.SERVICE_UNAVAILABLE,
      data?.statusMessage || "Unable to authenticate with bKash gateway.",
    );
  }

  const expiresInSec = Number(data.expires_in ?? 3600);
  return {
    idToken: data.id_token,
    refreshToken: data.refresh_token,
    expiresAtMs: Date.now() + Math.max(120, expiresInSec) * 1000,
  };
};

const getBkashToken = async (forceRefresh = false): Promise<string> => {
  if (!isBkashGatewayConfigured()) {
    throw new ApiError(
      HTTP_STATUS.SERVICE_UNAVAILABLE,
      "bKash online payment gateway is not configured yet.",
    );
  }

  if (
    !forceRefresh &&
    cachedToken &&
    cachedToken.expiresAtMs - BKASH_TOKEN_EXPIRY_BUFFER_MS > Date.now()
  ) {
    return cachedToken.idToken;
  }

  if (inFlightTokenPromise) {
    return inFlightTokenPromise;
  }

  inFlightTokenPromise = (async () => {
    try {
      const next = await requestGrantOrRefreshToken(
        forceRefresh ? undefined : cachedToken?.refreshToken,
      );
      cachedToken = next;
      return next.idToken;
    } finally {
      inFlightTokenPromise = null;
    }
  })();

  return inFlightTokenPromise;
};

const callBkashAuthorized = async <T>(
  path: string,
  payload: Record<string, unknown>,
  timeoutMs = 30000,
): Promise<T> => {
  const run = async (idToken: string) =>
    fetch(`${env.BKASH_BASE_URL_RESOLVED}${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        authorization: idToken,
        "x-app-key": env.BKASH_APP_KEY!,
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs),
    });

  let token = await getBkashToken(false);
  let res = await run(token);

  if (res.status === 401) {
    token = await getBkashToken(true);
    res = await run(token);
  }

  const body = (await res.json().catch(() => null)) as T | null;
  if (!res.ok || !body) {
    throw new ApiError(
      HTTP_STATUS.SERVICE_UNAVAILABLE,
      "bKash gateway returned an unexpected error.",
    );
  }
  return body;
};

const assertOrderAccess = (
  order: { id: string; orderNumber: string; userId: string },
  requesterUserId?: string,
  token?: string,
): BkashOrderTokenPayload | null => {
  const verifiedToken = token
    ? verifyBkashOrderToken(token, order.orderNumber)
    : null;

  if (verifiedToken && verifiedToken.orderId === order.id) {
    return verifiedToken;
  }

  if (requesterUserId && order.userId === requesterUserId) {
    return null;
  }

  throw new ApiError(
    HTTP_STATUS.FORBIDDEN,
    "You do not have permission to access payment for this order.",
  );
};

export const createBkashPaymentForOrder = async (input: {
  orderNumber: string;
  token?: string;
  userId?: string;
}) => {
  if (!isBkashGatewayConfigured()) {
    throw new ApiError(
      HTTP_STATUS.SERVICE_UNAVAILABLE,
      "bKash online payment gateway is not configured yet.",
    );
  }

  const existingInFlight = inFlightCreateByOrder.get(input.orderNumber);
  if (existingInFlight) {
    return existingInFlight;
  }

  const promise = (async () => {
    const order = await prisma.order.findUnique({
      where: { orderNumber: input.orderNumber },
      select: {
        id: true,
        orderNumber: true,
        userId: true,
        status: true,
        customerPhone: true,
        totalAmount: true,
        deliveryCharge: true,
        currency: true,
        payment: {
          select: {
            id: true,
            method: true,
            status: true,
            amount: true,
            customerTransactionRef: true,
            gatewayTransactionId: true,
          },
        },
      },
    });

    if (!order || !order.payment) {
      throw new ApiError(
        HTTP_STATUS.NOT_FOUND,
        "Order payment record not found.",
      );
    }

    const verifiedToken = assertOrderAccess(order, input.userId, input.token);

    if (
      order.status === OrderStatus.CANCELLED ||
      order.status === OrderStatus.RETURNED ||
      order.status === OrderStatus.REFUNDED
    ) {
      throw new ApiError(
        HTTP_STATUS.CONFLICT,
        "Cannot initiate payment for a cancelled or closed order.",
      );
    }

    if (
      order.payment.status === PaymentStatus.PAID ||
      Boolean(order.payment.gatewayTransactionId)
    ) {
      throw new ApiError(HTTP_STATUS.CONFLICT, "This order is already paid.");
    }

    if (
      order.payment.method === PaymentMethod.NAGAD ||
      (order.payment.method === PaymentMethod.COD &&
        verifiedToken?.chargeType !== "DELIVERY_CHARGE" &&
        order.deliveryCharge.lte(0))
    ) {
      throw new ApiError(
        HTTP_STATUS.BAD_REQUEST,
        "bKash payment is not applicable for this payment method.",
      );
    }

    const chargeType: BkashChargeType =
      order.payment.method === PaymentMethod.COD
        ? "DELIVERY_CHARGE"
        : "FULL_ORDER";

    const chargeAmount =
      chargeType === "DELIVERY_CHARGE"
        ? order.deliveryCharge
        : order.payment.amount;

    if (chargeAmount.lte(0)) {
      throw new ApiError(
        HTTP_STATUS.BAD_REQUEST,
        "Payable bKash amount must be greater than zero.",
      );
    }

    // If a prior bKash paymentID exists on this order, verify its live status first so we never orphan a paid session
    if (order.payment.customerTransactionRef) {
      const prevStatus = await callBkashAuthorized<BkashExecuteOrQueryResponse>(
        "/tokenized/checkout/payment/status",
        { paymentID: order.payment.customerTransactionRef },
        15000,
      ).catch(() => null);

      if (
        prevStatus &&
        prevStatus.statusCode === "0000" &&
        prevStatus.transactionStatus?.toLowerCase() === "completed" &&
        prevStatus.trxID
      ) {
        await finalizeCompletedBkashPayment({
          orderId: order.id,
          paymentId: order.payment.id,
          paymentID: order.payment.customerTransactionRef,
          chargeType,
          expectedAmount: Number(chargeAmount.toFixed(2)),
          gatewayData: prevStatus,
        });
        throw new ApiError(
          HTTP_STATUS.CONFLICT,
          "Payment for this order was already completed on bKash.",
        );
      }
    }

    const callbackToken = signBkashOrderToken({
      orderId: order.id,
      orderNumber: order.orderNumber,
      chargeType,
    });

    const callbackURL = `${env.CLIENT_URL.replace(/\/$/, "")}/checkout/bkash/callback?order=${encodeURIComponent(order.orderNumber)}&token=${encodeURIComponent(callbackToken)}`;

    const bkashRes = await callBkashAuthorized<BkashCreatePaymentResponse>(
      "/tokenized/checkout/create",
      {
        mode: "0011",
        payerReference: order.customerPhone,
        callbackURL,
        amount: chargeAmount.toFixed(2),
        currency: "BDT",
        intent: "sale",
        merchantInvoiceNumber: order.orderNumber,
      },
    );

    if (
      bkashRes.statusCode !== "0000" ||
      !bkashRes.paymentID ||
      !bkashRes.bkashURL
    ) {
      logger.error(
        { bkashRes, orderNumber: order.orderNumber },
        "bKash create payment rejected",
      );
      throw new ApiError(
        HTTP_STATUS.SERVICE_UNAVAILABLE,
        bkashRes.statusMessage || "Unable to start bKash payment session.",
      );
    }

    await prisma.payment.update({
      where: { id: order.payment.id },
      data: {
        customerTransactionRef: bkashRes.paymentID,
        status: PaymentStatus.PENDING,
        verificationNote:
          chargeType === "DELIVERY_CHARGE"
            ? `Awaiting bKash advance delivery charge (৳${chargeAmount.toFixed(2)})`
            : "Awaiting bKash online payment completion",
      },
    });

    return {
      paymentID: bkashRes.paymentID,
      bkashURL: bkashRes.bkashURL,
      amount: chargeAmount.toFixed(2),
      currency: "BDT",
      orderNumber: order.orderNumber,
      chargeType,
    };
  })();

  inFlightCreateByOrder.set(input.orderNumber, promise);
  try {
    return await promise;
  } finally {
    inFlightCreateByOrder.delete(input.orderNumber);
  }
};

const finalizeCompletedBkashPayment = async (input: {
  orderId: string;
  paymentId: string;
  paymentID: string;
  chargeType: BkashChargeType;
  expectedAmount: number;
  gatewayData: BkashExecuteOrQueryResponse;
}) => {
  const { gatewayData, expectedAmount } = input;

  if (
    gatewayData.statusCode !== "0000" ||
    gatewayData.transactionStatus?.toLowerCase() !== "completed" ||
    !gatewayData.trxID
  ) {
    throw new ApiError(
      HTTP_STATUS.BAD_REQUEST,
      gatewayData.statusMessage || "bKash payment was not completed.",
    );
  }

  if (
    gatewayData.currency &&
    gatewayData.currency.toUpperCase() !== "BDT"
  ) {
    throw new ApiError(
      HTTP_STATUS.CONFLICT,
      "bKash currency mismatch detected.",
    );
  }

  if (gatewayData.paymentID && gatewayData.paymentID !== input.paymentID) {
    throw new ApiError(
      HTTP_STATUS.CONFLICT,
      "bKash paymentID does not match this payment session.",
    );
  }

  const paidAmount = Number(gatewayData.amount ?? 0);
  if (!Number.isFinite(paidAmount) || Math.abs(paidAmount - expectedAmount) > 0.01) {
    throw new ApiError(
      HTTP_STATUS.CONFLICT,
      "Paid bKash amount does not match the expected order amount.",
    );
  }

  const now = new Date();
  const isFullPayment = input.chargeType === "FULL_ORDER";

  const result = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM orders WHERE id = ${input.orderId}::uuid FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM payments WHERE id = ${input.paymentId}::uuid FOR UPDATE`;

    const currentOrder = await tx.order.findUnique({
      where: { id: input.orderId },
      select: {
        id: true,
        orderNumber: true,
        userId: true,
        status: true,
        deliveryZone: true,
        customerName: true,
        customerEmail: true,
        customerPhone: true,
        shippingAddress: true,
        subtotalAmount: true,
        deliveryCharge: true,
        discountAmount: true,
        couponCode: true,
        offerTitle: true,
        totalAmount: true,
        currency: true,
        items: {
          select: {
            productName: true,
            variantName: true,
            sku: true,
            unitPrice: true,
            quantity: true,
            lineTotal: true,
          },
        },
        payment: {
          select: {
            id: true,
            method: true,
            status: true,
            amount: true,
            currency: true,
            customerTransactionRef: true,
            gatewayTransactionId: true,
          },
        },
      },
    });

    if (!currentOrder || !currentOrder.payment) {
      throw new ApiError(HTTP_STATUS.NOT_FOUND, "Order payment record not found.");
    }

    if (
      gatewayData.merchantInvoiceNumber &&
      gatewayData.merchantInvoiceNumber !== currentOrder.orderNumber
    ) {
      throw new ApiError(
        HTTP_STATUS.CONFLICT,
        "bKash invoice reference does not match this order.",
      );
    }

    if (
      currentOrder.payment.status === PaymentStatus.PAID ||
      Boolean(currentOrder.payment.gatewayTransactionId)
    ) {
      return { alreadyPaid: true, order: currentOrder };
    }

    if (
      currentOrder.status === OrderStatus.CANCELLED ||
      currentOrder.status === OrderStatus.RETURNED ||
      currentOrder.status === OrderStatus.REFUNDED
    ) {
      throw new ApiError(
        HTTP_STATUS.CONFLICT,
        "Order is already cancelled or closed. Contact support if bKash charged your account.",
      );
    }

    const duplicateTrx = await tx.payment.findFirst({
      where: {
        gatewayTransactionId: gatewayData.trxID,
        id: { not: currentOrder.payment.id },
      },
      select: { id: true },
    });
    if (duplicateTrx) {
      throw new ApiError(
        HTTP_STATUS.CONFLICT,
        "This bKash transaction ID has already been linked to another order.",
      );
    }

    const updatedPayment = await tx.payment.update({
      where: { id: currentOrder.payment.id },
      data: {
        status: isFullPayment ? PaymentStatus.PAID : PaymentStatus.PENDING,
        gatewayTransactionId: gatewayData.trxID,
        customerTransactionRef: input.paymentID,
        verifiedAt: now,
        verificationNote: isFullPayment
          ? `Verified via bKash (${gatewayData.customerMsisdn ?? "customer"}) • TrxID: ${gatewayData.trxID}`
          : `Advance delivery charge ৳${paidAmount.toFixed(2)} paid via bKash • TrxID: ${gatewayData.trxID}`,
      },
      select: {
        id: true,
        method: true,
        status: true,
        amount: true,
        currency: true,
        gatewayTransactionId: true,
        customerTransactionRef: true,
      },
    });

    let nextOrderStatus = currentOrder.status;
    if (currentOrder.status === OrderStatus.PENDING) {
      await tx.order.update({
        where: { id: currentOrder.id },
        data: {
          status: OrderStatus.CONFIRMED,
          statusHistory: {
            create: {
              fromStatus: OrderStatus.PENDING,
              toStatus: OrderStatus.CONFIRMED,
              note: `bKash payment verified (TrxID: ${gatewayData.trxID}).`,
              changedById: currentOrder.userId,
            },
          },
        },
      });
      nextOrderStatus = OrderStatus.CONFIRMED;
    }

    return {
      alreadyPaid: false,
      order: {
        ...currentOrder,
        status: nextOrderStatus,
        payment: updatedPayment,
      },
    };
  });

  if (!result.alreadyPaid) {
    const o = result.order;
    const paidStr = expectedAmount.toFixed(2);

    void sendPaymentConfirmedSms({
      to: o.customerPhone,
      orderNumber: o.orderNumber,
      amount: paidStr,
      trxId: gatewayData.trxID,
    });

    void sendOrderConfirmationEmail(o.customerEmail, {
      orderNumber: o.orderNumber,
      customerName: o.customerName,
      customerPhone: o.customerPhone,
      deliveryZone: o.deliveryZone,
      subtotalAmount: o.subtotalAmount.toFixed(2),
      deliveryCharge: o.deliveryCharge.toFixed(2),
      discountAmount: o.discountAmount.toFixed(2),
      couponCode: o.couponCode,
      offerTitle: o.offerTitle,
      totalAmount: o.totalAmount.toFixed(2),
      currency: o.currency,
      payment: o.payment
        ? {
            method: o.payment.method,
            status: o.payment.status,
          }
        : null,
      shippingAddress: o.shippingAddress as {
        street?: string;
        area?: string | null;
        upazila?: string | null;
        district?: string;
        division?: string;
      },
      items: o.items.map((it) => ({
        productName: it.productName,
        variantName: it.variantName,
        sku: it.sku,
        quantity: it.quantity,
        unitPrice: it.unitPrice.toFixed(2),
        lineTotal: it.lineTotal.toFixed(2),
      })),
    });

    publishRealtimeNotification({
      id: `bkash_paid_${o.id}_${gatewayData.trxID}`,
      type: "PAYMENT_VERIFIED",
      severity: "success",
      title: `bKash Paid • ${o.orderNumber}`,
      message: `${o.customerName} paid ৳${Number(paidStr).toLocaleString()} (TrxID: ${gatewayData.trxID}).`,
      href: `/admin/orders/${o.id}`,
    });
  }

  return {
    alreadyPaid: result.alreadyPaid,
    orderNumber: result.order.orderNumber,
    orderStatus: result.order.status,
    paymentStatus: result.order.payment?.status ?? PaymentStatus.PAID,
    trxID: result.order.payment?.gatewayTransactionId ?? gatewayData.trxID,
    amount: expectedAmount.toFixed(2),
    currency: "BDT",
  };
};

export const executeBkashPayment = async (input: {
  paymentID: string;
  orderNumber: string;
  token?: string;
  userId?: string;
}) => {
  const order = await prisma.order.findUnique({
    where: { orderNumber: input.orderNumber },
    select: {
      id: true,
      orderNumber: true,
      userId: true,
      status: true,
      totalAmount: true,
      deliveryCharge: true,
      payment: {
        select: {
          id: true,
          method: true,
          status: true,
          amount: true,
          customerTransactionRef: true,
          gatewayTransactionId: true,
        },
      },
    },
  });

  if (!order || !order.payment) {
    throw new ApiError(HTTP_STATUS.NOT_FOUND, "Order payment record not found.");
  }

  const verifiedToken = assertOrderAccess(order, input.userId, input.token);

  if (
    order.status === OrderStatus.CANCELLED ||
    order.status === OrderStatus.RETURNED ||
    order.status === OrderStatus.REFUNDED
  ) {
    throw new ApiError(
      HTTP_STATUS.CONFLICT,
      "Cannot verify payment for a cancelled or closed order.",
    );
  }

  if (
    !order.payment.customerTransactionRef ||
    order.payment.customerTransactionRef !== input.paymentID
  ) {
    throw new ApiError(
      HTTP_STATUS.CONFLICT,
      "Payment reference mismatch for this order.",
    );
  }

  if (
    order.payment.status === PaymentStatus.PAID ||
    Boolean(order.payment.gatewayTransactionId)
  ) {
    return {
      alreadyPaid: true,
      orderNumber: order.orderNumber,
      orderStatus: order.status,
      paymentStatus: order.payment.status,
      trxID: order.payment.gatewayTransactionId!,
      amount:
        order.payment.method === PaymentMethod.COD
          ? order.deliveryCharge.toFixed(2)
          : order.payment.amount.toFixed(2),
      currency: "BDT",
    };
  }

  const chargeType: BkashChargeType =
    verifiedToken?.chargeType ??
    (order.payment.method === PaymentMethod.COD
      ? "DELIVERY_CHARGE"
      : "FULL_ORDER");
  const expectedAmount =
    chargeType === "DELIVERY_CHARGE"
      ? Number(order.deliveryCharge.toFixed(2))
      : Number(order.payment.amount.toFixed(2));

  let gatewayData: BkashExecuteOrQueryResponse;
  try {
    gatewayData = await callBkashAuthorized<BkashExecuteOrQueryResponse>(
      "/tokenized/checkout/execute",
      { paymentID: input.paymentID },
      30000,
    );
  } catch (err) {
    logger.warn(
      { err, paymentID: input.paymentID, orderNumber: order.orderNumber },
      "bKash execute failed/timed out, checking query API",
    );
    gatewayData = await callBkashAuthorized<BkashExecuteOrQueryResponse>(
      "/tokenized/checkout/payment/status",
      { paymentID: input.paymentID },
      15000,
    );
  }

  if (
    gatewayData.transactionStatus?.toLowerCase() === "initiated" ||
    (!gatewayData.trxID && gatewayData.statusCode !== "0000")
  ) {
    // Re-query once to capture delayed state updates cleanly
    const queried = await callBkashAuthorized<BkashExecuteOrQueryResponse>(
      "/tokenized/checkout/payment/status",
      { paymentID: input.paymentID },
      15000,
    ).catch(() => null);
    if (queried && queried.statusCode === "0000" && queried.trxID) {
      gatewayData = queried;
    }
  }

  return finalizeCompletedBkashPayment({
    orderId: order.id,
    paymentId: order.payment.id,
    paymentID: input.paymentID,
    chargeType,
    expectedAmount,
    gatewayData,
  });
};

export const cancelOrFailBkashPayment = async (input: {
  paymentID?: string;
  orderNumber: string;
  status: "cancel" | "failure";
  token?: string;
  userId?: string;
}) => {
  const order = await prisma.order.findUnique({
    where: { orderNumber: input.orderNumber },
    select: {
      id: true,
      orderNumber: true,
      userId: true,
      payment: {
        select: {
          id: true,
          status: true,
          customerTransactionRef: true,
          gatewayTransactionId: true,
        },
      },
    },
  });

  if (!order || !order.payment) {
    throw new ApiError(HTTP_STATUS.NOT_FOUND, "Order payment record not found.");
  }

  assertOrderAccess(order, input.userId, input.token);

  if (
    order.payment.status === PaymentStatus.PAID ||
    order.payment.status === PaymentStatus.REFUNDED ||
    Boolean(order.payment.gatewayTransactionId)
  ) {
    return {
      orderNumber: order.orderNumber,
      paymentStatus: order.payment.status,
    };
  }

  if (
    input.paymentID &&
    order.payment.customerTransactionRef &&
    order.payment.customerTransactionRef !== input.paymentID
  ) {
    throw new ApiError(
      HTTP_STATUS.CONFLICT,
      "Payment reference mismatch for this order.",
    );
  }

  await prisma.payment.update({
    where: { id: order.payment.id },
    data: {
      status: PaymentStatus.FAILED,
      verificationNote:
        input.status === "cancel"
          ? "bKash payment cancelled by customer."
          : "bKash payment failed during authorization.",
    },
  });

  return {
    orderNumber: order.orderNumber,
    paymentStatus: PaymentStatus.FAILED,
  };
};

export const queryAndSyncBkashPaymentAdmin = async (
  paymentRecordId: string,
  actor: { id: string; email?: string; role: UserRole },
) => {
  const payment = await prisma.payment.findUnique({
    where: { id: paymentRecordId },
    select: {
      id: true,
      orderId: true,
      method: true,
      status: true,
      amount: true,
      customerTransactionRef: true,
      gatewayTransactionId: true,
      order: {
        select: {
          id: true,
          orderNumber: true,
          status: true,
          deliveryCharge: true,
        },
      },
    },
  });

  if (!payment) {
    throw new ApiError(HTTP_STATUS.NOT_FOUND, "Payment record not found.");
  }

  if (
    payment.order.status === OrderStatus.CANCELLED ||
    payment.order.status === OrderStatus.RETURNED ||
    payment.order.status === OrderStatus.REFUNDED
  ) {
    throw new ApiError(
      HTTP_STATUS.CONFLICT,
      "Order is closed or cancelled and cannot be finalized via bKash sync.",
    );
  }

  if (!payment.customerTransactionRef) {
    throw new ApiError(
      HTTP_STATUS.BAD_REQUEST,
      "No bKash paymentID found on this payment record.",
    );
  }

  if (
    payment.status === PaymentStatus.PAID ||
    Boolean(payment.gatewayTransactionId)
  ) {
    return {
      synced: true,
      alreadyPaid: true,
      orderNumber: payment.order.orderNumber,
      paymentStatus: payment.status,
      trxID: payment.gatewayTransactionId ?? undefined,
    };
  }

  const queried = await callBkashAuthorized<BkashExecuteOrQueryResponse>(
    "/tokenized/checkout/payment/status",
    { paymentID: payment.customerTransactionRef },
    15000,
  );

  if (
    queried.statusCode === "0000" &&
    queried.transactionStatus?.toLowerCase() === "completed" &&
    queried.trxID
  ) {
    const chargeType: BkashChargeType =
      payment.method === PaymentMethod.COD ? "DELIVERY_CHARGE" : "FULL_ORDER";
    const expectedAmount =
      chargeType === "DELIVERY_CHARGE"
        ? Number(payment.order.deliveryCharge.toFixed(2))
        : Number(payment.amount.toFixed(2));

    const result = await finalizeCompletedBkashPayment({
      orderId: payment.order.id,
      paymentId: payment.id,
      paymentID: payment.customerTransactionRef,
      chargeType,
      expectedAmount,
      gatewayData: queried,
    });

    await recordAuditLog({
      actor,
      action: "BKASH_PAYMENT_SYNCED",
      entityType: "Payment",
      entityId: payment.id,
      summary: `Reconciled bKash payment for ${payment.order.orderNumber} (TrxID: ${result.trxID})`,
      metadata: {
        paymentID: payment.customerTransactionRef,
        trxID: result.trxID,
      },
    });

    return {
      synced: true,
      ...result,
    };
  }

  return {
    synced: false,
    orderNumber: payment.order.orderNumber,
    paymentStatus: payment.status,
    gatewayStatus: queried.transactionStatus ?? queried.statusMessage ?? "PENDING",
  };
};
