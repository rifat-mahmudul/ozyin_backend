import { z } from "zod";
import { SupportConversationStatus } from "../../generated/prisma/client.js";

export const supportConversationIdParamSchema = z.object({
  params: z.object({
    id: z.uuid("Invalid conversation ID"),
  }),
});

export const startSupportConversationSchema = z.object({
  body: z.object({
    customerName: z.string().trim().min(2).max(100),
    customerEmail: z
      .email("Valid email address is required")
      .transform((v) => v.toLowerCase().trim()),
    customerPhone: z.string().trim().max(24).optional(),
    subject: z.string().trim().min(3).max(160),
    message: z.string().trim().min(1).max(3000),
  }),
});

export const sendCustomerMessageSchema = z.object({
  params: z.object({
    id: z.uuid("Invalid conversation ID"),
  }),
  body: z.object({
    body: z.string().trim().min(1).max(3000),
  }),
});

export const listAdminConversationsSchema = z.object({
  query: z.object({
    page: z.coerce.number().int().min(1).optional(),
    limit: z.coerce.number().int().min(1).max(50).optional(),
    status: z.enum(SupportConversationStatus).optional(),
    search: z.string().trim().max(100).optional(),
  }),
});

export const replyConversationSchema = z.object({
  params: z.object({
    id: z.uuid("Invalid conversation ID"),
  }),
  body: z.object({
    body: z.string().trim().min(1).max(3000),
  }),
});

export const updateConversationStatusSchema = z.object({
  params: z.object({
    id: z.uuid("Invalid conversation ID"),
  }),
  body: z
    .object({
      status: z.enum(SupportConversationStatus).optional(),
      assignToMe: z.boolean().optional(),
    })
    .refine((data) => data.status !== undefined || data.assignToMe !== undefined, {
      message: "At least one of status or assignToMe must be provided.",
    }),
});

export const setSupportReadStateSchema = z.object({
  params: z.object({
    id: z.uuid("Invalid conversation ID"),
  }),
  body: z.object({
    seen: z.boolean(),
  }),
});

export type StartSupportConversationInput = z.infer<
  typeof startSupportConversationSchema
>["body"];
export type ListAdminConversationsQuery = z.infer<
  typeof listAdminConversationsSchema
>["query"];
