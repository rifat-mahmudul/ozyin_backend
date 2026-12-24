import { OrderStatus, PaymentStatus } from "../../generated/prisma/client.js";
import { prisma } from "../../lib/prisma.js";

export type CustomerNotificationType =
  | "ORDER_STATUS"
  | "PAYMENT"
  | "SUPPORT_REPLY"
  | "REVIEW_PROMPT";

export type CustomerNotificationSeverity =
  | "info"
  | "success"
  | "warning"
  | "danger";

export interface CustomerNotificationItem {
  id: string;
  type: CustomerNotificationType;
  severity: CustomerNotificationSeverity;
  title: string;
  message: string;
  href: string;
  createdAt: string;
  isRead: boolean;
}

const readIdsByCustomer = new Map<string, Set<string>>();
const readAllCutoffByCustomer = new Map<string, number>();
const deletedIdsByCustomer = new Map<string, Set<string>>();
const clearedAllCutoffByCustomer = new Map<string, number>();

const STATUS_LABELS: Record<OrderStatus, string> = {
  PENDING: "Order Placed",
  CONFIRMED: "Order Confirmed",
  PROCESSING: "Order Processing",
  PACKED: "Order Packed",
  SHIPPED: "Order Shipped",
  DELIVERED: "Order Delivered",
  CANCELLED: "Order Cancelled",
  RETURN_REQUESTED: "Return Requested",
  RETURNED: "Order Returned",
  REFUNDED: "Order Refunded",
};

const getStatusSeverity = (
  status: OrderStatus,
): CustomerNotificationSeverity => {
  if (status === OrderStatus.DELIVERED || status === OrderStatus.CONFIRMED) {
    return "success";
  }
  if (
    status === OrderStatus.CANCELLED ||
    status === OrderStatus.RETURNED
  ) {
    return "danger";
  }
  if (
    status === OrderStatus.RETURN_REQUESTED ||
    status === OrderStatus.REFUNDED
  ) {
    return "warning";
  }
  return "info";
};

function isRead(userId: string, id: string, createdAt: string): boolean {
  if (readIdsByCustomer.get(userId)?.has(id)) return true;
  const cutoff = readAllCutoffByCustomer.get(userId);
  if (cutoff && new Date(createdAt).getTime() <= cutoff) return true;
  return false;
}

function isDeleted(userId: string, id: string, createdAt: string): boolean {
  if (deletedIdsByCustomer.get(userId)?.has(id)) return true;
  const cutoff = clearedAllCutoffByCustomer.get(userId);
  if (cutoff && new Date(createdAt).getTime() <= cutoff) return true;
  return false;
}

const MAX_TRACKED_CUSTOMERS = 5000;
const MAX_IDS_PER_CUSTOMER = 200;

function addBoundedCustomerId(
  map: Map<string, Set<string>>,
  userId: string,
  id: string,
): void {
  let set = map.get(userId);
  if (!set) {
    if (map.size >= MAX_TRACKED_CUSTOMERS) {
      const oldestKey = map.keys().next().value;
      if (oldestKey !== undefined) map.delete(oldestKey);
    }
    set = new Set<string>();
    map.set(userId, set);
  }
  if (set.size >= MAX_IDS_PER_CUSTOMER) {
    const oldestId = set.values().next().value;
    if (oldestId !== undefined) set.delete(oldestId);
  }
  set.add(id);
}

function setBoundedCustomerTimestamp(
  map: Map<string, number>,
  userId: string,
  ts: number,
): void {
  if (!map.has(userId) && map.size >= MAX_TRACKED_CUSTOMERS) {
    const oldestKey = map.keys().next().value;
    if (oldestKey !== undefined) map.delete(oldestKey);
  }
  map.set(userId, ts);
}

export function markCustomerNotificationRead(userId: string, id: string): void {
  addBoundedCustomerId(readIdsByCustomer, userId, id);
}

export function markAllCustomerNotificationsRead(userId: string): void {
  setBoundedCustomerTimestamp(readAllCutoffByCustomer, userId, Date.now());
  readIdsByCustomer.delete(userId);
}

export function deleteCustomerNotification(userId: string, id: string): void {
  addBoundedCustomerId(deletedIdsByCustomer, userId, id);
  readIdsByCustomer.get(userId)?.delete(id);
}

export function clearAllCustomerNotifications(userId: string): void {
  setBoundedCustomerTimestamp(clearedAllCutoffByCustomer, userId, Date.now());
  deletedIdsByCustomer.delete(userId);
  readIdsByCustomer.delete(userId);
}

