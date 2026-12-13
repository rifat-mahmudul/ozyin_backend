import { env } from "../../config/env.config.js";
import { HTTP_STATUS } from "../../constants/http-status.constants.js";
import { CheckoutStatus, OrderStatus, Prisma } from "../../generated/prisma/client.js";
import { prisma } from "../../lib/prisma.js";
import { ApiError } from "../../utils/ApiError.js";
import { buildPaginationMeta, parsePagination } from "../../utils/pagination.js";
import { normalizeBangladeshPhone } from "../../utils/phone.js";
import {
  AuditActor,
  recordAuditLog,
} from "../audit-logs/audit-log.service.js";
import {
  hasSmtpConfiguration,
  sendAbandonedCartRecoveryEmail,
} from "../notifications/mailer.service.js";
import {
  ListAbandonedCartsQuery,
  SendRecoveryReminderInput,
} from "./abandoned-cart.validation.js";

export interface AbandonedItemSnapshot {
  productName: string;
  variantName: string;
  quantity: number;
  lineTotal: string;
}

export interface AbandonedCartRecord {
  id: string;
  source: "CHECKOUT" | "CART";
  customerName: string;
  customerEmail: string;
  customerPhone: string | null;
  totalAmount: string;
  currency: string;
  itemCount: number;
  items: AbandonedItemSnapshot[];
  abandonedAt: Date;
  recoveryEmailSentAt: Date | null;
  recoveryWhatsAppSentAt: Date | null;
  recoveryCouponCode: string | null;
}

const computeRecoveryPerformance = async () => {
  const [remindedSessions, remindedCarts] = await Promise.all([
    prisma.checkoutSession.findMany({
      where: {
        OR: [
          { recoveryEmailSentAt: { not: null } },
          { recoveryWhatsAppSentAt: { not: null } },
        ],
      },
      select: {
        userId: true,
        recoveryEmailSentAt: true,
        recoveryWhatsAppSentAt: true,
      },
    }),
    prisma.cart.findMany({
      where: {
        userId: { not: null },
        OR: [
          { recoveryEmailSentAt: { not: null } },
          { recoveryWhatsAppSentAt: { not: null } },
        ],
      },
      select: {
        userId: true,
        recoveryEmailSentAt: true,
        recoveryWhatsAppSentAt: true,
      },
    }),
  ]);

  const earliestByUser = new Map<string, Date>();
  for (const row of [...remindedSessions, ...remindedCarts]) {
    if (!row.userId) continue;
    const candidates = [
      row.recoveryEmailSentAt,
      row.recoveryWhatsAppSentAt,
    ].filter((d): d is Date => Boolean(d));
    if (candidates.length === 0) continue;
    const minDate = candidates.reduce((a, b) => (a < b ? a : b));
    const prev = earliestByUser.get(row.userId);
    if (!prev || minDate < prev) {
      earliestByUser.set(row.userId, minDate);
    }
  }

  const totalRemindedLeads = earliestByUser.size;
  if (totalRemindedLeads === 0) {
    return {
      totalRemindedLeads: 0,
      recoveredCount: 0,
      recoveredRevenue: "0.00",
      recoveryRatePercent: "0.0",
    };
  }

  const orders = await prisma.order.findMany({
    where: {
      userId: { in: Array.from(earliestByUser.keys()) },
      status: {
        notIn: [
          OrderStatus.CANCELLED,
          OrderStatus.REFUNDED,
          OrderStatus.RETURNED,
        ],
      },
    },
    select: {
      userId: true,
      totalAmount: true,
      createdAt: true,
    },
  });

  const recoveredUsers = new Set<string>();
  let recoveredRevenue = new Prisma.Decimal(0);
  for (const order of orders) {
    const remindedAt = earliestByUser.get(order.userId);
    if (remindedAt && order.createdAt >= remindedAt) {
      recoveredUsers.add(order.userId);
      recoveredRevenue = recoveredRevenue.add(order.totalAmount);
    }
  }

  const recoveredCount = recoveredUsers.size;
  const recoveryRatePercent = ((recoveredCount / totalRemindedLeads) * 100).toFixed(1);

  return {
    totalRemindedLeads,
    recoveredCount,
    recoveredRevenue: recoveredRevenue.toFixed(2),
    recoveryRatePercent,
  };
};

