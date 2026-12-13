import { Router } from "express";

import { UserRole } from "../../generated/prisma/client.js";
import { requireAuth, requireRole } from "../../middlewares/auth.middleware.js";
import {
  clearAllNotificationsController,
  deleteNotificationController,
  listNotificationsController,
  markAllNotificationsReadController,
  markNotificationReadController,
  streamNotificationsController,
  triggerTestNotificationController,
} from "./notification.controller.js";

const router = Router();

router.use(requireAuth, requireRole(UserRole.ADMIN, UserRole.MODERATOR));

router.get("/", listNotificationsController);
router.get("/stream", streamNotificationsController);
router.patch("/read-all", markAllNotificationsReadController);
router.patch("/:id/read", markNotificationReadController);
router.delete("/", clearAllNotificationsController);
router.delete("/:id", deleteNotificationController);
router.post("/test", requireRole(UserRole.ADMIN), triggerTestNotificationController);

export default router;
