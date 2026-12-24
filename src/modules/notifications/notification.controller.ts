import { RequestHandler, Response } from "express";

import { HTTP_STATUS } from "../../constants/http-status.constants.js";
import { catchAsync } from "../../utils/catchAsync.js";
import { sendResponse } from "../../utils/sendResponse.js";
import {
  clearAllNotificationsForUser,
  deleteNotificationForUser,
  listNotificationsForUser,
  markAllNotificationsReadForUser,
  markNotificationReadForUser,
  notificationBus,
  publishRealtimeNotification,
  RealtimeNotification,
} from "./realtime-notification.service.js";
import {
  clearAllCustomerNotifications,
  deleteCustomerNotification,
  listCustomerNotifications,
  markAllCustomerNotificationsRead,
  markCustomerNotificationRead,
} from "./customer-notification.service.js";

export const listCustomerNotificationsController: RequestHandler =
  catchAsync(async (req, res) => {
    const data = await listCustomerNotifications(req.user!.id);
    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Customer notifications fetched successfully",
      data,
    });
  });

export const markCustomerNotificationReadController: RequestHandler =
  catchAsync(async (req, res) => {
    const { id } = req.params;
    markCustomerNotificationRead(req.user!.id, String(id));
    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Notification marked as read",
      data: { id },
    });
  });

export const markAllCustomerNotificationsReadController: RequestHandler =
  catchAsync(async (req, res) => {
    markAllCustomerNotificationsRead(req.user!.id);
    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "All notifications marked as read",
      data: null,
    });
  });

export const deleteCustomerNotificationController: RequestHandler =
  catchAsync(async (req, res) => {
    const { id } = req.params;
    deleteCustomerNotification(req.user!.id, String(id));
    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Notification dismissed",
      data: { id },
    });
  });

export const clearAllCustomerNotificationsController: RequestHandler =
  catchAsync(async (req, res) => {
    clearAllCustomerNotifications(req.user!.id);
    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "All notifications cleared",
      data: null,
    });
  });

export const listNotificationsController: RequestHandler = catchAsync(
  async (req, res) => {
    const userId = req.user!.id;
    const data = await listNotificationsForUser(userId);
    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Notifications fetched successfully",
      data,
    });
  },
);

export const markNotificationReadController: RequestHandler = catchAsync(
  async (req, res) => {
    const userId = req.user!.id;
    const { id } = req.params;
    markNotificationReadForUser(userId, String(id));
    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Notification marked as read",
      data: { id },
    });
  },
);

export const markAllNotificationsReadController: RequestHandler = catchAsync(
  async (req, res) => {
    const userId = req.user!.id;
    markAllNotificationsReadForUser(userId);
    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "All notifications marked as read",
      data: null,
    });
  },
);

export const deleteNotificationController: RequestHandler = catchAsync(
  async (req, res) => {
    const userId = req.user!.id;
    const { id } = req.params;
    deleteNotificationForUser(userId, String(id));
    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Notification deleted",
      data: { id },
    });
  },
);

export const clearAllNotificationsController: RequestHandler = catchAsync(
  async (req, res) => {
    const userId = req.user!.id;
    clearAllNotificationsForUser(userId);
    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "All notifications cleared",
      data: null,
    });
  },
);

export const triggerTestNotificationController: RequestHandler = catchAsync(
  async (req, res) => {
    const notification = publishRealtimeNotification({
      type: "NEW_ORDER",
      severity: "info",
      title: "Live Stream Verified",
      message: `Real-time alert test triggered by ${req.user?.email ?? "Admin"}.`,
      href: "/admin/orders",
    });

    sendResponse(res, {
      statusCode: HTTP_STATUS.CREATED,
      message: "Test real-time notification dispatched",
      data: { notification },
    });
  },
);

const MAX_SSE_PER_USER = 5;
const MAX_SSE_GLOBAL = 200;
const activeSseResponses = new Set<Response>();
const activeSseCountByUser = new Map<string, number>();

export const closeAllNotificationStreams = (): void => {
  for (const res of activeSseResponses) {
    try {
      if (!res.writableEnded) {
        res.end();
      }
    } catch {
      // Ignore already destroyed streams
    }
  }
  activeSseResponses.clear();
  activeSseCountByUser.clear();
};

export const streamNotificationsController: RequestHandler = (req, res) => {
  const userId = req.user?.id ?? "anonymous";
  const userCount = activeSseCountByUser.get(userId) ?? 0;

  if (
    activeSseResponses.size >= MAX_SSE_GLOBAL ||
    userCount >= MAX_SSE_PER_USER
  ) {
    res.status(HTTP_STATUS.TOO_MANY_REQUESTS).json({
      success: false,
      message: "Too many active notification streams.",
    });
    return;
  }

  req.setTimeout(0);
  res.setTimeout(0);

  activeSseResponses.add(res);
  activeSseCountByUser.set(userId, userCount + 1);
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");

  if (typeof res.flushHeaders === "function") {
    res.flushHeaders();
  }

  const safeWrite = (chunk: string) => {
    if (res.writableEnded || res.destroyed) return;
    try {
      res.write(chunk);
    } catch {
      // Stream already closed by client
    }
  };

  safeWrite(`event: connected\ndata: ${JSON.stringify({ ok: true })}\n\n`);

  const onNotification = (payload: RealtimeNotification) => {
    safeWrite(`event: notification\ndata: ${JSON.stringify(payload)}\n\n`);
  };

  notificationBus.on("notification", onNotification);

  const heartbeat = setInterval(() => {
    safeWrite(": ping\n\n");
  }, 25_000);
  heartbeat.unref();

  req.on("close", () => {
    activeSseResponses.delete(res);
    const current = activeSseCountByUser.get(userId) ?? 1;
    if (current <= 1) {
      activeSseCountByUser.delete(userId);
    } else {
      activeSseCountByUser.set(userId, current - 1);
    }
    clearInterval(heartbeat);
    notificationBus.off("notification", onNotification);
    if (!res.writableEnded) {
      res.end();
    }
  });
};
