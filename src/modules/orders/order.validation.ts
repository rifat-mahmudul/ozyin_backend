import { z } from "zod";
import {
  DeliveryZone,
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
} from "../../generated/prisma/client.js";
import { normalizeBangladeshPhone } from "../../utils/phone.js";

const bdPhoneSchema = z
  .string()
  .trim()
  .transform((val, ctx) => {
    const normalized = normalizeBangladeshPhone(val);
    if (!normalized) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Valid Bangladeshi mobile number (01XXXXXXXXX) is required.",
      });
      return z.NEVER;
    }
    return normalized;
  });

export const listMyOrdersSchema = z.object({
  query: z.object({
    page: z.coerce.number().int().positive().optional(),
    limit: z.coerce.number().int().positive().max(50).optional(),
    status: z.enum(OrderStatus).optional(),
  }),
});

export type ListMyOrdersQuery = z.infer<typeof listMyOrdersSchema>["query"];

export const orderIdentifierParamSchema = z.object({
  params: z.object({
    identifier: z.string().trim().min(1, "Order identifier is required"),
  }),
});

export const listAdminOrdersSchema = z.object({
  query: z.object({
    page: z.coerce.number().int().positive().optional(),
    limit: z.coerce.number().int().positive().max(100).optional(),
    status: z.enum(OrderStatus).optional(),
    paymentStatus: z.enum(PaymentStatus).optional(),
    paymentMethod: z.enum(PaymentMethod).optional(),
    deliveryZone: z.enum(DeliveryZone).optional(),
    search: z.string().trim().max(120).optional(),
    from: z.string().trim().optional(),
    to: z.string().trim().optional(),
  }),
});

export type ListAdminOrdersQuery = z.infer<typeof listAdminOrdersSchema>["query"];

export const updateOrderStatusSchema = z.object({
  params: z.object({
    identifier: z.string().trim().min(1, "Order identifier is required"),
  }),
  body: z.object({
    status: z.enum(OrderStatus),
    note: z.string().trim().max(500).optional(),
    internalNote: z.string().trim().max(1000).optional(),
    restockOnReturn: z.boolean().optional(),
    courierLossAmount: z.coerce.number().min(0).max(100000).optional(),
  }),
});

export type UpdateOrderStatusInput = z.infer<
  typeof updateOrderStatusSchema
>["body"];

export const updateOrderNoteSchema = z.object({
  params: z.object({
    identifier: z.string().trim().min(1, "Order identifier is required"),
  }),
  body: z.object({
    internalNote: z.string().trim().max(1000).nullable(),
  }),
});

export const createAdminOrderSchema = z.object({
  body: z.object({
    customerName: z.string().trim().min(2).max(100),
    customerEmail: z
      .string()
      .trim()
      .email("Valid customer email is required")
      .transform((v) => v.toLowerCase()),
    customerPhone: bdPhoneSchema,
    deliveryZone: z.enum(DeliveryZone),
    shippingAddress: z.object({
      division: z.string().trim().min(2).max(60),
      district: z.string().trim().min(2).max(60),
      upazila: z.string().trim().max(80).optional(),
      area: z.string().trim().max(120).optional(),
      street: z.string().trim().min(4).max(300),
      postalCode: z.string().trim().max(20).optional(),
    }),
    paymentMethod: z.enum(PaymentMethod),
    markAsPaid: z.boolean().optional(),
    customerTransactionRef: z.string().trim().max(120).optional(),
    freeDelivery: z.boolean().optional(),
    discountAmount: z.coerce.number().min(0).max(1000000).optional(),
    initialStatus: z
      .enum([OrderStatus.PENDING, OrderStatus.CONFIRMED])
      .default(OrderStatus.CONFIRMED),
    internalNote: z.string().trim().max(1000).optional(),
    items: z
      .array(
        z.object({
          variantId: z.uuid("Invalid variant ID"),
          quantity: z.coerce.number().int().min(1).max(100),
        }),
      )
      .min(1, "Select at least one product variant")
      .max(50),
  }),
});

export type CreateAdminOrderInput = z.infer<
  typeof createAdminOrderSchema
>["body"];

export const bulkUpdateOrderStatusSchema = z.object({
  body: z.object({
    orderIds: z
      .array(z.uuid("Invalid order ID"))
      .min(1, "Select at least one order")
      .max(50, "Cannot update more than 50 orders at once"),
    status: z.enum([
      OrderStatus.CONFIRMED,
      OrderStatus.PROCESSING,
      OrderStatus.PACKED,
      OrderStatus.SHIPPED,
      OrderStatus.DELIVERED,
      OrderStatus.CANCELLED,
    ]),
    note: z.string().trim().max(500).optional(),
  }),
});

export type BulkUpdateOrderStatusInput = z.infer<
  typeof bulkUpdateOrderStatusSchema
>["body"];
