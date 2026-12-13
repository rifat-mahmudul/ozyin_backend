import { Router } from "express";
import { UserRole } from "../../generated/prisma/client.js";
import { requireAuth, requireRole } from "../../middlewares/auth.middleware.js";
import { validateRequest } from "../../middlewares/validateRequest.middleware.js";
import {
  bulkUpdateOrderStatusController,
  createAdminOrderController,
  exportAdminOrdersController,
  getAdminOrderController,
  getMyOrderController,
  listAdminOrdersController,
  listMyOrdersController,
  updateOrderNoteController,
  updateOrderStatusController,
} from "./order.controller.js";
import {
  bulkUpdateOrderStatusSchema,
  createAdminOrderSchema,
  listAdminOrdersSchema,
  listMyOrdersSchema,
  orderIdentifierParamSchema,
  updateOrderNoteSchema,
  updateOrderStatusSchema,
} from "./order.validation.js";

const router = Router();

router.use(requireAuth);

// Staff order operations (ADMIN & MODERATOR)
router.get(
  "/admin",
  requireRole(UserRole.ADMIN, UserRole.MODERATOR),
  validateRequest(listAdminOrdersSchema),
  listAdminOrdersController,
);
router.post(
  "/admin",
  requireRole(UserRole.ADMIN, UserRole.MODERATOR),
  validateRequest(createAdminOrderSchema),
  createAdminOrderController,
);
router.get(
  "/admin/export",
  requireRole(UserRole.ADMIN, UserRole.MODERATOR),
  validateRequest(listAdminOrdersSchema),
  exportAdminOrdersController,
);
router.patch(
  "/admin/bulk-status",
  requireRole(UserRole.ADMIN, UserRole.MODERATOR),
  validateRequest(bulkUpdateOrderStatusSchema),
  bulkUpdateOrderStatusController,
);
router.get(
  "/admin/:identifier",
  requireRole(UserRole.ADMIN, UserRole.MODERATOR),
  validateRequest(orderIdentifierParamSchema),
  getAdminOrderController,
);
router.patch(
  "/admin/:identifier/status",
  requireRole(UserRole.ADMIN, UserRole.MODERATOR),
  validateRequest(updateOrderStatusSchema),
  updateOrderStatusController,
);
router.patch(
  "/admin/:identifier/note",
  requireRole(UserRole.ADMIN, UserRole.MODERATOR),
  validateRequest(updateOrderNoteSchema),
  updateOrderNoteController,
);

// Customer order routes
router.get("/my", validateRequest(listMyOrdersSchema), listMyOrdersController);
router.get(
  "/my/:identifier",
  validateRequest(orderIdentifierParamSchema),
  getMyOrderController,
);

export default router;
