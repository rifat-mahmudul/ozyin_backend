import { Router } from "express";
import { UserRole } from "../../generated/prisma/client.js";
import { requireAuth, requireRole } from "../../middlewares/auth.middleware.js";
import { validateRequest } from "../../middlewares/validateRequest.middleware.js";
import {
  createBundleController,
  deleteBundleController,
  listActiveBundlesController,
  listBundlesAdminController,
  updateBundleController,
} from "./bundle.controller.js";
import {
  bundleIdParamSchema,
  createBundleSchema,
  listBundlesSchema,
  updateBundleSchema,
} from "./bundle.validation.js";

const router = Router();

// Public storefront combo bundles
router.get("/active", listActiveBundlesController);

// Admin & Moderator listing
router.get(
  "/",
  requireAuth,
  requireRole(UserRole.ADMIN, UserRole.MODERATOR),
  validateRequest(listBundlesSchema),
  listBundlesAdminController,
);

// Admin-only mutations
router.post(
  "/",
  requireAuth,
  requireRole(UserRole.ADMIN),
  validateRequest(createBundleSchema),
  createBundleController,
);

router.patch(
  "/:id",
  requireAuth,
  requireRole(UserRole.ADMIN),
  validateRequest(updateBundleSchema),
  updateBundleController,
);

router.delete(
  "/:id",
  requireAuth,
  requireRole(UserRole.ADMIN),
  validateRequest(bundleIdParamSchema),
  deleteBundleController,
);

export default router;
