import { createHmac } from "node:crypto";
import dotenv from "dotenv";
import { z } from "zod";

dotenv.config();

const envSchema = z
  .object({
    NODE_ENV: z
      .enum(["development", "production", "test"])
      .default("development"),

    PORT: z.coerce.number().int().positive().default(5000),

    DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),

    CLIENT_URL: z.url().default("http://localhost:3000"),
    ADMIN_URL: z.url().default("http://localhost:3001"),
    MODERATOR_URL: z.url().default("http://localhost:3002"),
    CORS_ORIGINS: z.string().trim().optional(),
    COOKIE_DOMAIN: z.string().trim().optional(),
    COOKIE_SAMESITE: z.enum(["lax", "none"]).default("lax"),
    TRUST_PROXY: z.coerce.number().int().min(0).max(5).default(1),

    OTP_SECRET: z.string().min(32, "OTP_SECRET must be at least 32 characters"),

    JWT_ACCESS_SECRET: z
      .string()
      .min(32, "JWT_ACCESS_SECRET must be at least 32 characters")
      .optional(),

    JWT_REFRESH_SECRET: z
      .string()
      .min(32, "JWT_REFRESH_SECRET must be at least 32 characters")
      .optional(),

    JWT_ACCESS_EXPIRES_IN_SECONDS: z.coerce
      .number()
      .int()
      .positive()
      .default(15 * 60),

    JWT_REFRESH_EXPIRES_IN_SECONDS: z.coerce
      .number()
      .int()
      .positive()
      .default(7 * 24 * 60 * 60),

    EMAIL_OTP_ENABLED: z
      .enum(["true", "false"])
      .default("false")
      .transform((value) => value === "true"),

    SMTP_HOST: z.string().optional(),
    SMTP_PORT: z.coerce.number().int().positive().optional(),
    SMTP_USER: z.string().optional(),
    SMTP_PASS: z.string().optional(),
    EMAIL_FROM: z.string().optional(),

    SMS_OTP_ENABLED: z
      .enum(["true", "false"])
      .default("false")
      .transform((value) => value === "true"),
    SMS_ORDER_UPDATES_ENABLED: z
      .enum(["true", "false"])
      .default("false")
      .transform((value) => value === "true"),
    SMS_PROVIDER: z
      .enum(["bulksmsbd", "sslwireless", "greenweb", "custom"])
      .default("bulksmsbd"),
    SMS_API_KEY: z.string().trim().optional(),
    SMS_SENDER_ID: z.string().trim().optional(),
    SMS_API_URL: z.string().trim().optional(),

    BKASH_ENABLED: z
      .enum(["true", "false"])
      .default("false")
      .transform((value) => value === "true"),
    BKASH_SANDBOX: z
      .enum(["true", "false"])
      .default("true")
      .transform((value) => value === "true"),
    BKASH_BASE_URL: z.string().trim().optional(),
    BKASH_APP_KEY: z.string().trim().optional(),
    BKASH_APP_SECRET: z.string().trim().optional(),
    BKASH_USERNAME: z.string().trim().optional(),
    BKASH_PASSWORD: z.string().trim().optional(),

    TOR_EXIT_LIST_SYNC_ENABLED: z.enum(["true", "false"]).optional(),
    TOR_BLOCKED_IPS: z.string().trim().optional(),

    CLOUDINARY_CLOUD_NAME: z.string().trim().optional(),
    CLOUDINARY_API_KEY: z.string().trim().optional(),
    CLOUDINARY_API_SECRET: z.string().trim().optional(),
    CLOUDINARY_BASE_FOLDER: z.string().trim().min(1).default("OZYIN"),

    REDIS_URL: z.string().trim().optional(),
    CACHE_DEFAULT_TTL_SECONDS: z.coerce.number().int().min(5).max(3600).default(60),
  })
  .superRefine((data, ctx) => {
    if (data.NODE_ENV === "production") {
      if (!data.JWT_ACCESS_SECRET) {
        ctx.addIssue({
          code: "custom",
          path: ["JWT_ACCESS_SECRET"],
          message: "JWT_ACCESS_SECRET is required in production",
        });
      }
      if (!data.JWT_REFRESH_SECRET) {
        ctx.addIssue({
          code: "custom",
          path: ["JWT_REFRESH_SECRET"],
          message: "JWT_REFRESH_SECRET is required in production",
        });
      }
      if (
        data.JWT_ACCESS_SECRET &&
        data.JWT_REFRESH_SECRET &&
        data.JWT_ACCESS_SECRET === data.JWT_REFRESH_SECRET
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["JWT_REFRESH_SECRET"],
          message: "JWT_REFRESH_SECRET must differ from JWT_ACCESS_SECRET",
        });
      }
    }

    if (data.SMS_OTP_ENABLED) {
      if (!data.SMS_API_KEY) {
        ctx.addIssue({
          code: "custom",
          path: ["SMS_API_KEY"],
          message: "SMS_API_KEY is required when SMS_OTP_ENABLED is true",
        });
      }
      if (data.SMS_PROVIDER === "custom" && !data.SMS_API_URL) {
        ctx.addIssue({
          code: "custom",
          path: ["SMS_API_URL"],
          message: "SMS_API_URL is required when SMS_PROVIDER is custom",
        });
      }
      if (
        (data.SMS_PROVIDER === "bulksmsbd" ||
          data.SMS_PROVIDER === "sslwireless") &&
        !data.SMS_SENDER_ID
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["SMS_SENDER_ID"],
          message: `SMS_SENDER_ID is required for ${data.SMS_PROVIDER}`,
        });
      }
    }

    if (data.BKASH_ENABLED) {
      const bkashRequired = [
        "BKASH_APP_KEY",
        "BKASH_APP_SECRET",
        "BKASH_USERNAME",
        "BKASH_PASSWORD",
      ] as const;
      for (const field of bkashRequired) {
        if (!data[field]) {
          ctx.addIssue({
            code: "custom",
            path: [field],
            message: `${field} is required when BKASH_ENABLED is true`,
          });
        }
      }
    }

    if (!data.EMAIL_OTP_ENABLED) return;

    const requiredFields = [
      "SMTP_HOST",
      "SMTP_PORT",
      "SMTP_USER",
      "SMTP_PASS",
      "EMAIL_FROM",
    ] as const;

    for (const field of requiredFields) {
      if (!data[field]) {
        ctx.addIssue({
          code: "custom",
          path: [field],
          message: `${field} is required when EMAIL_OTP_ENABLED is true`,
        });
      }
    }
  });

