import { z } from "zod";

export const addCartItemSchema = z.object({
  body: z.object({
    variantId: z.uuid("Invalid product variant ID"),
    quantity: z.coerce
      .number()
      .int("Quantity must be a whole number")
      .min(1, "Quantity must be at least 1")
      .max(50, "Cannot add more than 50 units of one variant"),
  }),
});

export type AddCartItemInput = z.infer<typeof addCartItemSchema>["body"];

export const updateCartItemSchema = z.object({
  params: z.object({
    variantId: z.uuid("Invalid product variant ID"),
  }),
  body: z.object({
    quantity: z.coerce
      .number()
      .int("Quantity must be a whole number")
      .min(0, "Quantity cannot be negative")
      .max(50, "Maximum quantity per variant is 50"),
  }),
});

export type UpdateCartItemInput = z.infer<typeof updateCartItemSchema>["body"];

export const cartItemParamSchema = z.object({
  params: z.object({
    variantId: z.uuid("Invalid product variant ID"),
  }),
});

export const mergeCartSchema = z.object({
  body: z
    .object({
      guestToken: z.string().trim().min(10).max(128).optional(),
    })
    .optional(),
});
