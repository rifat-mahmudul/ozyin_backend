import { env } from "../../config/env.config.js";
import { logger } from "../../lib/logger.js";
import { ApiError } from "../../utils/ApiError.js";
import { normalizeBangladeshPhone } from "../../utils/phone.js";

export const hasSmsConfiguration = (): boolean =>
  Boolean(env.SMS_OTP_ENABLED && env.SMS_API_KEY);

export const formatInternationalBdPhone = (rawPhone: string): string => {
  const normalized = normalizeBangladeshPhone(rawPhone);
  if (normalized) {
    return `88${normalized}`;
  }
  return rawPhone.replace(/[^\d]/g, "");
};

export interface SendSmsInput {
  to: string;
  message: string;
  metadata?: Record<string, unknown>;
}

const dispatchViaGateway = async ({
  to,
  message,
  metadata,
}: SendSmsInput): Promise<void> => {
  const apiKey = env.SMS_API_KEY;
  if (!env.SMS_OTP_ENABLED || !apiKey) {
    throw new ApiError(503, "SMS gateway is not configured");
  }

  const msisdn = formatInternationalBdPhone(to);
  const signal = AbortSignal.timeout(8000);

  try {
    if (env.SMS_PROVIDER === "bulksmsbd") {
      const url = env.SMS_API_URL || "https://bulksmsbd.net/api/smsapi";
      const body = new URLSearchParams({
        api_key: apiKey,
        type: "text",
        number: msisdn,
        senderid: env.SMS_SENDER_ID || "",
        message,
      });
      const res = await fetch(url, { method: "POST", body, signal });
      const payload = (await res.json().catch(() => null)) as {
        response_code?: number;
        error_message?: string;
      } | null;
      if (
        !res.ok ||
        (payload?.response_code !== undefined &&
          Number(payload.response_code) !== 202)
      ) {
        const detail = payload?.response_code
          ? `[code ${payload.response_code}] ${payload.error_message || "Rejected by BulkSMSBD"}`
          : payload?.error_message || `HTTP ${res.status}`;
        throw new Error(detail);
      }
      return;
    }

    if (env.SMS_PROVIDER === "sslwireless") {
      const url =
        env.SMS_API_URL || "https://smsplus.sslwireless.com/api/v3/send-sms";
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          api_token: apiKey,
          sid: env.SMS_SENDER_ID,
          msisdn,
          sms: message,
          csms_id: `OZY${Date.now()}`,
        }),
        signal,
      });
      const payload = (await res.json().catch(() => null)) as {
        status?: string;
        error_message?: string;
      } | null;
      if (
        !res.ok ||
        (payload?.status && payload.status.toUpperCase() !== "SUCCESS")
      ) {
        throw new Error(payload?.error_message || `HTTP ${res.status}`);
      }
      return;
    }

    if (env.SMS_PROVIDER === "greenweb") {
      const url = env.SMS_API_URL || "https://api.greenweb.com.bd/api.php?json";
      const body = new URLSearchParams({
        token: apiKey,
        to,
        message,
      });
      const res = await fetch(url, { method: "POST", body, signal });
      const payload = (await res.json().catch(() => null)) as
        | Array<{ status?: string; statusmsg?: string }>
        | { status?: string; statusmsg?: string }
        | null;
      const firstEntry = Array.isArray(payload) ? payload[0] : payload;
      const status = firstEntry?.status?.toUpperCase();
      if (
        !res.ok ||
        !firstEntry ||
        (status !== "SENT" && status !== "OK" && status !== "SUCCESS")
      ) {
        throw new Error(
          firstEntry?.statusmsg ||
            (status ? `GreenWeb status: ${status}` : `HTTP ${res.status}`),
        );
      }
      return;
    }

    const res = await fetch(env.SMS_API_URL!, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
        "x-api-key": apiKey,
      },
      body: JSON.stringify({
        to: msisdn,
        phone: to,
        senderId: env.SMS_SENDER_ID,
        message,
        ...(metadata ?? {}),
      }),
      signal,
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
  } catch (err) {
    logger.error({ err, provider: env.SMS_PROVIDER }, "BD SMS dispatch failed");
    if (err instanceof ApiError) throw err;
    throw new ApiError(503, "Unable to send SMS message.");
  }
};

export const canSendTransactionalSms = (): boolean =>
  Boolean(env.SMS_OTP_ENABLED && env.SMS_ORDER_UPDATES_ENABLED && env.SMS_API_KEY);

const sendOptionalOrderSms = async (to: string, message: string) => {
  if (!canSendTransactionalSms()) return;
  try {
    await dispatchViaGateway({ to, message });
  } catch (err) {
    logger.warn({ err, to }, "Transactional order SMS skipped after failure");
  }
};

export const sendOrderConfirmedSms = async (input: {
  to: string;
  orderNumber: string;
  totalAmount: string;
}) => {
  await sendOptionalOrderSms(
    input.to,
    `Thanks for your order! OZYIN order ${input.orderNumber} (BDT ${Number(input.totalAmount).toLocaleString("en-US")}) is confirmed. We will update you once it ships.`,
  );
};

export const sendPaymentConfirmedSms = async (input: {
  to: string;
  orderNumber: string;
  amount: string;
  trxId: string;
}) => {
  await sendOptionalOrderSms(
    input.to,
    `Payment received! BDT ${Number(input.amount).toLocaleString("en-US")} via bKash for OZYIN order ${input.orderNumber} (TrxID: ${input.trxId}). Thank you!`,
  );
};

export const sendOrderStatusSms = async (input: {
  to: string;
  orderNumber: string;
  status: string;
}) => {
  const statusCopy: Record<string, string> = {
    CONFIRMED: `OZYIN update: Order ${input.orderNumber} is confirmed and being prepared by our team.`,
    PACKED: `OZYIN update: Order ${input.orderNumber} is packed and ready for courier pickup.`,
    SHIPPED: `Good news! Your OZYIN order ${input.orderNumber} has shipped and is on the way to you.`,
    DELIVERED: `Your OZYIN order ${input.orderNumber} has been delivered. Hope you love it! Need help? Contact support@ozyin.com.`,
    CANCELLED: `OZYIN update: Order ${input.orderNumber} has been cancelled. Reach out to support@ozyin.com if you need any help.`,
    RETURNED: `OZYIN update: Order ${input.orderNumber} return has been received and processed.`,
    REFUNDED: `OZYIN update: Refund for order ${input.orderNumber} has been completed. Thanks for your patience.`,
  };
  const msg = statusCopy[input.status];
  if (!msg) return;
  await sendOptionalOrderSms(input.to, msg);
};

export const smsDeliveryService = {
  sendSms: dispatchViaGateway,
};
