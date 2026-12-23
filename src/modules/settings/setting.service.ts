import { env } from "../../config/env.config.js";
import { Prisma } from "../../generated/prisma/client.js";
import {
  cacheGetOrSet,
  cacheInvalidatePrefix,
  getCacheStatus,
} from "../../lib/cache.js";
import { prisma } from "../../lib/prisma.js";
import {
  getTorStatus,
  invalidateTorSettingCache,
} from "../../middlewares/torBlocker.middleware.js";
import {
  AuditActor,
  recordAuditLog,
} from "../audit-logs/audit-log.service.js";
import { OTP_EXPIRY_MINUTES } from "../otp/otp.service.js";
import { UpdateStoreSettingsInput } from "./setting.validation.js";

export const getStoreSettings = async () => {
  return prisma.storeSetting.upsert({
    where: { key: "default" },
    update: {},
    create: {
      key: "default",
    },
  });
};

const formatSettings = (
  settings: Awaited<ReturnType<typeof getStoreSettings>>,
) => ({
  id: settings.id,
  storeName: settings.storeName,
  currency: settings.currency,
  insideDhakaDeliveryCharge: settings.insideDhakaDeliveryCharge.toFixed(2),
  outsideDhakaDeliveryCharge: settings.outsideDhakaDeliveryCharge.toFixed(2),
  codEnabled: settings.codEnabled,
  advancePaymentEnabled: settings.advancePaymentEnabled,
  requireAdvanceDeliveryCharge: settings.requireAdvanceDeliveryCharge,
  bkashNumber: settings.bkashNumber,
  nagadNumber: settings.nagadNumber,
  manualPaymentInstructions: settings.manualPaymentInstructions,
  freeDeliveryThreshold: settings.freeDeliveryThreshold
    ? settings.freeDeliveryThreshold.toFixed(2)
    : null,
  metaPixelId: settings.metaPixelId,
  ga4MeasurementId: settings.ga4MeasurementId,
  maxOrderQuantity: settings.maxOrderQuantity,
  maxCodOrderAmount: settings.maxCodOrderAmount
    ? settings.maxCodOrderAmount.toFixed(2)
    : null,
  checkoutOtpChannel: settings.checkoutOtpChannel,
  maxOtpResendsPerSession: settings.maxOtpResendsPerSession,
  blockTorTraffic: settings.blockTorTraffic,
  announcementPopupEnabled: settings.announcementPopupEnabled,
  announcementPopupImage: settings.announcementPopupImage,
  smsGatewayConfigured: env.SMS_OTP_ENABLED,
  smsOrderUpdatesEnabled: env.SMS_OTP_ENABLED && env.SMS_ORDER_UPDATES_ENABLED,
  smsProvider: env.SMS_OTP_ENABLED ? env.SMS_PROVIDER : null,
  bkashGatewayConfigured: Boolean(
    env.BKASH_ENABLED &&
      env.BKASH_APP_KEY &&
      env.BKASH_APP_SECRET &&
      env.BKASH_USERNAME &&
      env.BKASH_PASSWORD,
  ),
  bkashSandbox: env.BKASH_SANDBOX,
  emailOtpEnabled: env.EMAIL_OTP_ENABLED,
  smtpConfigured: Boolean(
    env.SMTP_HOST && env.SMTP_USER && env.SMTP_PASS && env.EMAIL_FROM,
  ),
  cloudinaryConfigured: Boolean(
    env.CLOUDINARY_CLOUD_NAME &&
      env.CLOUDINARY_API_KEY &&
      env.CLOUDINARY_API_SECRET,
  ),
  nodeEnv: env.NODE_ENV,
  authPolicy: {
    accessTokenTtlSeconds: env.JWT_ACCESS_EXPIRES_IN_SECONDS,
    refreshTokenTtlSeconds: env.JWT_REFRESH_EXPIRES_IN_SECONDS,
    otpExpiryMinutes: OTP_EXPIRY_MINUTES,
    otpMaxAttempts: 5,
  },
  torStatus: getTorStatus(),
  cacheStatus: getCacheStatus(),
  updatedAt: settings.updatedAt,
});

