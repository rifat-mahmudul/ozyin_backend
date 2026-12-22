import { z } from "zod";
import { DeliveryZone, PaymentMethod } from "../../generated/prisma/client.js";
import { normalizeBangladeshPhone } from "../../utils/phone.js";
import {
  DISPOSABLE_EMAIL_ERROR_MESSAGE,
  isDisposableEmail,
} from "../../utils/disposable-email.js";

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

const shippingAddressSchema = z.object({
  fullName: z.string().trim().min(2).max(100),
  phone: bdPhoneSchema,
  division: z.string().trim().min(2).max(60),
  district: z.string().trim().min(2).max(60),
  upazila: z.string().trim().max(80).optional(),
  area: z.string().trim().max(120).optional(),
  street: z.string().trim().min(4).max(300),
  postalCode: z.string().trim().max(20).optional(),
});

export const initiateCheckoutSchema = z.object({
  body: z.object({
    idempotencyKey: z.string().trim().min(8).max(128).optional(),
    customer: z
      .object({
        name: z.string().trim().min(2).max(100),
        email: z
          .email("Please provide a valid email address")
          .transform((v) => v.toLowerCase().trim())
          .refine((v) => !isDisposableEmail(v), {
            message: DISPOSABLE_EMAIL_ERROR_MESSAGE,
          }),
        phone: bdPhoneSchema,
      })
      .optional(),
    addressId: z.uuid("Invalid saved address ID").optional(),
    shippingAddress: shippingAddressSchema.optional(),
    saveAddress: z.boolean().optional(),
    deliveryZone: z.enum(DeliveryZone),
    paymentMethod: z.enum(PaymentMethod),
    customerTransactionRef: z.string().trim().min(2).max(120).optional(),
    paymentScreenshotUrl: z
      .url({ protocol: /^https?$/, error: "Invalid screenshot URL" })
      .max(500)
      .optional(),
    customerNote: z.string().trim().max(500).optional(),
    utmSource: z.string().trim().max(80).optional(),
    utmMedium: z.string().trim().max(80).optional(),
    utmCampaign: z.string().trim().max(120).optional(),
    referrerUrl: z
      .string()
      .trim()
      .max(500)
      .refine(
        (v) =>
          (v.startsWith("/") && !v.startsWith("//")) ||
          /^https?:\/\//i.test(v),
        "Invalid referrer URL",
      )
      .optional(),
    couponCode: z
      .string()
      .trim()
      .min(3)
      .max(32)
      .transform((v) => v.toUpperCase())
      .optional(),
    items: z
      .array(
        z.object({
          variantId: z.uuid("Invalid variant ID"),
          quantity: z.coerce.number().int().min(1).max(1000),
        }),
      )
      .min(1)
      .max(50)
      .optional(),
  }),
});

export type InitiateCheckoutInput = z.infer<
  typeof initiateCheckoutSchema
>["body"];

export const checkoutSessionParamSchema = z.object({
  params: z.object({
    sessionId: z.uuid("Invalid checkout session ID"),
  }),
});

export const confirmCheckoutSchema = z.object({
  params: z.object({
    sessionId: z.uuid("Invalid checkout session ID"),
  }),
  body: z.object({
    challengeId: z.uuid("Invalid challenge ID").optional(),
    otp: z
      .string()
      .length(6, "OTP must be exactly 6 digits")
      .regex(/^\d{6}$/, "OTP must contain only digits"),
  }),
});

export type ConfirmCheckoutInput = z.infer<
  typeof confirmCheckoutSchema
>["body"];
