import { z } from "zod";
import {
  normalizeBangladeshPhone,
  normalizeRegistrationPhone,
} from "../../utils/phone.js";
import {
  DISPOSABLE_EMAIL_ERROR_MESSAGE,
  isDisposableEmail,
} from "../../utils/disposable-email.js";

export const registerSchema = z.object({
  body: z.object({
    name: z
      .string()
      .trim()
      .min(2, "Name must be at least 2 characters")
      .max(100, "Name cannot exceed 100 characters"),

    email: z
      .email("Please provide a valid email address")
      .transform((value) => value.toLowerCase().trim())
      .refine((value) => !isDisposableEmail(value), {
        message: DISPOSABLE_EMAIL_ERROR_MESSAGE,
      }),

    phone: z
      .string({ error: "Mobile number is required" })
      .trim()
      .min(1, "Mobile number is required")
      .transform((value, ctx) => {
        const parsed = normalizeRegistrationPhone(value);
        if (!parsed) {
          ctx.addIssue({
            code: "custom",
            message:
              "Please enter a valid Bangladeshi (01XXXXXXXXX) or international (+country code) phone number",
          });
          return z.NEVER;
        }
        return parsed.normalized;
      }),

    password: z
      .string()
      .min(8, "Password must be at least 8 characters")
      .max(128, "Password cannot exceed 128 characters"),
  }),
});

export type RegisterInput = z.infer<typeof registerSchema>["body"];

export const verifyEmailSchema = z.object({
  body: z
    .object({
      challengeId: z.uuid("Invalid challenge ID").optional(),

      email: z
        .email("Please provide a valid email address")
        .transform((value) => value.toLowerCase().trim())
        .optional(),

      otp: z
        .string()
        .length(6, "OTP must be exactly 6 digits")
        .regex(/^\d{6}$/, "OTP must contain only digits"),
    })
    .refine((data) => Boolean(data.challengeId || data.email), {
      message: "Either challengeId or email is required",
      path: ["challengeId"],
    }),
});

export type VerifyEmailInput = z.infer<typeof verifyEmailSchema>["body"];

export const resendVerificationSchema = z.object({
  body: z.object({
    email: z
      .email("Please provide a valid email address")
      .transform((value) => value.toLowerCase().trim())
      .refine((value) => !isDisposableEmail(value), {
        message: DISPOSABLE_EMAIL_ERROR_MESSAGE,
      }),
  }),
});

export type ResendVerificationInput = z.infer<
  typeof resendVerificationSchema
>["body"];

export const loginSchema = z.object({
  body: z
    .object({
      identifier: z.string().trim().min(1).max(255).optional(),
      email: z.string().trim().min(1).max(255).optional(),
      password: z
        .string()
        .min(1, "Password is required")
        .max(128, "Password cannot exceed 128 characters"),
    })
    .transform((data, ctx) => {
      const rawIdentifier = (data.identifier ?? data.email ?? "").trim();
      if (!rawIdentifier) {
        ctx.addIssue({
          code: "custom",
          path: ["identifier"],
          message: "Email address or mobile number is required",
        });
        return z.NEVER;
      }

      if (rawIdentifier.includes("@")) {
        const parsedEmail = z.email().safeParse(rawIdentifier.toLowerCase());
        if (!parsedEmail.success) {
          ctx.addIssue({
            code: "custom",
            path: ["identifier"],
            message:
              "Please provide a valid email address or Bangladeshi phone number (e.g. 01XXXXXXXXX)",
          });
          return z.NEVER;
        }
        return {
          identifier: parsedEmail.data,
          loginType: "EMAIL" as const,
          password: data.password,
        };
      }

      const normalizedPhone = normalizeBangladeshPhone(rawIdentifier);
      if (!normalizedPhone) {
        ctx.addIssue({
          code: "custom",
          path: ["identifier"],
          message:
            "Please provide a valid email address or Bangladeshi phone number (e.g. 01XXXXXXXXX)",
        });
        return z.NEVER;
      }

      return {
        identifier: normalizedPhone,
        loginType: "PHONE" as const,
        password: data.password,
      };
    }),
});

export type LoginInput = z.infer<typeof loginSchema>["body"];

export const verifyLoginOtpSchema = z.object({
  body: z.object({
    challengeId: z.uuid("Invalid challenge ID"),
    otp: z
      .string()
      .length(6, "OTP must be exactly 6 digits")
      .regex(/^\d{6}$/, "OTP must contain only digits"),
  }),
});

export type VerifyLoginOtpInput = z.infer<typeof verifyLoginOtpSchema>["body"];

export const resendLoginOtpSchema = z.object({
  body: z.object({
    challengeId: z.uuid("Invalid challenge ID"),
  }),
});

export type ResendLoginOtpInput = z.infer<typeof resendLoginOtpSchema>["body"];

export const changePasswordSchema = z.object({
  body: z
    .object({
      currentPassword: z
        .string()
        .min(1, "Current password is required")
        .max(128, "Password cannot exceed 128 characters"),

      newPassword: z
        .string()
        .min(8, "New password must be at least 8 characters")
        .max(128, "New password cannot exceed 128 characters"),
    })
    .refine((data) => data.currentPassword !== data.newPassword, {
      message: "New password must be different from your current password",
      path: ["newPassword"],
    }),
});

export type ChangePasswordInput = z.infer<typeof changePasswordSchema>["body"];

export const forgotPasswordSchema = z.object({
  body: z.object({
    email: z
      .email("Please provide a valid email address")
      .transform((value) => value.toLowerCase().trim()),
  }),
});

export type ForgotPasswordInput = z.infer<typeof forgotPasswordSchema>["body"];

export const resetPasswordSchema = z.object({
  body: z
    .object({
      challengeId: z.uuid("Invalid challenge ID").optional(),

      email: z
        .email("Please provide a valid email address")
        .transform((value) => value.toLowerCase().trim())
        .optional(),

      otp: z
        .string()
        .length(6, "OTP must be exactly 6 digits")
        .regex(/^\d{6}$/, "OTP must contain only digits"),

      newPassword: z
        .string()
        .min(8, "New password must be at least 8 characters")
        .max(128, "New password cannot exceed 128 characters"),
    })
    .refine((data) => Boolean(data.challengeId || data.email), {
      message: "Either challengeId or email is required",
      path: ["email"],
    }),
});

export type ResetPasswordInput = z.infer<typeof resetPasswordSchema>["body"];

export const updateProfileSchema = z.object({
  body: z
    .object({
      name: z
        .string()
        .trim()
        .min(2, "Name must be at least 2 characters")
        .max(100, "Name cannot exceed 100 characters")
        .optional(),
      phone: z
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
        })
        .optional(),
      avatar: z
        .union([
          z.literal(""),
          z
            .url({ protocol: /^https?$/ })
            .max(500, "Avatar URL cannot exceed 500 characters"),
        ])
        .nullable()
        .optional(),
    })
    .refine(
      (data) =>
        data.name !== undefined ||
        data.phone !== undefined ||
        data.avatar !== undefined,
      { message: "At least one profile field must be provided." },
    ),
});

export type UpdateProfileInput = z.infer<typeof updateProfileSchema>["body"];

export const sessionFamilyParamSchema = z.object({
  params: z.object({
    familyId: z.uuid("Invalid session family ID"),
  }),
});

export type SessionFamilyParams = z.infer<
  typeof sessionFamilyParamSchema
>["params"];
