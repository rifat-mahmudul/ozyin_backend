import { z } from "zod";
import { DiscountType } from "../../generated/prisma/client.js";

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

export const listCouponsSchema = z.object({
  query: z.object({
    page: z.coerce.number().int().positive().optional(),
    limit: z.coerce.number().int().positive().max(100).optional(),
    isActive: z.enum(["true", "false"]).optional(),
    search: z.string().trim().max(64).optional(),
  }),
});

export type ListCouponsQuery = z.infer<typeof listCouponsSchema>["query"];

export const couponIdParamSchema = z.object({
  params: z.object({
    id: z.string().uuid("Invalid coupon ID"),
  }),
});

export const validateCouponSchema = z.object({
  body: z.object({
    code: z
      .string()
      .trim()
      .min(3, "Coupon code is required")
      .max(32)
      .transform((v) => v.toUpperCase()),
    subtotal: z.coerce.number().min(0, "Subtotal must be non-negative"),
  }),
});

const couponBodyBase = z.object({
  code: z
    .string()
    .trim()
    .min(3, "Code must be at least 3 characters")
    .max(32, "Code cannot exceed 32 characters")
    .regex(
      /^[A-Za-z0-9_-]+$/,
      "Code can only contain letters, numbers, hyphens, and underscores",
    )
    .transform((v) => v.toUpperCase()),
  description: z.string().trim().max(300).nullable().optional(),
  discountType: z.enum(DiscountType),
  discountValue: z.coerce
    .number()
    .positive("Discount value must be greater than zero")
    .max(1000000),
  maxDiscountAmount: z.coerce.number().positive().max(1000000).nullable().optional(),
  minOrderAmount: z.coerce.number().min(0).max(10000000).nullable().optional(),
  usageLimit: z.coerce.number().int().positive().max(1000000).nullable().optional(),
  perUserLimit: z.coerce.number().int().positive().max(1000).nullable().optional(),
  startsAt: optionalNullableDate,
  expiresAt: optionalNullableDate,
  isActive: z.boolean().optional(),
});

export const createCouponSchema = z.object({
  body: couponBodyBase.superRefine((data, ctx) => {
    if (data.discountType === DiscountType.PERCENTAGE && data.discountValue > 100) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["discountValue"],
        message: "Percentage discount cannot exceed 100%.",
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

export type CreateCouponInput = z.infer<typeof createCouponSchema>["body"];

export const updateCouponSchema = z.object({
  params: z.object({
    id: z.string().uuid("Invalid coupon ID"),
  }),
  body: couponBodyBase.partial().superRefine((data, ctx) => {
    if (
      data.discountType === DiscountType.PERCENTAGE &&
      data.discountValue !== undefined &&
      data.discountValue > 100
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["discountValue"],
        message: "Percentage discount cannot exceed 100%.",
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

export type UpdateCouponInput = z.infer<typeof updateCouponSchema>["body"];
