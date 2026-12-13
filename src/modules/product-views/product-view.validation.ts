import { z } from "zod";

export const recordProductViewSchema = z.object({
  params: z.object({
    identifier: z.string().trim().min(1).max(180),
  }),
  body: z
    .object({
      variantId: z.uuid("Invalid variant ID").optional(),
      source: z.string().trim().max(80).optional(),
    })
    .optional(),
});

export type RecordProductViewInput = z.infer<
  typeof recordProductViewSchema
>["body"];

export const listProductViewsSchema = z.object({
  query: z.object({
    page: z.coerce.number().int().positive().optional(),
    limit: z.coerce.number().int().positive().max(100).optional(),
    productId: z.uuid("Invalid product ID").optional(),
    search: z.string().trim().max(120).optional(),
    purchaseStatus: z
      .enum(["ALL", "NOT_PURCHASED", "PURCHASED"])
      .default("ALL"),
    marketingStatus: z.enum(["ALL", "SENT", "PENDING"]).default("ALL"),
    minViews: z.coerce.number().int().min(1).max(1000).optional(),
  }),
});

export type ListProductViewsQuery = z.infer<
  typeof listProductViewsSchema
>["query"];

export const productViewIdParamSchema = z.object({
  params: z.object({
    id: z.uuid("Invalid product view ID"),
  }),
});

export const sendProductViewMarketingSchema = z.object({
  params: z.object({
    id: z.uuid("Invalid product view ID"),
  }),
  body: z.object({
    channel: z.enum(["EMAIL", "SMS", "BOTH"]),
    couponCode: z
      .string()
      .trim()
      .min(3)
      .max(32)
      .transform((v) => v.toUpperCase())
      .optional(),
    customMessage: z.string().trim().max(800).optional(),
  }),
});

export type SendProductViewMarketingInput = z.infer<
  typeof sendProductViewMarketingSchema
>["body"];