export const getPublicStoreSettings = async () => {
  return cacheGetOrSet("settings:public:default", 120, async () => {
    const settings = await getStoreSettings();
    const formatted = formatSettings(settings);
    return {
      storeName: formatted.storeName,
      currency: formatted.currency,
      insideDhakaDeliveryCharge: formatted.insideDhakaDeliveryCharge,
      outsideDhakaDeliveryCharge: formatted.outsideDhakaDeliveryCharge,
      codEnabled: formatted.codEnabled,
      advancePaymentEnabled: formatted.advancePaymentEnabled,
      requireAdvanceDeliveryCharge: formatted.requireAdvanceDeliveryCharge,
      bkashNumber: formatted.bkashNumber,
      nagadNumber: formatted.nagadNumber,
      manualPaymentInstructions: formatted.manualPaymentInstructions,
      freeDeliveryThreshold: formatted.freeDeliveryThreshold,
      metaPixelId: formatted.metaPixelId,
      ga4MeasurementId: formatted.ga4MeasurementId,
      maxOrderQuantity: formatted.maxOrderQuantity,
      maxCodOrderAmount: formatted.maxCodOrderAmount,
      checkoutOtpChannel: formatted.checkoutOtpChannel,
      maxOtpResendsPerSession: formatted.maxOtpResendsPerSession,
      announcementPopupEnabled: formatted.announcementPopupEnabled,
      announcementPopupImage: formatted.announcementPopupImage,
      bkashGatewayEnabled: formatted.bkashGatewayConfigured,
    };
  });
};

export const getAdminStoreSettings = async () => {
  const settings = await getStoreSettings();
  return formatSettings(settings);
};

export const updateStoreSettings = async (
  input: UpdateStoreSettingsInput,
  actor?: AuditActor | null,
  ipAddress?: string | null,
) => {
  await getStoreSettings();

  const updated = await prisma.storeSetting.update({
    where: { key: "default" },
    data: {
      ...(input.storeName !== undefined && { storeName: input.storeName }),
      ...(input.currency !== undefined && {
        currency: input.currency.toUpperCase(),
      }),
      ...(input.insideDhakaDeliveryCharge !== undefined && {
        insideDhakaDeliveryCharge: new Prisma.Decimal(
          input.insideDhakaDeliveryCharge.toFixed(2),
        ),
      }),
      ...(input.outsideDhakaDeliveryCharge !== undefined && {
        outsideDhakaDeliveryCharge: new Prisma.Decimal(
          input.outsideDhakaDeliveryCharge.toFixed(2),
        ),
      }),
      ...(input.codEnabled !== undefined && { codEnabled: input.codEnabled }),
      ...(input.advancePaymentEnabled !== undefined && {
        advancePaymentEnabled: input.advancePaymentEnabled,
      }),
      ...(input.requireAdvanceDeliveryCharge !== undefined && {
        requireAdvanceDeliveryCharge: input.requireAdvanceDeliveryCharge,
      }),
      ...(input.bkashNumber !== undefined && {
        bkashNumber: input.bkashNumber,
      }),
      ...(input.nagadNumber !== undefined && {
        nagadNumber: input.nagadNumber,
      }),
      ...(input.manualPaymentInstructions !== undefined && {
        manualPaymentInstructions: input.manualPaymentInstructions,
      }),
      ...(input.freeDeliveryThreshold !== undefined && {
        freeDeliveryThreshold:
          input.freeDeliveryThreshold === null
            ? null
            : new Prisma.Decimal(input.freeDeliveryThreshold.toFixed(2)),
      }),
      ...(input.metaPixelId !== undefined && {
        metaPixelId: input.metaPixelId,
      }),
      ...(input.ga4MeasurementId !== undefined && {
        ga4MeasurementId: input.ga4MeasurementId,
      }),
      ...(input.maxOrderQuantity !== undefined && {
        maxOrderQuantity: input.maxOrderQuantity,
      }),
      ...(input.maxCodOrderAmount !== undefined && {
        maxCodOrderAmount:
          input.maxCodOrderAmount === null
            ? null
            : new Prisma.Decimal(input.maxCodOrderAmount.toFixed(2)),
      }),
      ...(input.checkoutOtpChannel !== undefined && {
        checkoutOtpChannel: input.checkoutOtpChannel,
      }),
      ...(input.maxOtpResendsPerSession !== undefined && {
        maxOtpResendsPerSession: input.maxOtpResendsPerSession,
      }),
      ...(input.announcementPopupEnabled !== undefined && {
        announcementPopupEnabled: input.announcementPopupEnabled,
      }),
      ...(input.announcementPopupImage !== undefined && {
        announcementPopupImage: input.announcementPopupImage,
      }),
      ...(input.blockTorTraffic !== undefined && {
        blockTorTraffic: input.blockTorTraffic,
      }),
    },
  });

  invalidateTorSettingCache();
  await cacheInvalidatePrefix("settings:");

  await recordAuditLog({
    actor,
    action: "SETTINGS_UPDATED",
    entityType: "StoreSetting",
    entityId: updated.id,
    summary: `Updated store settings (${Object.keys(input).join(", ")})`,
    metadata: { updatedFields: Object.keys(input) },
    ipAddress,
  });

  return formatSettings(updated);
};
