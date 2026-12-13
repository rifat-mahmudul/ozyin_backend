import { z } from "zod";
import { InventoryMovementType } from "../../generated/prisma/client.js";

export const listInventorySchema = z.object({
  query: z.object({
    page: z.coerce.number().int().positive().optional(),
    limit: z.coerce.number().int().positive().max(100).optional(),
    search: z.string().trim().max(120).optional(),
    lowStockOnly: z
      .enum(["true", "false"])
      .transform((v) => v === "true")
      .optional(),
    outOfStockOnly: z
      .enum(["true", "false"])
      .transform((v) => v === "true")
      .optional(),
    trackInventory: z
      .enum(["true", "false"])
      .transform((v) => v === "true")
      .optional(),
  }),
});

export type ListInventoryQuery = z.infer<typeof listInventorySchema>["query"];

export const listMovementsSchema = z.object({
  query: z.object({
    page: z.coerce.number().int().positive().optional(),
    limit: z.coerce.number().int().positive().max(100).optional(),
    variantId: z.uuid("Invalid variant ID").optional(),
    type: z.enum(InventoryMovementType).optional(),
  }),
});

export type ListMovementsQuery = z.infer<typeof listMovementsSchema>["query"];

export const variantInventoryParamSchema = z.object({
  params: z.object({
    variantId: z.uuid("Invalid variant ID"),
  }),
});

export const adjustInventorySchema = z.object({
  params: z.object({
    variantId: z.uuid("Invalid variant ID"),
  }),
  body: z
    .object({
      type: z.enum([
        InventoryMovementType.RESTOCK,
        InventoryMovementType.MANUAL_ADJUSTMENT,
        InventoryMovementType.RETURN_RESTOCK,
      ]),
      quantityDelta: z.coerce
        .number()
        .int("Quantity change must be a whole number")
        .min(-100000, "Quantity decrease too large")
        .max(100000, "Quantity increase too large")
        .refine((v) => v !== 0, "Quantity change cannot be zero"),
      reason: z
        .string()
        .trim()
        .min(2, "Please provide a reason for this stock adjustment")
        .max(500, "Reason cannot exceed 500 characters"),
    })
    .superRefine((data, ctx) => {
      if (
        (data.type === InventoryMovementType.RESTOCK ||
          data.type === InventoryMovementType.RETURN_RESTOCK) &&
        data.quantityDelta < 0
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["quantityDelta"],
          message: `${data.type} requires a positive quantityDelta`,
        });
      }
    }),
});

export type AdjustInventoryInput = z.infer<
  typeof adjustInventorySchema
>["body"];

export const updateInventorySettingsSchema = z.object({
  params: z.object({
    variantId: z.uuid("Invalid variant ID"),
  }),
  body: z
    .object({
      lowStockThreshold: z.coerce.number().int().min(0).max(100000).optional(),
      trackInventory: z.boolean().optional(),
      allowBackorder: z.boolean().optional(),
    })
    .refine((data) => Object.keys(data).length > 0, {
      message: "At least one inventory setting is required",
    }),
});

export type UpdateInventorySettingsInput = z.infer<
  typeof updateInventorySettingsSchema
>["body"];
