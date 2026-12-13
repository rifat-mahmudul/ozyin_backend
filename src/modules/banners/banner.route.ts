import { Router } from "express";
import { UserRole } from "../../generated/prisma/client.js";
import {
  requireAuth,
  requireRole,
} from "../../middlewares/auth.middleware.js";
import { validateRequest } from "../../middlewares/validateRequest.middleware.js";
import {
  createBannerController,
  deleteBannerController,
  getPublicBannersController,
  listBannersController,
  updateBannerController,
} from "./banner.controller.js";
import {
  bannerIdParamSchema,
  createBannerSchema,
  listBannersSchema,
  updateBannerSchema,
} from "./banner.validation.js";

const router = Router();

// Public storefront hero banners
router.get("/public", getPublicBannersController);

// Staff read
router.get(
  "/",
  requireAuth,
  requireRole(UserRole.ADMIN, UserRole.MODERATOR),
  validateRequest(listBannersSchema),
  listBannersController,
);

// Admin mutations
router.post(
  "/",
  requireAuth,
  requireRole(UserRole.ADMIN),
  validateRequest(createBannerSchema),
  createBannerController,
);
router.patch(
  "/:id",
  requireAuth,
  requireRole(UserRole.ADMIN),
  validateRequest(updateBannerSchema),
  updateBannerController,
);
router.delete(
  "/:id",
  requireAuth,
  requireRole(UserRole.ADMIN),
  validateRequest(bannerIdParamSchema),
  deleteBannerController,
);

export default router;
