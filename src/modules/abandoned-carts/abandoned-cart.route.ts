import { Router } from "express";
import { UserRole } from "../../generated/prisma/client.js";
import { requireAuth, requireRole } from "../../middlewares/auth.middleware.js";
import { validateRequest } from "../../middlewares/validateRequest.middleware.js";
import {
  listAbandonedCartsController,
  sendRecoveryReminderController,
  sendWhatsAppRecoveryController,
} from "./abandoned-cart.controller.js";
import {
  listAbandonedCartsSchema,
  sendRecoveryReminderSchema,
} from "./abandoned-cart.validation.js";

const router = Router();

router.use(requireAuth, requireRole(UserRole.ADMIN, UserRole.MODERATOR));

router.get(
  "/",
  validateRequest(listAbandonedCartsSchema),
  listAbandonedCartsController,
);
router.post(
  "/:source/:id/remind",
  validateRequest(sendRecoveryReminderSchema),
  sendRecoveryReminderController,
);
router.post(
  "/:source/:id/whatsapp",
  validateRequest(sendRecoveryReminderSchema),
  sendWhatsAppRecoveryController,
);

export default router;
