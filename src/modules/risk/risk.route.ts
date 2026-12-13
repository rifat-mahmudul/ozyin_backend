import { Router } from "express";
import { UserRole } from "../../generated/prisma/client.js";
import { requireAuth, requireRole } from "../../middlewares/auth.middleware.js";
import { validateRequest } from "../../middlewares/validateRequest.middleware.js";
import {
  deleteBlockedPhoneController,
  listBlockedPhonesController,
  upsertBlockedPhoneController,
} from "./risk.controller.js";
import {
  blockedPhoneIdParamSchema,
  listBlockedPhonesSchema,
  upsertBlockedPhoneSchema,
} from "./risk.validation.js";

const router = Router();

router.use(requireAuth, requireRole(UserRole.ADMIN, UserRole.MODERATOR));

router.get(
  "/blocked-phones",
  validateRequest(listBlockedPhonesSchema),
  listBlockedPhonesController,
);
router.post(
  "/blocked-phones",
  validateRequest(upsertBlockedPhoneSchema),
  upsertBlockedPhoneController,
);
router.delete(
  "/blocked-phones/:id",
  validateRequest(blockedPhoneIdParamSchema),
  deleteBlockedPhoneController,
);

export default router;
