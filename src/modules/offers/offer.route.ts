import { Router } from "express";
import { UserRole } from "../../generated/prisma/client.js";
import {
  optionalAuth,
  requireAuth,
  requireCsrfIfCookieAuth,
  requireRole,
} from "../../middlewares/auth.middleware.js";
import { publicMutationRateLimiter } from "../../middlewares/rateLimit.middleware.js";
import { validateRequest } from "../../middlewares/validateRequest.middleware.js";
import {
  createOfferController,
  deleteOfferController,
  evaluateOfferController,
  getOfferController,
  getPopupOffersController,
  listOffersController,
  updateOfferController,
} from "./offer.controller.js";
import {
  createOfferSchema,
  evaluateOfferSchema,
  listOffersSchema,
  offerIdParamSchema,
  updateOfferSchema,
} from "./offer.validation.js";

const router = Router();

// Public storefront endpoints
router.get("/popup", getPopupOffersController);
router.post(
  "/evaluate",
  publicMutationRateLimiter,
  optionalAuth,
  requireCsrfIfCookieAuth,
  validateRequest(evaluateOfferSchema),
  evaluateOfferController,
);

// Staff reads
router.get(
  "/",
  requireAuth,
  requireRole(UserRole.ADMIN, UserRole.MODERATOR),
  validateRequest(listOffersSchema),
  listOffersController,
);
router.get(
  "/:id",
  requireAuth,
  requireRole(UserRole.ADMIN, UserRole.MODERATOR),
  validateRequest(offerIdParamSchema),
  getOfferController,
);

// Admin mutations
router.post(
  "/",
  requireAuth,
  requireRole(UserRole.ADMIN),
  validateRequest(createOfferSchema),
  createOfferController,
);
router.patch(
  "/:id",
  requireAuth,
  requireRole(UserRole.ADMIN),
  validateRequest(updateOfferSchema),
  updateOfferController,
);
router.delete(
  "/:id",
  requireAuth,
  requireRole(UserRole.ADMIN),
  validateRequest(offerIdParamSchema),
  deleteOfferController,
);

export default router;
