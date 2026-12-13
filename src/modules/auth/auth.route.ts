import { Router } from "express";

import {
  requireAuth,
  requireCsrfForCookieEndpoint,
} from "../../middlewares/auth.middleware.js";
import { validateRequest } from "../../middlewares/validateRequest.middleware.js";
import {
  changePasswordRateLimiter,
  forgotPasswordRateLimiter,
  loginRateLimiter,
  refreshRateLimiter,
  registerRateLimiter,
  resendOtpRateLimiter,
  resetPasswordRateLimiter,
  sessionManageRateLimiter,
  verifyOtpRateLimiter,
} from "./auth-rate-limit.middleware.js";
import { publicMutationRateLimiter } from "../../middlewares/rateLimit.middleware.js";
import {
  changePasswordController,
  forgotPasswordController,
  getMeController,
  listSessionsController,
  loginController,
  logoutAllController,
  logoutController,
  refreshController,
  registerController,
  resendLoginOtpController,
  resendVerificationController,
  resetPasswordController,
  revokeSessionController,
  updateMeController,
  verifyEmailController,
  verifyLoginOtpController,
} from "./auth.controller.js";
import {
  changePasswordSchema,
  forgotPasswordSchema,
  loginSchema,
  registerSchema,
  resendLoginOtpSchema,
  resendVerificationSchema,
  resetPasswordSchema,
  sessionFamilyParamSchema,
  updateProfileSchema,
  verifyEmailSchema,
  verifyLoginOtpSchema,
} from "./auth.validation.js";

const router = Router();

router.post(
  "/register",
  registerRateLimiter,
  validateRequest(registerSchema),
  registerController,
);
router.post(
  "/verify-email",
  verifyOtpRateLimiter,
  validateRequest(verifyEmailSchema),
  verifyEmailController,
);
router.post(
  "/resend-verification",
  resendOtpRateLimiter,
  validateRequest(resendVerificationSchema),
  resendVerificationController,
);
router.post(
  "/login",
  loginRateLimiter,
  validateRequest(loginSchema),
  loginController,
);
router.post(
  "/login/verify-otp",
  verifyOtpRateLimiter,
  validateRequest(verifyLoginOtpSchema),
  verifyLoginOtpController,
);
router.post(
  "/login/resend-otp",
  resendOtpRateLimiter,
  validateRequest(resendLoginOtpSchema),
  resendLoginOtpController,
);
router.post(
  "/refresh",
  refreshRateLimiter,
  requireCsrfForCookieEndpoint,
  refreshController,
);
router.post("/logout", requireCsrfForCookieEndpoint, logoutController);
router.post("/logout-all", requireAuth, logoutAllController);
router.get("/sessions", requireAuth, listSessionsController);
router.delete(
  "/sessions/:familyId",
  requireAuth,
  sessionManageRateLimiter,
  validateRequest(sessionFamilyParamSchema),
  revokeSessionController,
);
router.get("/me", requireAuth, getMeController);
router.patch(
  "/me",
  requireAuth,
  publicMutationRateLimiter,
  validateRequest(updateProfileSchema),
  updateMeController,
);
router.post(
  "/change-password",
  requireAuth,
  changePasswordRateLimiter,
  validateRequest(changePasswordSchema),
  changePasswordController,
);
router.post(
  "/forgot-password",
  forgotPasswordRateLimiter,
  validateRequest(forgotPasswordSchema),
  forgotPasswordController,
);
router.post(
  "/reset-password",
  resetPasswordRateLimiter,
  validateRequest(resetPasswordSchema),
  resetPasswordController,
);

export default router;
