import { z } from "zod";
import { normalizeBangladeshPhone } from "../../utils/phone.js";

const bdPhoneSchema = z
  .string()
  .trim()
  .transform((value, ctx) => {
    const normalized = normalizeBangladeshPhone(value);
    if (!normalized) {
      ctx.addIssue({
        code: "custom",
        message:
          "Please provide a valid Bangladeshi phone number (e.g. 01XXXXXXXXX)",
      });
      return z.NEVER;
    }
    return normalized;
  });

export const createAddressSchema = z.object({
  body: z.object({
    fullName: z.string().trim().min(2).max(100),
    phone: bdPhoneSchema,
    division: z.string().trim().min(2).max(60),
    district: z.string().trim().min(2).max(60),
    upazila: z.string().trim().max(80).optional(),
    area: z.string().trim().max(120).optional(),
    street: z.string().trim().min(4).max(300),
    postalCode: z.string().trim().max(20).optional(),
    addressType: z.enum(["HOME", "OFFICE", "OTHER"]).optional(),
    isDefault: z.boolean().optional(),
  }),
});

export type CreateAddressInput = z.infer<typeof createAddressSchema>["body"];

export const updateAddressSchema = z.object({
  params: z.object({
    id: z.uuid("Invalid address ID"),
  }),
  body: z
    .object({
      fullName: z.string().trim().min(2).max(100).optional(),
      phone: bdPhoneSchema.optional(),
      division: z.string().trim().min(2).max(60).optional(),
      district: z.string().trim().min(2).max(60).optional(),
      upazila: z.string().trim().max(80).nullable().optional(),
      area: z.string().trim().max(120).nullable().optional(),
      street: z.string().trim().min(4).max(300).optional(),
      postalCode: z.string().trim().max(20).nullable().optional(),
      addressType: z.enum(["HOME", "OFFICE", "OTHER"]).nullable().optional(),
      isDefault: z.boolean().optional(),
    })
    .refine((data) => Object.keys(data).length > 0, {
      message: "At least one field is required to update",
    }),
});

export type UpdateAddressInput = z.infer<typeof updateAddressSchema>["body"];

export const addressIdParamSchema = z.object({
  params: z.object({
    id: z.uuid("Invalid address ID"),
  }),
});
