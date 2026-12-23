import { z } from "zod";
import { OtpChannel } from "../../generated/prisma/client.js";
import { normalizeBangladeshPhone } from "../../utils/phone.js";

const bdPhoneOptional = z
  .string()
  .trim()
  .nullable()
  .optional()
  .transform((val, ctx) => {
    if (val === undefined) return undefined;
    if (val === null || val === "") return null;
    const normalized = normalizeBangladeshPhone(val);
    if (!normalized) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Must be a valid Bangladeshi mobile number (01XXXXXXXXX).",
      });
      return z.NEVER;
    }
    return normalized;
  });

export const updateStoreSettingsSchema = z.object({
  body: z.object({
    storeName: z.string().trim().min(2).max(100).optional(),
    currency: z.string().trim().min(3).max(10).optional(),
    insideDhakaDeliveryCharge: z.coerce.number().min(0).max(50000).optional(),
    outsideDhakaDeliveryCharge: z.coerce.number().min(0).max(50000).optional(),
    codEnabled: z.boolean().optional(),
    advancePaymentEnabled: z.boolean().optional(),
    requireAdvanceDeliveryCharge: z.boolean().optional(),
    bkashNumber: bdPhoneOptional,
    nagadNumber: bdPhoneOptional,
    manualPaymentInstructions: z
      .string()
      .trim()
      .max(2000)
      .nullable()
      .optional(),
    freeDeliveryThreshold: z
      .union([z.literal(""), z.null(), z.coerce.number().min(0).max(1000000)])
      .optional()
      .transform((val) => {
        if (val === undefined) return undefined;
        if (val === "" || val === null || Number(val) === 0) return null;
        return Number(val);
      }),
    metaPixelId: z
      .string()
      .trim()
      .max(64)
      .nullable()
      .optional()
      .transform((v) => (v === "" ? null : v))
      .refine(
        (v) => v === undefined || v === null || /^\d{5,32}$/.test(v),
        "Meta Pixel ID must be numeric (5-32 digits).",
      ),
    ga4MeasurementId: z
      .string()
      .trim()
      .max(64)
      .nullable()
      .optional()
      .transform((v) => (v === "" ? null : v))
      .refine(
        (v) =>
          v === undefined || v === null || /^G-[A-Z0-9]{4,20}$/i.test(v),
        "GA4 Measurement ID must look like G-XXXXXXXXXX.",
      ),
    maxOrderQuantity: z.coerce.number().int().min(1).max(1000).optional(),
    maxCodOrderAmount: z
      .union([z.literal(""), z.null(), z.coerce.number().min(0).max(10000000)])
      .optional()
      .transform((val) => {
        if (val === undefined) return undefined;
        if (val === "" || val === null || Number(val) === 0) return null;
        return Number(val);
      }),
    checkoutOtpChannel: z.enum(OtpChannel).optional(),
    maxOtpResendsPerSession: z.coerce.number().int().min(0).max(20).optional(),
    blockTorTraffic: z.boolean().optional(),
    announcementPopupEnabled: z.boolean().optional(),
    announcementPopupImage: z
      .union([
        z.literal(""),
        z.null(),
        z
          .url({ protocol: /^https?$/ })
          .max(1000, "Banner image URL cannot exceed 1000 characters"),
      ])
      .optional()
      .transform((val) => {
        if (val === undefined) return undefined;
        if (val === "" || val === null) return null;
        return val.trim();
      }),
  }),
});

export type UpdateStoreSettingsInput = z.infer<
  typeof updateStoreSettingsSchema
>["body"];

export const testSmsSchema = z.object({
  body: z.object({
    phone: z
      .string()
      .trim()
      .transform((val, ctx) => {
        const normalized = normalizeBangladeshPhone(val);
        if (!normalized) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message:
              "Please enter a valid Bangladeshi mobile number (01XXXXXXXXX).",
          });
          return z.NEVER;
        }
        return normalized;
      }),
    message: z.string().trim().min(4).max(160).optional(),
  }),
});

export type TestSmsInput = z.infer<typeof testSmsSchema>["body"];
