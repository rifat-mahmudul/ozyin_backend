import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";

import { prisma } from "../../lib/prisma.js";

export type RealtimeNotificationType =
  | "NEW_ORDER"
  | "ORDER_STATUS"
  | "PAYMENT_VERIFIED"
  | "NEW_REVIEW"
  | "LOW_STOCK"
  | "RISK_ALERT"
  | "SUPPORT_CHAT"
  | "CAREER_APPLICATION";

export type NotificationSeverity = "info" | "success" | "warning" | "danger";

export interface RealtimeNotification {
  id: string;
  type: RealtimeNotificationType;
  severity: NotificationSeverity;
  title: string;
  message: string;
  href: string;
  createdAt: string;
  meta?: Record<string, unknown>;
}

export interface AdminNotificationItem extends RealtimeNotification {
  isRead: boolean;
}

const MAX_BUFFER_SIZE = 60;
const notificationBuffer: RealtimeNotification[] = [];
const readIdsByUser = new Map<string, Set<string>>();
const readAllCutoffByUser = new Map<string, number>();
const deletedIdsByUser = new Map<string, Set<string>>();
const clearedAllCutoffByUser = new Map<string, number>();

export const notificationBus = new EventEmitter();
notificationBus.setMaxListeners(100);

export function publishRealtimeNotification(
  input: Omit<RealtimeNotification, "id" | "createdAt"> & {
    id?: string;
    createdAt?: string;
  },
): RealtimeNotification {
  const payload: RealtimeNotification = {
    id: input.id ?? `evt_${randomUUID()}`,
    type: input.type,
    severity: input.severity,
    title: input.title,
    message: input.message,
    href: input.href,
    createdAt: input.createdAt ?? new Date().toISOString(),
    meta: input.meta,
  };

  const existingIdx = notificationBuffer.findIndex((x) => x.id === payload.id);
  if (existingIdx >= 0) {
    notificationBuffer.splice(existingIdx, 1);
  }
  notificationBuffer.unshift(payload);
  if (notificationBuffer.length > MAX_BUFFER_SIZE) {
    notificationBuffer.length = MAX_BUFFER_SIZE;
  }

  notificationBus.emit("notification", payload);
  return payload;
}

function isItemRead(userId: string, item: RealtimeNotification): boolean {
  const userReadSet = readIdsByUser.get(userId);
  if (userReadSet?.has(item.id)) {
    return true;
  }
  const cutoff = readAllCutoffByUser.get(userId);
  if (cutoff && new Date(item.createdAt).getTime() <= cutoff) {
    return true;
  }
  return false;
}

function isItemDeleted(userId: string, item: RealtimeNotification): boolean {
  const deletedSet = deletedIdsByUser.get(userId);
  if (deletedSet?.has(item.id)) {
    return true;
  }
  const clearedCutoff = clearedAllCutoffByUser.get(userId);
  if (clearedCutoff && new Date(item.createdAt).getTime() <= clearedCutoff) {
    return true;
  }
  return false;
}

const MAX_TRACKED_USERS = 5000;
const MAX_IDS_PER_USER = 200;

function addBoundedId(
  map: Map<string, Set<string>>,
  userId: string,
  id: string,
): void {
  let set = map.get(userId);
  if (!set) {
    if (map.size >= MAX_TRACKED_USERS) {
      const oldestKey = map.keys().next().value;
      if (oldestKey !== undefined) map.delete(oldestKey);
    }
    set = new Set<string>();
    map.set(userId, set);
  }
  if (set.size >= MAX_IDS_PER_USER) {
    const oldestId = set.values().next().value;
    if (oldestId !== undefined) set.delete(oldestId);
  }
  set.add(id);
}

function setBoundedTimestamp(
  map: Map<string, number>,
  userId: string,
  ts: number,
): void {
  if (!map.has(userId) && map.size >= MAX_TRACKED_USERS) {
    const oldestKey = map.keys().next().value;
    if (oldestKey !== undefined) map.delete(oldestKey);
  }
  map.set(userId, ts);
}

export function markNotificationReadForUser(userId: string, id: string): void {
  addBoundedId(readIdsByUser, userId, id);
}

export function markAllNotificationsReadForUser(userId: string): void {
  setBoundedTimestamp(readAllCutoffByUser, userId, Date.now());
  readIdsByUser.delete(userId);
}

export function deleteNotificationForUser(userId: string, id: string): void {
  addBoundedId(deletedIdsByUser, userId, id);
  readIdsByUser.get(userId)?.delete(id);
}

export function clearAllNotificationsForUser(userId: string): void {
  setBoundedTimestamp(clearedAllCutoffByUser, userId, Date.now());
  deletedIdsByUser.delete(userId);
  readIdsByUser.delete(userId);
}

