import { Router } from "express";
import { UserRole } from "../../generated/prisma/client.js";
import {
  optionalAuth,
  requireAuth,
  requireCsrfIfCookieAuth,
  requireRole,
} from "../../middlewares/auth.middleware.js";
import { bkashPaymentRateLimiter } from "../../middlewares/rateLimit.middleware.js";
import { validateRequest } from "../../middlewares/validateRequest.middleware.js";
import {
  cancelBkashPaymentController,
  createBkashPaymentController,
  executeBkashPaymentController,
  getPaymentController,
  listPaymentsController,
  queryBkashPaymentAdminController,
  verifyPaymentController,
} from "./payment.controller.js";
import {
  cancelBkashPaymentSchema,
  createBkashPaymentSchema,
  executeBkashPaymentSchema,
  listPaymentsSchema,
  paymentIdParamSchema,
  verifyPaymentSchema,
} from "./payment.validation.js";

const router = Router();

// Customer & Guest bKash Tokenized Checkout Routes
router.post(
  "/bkash/create",
  bkashPaymentRateLimiter,
  optionalAuth,
  requireCsrfIfCookieAuth,
  validateRequest(createBkashPaymentSchema),
  createBkashPaymentController,
);

router.post(
  "/bkash/execute",
  bkashPaymentRateLimiter,
  optionalAuth,
  requireCsrfIfCookieAuth,
  validateRequest(executeBkashPaymentSchema),
  executeBkashPaymentController,
);

router.post(
  "/bkash/cancel",
  bkashPaymentRateLimiter,
  optionalAuth,
  requireCsrfIfCookieAuth,
  validateRequest(cancelBkashPaymentSchema),
  cancelBkashPaymentController,
);

// Staff Payment Verification & Live bKash Query Routes
router.use(requireAuth, requireRole(UserRole.ADMIN, UserRole.MODERATOR));

router.get("/", validateRequest(listPaymentsSchema), listPaymentsController);
router.get(
  "/:id",
  validateRequest(paymentIdParamSchema),
  getPaymentController,
);
router.patch(
  "/:id/verify",
  validateRequest(verifyPaymentSchema),
  verifyPaymentController,
);
router.post(
  "/:id/bkash-query",
  validateRequest(paymentIdParamSchema),
  queryBkashPaymentAdminController,
);

export default router;
