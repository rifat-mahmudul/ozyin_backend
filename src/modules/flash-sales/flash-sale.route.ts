import { Router } from "express";
import { UserRole } from "../../generated/prisma/client.js";
import { requireAuth, requireRole } from "../../middlewares/auth.middleware.js";
import { validateRequest } from "../../middlewares/validateRequest.middleware.js";
import {
  createFlashSaleController,
  deleteFlashSaleController,
  listActiveFlashSalesController,
  listFlashSalesAdminController,
  updateFlashSaleController,
} from "./flash-sale.controller.js";
import {
  createFlashSaleSchema,
  flashSaleIdParamSchema,
  listFlashSalesSchema,
  updateFlashSaleSchema,
} from "./flash-sale.validation.js";

const router = Router();

// Public live flash sales with countdown items
router.get("/active", listActiveFlashSalesController);

// Admin & Moderator view
router.get(
  "/",
  requireAuth,
  requireRole(UserRole.ADMIN, UserRole.MODERATOR),
  validateRequest(listFlashSalesSchema),
  listFlashSalesAdminController,
);

// Admin-only mutations
router.post(
  "/",
  requireAuth,
  requireRole(UserRole.ADMIN),
  validateRequest(createFlashSaleSchema),
  createFlashSaleController,
);

router.patch(
  "/:id",
  requireAuth,
  requireRole(UserRole.ADMIN),
  validateRequest(updateFlashSaleSchema),
  updateFlashSaleController,
);

router.delete(
  "/:id",
  requireAuth,
  requireRole(UserRole.ADMIN),
  validateRequest(flashSaleIdParamSchema),
  deleteFlashSaleController,
);

export default router;
