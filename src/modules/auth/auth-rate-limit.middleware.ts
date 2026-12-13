import { rateLimit } from "express-rate-limit";
import { env } from "../../config/env.config.js";
import { HTTP_STATUS } from "../../constants/http-status.constants.js";

const createAuthRateLimiter = (
  windowMs: number,
  limit: number,
  message: string,
) => {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: {
      success: false,
      message,
    },
    handler: (_req, res) => {
      res.status(HTTP_STATUS.TOO_MANY_REQUESTS).json({
        success: false,
        message,
      });
    },
  });
};

export const registerRateLimiter = createAuthRateLimiter(
  15 * 60 * 1000,
  10,
  "Too many registration attempts. Please try again later.",
);

export const verifyOtpRateLimiter = createAuthRateLimiter(
  15 * 60 * 1000,
  env.NODE_ENV === "test" ? 200 : 10,
  "Too many OTP verification attempts. Please try again later.",
);

export const resendOtpRateLimiter = createAuthRateLimiter(
  60 * 60 * 1000,
  env.NODE_ENV === "test" ? 100 : 5,
  "Too many OTP resend requests. Please try again later.",
);

export const checkoutOtpResendRateLimiter = createAuthRateLimiter(
  60 * 60 * 1000,
  5,
  "Too many checkout OTP resend requests from your IP. Please try again later.",
);

export const loginRateLimiter = createAuthRateLimiter(
  15 * 60 * 1000,
  env.NODE_ENV === "test" ? 200 : 15,
  "Too many login attempts. Please try again later.",
);

export const refreshRateLimiter = createAuthRateLimiter(
  15 * 60 * 1000,
  60,
  "Too many session refresh requests. Please try again later.",
);

export const forgotPasswordRateLimiter = createAuthRateLimiter(
  60 * 60 * 1000,
  5,
  "Too many password reset requests. Please try again later.",
);

export const resetPasswordRateLimiter = createAuthRateLimiter(
  15 * 60 * 1000,
  10,
  "Too many password reset attempts. Please try again later.",
);

export const changePasswordRateLimiter = createAuthRateLimiter(
  15 * 60 * 1000,
  env.NODE_ENV === "test" ? 100 : 10,
  "Too many password change attempts. Please try again later.",
);

export const sessionManageRateLimiter = createAuthRateLimiter(
  15 * 60 * 1000,
  env.NODE_ENV === "test" ? 200 : 40,
  "Too many session management requests. Please try again later.",
);

export const checkoutInitiateRateLimiter = createAuthRateLimiter(
  15 * 60 * 1000,
  env.NODE_ENV === "test" ? 500 : 15,
  "Too many checkout requests. Please wait a few minutes before trying again.",
);