export const listAbandonedCartsAdmin = async (
  query: ListAbandonedCartsQuery,
) => {
  const { page, limit, skip } = parsePagination(query.page, query.limit, 20, 100);
  const cutoff = new Date(Date.now() - query.minAgeMinutes * 60_000);
  const searchLower = query.search?.trim().toLowerCase() ?? "";

  const records: AbandonedCartRecord[] = [];

  if (query.source === "ALL" || query.source === "CHECKOUT") {
    const checkoutRemindedWhere: Prisma.CheckoutSessionWhereInput =
      query.reminded === "SENT"
        ? {
            OR: [
              { recoveryEmailSentAt: { not: null } },
              { recoveryWhatsAppSentAt: { not: null } },
            ],
          }
        : query.reminded === "PENDING"
          ? { recoveryEmailSentAt: null, recoveryWhatsAppSentAt: null }
          : {};

    const checkoutSearchWhere: Prisma.CheckoutSessionWhereInput = searchLower
      ? {
          OR: [
            { customerName: { contains: searchLower, mode: "insensitive" } },
            { customerEmail: { contains: searchLower, mode: "insensitive" } },
            { customerPhone: { contains: searchLower, mode: "insensitive" } },
          ],
        }
      : {};

    const sessions = await prisma.checkoutSession.findMany({
      where: {
        status: { in: [CheckoutStatus.PENDING_OTP, CheckoutStatus.EXPIRED] },
        completedAt: null,
        createdAt: { lte: cutoff },
        ...checkoutRemindedWhere,
        ...checkoutSearchWhere,
      },
      orderBy: { createdAt: "desc" },
      take: 250,
    });

    const userIds = Array.from(new Set(sessions.map((s) => s.userId)));
    const recentOrders = userIds.length
      ? await prisma.order.findMany({
          where: {
            userId: { in: userIds },
            status: { not: OrderStatus.CANCELLED },
          },
          select: { userId: true, createdAt: true },
        })
      : [];

    const latestOrderByUser = new Map<string, Date>();
    for (const o of recentOrders) {
      const prev = latestOrderByUser.get(o.userId);
      if (!prev || o.createdAt > prev) {
        latestOrderByUser.set(o.userId, o.createdAt);
      }
    }

    for (const session of sessions) {
      const latestOrderAt = latestOrderByUser.get(session.userId);
      if (latestOrderAt && latestOrderAt > session.createdAt) {
        continue;
      }

      const rawItems = Array.isArray(session.itemsSnapshot)
        ? (session.itemsSnapshot as Array<Record<string, unknown>>)
        : [];
      const items: AbandonedItemSnapshot[] = rawItems.map((it) => ({
        productName: String(it.productName ?? "Product"),
        variantName: String(it.variantName ?? "Default"),
        quantity: Number(it.quantity ?? 1),
        lineTotal: String(it.lineTotal ?? "0.00"),
      }));

      records.push({
        id: session.id,
        source: "CHECKOUT",
        customerName: session.customerName,
        customerEmail: session.customerEmail,
        customerPhone: session.customerPhone,
        totalAmount: session.totalAmount.toFixed(2),
        currency: "BDT",
        itemCount: items.reduce((sum, i) => sum + i.quantity, 0),
        items,
        abandonedAt: session.createdAt,
        recoveryEmailSentAt: session.recoveryEmailSentAt,
        recoveryWhatsAppSentAt: session.recoveryWhatsAppSentAt,
        recoveryCouponCode: session.recoveryCouponCode,
      });
    }
  }

  if (query.source === "ALL" || query.source === "CART") {
    const cartRemindedWhere: Prisma.CartWhereInput =
      query.reminded === "SENT"
        ? {
            OR: [
              { recoveryEmailSentAt: { not: null } },
              { recoveryWhatsAppSentAt: { not: null } },
            ],
          }
        : query.reminded === "PENDING"
          ? { recoveryEmailSentAt: null, recoveryWhatsAppSentAt: null }
          : {};

    const cartSearchWhere: Prisma.CartWhereInput = searchLower
      ? {
          OR: [
            {
              user: {
                is: { name: { contains: searchLower, mode: "insensitive" } },
              },
            },
            {
              user: {
                is: { email: { contains: searchLower, mode: "insensitive" } },
              },
            },
            {
              user: {
                is: { phone: { contains: searchLower, mode: "insensitive" } },
              },
            },
          ],
        }
      : {};

    const carts = await prisma.cart.findMany({
      where: {
        userId: { not: null },
        updatedAt: { lte: cutoff },
        items: { some: {} },
        ...cartRemindedWhere,
        ...cartSearchWhere,
      },
      orderBy: { updatedAt: "desc" },
      take: 250,
      include: {
        user: { select: { id: true, name: true, email: true, phone: true } },
        items: {
          include: {
            variant: {
              select: {
                name: true,
                price: true,
                product: { select: { name: true } },
              },
            },
          },
        },
      },
    });

    const cartUserIds = carts
      .map((c) => c.userId)
      .filter((id): id is string => Boolean(id));
    const recentOrders = cartUserIds.length
      ? await prisma.order.findMany({
          where: {
            userId: { in: cartUserIds },
            status: { not: OrderStatus.CANCELLED },
          },
          select: { userId: true, createdAt: true },
        })
      : [];

    const latestOrderByUser = new Map<string, Date>();
    for (const o of recentOrders) {
      const prev = latestOrderByUser.get(o.userId);
      if (!prev || o.createdAt > prev) {
        latestOrderByUser.set(o.userId, o.createdAt);
      }
    }

    for (const cart of carts) {
      if (!cart.user) continue;
      const latestOrderAt = latestOrderByUser.get(cart.user.id);
      if (latestOrderAt && latestOrderAt > cart.updatedAt) {
        continue;
      }

      let total = 0;
      const items: AbandonedItemSnapshot[] = cart.items.map((it) => {
        const line = Number(it.variant.price) * it.quantity;
        total += line;
        return {
          productName: it.variant.product.name,
          variantName: it.variant.name,
          quantity: it.quantity,
          lineTotal: line.toFixed(2),
        };
      });

      records.push({
        id: cart.id,
        source: "CART",
        customerName: cart.user.name,
        customerEmail: cart.user.email,
        customerPhone: cart.user.phone,
        totalAmount: total.toFixed(2),
        currency: "BDT",
        itemCount: items.reduce((sum, i) => sum + i.quantity, 0),
        items,
        abandonedAt: cart.updatedAt,
        recoveryEmailSentAt: cart.recoveryEmailSentAt,
        recoveryWhatsAppSentAt: cart.recoveryWhatsAppSentAt,
        recoveryCouponCode: cart.recoveryCouponCode,
      });
    }
  }

  const filtered = records
    .filter((rec) => {
      const hasAnyReminder = Boolean(
        rec.recoveryEmailSentAt || rec.recoveryWhatsAppSentAt,
      );
      if (query.reminded === "SENT" && !hasAnyReminder) return false;
      if (query.reminded === "PENDING" && hasAnyReminder) return false;
      if (searchLower) {
        const haystack = [
          rec.customerName,
          rec.customerEmail,
          rec.customerPhone ?? "",
          ...rec.items.map((i) => i.productName),
        ]
          .join(" ")
          .toLowerCase();
        if (!haystack.includes(searchLower)) return false;
      }
      return true;
    })
    .sort((a, b) => b.abandonedAt.getTime() - a.abandonedAt.getTime());

  const recoverableAmount = filtered.reduce(
    (sum, rec) => sum + Number(rec.totalAmount),
    0,
  );
  const remindedCount = filtered.filter((r) =>
    Boolean(r.recoveryEmailSentAt || r.recoveryWhatsAppSentAt),
  ).length;

  const [recoveryStats] = await Promise.all([computeRecoveryPerformance()]);

  const total = filtered.length;
  const paginated = filtered.slice(skip, skip + limit);

  return {
    items: paginated,
    meta: buildPaginationMeta(page, limit, total),
    summary: {
      totalAbandoned: total,
      recoverableAmount: recoverableAmount.toFixed(2),
      remindedCount,
      unremindedCount: total - remindedCount,
      ...recoveryStats,
    },
  };
};

