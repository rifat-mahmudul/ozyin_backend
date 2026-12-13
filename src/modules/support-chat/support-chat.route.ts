import { Router } from "express";

import { UserRole } from "../../generated/prisma/client.js";
import {
  requireAuth,
  requireRole,
} from "../../middlewares/auth.middleware.js";
import { publicMutationRateLimiter } from "../../middlewares/rateLimit.middleware.js";
import { validateRequest } from "../../middlewares/validateRequest.middleware.js";
import {
  getAdminConversationController,
  getCustomerConversationController,
  listAdminConversationsController,
  listMyConversationsController,
  replyAdminConversationController,
  sendCustomerMessageController,
  setAdminReadStateController,
  setCustomerReadStateController,
  startSupportConversationController,
  updateConversationStatusController,
} from "./support-chat.controller.js";
import {
  listAdminConversationsSchema,
  replyConversationSchema,
  sendCustomerMessageSchema,
  setSupportReadStateSchema,
  startSupportConversationSchema,
  supportConversationIdParamSchema,
  updateConversationStatusSchema,
} from "./support-chat.validation.js";

const router = Router();

// Authenticated Customer Live Support Routes (login required)
router.post(
  "/",
  publicMutationRateLimiter,
  requireAuth,
  validateRequest(startSupportConversationSchema),
  startSupportConversationController,
);
router.get("/my", requireAuth, listMyConversationsController);
router.get(
  "/my/:id",
  requireAuth,
  validateRequest(supportConversationIdParamSchema),
  getCustomerConversationController,
);
router.post(
  "/my/:id/messages",
  publicMutationRateLimiter,
  requireAuth,
  validateRequest(sendCustomerMessageSchema),
  sendCustomerMessageController,
);
router.patch(
  "/my/:id/read",
  publicMutationRateLimiter,
  requireAuth,
  validateRequest(setSupportReadStateSchema),
  setCustomerReadStateController,
);

// Admin & Moderator Support Inbox Routes
router.get(
  "/admin",
  requireAuth,
  requireRole(UserRole.ADMIN, UserRole.MODERATOR),
  validateRequest(listAdminConversationsSchema),
  listAdminConversationsController,
);
router.get(
  "/admin/:id",
  requireAuth,
  requireRole(UserRole.ADMIN, UserRole.MODERATOR),
  validateRequest(supportConversationIdParamSchema),
  getAdminConversationController,
);
router.post(
  "/admin/:id/reply",
  requireAuth,
  requireRole(UserRole.ADMIN, UserRole.MODERATOR),
  validateRequest(replyConversationSchema),
  replyAdminConversationController,
);
router.patch(
  "/admin/:id/read",
  requireAuth,
  requireRole(UserRole.ADMIN, UserRole.MODERATOR),
  validateRequest(setSupportReadStateSchema),
  setAdminReadStateController,
);
router.patch(
  "/admin/:id/status",
  requireAuth,
  requireRole(UserRole.ADMIN, UserRole.MODERATOR),
  validateRequest(updateConversationStatusSchema),
  updateConversationStatusController,
);

export default router;
