import { z } from "zod";
import { UserRole, UserStatus } from "../../generated/prisma/client.js";
import { normalizeBangladeshPhone } from "../../utils/phone.js";

export const listUsersSchema = z.object({
  query: z.object({
    page: z.coerce.number().int().positive().optional(),
    limit: z.coerce.number().int().positive().max(100).optional(),
    role: z.enum(UserRole).optional(),
    status: z.enum(UserStatus).optional(),
    search: z.string().trim().max(120).optional(),
  }),
});

export type ListUsersQuery = z.infer<typeof listUsersSchema>["query"];

export const customerSegmentsQuerySchema = z.object({
  query: z.object({
    segment: z
      .enum(["ALL", "VIP", "LOYAL", "NEW", "AT_RISK"])
      .default("ALL"),
    page: z.coerce.number().int().positive().optional(),
    limit: z.coerce.number().int().positive().max(100).optional(),
    search: z.string().trim().max(120).optional(),
  }),
});

export type CustomerSegmentsQuery = z.infer<
  typeof customerSegmentsQuerySchema
>["query"];

export const userIdParamSchema = z.object({
  params: z.object({
    id: z.string().uuid("Invalid user id"),
  }),
});

export const updateUserStatusSchema = z.object({
  params: z.object({
    id: z.string().uuid("Invalid user id"),
  }),
  body: z.object({
    status: z.enum([
      UserStatus.ACTIVE,
      UserStatus.INACTIVE,
      UserStatus.BLOCKED,
    ]),
  }),
});

export const updateUserRoleSchema = z.object({
  params: z.object({
    id: z.string().uuid("Invalid user id"),
  }),
  body: z.object({
    role: z.enum(UserRole),
  }),
});

export const createStaffSchema = z.object({
  body: z.object({
    name: z.string().trim().min(2, "Name must be at least 2 characters").max(80),
    email: z.string().trim().email("Valid email address is required").toLowerCase(),
    phone: z
      .string({ error: "Mobile number is required" })
      .trim()
      .min(1, "Mobile number is required")
      .transform((val, ctx) => {
        const normalized = normalizeBangladeshPhone(val);
        if (!normalized) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: "Must be a valid Bangladeshi mobile number (01XXXXXXXXX).",
          });
          return z.NEVER;
        }
        return normalized;
      }),
    password: z
      .string()
      .min(8, "Password must be at least 8 characters")
      .max(72, "Password is too long"),
    role: z.enum([UserRole.MODERATOR, UserRole.ADMIN]),
  }),
});

export type CreateStaffInput = z.infer<typeof createStaffSchema>["body"];