export const sendRecoveryReminderAdmin = async (
  source: "CHECKOUT" | "CART",
  id: string,
  input: SendRecoveryReminderInput,
  actor?: AuditActor | null,
  ipAddress?: string | null,
) => {
  const now = new Date();

  if (input.couponCode) {
    const coupon = await prisma.coupon.findUnique({
      where: { code: input.couponCode },
      select: {
        code: true,
        isActive: true,
        startsAt: true,
        expiresAt: true,
        usageLimit: true,
        usedCount: true,
      },
    });
    if (
      !coupon ||
      !coupon.isActive ||
      (coupon.startsAt && coupon.startsAt > now) ||
      (coupon.expiresAt && coupon.expiresAt <= now) ||
      (coupon.usageLimit !== null && coupon.usedCount >= coupon.usageLimit)
    ) {
      throw new ApiError(
        HTTP_STATUS.BAD_REQUEST,
        `Active eligible coupon "${input.couponCode}" not found.`,
      );
    }
  }

  if (source === "CHECKOUT") {
    const session = await prisma.checkoutSession.findUnique({ where: { id } });
    if (!session) {
      throw new ApiError(HTTP_STATUS.NOT_FOUND, "Checkout session not found.");
    }
    if (session.completedAt || session.status === CheckoutStatus.COMPLETED) {
      throw new ApiError(
        HTTP_STATUS.BAD_REQUEST,
        "This checkout session was already completed into an order.",
      );
    }

    const rawItems = Array.isArray(session.itemsSnapshot)
      ? (session.itemsSnapshot as Array<Record<string, unknown>>)
      : [];
    const items: AbandonedItemSnapshot[] = rawItems.map((it) => ({
      productName: String(it.productName ?? "Product"),
      variantName: String(it.variantName ?? "Default"),
      quantity: Number(it.quantity ?? 1),
      lineTotal: String(it.lineTotal ?? "0.00"),
    }));

    const emailSent = await sendAbandonedCartRecoveryEmail({
      to: session.customerEmail,
      customerName: session.customerName,
      totalAmount: session.totalAmount.toFixed(2),
      currency: "BDT",
      items,
      couponCode: input.couponCode ?? null,
      customMessage: input.customMessage ?? null,
    });

    if (env.NODE_ENV !== "test" && hasSmtpConfiguration() && !emailSent) {
      throw new ApiError(
        HTTP_STATUS.SERVICE_UNAVAILABLE,
        "Unable to deliver recovery email via SMTP.",
      );
    }

    const updated = await prisma.checkoutSession.update({
      where: { id },
      data: {
        ...(emailSent || env.NODE_ENV === "test"
          ? { recoveryEmailSentAt: now }
          : {}),
        recoveryCouponCode: input.couponCode ?? null,
      },
    });

    await recordAuditLog({
      actor,
      action: "ABANDONED_CART_REMINDED",
      entityType: "CheckoutSession",
      entityId: session.id,
      summary: `Sent cart recovery reminder to ${session.customerEmail}${input.couponCode ? ` with coupon ${input.couponCode}` : ""}`,
      metadata: {
        source,
        customerEmail: session.customerEmail,
        couponCode: input.couponCode ?? null,
        emailDelivered: emailSent,
      },
      ipAddress,
    });

    return {
      id: updated.id,
      source,
      recoveryEmailSentAt: updated.recoveryEmailSentAt,
      recoveryCouponCode: updated.recoveryCouponCode,
      emailDelivered: emailSent,
    };
  }

  // CART source
  const cart = await prisma.cart.findUnique({
    where: { id },
    include: {
      user: { select: { name: true, email: true } },
      items: {
        include: {
          variant: {
            select: { name: true, price: true, product: { select: { name: true } } },
          },
        },
      },
    },
  });

  if (!cart || !cart.user || cart.items.length === 0) {
    throw new ApiError(
      HTTP_STATUS.NOT_FOUND,
      "Active abandoned user cart not found.",
    );
  }

  let total = 0;
  const items: AbandonedItemSnapshot[] = cart.items.map((it) => {
    const line = Number(it.variant.price) * it.quantity;
    total += line;
    return {
      productName: it.variant.product.name,
      variantName: it.variant.name,
      quantity: it.quantity,
      lineTotal: line.toFixed(2),
    };
  });

  const emailSent = await sendAbandonedCartRecoveryEmail({
    to: cart.user.email,
    customerName: cart.user.name,
    totalAmount: total.toFixed(2),
    currency: "BDT",
    items,
    couponCode: input.couponCode ?? null,
    customMessage: input.customMessage ?? null,
  });

  if (env.NODE_ENV !== "test" && hasSmtpConfiguration() && !emailSent) {
    throw new ApiError(
      HTTP_STATUS.SERVICE_UNAVAILABLE,
      "Unable to deliver recovery email via SMTP.",
    );
  }

  const updatedCart = await prisma.cart.update({
    where: { id },
    data: {
      ...(emailSent || env.NODE_ENV === "test"
        ? { recoveryEmailSentAt: now }
        : {}),
      recoveryCouponCode: input.couponCode ?? null,
    },
  });

  await recordAuditLog({
    actor,
    action: "ABANDONED_CART_REMINDED",
    entityType: "Cart",
    entityId: cart.id,
    summary: `Sent cart recovery reminder to ${cart.user.email}${input.couponCode ? ` with coupon ${input.couponCode}` : ""}`,
    metadata: {
      source,
      customerEmail: cart.user.email,
      couponCode: input.couponCode ?? null,
      emailDelivered: emailSent,
    },
    ipAddress,
  });

  return {
    id: updatedCart.id,
    source,
    recoveryEmailSentAt: updatedCart.recoveryEmailSentAt,
    recoveryCouponCode: updatedCart.recoveryCouponCode,
    emailDelivered: emailSent,
  };
};

