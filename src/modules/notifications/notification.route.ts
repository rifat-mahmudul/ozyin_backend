import { Router } from "express";

import { UserRole } from "../../generated/prisma/client.js";
import { requireAuth, requireRole } from "../../middlewares/auth.middleware.js";
import {
  clearAllCustomerNotificationsController,
  clearAllNotificationsController,
  deleteCustomerNotificationController,
  deleteNotificationController,
  listCustomerNotificationsController,
  listNotificationsController,
  markAllCustomerNotificationsReadController,
  markAllNotificationsReadController,
  markCustomerNotificationReadController,
  markNotificationReadController,
  streamNotificationsController,
  triggerTestNotificationController,
} from "./notification.controller.js";

const router = Router();

router.use(requireAuth);

// Customer storefront notifications (any authenticated user)
router.get("/my", listCustomerNotificationsController);
router.patch("/my/read-all", markAllCustomerNotificationsReadController);
router.patch("/my/:id/read", markCustomerNotificationReadController);
router.delete("/my", clearAllCustomerNotificationsController);
router.delete("/my/:id", deleteCustomerNotificationController);

// Staff real-time alerts (Admin / Moderator only)
router.use(requireRole(UserRole.ADMIN, UserRole.MODERATOR));

router.get("/", listNotificationsController);
router.get("/stream", streamNotificationsController);
router.patch("/read-all", markAllNotificationsReadController);
router.patch("/:id/read", markNotificationReadController);
router.delete("/", clearAllNotificationsController);
router.delete("/:id", deleteNotificationController);
router.post("/test", requireRole(UserRole.ADMIN), triggerTestNotificationController);

export default router;
