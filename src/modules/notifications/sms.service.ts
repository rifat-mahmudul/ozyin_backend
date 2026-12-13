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
        throw new Error(payload?.error_message || `HTTP ${res.status}`);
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
    `OZYIN: Order ${input.orderNumber} confirmed! Total BDT ${Number(input.totalAmount).toLocaleString("en-US")}. Thank you for shopping with OZYIN.`,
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
    `OZYIN: bKash payment BDT ${Number(input.amount).toLocaleString("en-US")} received for ${input.orderNumber} (TrxID: ${input.trxId}).`,
  );
};

export const sendOrderStatusSms = async (input: {
  to: string;
  orderNumber: string;
  status: string;
}) => {
  const statusCopy: Record<string, string> = {
    CONFIRMED: `OZYIN: Order ${input.orderNumber} is confirmed & entering preparation.`,
    SHIPPED: `OZYIN: Great news! Order ${input.orderNumber} has shipped and is on the way to you.`,
    DELIVERED: `OZYIN: Order ${input.orderNumber} has been delivered! Thanks for shopping with OZYIN.`,
    CANCELLED: `OZYIN: Order ${input.orderNumber} has been cancelled. Contact support@ozyin.com for help.`,
  };
  const msg = statusCopy[input.status];
  if (!msg) return;
  await sendOptionalOrderSms(input.to, msg);
};

export const smsDeliveryService = {
  sendSms: dispatchViaGateway,
};
