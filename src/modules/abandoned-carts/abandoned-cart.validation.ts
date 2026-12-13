import { z } from "zod";

export const listAbandonedCartsSchema = z.object({
  query: z.object({
    page: z.coerce.number().int().positive().optional(),
    limit: z.coerce.number().int().positive().max(100).optional(),
    source: z.enum(["ALL", "CHECKOUT", "CART"]).default("ALL"),
    reminded: z.enum(["ALL", "SENT", "PENDING"]).default("ALL"),
    minAgeMinutes: z.coerce.number().int().min(0).max(43200).default(15),
    search: z.string().trim().max(120).optional(),
  }),
});

export type ListAbandonedCartsQuery = z.infer<
  typeof listAbandonedCartsSchema
>["query"];

export const sendRecoveryReminderSchema = z.object({
  params: z.object({
    source: z.enum(["CHECKOUT", "CART"]),
    id: z.string().uuid("Invalid abandoned cart ID"),
  }),
  body: z.object({
    couponCode: z
      .string()
      .trim()
      .min(3)
      .max(32)
      .transform((v) => v.toUpperCase())
      .optional(),
    customMessage: z.string().trim().max(500).optional(),
  }),
});

export type SendRecoveryReminderInput = z.infer<
  typeof sendRecoveryReminderSchema
>["body"];