export async function listCustomerNotifications(userId: string): Promise<{
  items: CustomerNotificationItem[];
  unreadCount: number;
}> {
  const [statusHistory, payments, supportChats, deliveredItems, existingReviews] =
    await Promise.all([
      prisma.orderStatusHistory.findMany({
        where: { order: { userId } },
        orderBy: { createdAt: "desc" },
        take: 12,
        select: {
          id: true,
          toStatus: true,
          note: true,
          createdAt: true,
          order: {
            select: {
              orderNumber: true,
            },
          },
        },
      }),
      prisma.payment.findMany({
        where: {
          order: { userId },
          status: {
            in: [
              PaymentStatus.PAID,
              PaymentStatus.FAILED,
              PaymentStatus.REFUNDED,
            ],
          },
        },
        orderBy: { updatedAt: "desc" },
        take: 6,
        select: {
          id: true,
          method: true,
          status: true,
          amount: true,
          gatewayTransactionId: true,
          updatedAt: true,
          order: {
            select: {
              orderNumber: true,
            },
          },
        },
      }),
      prisma.supportConversation.findMany({
        where: {
          userId,
          unreadForCustomer: { gt: 0 },
        },
        orderBy: { lastMessageAt: "desc" },
        take: 6,
        select: {
          id: true,
          subject: true,
          unreadForCustomer: true,
          lastMessagePreview: true,
          lastMessageAt: true,
        },
      }),
      prisma.orderItem.findMany({
        where: {
          order: {
            userId,
            status: OrderStatus.DELIVERED,
          },
          variant: { isNot: null },
        },
        orderBy: { order: { updatedAt: "desc" } },
        take: 6,
        select: {
          id: true,
          productName: true,
          order: {
            select: {
              orderNumber: true,
              updatedAt: true,
            },
          },
          variant: {
            select: {
              product: {
                select: {
                  id: true,
                  slug: true,
                },
              },
            },
          },
        },
      }),
      prisma.productReview.findMany({
        where: { userId },
        select: { productId: true },
      }),
    ]);

  const raw: Array<Omit<CustomerNotificationItem, "isRead">> = [];

  for (const h of statusHistory) {
    const label = STATUS_LABELS[h.toStatus] ?? h.toStatus;
    raw.push({
      id: `ord_hist_${h.id}`,
      type: "ORDER_STATUS",
      severity: getStatusSeverity(h.toStatus),
      title: `${label} · ${h.order.orderNumber}`,
      message: h.note?.trim() || `Your order status is now ${h.toStatus}.`,
      href: `/account/orders/${encodeURIComponent(h.order.orderNumber)}`,
      createdAt: h.createdAt.toISOString(),
    });
  }

  for (const p of payments) {
    const severity: CustomerNotificationSeverity =
      p.status === PaymentStatus.PAID
        ? "success"
        : p.status === PaymentStatus.FAILED
          ? "danger"
          : "warning";
    const title =
      p.status === PaymentStatus.PAID
        ? `Payment Confirmed · ${p.order.orderNumber}`
        : p.status === PaymentStatus.FAILED
          ? `Payment Failed · ${p.order.orderNumber}`
          : `Payment Refunded · ${p.order.orderNumber}`;
    const message = p.gatewayTransactionId
      ? `${p.method} payment of BDT ${Number(p.amount).toLocaleString("en-US")} (TrxID: ${p.gatewayTransactionId}).`
      : `${p.method} payment update for BDT ${Number(p.amount).toLocaleString("en-US")}.`;

    raw.push({
      id: `pay_${p.id}_${p.status}`,
      type: "PAYMENT",
      severity,
      title,
      message,
      href: `/account/orders/${encodeURIComponent(p.order.orderNumber)}`,
      createdAt: p.updatedAt.toISOString(),
    });
  }

  for (const chat of supportChats) {
    raw.push({
      id: `sup_${chat.id}_${chat.unreadForCustomer}_${chat.lastMessageAt.getTime()}`,
      type: "SUPPORT_REPLY",
      severity: "info",
      title: `Support Reply · ${chat.subject}`,
      message:
        chat.lastMessagePreview?.trim() ||
        `${chat.unreadForCustomer} new message(s) from our support team.`,
      href: "/support",
      createdAt: chat.lastMessageAt.toISOString(),
    });
  }

  const reviewedProductIds = new Set(existingReviews.map((r) => r.productId));
  const promptedProducts = new Set<string>();

  for (const item of deliveredItems) {
    const prod = item.variant?.product;
    if (!prod || reviewedProductIds.has(prod.id) || promptedProducts.has(prod.id)) {
      continue;
    }
    promptedProducts.add(prod.id);
    if (promptedProducts.size > 3) break;
    raw.push({
      id: `rev_${prod.id}_${item.order.orderNumber}`,
      type: "REVIEW_PROMPT",
      severity: "info",
      title: "Share a Verified Review",
      message: `Your order ${item.order.orderNumber} was delivered. Rate ${item.productName}.`,
      href: `/products/${encodeURIComponent(prod.slug)}`,
      createdAt: item.order.updatedAt.toISOString(),
    });
  }

  const items: CustomerNotificationItem[] = raw
    .filter((item) => !isDeleted(userId, item.id, item.createdAt))
    .sort(
      (a, b) =>
        new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
    )
    .slice(0, 20)
    .map((item) => ({
      ...item,
      isRead:
        item.type === "SUPPORT_REPLY"
          ? readIdsByCustomer.get(userId)?.has(item.id) ?? false
          : isRead(userId, item.id, item.createdAt),
    }));

  const unreadCount = items.filter((item) => !item.isRead).length;
  return { items, unreadCount };
}
