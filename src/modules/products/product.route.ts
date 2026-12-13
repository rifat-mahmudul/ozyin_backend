import { Router } from "express";

import { UserRole } from "../../generated/prisma/client.js";
import { requireAuth, requireRole, optionalAuth } from "../../middlewares/auth.middleware.js";
import { publicMutationRateLimiter } from "../../middlewares/rateLimit.middleware.js";
import { validateRequest } from "../../middlewares/validateRequest.middleware.js";
import {
  listMyProductViewsController,
  recordProductViewController,
} from "../product-views/product-view.controller.js";
import { recordProductViewSchema } from "../product-views/product-view.validation.js";
import {
  addProductImageController,
  addVariantController,
  bulkUpdateProductStatusController,
  createProductController,
  deleteProductController,
  deleteProductImageController,
  deleteVariantController,
  getAdminMerchandisingInsightsController,
  getProductController,
  getProductRecommendationsController,
  listPersonalizedProductsController,
  listProductsController,
  listTrendingProductsController,
  updateProductController,
  updateProductImageController,
  updateVariantController,
} from "./product.controller.js";
import {
  addProductImageSchema,
  bulkUpdateProductStatusSchema,
  createProductSchema,
  createVariantSchema,
  listProductsSchema,
  productIdentifierParamSchema,
  productIdParamSchema,
  productImageParamSchema,
  updateProductImageSchema,
  updateProductSchema,
  updateVariantSchema,
  variantParamSchema,
} from "./product.validation.js";

const router = Router();

// Public & Staff catalog reads
router.get(
  "/",
  optionalAuth,
  validateRequest(listProductsSchema),
  listProductsController,
);
router.get("/trending", optionalAuth, listTrendingProductsController);
router.get("/personalized", optionalAuth, listPersonalizedProductsController);
router.get("/views/me", requireAuth, listMyProductViewsController);
router.get(
  "/admin/merchandising-insights",
  requireAuth,
  requireRole(UserRole.ADMIN, UserRole.MODERATOR),
  getAdminMerchandisingInsightsController,
);
router.get(
  "/:identifier/recommendations",
  optionalAuth,
  validateRequest(productIdentifierParamSchema),
  getProductRecommendationsController,
);
router.post(
  "/:identifier/view",
  publicMutationRateLimiter,
  optionalAuth,
  validateRequest(recordProductViewSchema),
  recordProductViewController,
);
router.get(
  "/:identifier",
  optionalAuth,
  validateRequest(productIdentifierParamSchema),
  getProductController,
);

// Admin product mutations
router.post(
  "/",
  requireAuth,
  requireRole(UserRole.ADMIN),
  validateRequest(createProductSchema),
  createProductController,
);
router.patch(
  "/bulk-status",
  requireAuth,
  requireRole(UserRole.ADMIN),
  validateRequest(bulkUpdateProductStatusSchema),
  bulkUpdateProductStatusController,
);
router.patch(
  "/:id",
  requireAuth,
  requireRole(UserRole.ADMIN),
  validateRequest(updateProductSchema),
  updateProductController,
);
router.delete(
  "/:id",
  requireAuth,
  requireRole(UserRole.ADMIN),
  validateRequest(productIdParamSchema),
  deleteProductController,
);

// Admin variant mutations
router.post(
  "/:id/variants",
  requireAuth,
  requireRole(UserRole.ADMIN),
  validateRequest(createVariantSchema),
  addVariantController,
);
router.patch(
  "/:id/variants/:variantId",
  requireAuth,
  requireRole(UserRole.ADMIN),
  validateRequest(updateVariantSchema),
  updateVariantController,
);
router.delete(
  "/:id/variants/:variantId",
  requireAuth,
  requireRole(UserRole.ADMIN),
  validateRequest(variantParamSchema),
  deleteVariantController,
);

// Admin product image mutations
router.post(
  "/:id/images",
  requireAuth,
  requireRole(UserRole.ADMIN),
  validateRequest(addProductImageSchema),
  addProductImageController,
);
router.patch(
  "/:id/images/:imageId",
  requireAuth,
  requireRole(UserRole.ADMIN),
  validateRequest(updateProductImageSchema),
  updateProductImageController,
);
router.delete(
  "/:id/images/:imageId",
  requireAuth,
  requireRole(UserRole.ADMIN),
  validateRequest(productImageParamSchema),
  deleteProductImageController,
);

export default router;