const parsedEnv = envSchema.safeParse(process.env);

if (!parsedEnv.success) {
  console.error("Invalid environment variables:");
  console.error(z.treeifyError(parsedEnv.error));
  process.exit(1);
}

const deriveDevSecret = (purpose: string, seed: string): string =>
  createHmac("sha256", seed).update(`OZYIN-dev:${purpose}`).digest("hex");

const extraOrigins = (parsedEnv.data.CORS_ORIGINS ?? "")
  .split(",")
  .map((o) => o.trim())
  .filter(Boolean);

const torBlockedIps = (parsedEnv.data.TOR_BLOCKED_IPS ?? "")
  .split(",")
  .map((ip) => ip.trim())
  .filter(Boolean);

const torExitListSyncEnabled =
  parsedEnv.data.TOR_EXIT_LIST_SYNC_ENABLED !== undefined
    ? parsedEnv.data.TOR_EXIT_LIST_SYNC_ENABLED === "true"
    : parsedEnv.data.NODE_ENV !== "test";

export const env = {
  ...parsedEnv.data,
  TOR_EXIT_LIST_SYNC_ENABLED: torExitListSyncEnabled,
  TOR_BLOCKED_IPS_LIST: torBlockedIps,
  BKASH_BASE_URL_RESOLVED:
    parsedEnv.data.BKASH_BASE_URL ||
    (parsedEnv.data.BKASH_SANDBOX
      ? "https://tokenized.sandbox.bka.sh/v1.2.0-beta"
      : "https://tokenized.pay.bka.sh/v1.2.0-beta"),
  ALLOWED_CORS_ORIGINS: Array.from(
    new Set([
      parsedEnv.data.CLIENT_URL,
      parsedEnv.data.ADMIN_URL,
      parsedEnv.data.MODERATOR_URL,
      ...extraOrigins,
    ]),
  ),
  JWT_ACCESS_SECRET:
    parsedEnv.data.JWT_ACCESS_SECRET ??
    deriveDevSecret("jwt-access", parsedEnv.data.OTP_SECRET),
  JWT_REFRESH_SECRET:
    parsedEnv.data.JWT_REFRESH_SECRET ??
    deriveDevSecret("jwt-refresh", parsedEnv.data.OTP_SECRET),
};
