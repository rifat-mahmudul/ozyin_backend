import { Router } from "express";

import { UserRole } from "../../generated/prisma/client.js";
import {
  optionalAuth,
  requireAuth,
  requireRole,
} from "../../middlewares/auth.middleware.js";
import { validateRequest } from "../../middlewares/validateRequest.middleware.js";
import {
  createBrandController,
  deleteBrandController,
  getBrandController,
  listBrandsController,
  updateBrandController,
} from "./brand.controller.js";
import {
  brandIdentifierParamSchema,
  brandIdParamSchema,
  createBrandSchema,
  listBrandsSchema,
  updateBrandSchema,
} from "./brand.validation.js";

const router = Router();

router.get(
  "/",
  optionalAuth,
  validateRequest(listBrandsSchema),
  listBrandsController,
);
router.get(
  "/:identifier",
  optionalAuth,
  validateRequest(brandIdentifierParamSchema),
  getBrandController,
);

router.post(
  "/",
  requireAuth,
  requireRole(UserRole.ADMIN),
  validateRequest(createBrandSchema),
  createBrandController,
);
router.patch(
  "/:id",
  requireAuth,
  requireRole(UserRole.ADMIN),
  validateRequest(updateBrandSchema),
  updateBrandController,
);
router.delete(
  "/:id",
  requireAuth,
  requireRole(UserRole.ADMIN),
  validateRequest(brandIdParamSchema),
  deleteBrandController,
);

export default router;
