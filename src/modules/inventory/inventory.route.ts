import { Router } from "express";

import { UserRole } from "../../generated/prisma/client.js";
import { requireAuth, requireRole } from "../../middlewares/auth.middleware.js";
import { validateRequest } from "../../middlewares/validateRequest.middleware.js";
import {
  adjustInventoryController,
  getInventoryAlertsController,
  listInventoryController,
  listInventoryMovementsController,
  listVariantMovementsController,
  updateInventorySettingsController,
} from "./inventory.controller.js";
import {
  adjustInventorySchema,
  listInventorySchema,
  listMovementsSchema,
  updateInventorySettingsSchema,
  variantInventoryParamSchema,
} from "./inventory.validation.js";

const router = Router();

// Staff reads (ADMIN & MODERATOR)
router.get(
  "/",
  requireAuth,
  requireRole(UserRole.ADMIN, UserRole.MODERATOR),
  validateRequest(listInventorySchema),
  listInventoryController,
);
router.get(
  "/alerts",
  requireAuth,
  requireRole(UserRole.ADMIN, UserRole.MODERATOR),
  getInventoryAlertsController,
);
router.get(
  "/movements",
  requireAuth,
  requireRole(UserRole.ADMIN, UserRole.MODERATOR),
  validateRequest(listMovementsSchema),
  listInventoryMovementsController,
);
router.get(
  "/:variantId/movements",
  requireAuth,
  requireRole(UserRole.ADMIN, UserRole.MODERATOR),
  validateRequest(variantInventoryParamSchema.merge(listMovementsSchema)),
  listVariantMovementsController,
);

// Admin-only stock mutations
router.post(
  "/:variantId/adjust",
  requireAuth,
  requireRole(UserRole.ADMIN),
  validateRequest(adjustInventorySchema),
  adjustInventoryController,
);
router.patch(
  "/:variantId",
  requireAuth,
  requireRole(UserRole.ADMIN),
  validateRequest(updateInventorySettingsSchema),
  updateInventorySettingsController,
);

export default router;
