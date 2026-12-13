import { z } from "zod";
import { BundleDiscountType } from "../../generated/prisma/client.js";

const bundleItemInputSchema = z.object({
  variantId: z.uuid("Invalid variant ID"),
  quantity: z.coerce.number().int().min(1).max(20).default(1),
});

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

export const listBundlesSchema = z.object({
  query: z.object({
    page: z.coerce.number().int().positive().optional(),
    limit: z.coerce.number().int().positive().max(100).optional(),
    isActive: z.enum(["true", "false"]).optional(),
    search: z.string().trim().max(120).optional(),
  }),
});

export type ListBundlesQuery = z.infer<typeof listBundlesSchema>["query"];

export const bundleIdParamSchema = z.object({
  params: z.object({
    id: z.uuid("Invalid bundle ID"),
  }),
});

export const createBundleSchema = z.object({
  body: z
    .object({
      name: z.string().trim().min(2, "Bundle name is required").max(160),
      slug: z
        .string()
        .trim()
        .min(2)
        .max(180)
        .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "Slug must be lowercase kebab-case")
        .optional(),
      description: z.string().trim().max(1000).nullable().optional(),
      badgeText: z.string().trim().max(60).nullable().optional(),
      discountType: z.enum(BundleDiscountType),
      discountValue: z.coerce.number().positive("Discount value must be positive"),
      isActive: z.boolean().optional(),
      startsAt: optionalNullableDate,
      endsAt: optionalNullableDate,
      priority: z.coerce.number().int().min(-100).max(1000).optional(),
      items: z
        .array(bundleItemInputSchema)
        .min(2, "A product bundle must include at least 2 distinct items")
        .max(20),
    })
    .refine(
      (data) =>
        !(
          data.discountType === BundleDiscountType.PERCENTAGE &&
          data.discountValue > 90
        ),
      {
        message: "Percentage bundle discount cannot exceed 90%.",
        path: ["discountValue"],
      },
    )
    .refine(
      (data) =>
        !(data.startsAt && data.endsAt && data.endsAt <= data.startsAt),
      {
        message: "End time must be after start time.",
        path: ["endsAt"],
      },
    ),
});

export type CreateBundleInput = z.infer<typeof createBundleSchema>["body"];

export const updateBundleSchema = z.object({
  params: z.object({
    id: z.uuid("Invalid bundle ID"),
  }),
  body: z
    .object({
      name: z.string().trim().min(2).max(160).optional(),
      description: z.string().trim().max(1000).nullable().optional(),
      badgeText: z.string().trim().max(60).nullable().optional(),
      discountType: z.enum(BundleDiscountType).optional(),
      discountValue: z.coerce.number().positive().optional(),
      isActive: z.boolean().optional(),
      startsAt: optionalNullableDate,
      endsAt: optionalNullableDate,
      priority: z.coerce.number().int().min(-100).max(1000).optional(),
      items: z.array(bundleItemInputSchema).min(2).max(20).optional(),
    })
    .refine(
      (data) =>
        !(
          data.discountType === BundleDiscountType.PERCENTAGE &&
          data.discountValue !== undefined &&
          data.discountValue > 90
        ),
      {
        message: "Percentage bundle discount cannot exceed 90%.",
        path: ["discountValue"],
      },
    )
    .refine(
      (data) =>
        !(data.startsAt && data.endsAt && data.endsAt <= data.startsAt),
      {
        message: "End time must be after start time.",
        path: ["endsAt"],
      },
    ),
});

export type UpdateBundleInput = z.infer<typeof updateBundleSchema>["body"];
