import { Router } from "express";
import { UserRole } from "../../generated/prisma/client.js";
import { requireAuth, requireRole } from "../../middlewares/auth.middleware.js";
import { validateRequest } from "../../middlewares/validateRequest.middleware.js";
import {
  createStaffController,
  exportCustomerSegmentsCsvController,
  getUserController,
  listCustomerSegmentsController,
  listUsersController,
  updateUserRoleController,
  updateUserStatusController,
} from "./user.controller.js";
import {
  createStaffSchema,
  customerSegmentsQuerySchema,
  listUsersSchema,
  updateUserRoleSchema,
  updateUserStatusSchema,
  userIdParamSchema,
} from "./user.validation.js";

const router = Router();

router.use(requireAuth);

// Staff reads
router.get(
  "/",
  requireRole(UserRole.ADMIN, UserRole.MODERATOR),
  validateRequest(listUsersSchema),
  listUsersController,
);
router.get(
  "/segments",
  requireRole(UserRole.ADMIN, UserRole.MODERATOR),
  validateRequest(customerSegmentsQuerySchema),
  listCustomerSegmentsController,
);
router.get(
  "/segments/export",
  requireRole(UserRole.ADMIN),
  validateRequest(customerSegmentsQuerySchema),
  exportCustomerSegmentsCsvController,
);
router.get(
  "/:id",
  requireRole(UserRole.ADMIN, UserRole.MODERATOR),
  validateRequest(userIdParamSchema),
  getUserController,
);

// Admin-only mutations
router.post(
  "/staff",
  requireRole(UserRole.ADMIN),
  validateRequest(createStaffSchema),
  createStaffController,
);
router.patch(
  "/:id/status",
  requireRole(UserRole.ADMIN),
  validateRequest(updateUserStatusSchema),
  updateUserStatusController,
);
router.patch(
  "/:id/role",
  requireRole(UserRole.ADMIN),
  validateRequest(updateUserRoleSchema),
  updateUserRoleController,
);

export default router;