const formatWhatsAppPhone = (rawPhone: string | null): string => {
  if (!rawPhone) {
    throw new ApiError(
      HTTP_STATUS.BAD_REQUEST,
      "Customer does not have a phone number on file for WhatsApp recovery.",
    );
  }
  const bd = normalizeBangladeshPhone(rawPhone);
  if (bd) {
    // 01XXXXXXXXX -> 8801XXXXXXXXX
    return `88${bd}`;
  }
  const digits = rawPhone.replace(/\D/g, "");
  if (digits.length < 10) {
    throw new ApiError(
      HTTP_STATUS.BAD_REQUEST,
      "Invalid customer phone number for WhatsApp.",
    );
  }
  return digits;
};

export const sendWhatsAppRecoveryAdmin = async (
  source: "CHECKOUT" | "CART",
  id: string,
  input: SendRecoveryReminderInput,
  actor?: AuditActor | null,
  ipAddress?: string | null,
) => {
  const now = new Date();

  if (input.couponCode) {
    const coupon = await prisma.coupon.findUnique({
      where: { code: input.couponCode },
      select: {
        code: true,
        isActive: true,
        startsAt: true,
        expiresAt: true,
        usageLimit: true,
        usedCount: true,
      },
    });
    if (
      !coupon ||
      !coupon.isActive ||
      (coupon.startsAt && coupon.startsAt > now) ||
      (coupon.expiresAt && coupon.expiresAt <= now) ||
      (coupon.usageLimit !== null && coupon.usedCount >= coupon.usageLimit)
    ) {
      throw new ApiError(
        HTTP_STATUS.BAD_REQUEST,
        `Active eligible coupon "${input.couponCode}" not found.`,
      );
    }
  }

  let customerName = "Customer";
  let rawPhone: string | null = null;
  let itemSummary = "your selected gadgets";
  let totalAmount = "0.00";
  let existingCoupon: string | null = null;

  if (source === "CHECKOUT") {
    const session = await prisma.checkoutSession.findUnique({ where: { id } });
    if (!session) {
      throw new ApiError(HTTP_STATUS.NOT_FOUND, "Checkout session not found.");
    }
    if (session.completedAt || session.status === CheckoutStatus.COMPLETED) {
      throw new ApiError(
        HTTP_STATUS.BAD_REQUEST,
        "This checkout session was already completed into an order.",
      );
    }

    const rawItems = Array.isArray(session.itemsSnapshot)
      ? (session.itemsSnapshot as Array<Record<string, unknown>>)
      : [];
    itemSummary = rawItems
      .slice(0, 3)
      .map((i) => `${String(i.productName ?? "Item")} x${Number(i.quantity ?? 1)}`)
      .join(", ");
    customerName = session.customerName;
    rawPhone = session.customerPhone;
    totalAmount = session.totalAmount.toFixed(2);
    existingCoupon = input.couponCode ?? session.recoveryCouponCode ?? null;

    await prisma.checkoutSession.update({
      where: { id },
      data: {
        recoveryWhatsAppSentAt: now,
        ...(input.couponCode && { recoveryCouponCode: input.couponCode }),
      },
    });
  } else {
    const cart = await prisma.cart.findUnique({
      where: { id },
      include: {
        user: { select: { name: true, phone: true } },
        items: {
          include: {
            variant: {
              select: { price: true, product: { select: { name: true } } },
            },
          },
        },
      },
    });
    if (!cart || !cart.user || cart.items.length === 0) {
      throw new ApiError(
        HTTP_STATUS.NOT_FOUND,
        "Active abandoned user cart not found.",
      );
    }

    customerName = cart.user.name;
    rawPhone = cart.user.phone;
    itemSummary = cart.items
      .slice(0, 3)
      .map((i) => `${i.variant.product.name} x${i.quantity}`)
      .join(", ");
    const total = cart.items.reduce(
      (sum, it) => sum + Number(it.variant.price) * it.quantity,
      0,
    );
    totalAmount = total.toFixed(2);
    existingCoupon = input.couponCode ?? cart.recoveryCouponCode ?? null;

    await prisma.cart.update({
      where: { id },
      data: {
        recoveryWhatsAppSentAt: now,
        ...(input.couponCode && { recoveryCouponCode: input.couponCode }),
      },
    });
  }

  const waPhone = formatWhatsAppPhone(rawPhone);
  const promoLine = existingCoupon
    ? ` Use code *${existingCoupon}* at checkout for a special discount!`
    : "";
  const extraNote = input.customMessage ? ` ${input.customMessage}` : "";
  const message = `Assalamu Alaikum ${customerName}, your OZYIN cart (${itemSummary} - BDT ${totalAmount}) is still waiting for you.${promoLine}${extraNote}`;
  const whatsappUrl = `https://wa.me/${waPhone}?text=${encodeURIComponent(message)}`;

  await recordAuditLog({
    actor,
    action: "ABANDONED_CART_WHATSAPP_TRIGGERED",
    entityType: source === "CHECKOUT" ? "CheckoutSession" : "Cart",
    entityId: id,
    summary: `Prepared WhatsApp recovery for ${customerName} (${waPhone})${existingCoupon ? ` with coupon ${existingCoupon}` : ""}`,
    metadata: { source, waPhone, couponCode: existingCoupon },
    ipAddress,
  });

  return {
    id,
    source,
    recoveryWhatsAppSentAt: now,
    recoveryCouponCode: existingCoupon,
    whatsappUrl,
    message,
  };
};
