import { z } from "zod";
import {
  DeliveryZone,
  OfferDiscountType,
} from "../../generated/prisma/client.js";

const optionalNullableDate = z
  .string()
  .trim()
  .nullable()
  .optional()
  .transform((val, ctx) => {
    if (val === undefined) return undefined;
    if (val === null || val === "") return null;
    const d = new Date(val);
    if (Number.isNaN(d.getTime())) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Invalid date/time format.",
      });
      return z.NEVER;
    }
    return d;
  });

export const listOffersSchema = z.object({
  query: z.object({
    page: z.coerce.number().int().positive().optional(),
    limit: z.coerce.number().int().positive().max(100).optional(),
    isActive: z.enum(["true", "false"]).optional(),
    showPopup: z.enum(["true", "false"]).optional(),
    search: z.string().trim().max(120).optional(),
  }),
});

export type ListOffersQuery = z.infer<typeof listOffersSchema>["query"];

export const offerIdParamSchema = z.object({
  params: z.object({
    id: z.string().uuid("Invalid offer ID"),
  }),
});

export const evaluateOfferSchema = z.object({
  body: z.object({
    subtotal: z.coerce.number().min(0),
    deliveryZone: z.enum(DeliveryZone).optional(),
  }),
});

const offerBodyBase = z.object({
  title: z.string().trim().min(2, "Offer title is required").max(160),
  subtitle: z.string().trim().max(300).nullable().optional(),
  badgeText: z.string().trim().max(50).nullable().optional(),
  popupTitle: z.string().trim().max(160).nullable().optional(),
  popupDescription: z.string().trim().max(1000).nullable().optional(),
  popupImage: z
    .url({ protocol: /^https?$/, error: "Popup image must be an HTTP(S) URL" })
    .max(500)
    .nullable()
    .optional(),
  popupImagePublicId: z.string().trim().max(255).nullable().optional(),
  ctaText: z.string().trim().max(60).nullable().optional(),
  ctaUrl: z
    .string()
    .trim()
    .max(300)
    .refine(
      (v) =>
        (v.startsWith("/") && !v.startsWith("//")) ||
        /^https?:\/\//i.test(v),
      "CTA URL must be a relative path (/...) or HTTP(S) URL",
    )
    .nullable()
    .optional(),
  showPopup: z.boolean().default(false),
  firstOrderOnly: z.boolean().default(false),
  autoApply: z.boolean().default(true),
  discountType: z.enum(OfferDiscountType).default(OfferDiscountType.NONE),
  discountValue: z.coerce.number().min(0).max(1000000).default(0),
  maxDiscountAmount: z.coerce
    .number()
    .positive()
    .max(1000000)
    .nullable()
    .optional(),
  freeDelivery: z.boolean().default(false),
  minOrderAmount: z.coerce.number().min(0).max(10000000).nullable().optional(),
  usageLimit: z.coerce.number().int().positive().max(1000000).nullable().optional(),
  priority: z.coerce.number().int().min(-1000).max(1000).default(0),
  startsAt: optionalNullableDate,
  expiresAt: optionalNullableDate,
  isActive: z.boolean().default(true),
});

export const createOfferSchema = z.object({
  body: offerBodyBase.superRefine((data, ctx) => {
    if (
      data.discountType === OfferDiscountType.PERCENTAGE &&
      (data.discountValue <= 0 || data.discountValue > 100)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["discountValue"],
        message: "Percentage discount must be between 0.01 and 100.",
      });
    }
    if (
      data.discountType === OfferDiscountType.FIXED &&
      data.discountValue <= 0
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["discountValue"],
        message: "Fixed discount amount must be greater than zero.",
      });
    }
    if (data.startsAt && data.expiresAt && data.expiresAt <= data.startsAt) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["expiresAt"],
        message: "Expiry date must be after start date.",
      });
    }
  }),
});

export type CreateOfferInput = z.infer<typeof createOfferSchema>["body"];

export const updateOfferSchema = z.object({
  params: z.object({
    id: z.string().uuid("Invalid offer ID"),
  }),
  body: z
    .object({
      title: z.string().trim().min(2, "Offer title is required").max(160).optional(),
      subtitle: z.string().trim().max(300).nullable().optional(),
      badgeText: z.string().trim().max(50).nullable().optional(),
      popupTitle: z.string().trim().max(160).nullable().optional(),
      popupDescription: z.string().trim().max(1000).nullable().optional(),
      popupImage: z
        .url({ protocol: /^https?$/, error: "Popup image must be an HTTP(S) URL" })
        .max(500)
        .nullable()
        .optional(),
      popupImagePublicId: z.string().trim().max(255).nullable().optional(),
      ctaText: z.string().trim().max(60).nullable().optional(),
      ctaUrl: z
        .string()
        .trim()
        .max(300)
        .refine(
          (v) =>
            (v.startsWith("/") && !v.startsWith("//")) ||
            /^https?:\/\//i.test(v),
          "CTA URL must be a relative path (/...) or HTTP(S) URL",
        )
        .nullable()
        .optional(),
      showPopup: z.boolean().optional(),
      firstOrderOnly: z.boolean().optional(),
      autoApply: z.boolean().optional(),
      discountType: z.enum(OfferDiscountType).optional(),
      discountValue: z.coerce.number().min(0).max(1000000).optional(),
      maxDiscountAmount: z.coerce
        .number()
        .positive()
        .max(1000000)
        .nullable()
        .optional(),
      freeDelivery: z.boolean().optional(),
      minOrderAmount: z.coerce.number().min(0).max(10000000).nullable().optional(),
      usageLimit: z.coerce.number().int().positive().max(1000000).nullable().optional(),
      priority: z.coerce.number().int().min(-1000).max(1000).optional(),
      startsAt: optionalNullableDate,
      expiresAt: optionalNullableDate,
      isActive: z.boolean().optional(),
    })
    .superRefine((data, ctx) => {
      if (
        data.discountType === OfferDiscountType.PERCENTAGE &&
        data.discountValue !== undefined &&
        (data.discountValue <= 0 || data.discountValue > 100)
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["discountValue"],
          message: "Percentage discount must be between 0.01 and 100.",
        });
      }
      if (
        data.discountType === OfferDiscountType.FIXED &&
        data.discountValue !== undefined &&
        data.discountValue <= 0
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["discountValue"],
          message: "Fixed discount amount must be greater than zero.",
        });
      }
      if (data.startsAt && data.expiresAt && data.expiresAt <= data.startsAt) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["expiresAt"],
          message: "Expiry date must be after start date.",
        });
      }
    }),
});

export type UpdateOfferInput = z.infer<typeof updateOfferSchema>["body"];
