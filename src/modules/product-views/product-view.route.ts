import { Router } from "express";

import { UserRole } from "../../generated/prisma/client.js";
import { requireAuth, requireRole } from "../../middlewares/auth.middleware.js";
import { validateRequest } from "../../middlewares/validateRequest.middleware.js";
import {
  listProductViewsAdminController,
  sendProductViewMarketingController,
} from "./product-view.controller.js";
import {
  listProductViewsSchema,
  sendProductViewMarketingSchema,
} from "./product-view.validation.js";

const router = Router();

router.use(requireAuth, requireRole(UserRole.ADMIN, UserRole.MODERATOR));

router.get(
  "/",
  validateRequest(listProductViewsSchema),
  listProductViewsAdminController,
);

router.post(
  "/:id/marketing",
  requireRole(UserRole.ADMIN),
  validateRequest(sendProductViewMarketingSchema),
  sendProductViewMarketingController,
);

export default router;
