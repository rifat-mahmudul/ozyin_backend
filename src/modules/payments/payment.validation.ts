import { z } from "zod";
import { PaymentMethod, PaymentStatus } from "../../generated/prisma/client.js";

export const listPaymentsSchema = z.object({
  query: z.object({
    page: z.coerce.number().int().positive().optional(),
    limit: z.coerce.number().int().positive().max(100).optional(),
    status: z.enum(PaymentStatus).optional(),
    method: z.enum(PaymentMethod).optional(),
    search: z.string().trim().max(120).optional(),
  }),
});

export type ListPaymentsQuery = z.infer<typeof listPaymentsSchema>["query"];

export const paymentIdParamSchema = z.object({
  params: z.object({
    id: z.string().uuid("Invalid payment id"),
  }),
});

export const verifyPaymentSchema = z.object({
  params: z.object({
    id: z.string().uuid("Invalid payment id"),
  }),
  body: z.object({
    status: z.enum([
      PaymentStatus.PENDING,
      PaymentStatus.PAID,
      PaymentStatus.FAILED,
      PaymentStatus.PARTIALLY_REFUNDED,
      PaymentStatus.REFUNDED,
    ]),
    gatewayTransactionId: z.string().trim().max(120).optional().nullable(),
    verificationNote: z.string().trim().max(500).optional().nullable(),
    autoConfirmOrder: z.boolean().optional(),
  }),
});

export type VerifyPaymentInput = z.infer<typeof verifyPaymentSchema>["body"];

export const createBkashPaymentSchema = z.object({
  body: z.object({
    orderNumber: z.string().trim().min(4).max(64),
    token: z.string().trim().min(10).max(512).optional(),
  }),
});

export type CreateBkashPaymentInput = z.infer<
  typeof createBkashPaymentSchema
>["body"];

export const executeBkashPaymentSchema = z.object({
  body: z.object({
    paymentID: z.string().trim().min(4).max(128),
    orderNumber: z.string().trim().min(4).max(64),
    token: z.string().trim().min(10).max(512).optional(),
  }),
});

export type ExecuteBkashPaymentInput = z.infer<
  typeof executeBkashPaymentSchema
>["body"];

export const cancelBkashPaymentSchema = z.object({
  body: z.object({
    paymentID: z.string().trim().min(4).max(128).optional(),
    orderNumber: z.string().trim().min(4).max(64),
    status: z.enum(["cancel", "failure"]).default("cancel"),
    token: z.string().trim().min(10).max(512).optional(),
  }),
});

export type CancelBkashPaymentInput = z.infer<
  typeof cancelBkashPaymentSchema
>["body"];
