import { Router } from "express";
import {
  optionalAuth,
  requireCsrfIfCookieAuth,
} from "../../middlewares/auth.middleware.js";
import { validateRequest } from "../../middlewares/validateRequest.middleware.js";
import {
  checkoutInitiateRateLimiter,
  checkoutOtpResendRateLimiter,
  verifyOtpRateLimiter,
} from "../auth/auth-rate-limit.middleware.js";
import {
  confirmCheckoutController,
  initiateCheckoutController,
  resendCheckoutOtpController,
} from "./checkout.controller.js";
import {
  checkoutSessionParamSchema,
  confirmCheckoutSchema,
  initiateCheckoutSchema,
} from "./checkout.validation.js";

const router = Router();

router.post(
  "/initiate",
  checkoutInitiateRateLimiter,
  optionalAuth,
  requireCsrfIfCookieAuth,
  validateRequest(initiateCheckoutSchema),
  initiateCheckoutController,
);

router.post(
  "/:sessionId/resend-otp",
  optionalAuth,
  requireCsrfIfCookieAuth,
  checkoutOtpResendRateLimiter,
  validateRequest(checkoutSessionParamSchema),
  resendCheckoutOtpController,
);

router.post(
  "/:sessionId/confirm",
  optionalAuth,
  requireCsrfIfCookieAuth,
  verifyOtpRateLimiter,
  validateRequest(confirmCheckoutSchema),
  confirmCheckoutController,
);

export default router;
