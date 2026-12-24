import { Router } from "express";
import { UserRole } from "../../generated/prisma/client.js";
import { requireAuth, requireRole } from "../../middlewares/auth.middleware.js";
import { publicMutationRateLimiter } from "../../middlewares/rateLimit.middleware.js";
import { validateRequest } from "../../middlewares/validateRequest.middleware.js";
import {
  checkReviewEligibilityController,
  createVerifiedReviewController,
  deleteReviewController,
  listAdminReviewsController,
  listPublicProductReviewsController,
  moderateReviewController,
} from "./review.controller.js";
import {
  createReviewSchema,
  listAdminReviewsSchema,
  moderateReviewSchema,
  productIdParamSchema,
  reviewIdParamSchema,
} from "./review.validation.js";

const router = Router();

// Public storefront reviews
router.get(
  "/product/:productId",
  validateRequest(productIdParamSchema),
  listPublicProductReviewsController,
);

// Authenticated customer review eligibility check (requires DELIVERED order)
router.get(
  "/product/:productId/eligibility",
  requireAuth,
  validateRequest(productIdParamSchema),
  checkReviewEligibilityController,
);

// Verified buyer submission
router.post(
  "/",
  publicMutationRateLimiter,
  requireAuth,
  validateRequest(createReviewSchema),
  createVerifiedReviewController,
);

// Staff moderation routes
router.get(
  "/admin",
  requireAuth,
  requireRole(UserRole.ADMIN, UserRole.MODERATOR),
  validateRequest(listAdminReviewsSchema),
  listAdminReviewsController,
);
router.patch(
  "/admin/:id",
  requireAuth,
  requireRole(UserRole.ADMIN, UserRole.MODERATOR),
  validateRequest(moderateReviewSchema),
  moderateReviewController,
);
router.delete(
  "/admin/:id",
  requireAuth,
  requireRole(UserRole.ADMIN, UserRole.MODERATOR),
  validateRequest(reviewIdParamSchema),
  deleteReviewController,
);

export default router;