async function fetchHydratedSnapshot(): Promise<RealtimeNotification[]> {
  const hydrated: RealtimeNotification[] = [];

  try {
    const [
      recentOrders,
      pendingReviews,
      lowStockItems,
      unreadSupportChats,
      newApplications,
    ] = await Promise.all([
      prisma.order.findMany({
        take: 6,
        orderBy: { createdAt: "desc" },
        select: {
          id: true,
          orderNumber: true,
          customerName: true,
          totalAmount: true,
          status: true,
          createdAt: true,
          payment: { select: { method: true } },
        },
      }),
      prisma.productReview.findMany({
        where: { status: "PENDING" },
        take: 4,
        orderBy: { createdAt: "desc" },
        select: {
          id: true,
          rating: true,
          createdAt: true,
          product: { select: { name: true } },
          user: { select: { name: true } },
        },
      }),
      prisma.inventory.findMany({
        where: { trackInventory: true },
        take: 25,
        orderBy: { quantity: "asc" },
        select: {
          id: true,
          quantity: true,
          reservedQuantity: true,
          lowStockThreshold: true,
          updatedAt: true,
          variant: {
            select: {
              sku: true,
              product: { select: { id: true, name: true } },
            },
          },
        },
      }),
      prisma.supportConversation.findMany({
        where: { unreadForAdmin: { gt: 0 } },
        take: 5,
        orderBy: { lastMessageAt: "desc" },
        select: {
          id: true,
          customerName: true,
          subject: true,
          lastMessagePreview: true,
          lastMessageAt: true,
        },
      }),
      prisma.jobApplication.findMany({
        where: { status: "NEW" },
        take: 5,
        orderBy: { createdAt: "desc" },
        select: {
          id: true,
          applicantName: true,
          applicantPhone: true,
          createdAt: true,
          job: { select: { title: true } },
        },
      }),
    ]);

    for (const order of recentOrders) {
      hydrated.push({
        id: `order_${order.id}`,
        type: "NEW_ORDER",
        severity: order.status === "PENDING" ? "info" : "success",
        title: `Order ${order.orderNumber}`,
        message: `${order.customerName} placed a ৳${Number(order.totalAmount).toLocaleString()} ${order.payment?.method ?? "COD"} order.`,
        href: `/admin/orders/${order.id}`,
        createdAt: order.createdAt.toISOString(),
      });
    }

    for (const rev of pendingReviews) {
      hydrated.push({
        id: `review_${rev.id}`,
        type: "NEW_REVIEW",
        severity: "warning",
        title: `Pending ${rev.rating}★ Review`,
        message: `${rev.user.name} reviewed ${rev.product.name} (awaiting moderation).`,
        href: "/admin/reviews",
        createdAt: rev.createdAt.toISOString(),
      });
    }

    for (const inv of lowStockItems) {
      const available = inv.quantity - inv.reservedQuantity;
      if (available > inv.lowStockThreshold) continue;
      const out = available <= 0;
      hydrated.push({
        id: `stock_${inv.id}`,
        type: "LOW_STOCK",
        severity: out ? "danger" : "warning",
        title: out ? "Out of Stock Alert" : "Low Stock Warning",
        message: `${inv.variant.product.name} (${inv.variant.sku}) has ${available} unit(s) left.`,
        href: "/admin/inventory",
        createdAt: inv.updatedAt.toISOString(),
      });
    }

    for (const chat of unreadSupportChats) {
      hydrated.push({
        id: `support_${chat.id}`,
        type: "SUPPORT_CHAT",
        severity: "info",
        title: `Unread Support Chat: ${chat.subject}`,
        message: `${chat.customerName}: ${chat.lastMessagePreview ?? "New customer inquiry"}`,
        href: `/admin/support?id=${chat.id}`,
        createdAt: chat.lastMessageAt.toISOString(),
      });
    }

    for (const app of newApplications) {
      hydrated.push({
        id: `career_${app.id}`,
        type: "CAREER_APPLICATION",
        severity: "info",
        title: `New Candidate: ${app.job.title}`,
        message: `${app.applicantName} (${app.applicantPhone}) applied.`,
        href: "/admin/careers?tab=applications",
        createdAt: app.createdAt.toISOString(),
      });
    }
  } catch {
    // Graceful fallback to live in-memory buffer if DB snapshot is unavailable
  }

  return hydrated;
}

export async function listNotificationsForUser(userId: string): Promise<{
  items: AdminNotificationItem[];
  unreadCount: number;
}> {
  const snapshot = await fetchHydratedSnapshot();
  const mergedMap = new Map<string, RealtimeNotification>();

  for (const item of notificationBuffer) {
    mergedMap.set(item.id, item);
  }
  for (const item of snapshot) {
    if (!mergedMap.has(item.id)) {
      mergedMap.set(item.id, item);
    }
  }

  const merged = Array.from(mergedMap.values())
    .filter((item) => !isItemDeleted(userId, item))
    .sort(
      (a, b) =>
        new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
    )
    .slice(0, 30);

  const items: AdminNotificationItem[] = merged.map((item) => ({
    ...item,
    isRead: isItemRead(userId, item),
  }));

  const unreadCount = items.reduce(
    (acc, item) => (item.isRead ? acc : acc + 1),
    0,
  );

  return { items, unreadCount };
}
