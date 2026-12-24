import { Router } from "express";
import { UserRole } from "../../generated/prisma/client.js";
import {
  optionalAuth,
  requireAuth,
  requireCsrfIfCookieAuth,
  requireRole,
} from "../../middlewares/auth.middleware.js";
import { couponValidateRateLimiter } from "../../middlewares/rateLimit.middleware.js";
import { validateRequest } from "../../middlewares/validateRequest.middleware.js";
import {
  createCouponController,
  deleteCouponController,
  getCouponController,
  listCouponsController,
  updateCouponController,
  validateCouponController,
} from "./coupon.controller.js";
import {
  couponIdParamSchema,
  createCouponSchema,
  listCouponsSchema,
  updateCouponSchema,
  validateCouponSchema,
} from "./coupon.validation.js";

const router = Router();

// Customer preview
router.post(
  "/validate",
  couponValidateRateLimiter,
  optionalAuth,
  requireCsrfIfCookieAuth,
  validateRequest(validateCouponSchema),
  validateCouponController,
);

// Staff reads
router.get(
  "/",
  requireAuth,
  requireRole(UserRole.ADMIN, UserRole.MODERATOR),
  validateRequest(listCouponsSchema),
  listCouponsController,
);
router.get(
  "/:id",
  requireAuth,
  requireRole(UserRole.ADMIN, UserRole.MODERATOR),
  validateRequest(couponIdParamSchema),
  getCouponController,
);

// Admin mutations
router.post(
  "/",
  requireAuth,
  requireRole(UserRole.ADMIN),
  validateRequest(createCouponSchema),
  createCouponController,
);
router.patch(
  "/:id",
  requireAuth,
  requireRole(UserRole.ADMIN),
  validateRequest(updateCouponSchema),
  updateCouponController,
);
router.delete(
  "/:id",
  requireAuth,
  requireRole(UserRole.ADMIN),
  validateRequest(couponIdParamSchema),
  deleteCouponController,
);

export default router;
