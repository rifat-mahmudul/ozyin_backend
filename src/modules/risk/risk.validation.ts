import { z } from "zod";
import { PhoneBlockMode } from "../../generated/prisma/client.js";
import { normalizeBangladeshPhone } from "../../utils/phone.js";

const bdPhoneRequired = z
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

export const listBlockedPhonesSchema = z.object({
  query: z.object({
    page: z.coerce.number().int().positive().optional(),
    limit: z.coerce.number().int().positive().max(100).optional(),
    mode: z.enum(PhoneBlockMode).optional(),
    search: z.string().trim().max(60).optional(),
  }),
});

export type ListBlockedPhonesQuery = z.infer<
  typeof listBlockedPhonesSchema
>["query"];

export const upsertBlockedPhoneSchema = z.object({
  body: z.object({
    phone: bdPhoneRequired,
    mode: z.enum(PhoneBlockMode).default(PhoneBlockMode.BLOCKED),
    reason: z.string().trim().min(3, "Reason is required").max(300),
  }),
});

export type UpsertBlockedPhoneInput = z.infer<
  typeof upsertBlockedPhoneSchema
>["body"];

export const blockedPhoneIdParamSchema = z.object({
  params: z.object({
    id: z.string().uuid("Invalid blocked phone ID"),
  }),
});
