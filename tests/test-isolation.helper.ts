import { OtpChannel } from "../src/generated/prisma/client.js";
import { prisma } from "../src/lib/prisma.js";
import { invalidateTorSettingCache } from "../src/middlewares/torBlocker.middleware.js";
import { otpDeliveryService } from "../src/modules/otp/otp-delivery.config.js";
import { OtpDeliveryInput } from "../src/modules/otp/providers/otp-delivery.provider.js";
import { getStoreSettings } from "../src/modules/settings/setting.service.js";

export const extractCookiesFromResponse = (
  res: Response,
): Record<string, string> => {
  const jar: Record<string, string> = {};
  for (const header of res.headers.getSetCookie?.() ?? []) {
    const [pair] = header.split(";");
    const eqIndex = pair.indexOf("=");
    if (eqIndex > 0) {
      const name = pair.slice(0, eqIndex).trim();
      const value = pair.slice(eqIndex + 1).trim();
      jar[name] = value;
    }
  }
  return jar;
};

export const formatCookieJar = (jar: Record<string, string>): string =>
  Object.entries(jar)
    .filter(([, value]) => value.length > 0)
    .map(([key, value]) => `${key}=${value}`)
    .join("; ");

export const completeLoginWithOtpViaHttp = async (
  baseUrl: string,
  credentials: { identifier?: string; email?: string; password: string },
  options?: {
    headers?: Record<string, string>;
  },
) => {
  let capturedOtp = "";
  const prevSendOtp = otpDeliveryService.sendOtp;
  otpDeliveryService.sendOtp = async (
    _channel: OtpChannel,
    input: OtpDeliveryInput,
  ) => {
    capturedOtp = input.otp;
  };

  try {
    const step1Res = await fetch(`${baseUrl}/auth/login`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(options?.headers ?? {}),
      },
      body: JSON.stringify(credentials),
    });

    const step1Json = (await step1Res.json()) as {
      success: boolean;
      message: string;
      data?: {
        requiresOtp?: boolean;
        challengeId?: string;
        channel?: OtpChannel;
        destination?: string;
      };
    };

    if (!step1Res.ok || !step1Json.data?.challengeId) {
      return {
        res: step1Res,
        body: step1Json as {
          success: boolean;
          message: string;
          data?: {
            user?: { id: string; email: string; role: string; password?: string };
            accessToken?: string;
            expiresIn?: number;
            csrfToken?: string;
            challengeId?: string;
          };
        },
        cookies: extractCookiesFromResponse(step1Res),
        challenge: step1Json.data,
      };
    }

    const verifyRes = await fetch(`${baseUrl}/auth/login/verify-otp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(options?.headers ?? {}),
      },
      body: JSON.stringify({
        challengeId: step1Json.data.challengeId,
        otp: capturedOtp,
      }),
    });

    const verifyJson = (await verifyRes.json()) as {
      success: boolean;
      message: string;
      data?: {
        user?: { id: string; email: string; role: string; password?: string };
        accessToken?: string;
        expiresIn?: number;
        csrfToken?: string;
      };
    };

    return {
      res: verifyRes,
      body: verifyJson,
      cookies: extractCookiesFromResponse(verifyRes),
      challenge: step1Json.data,
    };
  } finally {
    otpDeliveryService.sendOtp = prevSendOtp;
  }
};

/**
 * Snapshots pre-existing StoreSetting and active Offers so suites that verify
 * baseline checkout pricing or coupons aren't skewed by seeded demo data, then
 * restores the exact pre-test state on teardown.
 */
export const isolateCheckoutBaseline = async () => {
  const settingsSnapshot = await getStoreSettings();
  const activeOffers = await prisma.offer.findMany({
    where: { isActive: true },
    select: { id: true },
  });
  const pausedOfferIds = activeOffers.map((o) => o.id);

  if (pausedOfferIds.length > 0) {
    await prisma.offer.updateMany({
      where: { id: { in: pausedOfferIds } },
      data: { isActive: false },
    });
  }

  await prisma.storeSetting.update({
    where: { id: settingsSnapshot.id },
    data: {
      insideDhakaDeliveryCharge: "60.00",
      outsideDhakaDeliveryCharge: "120.00",
      freeDeliveryThreshold: null,
      codEnabled: true,
      advancePaymentEnabled: true,
      requireAdvanceDeliveryCharge: false,
      maxOrderQuantity: 10,
      maxCodOrderAmount: null,
      checkoutOtpChannel: "EMAIL",
      maxOtpResendsPerSession: 3,
    },
  });
  invalidateTorSettingCache();

  return async () => {
    if (pausedOfferIds.length > 0) {
      await prisma.offer.updateMany({
        where: { id: { in: pausedOfferIds } },
        data: { isActive: true },
      });
    }
    await prisma.storeSetting.update({
      where: { id: settingsSnapshot.id },
      data: {
        insideDhakaDeliveryCharge: settingsSnapshot.insideDhakaDeliveryCharge,
        outsideDhakaDeliveryCharge: settingsSnapshot.outsideDhakaDeliveryCharge,
        freeDeliveryThreshold: settingsSnapshot.freeDeliveryThreshold,
        codEnabled: settingsSnapshot.codEnabled,
        advancePaymentEnabled: settingsSnapshot.advancePaymentEnabled,
        requireAdvanceDeliveryCharge:
          settingsSnapshot.requireAdvanceDeliveryCharge,
        maxOrderQuantity: settingsSnapshot.maxOrderQuantity,
        maxCodOrderAmount: settingsSnapshot.maxCodOrderAmount,
        checkoutOtpChannel: settingsSnapshot.checkoutOtpChannel,
        maxOtpResendsPerSession: settingsSnapshot.maxOtpResendsPerSession,
      },
    });
    invalidateTorSettingCache();
  };
};
