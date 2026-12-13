import { Router } from "express";

import { UserRole } from "../../generated/prisma/client.js";
import {
  optionalAuth,
  requireAuth,
  requireRole,
} from "../../middlewares/auth.middleware.js";
import { validateRequest } from "../../middlewares/validateRequest.middleware.js";
import {
  createCategoryController,
  deleteCategoryController,
  getCategoryController,
  listCategoriesController,
  updateCategoryController,
} from "./category.controller.js";
import {
  categoryIdentifierParamSchema,
  categoryIdParamSchema,
  createCategorySchema,
  listCategoriesSchema,
  updateCategorySchema,
} from "./category.validation.js";

const router = Router();

router.get(
  "/",
  optionalAuth,
  validateRequest(listCategoriesSchema),
  listCategoriesController,
);
router.get(
  "/:identifier",
  optionalAuth,
  validateRequest(categoryIdentifierParamSchema),
  getCategoryController,
);

router.post(
  "/",
  requireAuth,
  requireRole(UserRole.ADMIN),
  validateRequest(createCategorySchema),
  createCategoryController,
);
router.patch(
  "/:id",
  requireAuth,
  requireRole(UserRole.ADMIN),
  validateRequest(updateCategorySchema),
  updateCategoryController,
);
router.delete(
  "/:id",
  requireAuth,
  requireRole(UserRole.ADMIN),
  validateRequest(categoryIdParamSchema),
  deleteCategoryController,
);

export default router;
