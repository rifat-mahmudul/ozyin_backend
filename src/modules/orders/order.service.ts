import { randomBytes, randomUUID } from "node:crypto";
import { env } from "../../config/env.config.js";
import { HTTP_STATUS } from "../../constants/http-status.constants.js";
import {
  ExpenseCategory,
  InventoryMovementType,
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
  Prisma,
  ProductStatus,
  UserRole,
  UserStatus,
} from "../../generated/prisma/client.js";
import { prisma } from "../../lib/prisma.js";
import { ApiError } from "../../utils/ApiError.js";
import { buildPaginationMeta, parsePagination } from "../../utils/pagination.js";
import { normalizeBangladeshPhone } from "../../utils/phone.js";
import { UUID_REGEX } from "../../utils/slug.js";
import { recordAuditLog } from "../audit-logs/audit-log.service.js";
import { publishRealtimeNotification } from "../notifications/realtime-notification.service.js";
import {
  fulfillReservedStockInTx,
  releaseReservedStockInTx,
  reserveStockInTx,
  restockReturnedStockInTx,
} from "../inventory/inventory.service.js";
import {
  sendOrderConfirmationEmail,
  sendOrderStatusUpdateEmail,
} from "../notifications/mailer.service.js";
import {
  sendOrderConfirmedSms,
  sendOrderStatusSms,
} from "../notifications/sms.service.js";
import {
  computePhoneRiskSnapshots,
  PhoneRiskSummary,
} from "../risk/risk.service.js";
import { getStoreSettings } from "../settings/setting.service.js";
import {
  BulkUpdateOrderStatusInput,
  CreateAdminOrderInput,
  ListAdminOrdersQuery,
  ListMyOrdersQuery,
  UpdateOrderStatusInput,
} from "./order.validation.js";

const customerOrderSelect = {
  id: true,
  orderNumber: true,
  status: true,
  deliveryZone: true,
  customerName: true,
  customerEmail: true,
  customerPhone: true,
  shippingAddress: true,
  subtotalAmount: true,
  deliveryCharge: true,
  discountAmount: true,
  totalAmount: true,
  currency: true,
  customerNote: true,
  createdAt: true,
  updatedAt: true,
  items: {
    select: {
      id: true,
      variantId: true,
      productName: true,
      variantName: true,
      sku: true,
      unitPrice: true,
      quantity: true,
      lineTotal: true,
    },
  },
  payment: {
    select: {
      id: true,
      method: true,
      status: true,
      amount: true,
      currency: true,
      customerTransactionRef: true,
      gatewayTransactionId: true,
      verifiedAt: true,
      screenshotUrl: true,
    },
  },
  statusHistory: {
    select: {
      fromStatus: true,
      toStatus: true,
      note: true,
      createdAt: true,
    },
    orderBy: { createdAt: "asc" as const },
  },
} as const;

const staffOrderSelect = {
  id: true,
  orderNumber: true,
  userId: true,
  status: true,
  deliveryZone: true,
  customerName: true,
  customerEmail: true,
  customerPhone: true,
  shippingAddress: true,
  subtotalAmount: true,
  deliveryCharge: true,
  discountAmount: true,
  couponCode: true,
  offerTitle: true,
  bundleName: true,
  freeDeliveryApplied: true,
  utmSource: true,
  utmMedium: true,
  utmCampaign: true,
  referrerUrl: true,
  totalAmount: true,
  currency: true,
  customerNote: true,
  internalNote: true,
  createdAt: true,
  updatedAt: true,
  user: {
    select: {
      id: true,
      name: true,
      email: true,
      phone: true,
      status: true,
    },
  },
  items: {
    select: {
      id: true,
      variantId: true,
      productName: true,
      variantName: true,
      sku: true,
      unitPrice: true,
      costPrice: true,
      quantity: true,
      lineTotal: true,
      variant: {
        select: {
          product: {
            select: {
              id: true,
              name: true,
              slug: true,
            },
          },
        },
      },
    },
  },
  payment: {
    select: {
      id: true,
      method: true,
      status: true,
      amount: true,
      currency: true,
      customerTransactionRef: true,
      screenshotUrl: true,
      gatewayTransactionId: true,
      verifiedAt: true,
      verificationNote: true,
      verifiedBy: {
        select: {
          id: true,
          name: true,
          email: true,
        },
      },
      createdAt: true,
      updatedAt: true,
    },
  },
  statusHistory: {
    select: {
      id: true,
      fromStatus: true,
      toStatus: true,
      note: true,
      createdAt: true,
      changedBy: {
        select: {
          id: true,
          name: true,
          email: true,
          role: true,
        },
      },
    },
    orderBy: { createdAt: "asc" as const },
  },
} as const;

type LoadedOrder = Prisma.OrderGetPayload<{
  select: typeof customerOrderSelect;
}>;

type LoadedStaffOrder = Prisma.OrderGetPayload<{
  select: typeof staffOrderSelect;
}>;

const ORDER_STATUS_TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  PENDING: [
    OrderStatus.CONFIRMED,
    OrderStatus.PROCESSING,
    OrderStatus.PACKED,
    OrderStatus.SHIPPED,
    OrderStatus.DELIVERED,
    OrderStatus.CANCELLED,
  ],
  CONFIRMED: [
    OrderStatus.PROCESSING,
    OrderStatus.PACKED,
    OrderStatus.SHIPPED,
    OrderStatus.DELIVERED,
    OrderStatus.CANCELLED,
  ],
  PROCESSING: [
    OrderStatus.PACKED,
    OrderStatus.SHIPPED,
    OrderStatus.DELIVERED,
    OrderStatus.CANCELLED,
  ],
  PACKED: [OrderStatus.SHIPPED, OrderStatus.DELIVERED, OrderStatus.CANCELLED],
  SHIPPED: [
    OrderStatus.DELIVERED,
    OrderStatus.RETURN_REQUESTED,
    OrderStatus.RETURNED,
  ],
  DELIVERED: [
    OrderStatus.RETURN_REQUESTED,
    OrderStatus.RETURNED,
    OrderStatus.REFUNDED,
  ],
  RETURN_REQUESTED: [
    OrderStatus.RETURNED,
    OrderStatus.DELIVERED,
    OrderStatus.REFUNDED,
  ],
  RETURNED: [OrderStatus.REFUNDED],
  CANCELLED: [],
  REFUNDED: [],
};

const PRE_FULFILLMENT_STATUSES = new Set<OrderStatus>([
  OrderStatus.PENDING,
  OrderStatus.CONFIRMED,
  OrderStatus.PROCESSING,
  OrderStatus.PACKED,
]);

const FULFILLED_STATUSES = new Set<OrderStatus>([
  OrderStatus.SHIPPED,
  OrderStatus.DELIVERED,
]);

const formatCustomerOrder = (order: LoadedOrder) => ({
  ...order,
  subtotalAmount: order.subtotalAmount.toFixed(2),
  deliveryCharge: order.deliveryCharge.toFixed(2),
  discountAmount: order.discountAmount.toFixed(2),
  totalAmount: order.totalAmount.toFixed(2),
  items: order.items.map((item) => ({
    ...item,
    unitPrice: item.unitPrice.toFixed(2),
    lineTotal: item.lineTotal.toFixed(2),
  })),
  payment: order.payment
    ? {
        ...order.payment,
        amount: order.payment.amount.toFixed(2),
      }
    : null,
});

const formatStaffOrder = (order: LoadedStaffOrder, isAdmin: boolean) => ({
  ...order,
  subtotalAmount: order.subtotalAmount.toFixed(2),
  deliveryCharge: order.deliveryCharge.toFixed(2),
  discountAmount: order.discountAmount.toFixed(2),
  totalAmount: order.totalAmount.toFixed(2),
  items: order.items.map((item) => {
    const base = {
      id: item.id,
      variantId: item.variantId,
      productName: item.productName,
      variantName: item.variantName,
      sku: item.sku,
      unitPrice: item.unitPrice.toFixed(2),
      quantity: item.quantity,
      lineTotal: item.lineTotal.toFixed(2),
    };
    return isAdmin
      ? {
          ...base,
          costPrice: item.costPrice ? item.costPrice.toFixed(2) : null,
        }
      : base;
  }),
  payment: order.payment
    ? {
        ...order.payment,
        amount: order.payment.amount.toFixed(2),
      }
    : null,
});

const buildOrderIdentifierWhere = (identifier: string): Prisma.OrderWhereInput =>
  UUID_REGEX.test(identifier)
    ? { id: identifier }
    : { orderNumber: identifier.toUpperCase() };

export const listCustomerOrders = async (
  userId: string,
  query: ListMyOrdersQuery,
) => {
  const { page, limit, skip } = parsePagination(query.page, query.limit, 10, 50);

  const where: Prisma.OrderWhereInput = {
    userId,
    ...(query.status && { status: query.status }),
  };

  const [orders, total] = await Promise.all([
    prisma.order.findMany({
      where,
      select: customerOrderSelect,
      orderBy: { createdAt: "desc" },
      skip,
      take: limit,
    }),
    prisma.order.count({ where }),
  ]);

  return {
    items: orders.map(formatCustomerOrder),
    meta: buildPaginationMeta(page, limit, total),
  };
};

export const getCustomerOrder = async (userId: string, identifier: string) => {
  const order = await prisma.order.findFirst({
    where: {
      userId,
      ...buildOrderIdentifierWhere(identifier),
    },
    select: customerOrderSelect,
  });

  if (!order) {
    throw new ApiError(HTTP_STATUS.NOT_FOUND, "Order not found.");
  }

  return formatCustomerOrder(order);
};

const buildAdminOrderWhere = (
  query: ListAdminOrdersQuery,
): Prisma.OrderWhereInput => {
  const createdAtFilter: Prisma.DateTimeFilter = {};
  if (query.from) {
    const fromDate = new Date(query.from);
    if (!Number.isNaN(fromDate.getTime())) {
      createdAtFilter.gte = fromDate;
    }
  }
  if (query.to) {
    const toDate = new Date(query.to);
    if (!Number.isNaN(toDate.getTime())) {
      createdAtFilter.lte = toDate;
    }
  }

  const paymentWhere: Prisma.PaymentWhereInput = {
    ...(query.paymentStatus && { status: query.paymentStatus }),
    ...(query.paymentMethod && { method: query.paymentMethod }),
  };

  return {
    ...(query.status && { status: query.status }),
    ...(query.deliveryZone && { deliveryZone: query.deliveryZone }),
    ...((query.paymentStatus || query.paymentMethod) && {
      payment: { is: paymentWhere },
    }),
    ...(Object.keys(createdAtFilter).length > 0 && {
      createdAt: createdAtFilter,
    }),
    ...(query.search && {
      OR: [
        { orderNumber: { contains: query.search, mode: "insensitive" } },
        { customerName: { contains: query.search, mode: "insensitive" } },
        { customerEmail: { contains: query.search, mode: "insensitive" } },
        { customerPhone: { contains: query.search, mode: "insensitive" } },
      ],
    }),
  };
};

const sanitizeCsvCell = (value: unknown): string => {
  const raw = value === null || value === undefined ? "" : String(value);
  const formulaSafe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${formulaSafe.replaceAll('"', '""')}"`;
};

export const exportAdminOrdersCsv = async (
  query: ListAdminOrdersQuery,
): Promise<string> => {
  const where = buildAdminOrderWhere(query);
  const orders = await prisma.order.findMany({
    where,
    select: {
      orderNumber: true,
      status: true,
      deliveryZone: true,
      customerName: true,
      customerPhone: true,
      customerEmail: true,
      shippingAddress: true,
      subtotalAmount: true,
      deliveryCharge: true,
      discountAmount: true,
      couponCode: true,
      totalAmount: true,
      createdAt: true,
      payment: {
        select: {
          method: true,
          status: true,
          customerTransactionRef: true,
        },
      },
      items: {
        select: {
          sku: true,
          productName: true,
          variantName: true,
          quantity: true,
        },
      },
    },
    orderBy: { createdAt: "desc" },
    take: 5000,
  });

  const headers = [
    "OrderNumber",
    "CreatedAt",
    "OrderStatus",
    "CustomerName",
    "Phone",
    "Email",
    "DeliveryZone",
    "ShippingAddress",
    "Items",
    "SubtotalBDT",
    "DeliveryBDT",
    "DiscountBDT",
    "CouponCode",
    "TotalBDT",
    "PaymentMethod",
    "PaymentStatus",
    "CustomerTrxRef",
  ];

  const rows = orders.map((order) => {
    const addr = order.shippingAddress as Record<string, unknown>;
    const fullAddress = [
      addr?.street,
      addr?.area,
      addr?.upazila,
      addr?.district,
      addr?.division,
    ]
      .filter(Boolean)
      .join(", ");

    const itemsSummary = order.items
      .map(
        (i) => `${i.productName} (${i.variantName}) [${i.sku}] x${i.quantity}`,
      )
      .join(" | ");

    return [
      order.orderNumber,
      order.createdAt.toISOString(),
      order.status,
      order.customerName,
      order.customerPhone,
      order.customerEmail,
      order.deliveryZone,
      fullAddress,
      itemsSummary,
      order.subtotalAmount.toFixed(2),
      order.deliveryCharge.toFixed(2),
      order.discountAmount.toFixed(2),
      order.couponCode ?? "",
      order.totalAmount.toFixed(2),
      order.payment?.method ?? "",
      order.payment?.status ?? "",
      order.payment?.customerTransactionRef ?? "",
    ]
      .map(sanitizeCsvCell)
      .join(",");
  });

  return [headers.join(","), ...rows].join("\n");
};

export const listAdminOrders = async (
  query: ListAdminOrdersQuery,
  actorRole: UserRole,
) => {
  const { page, limit, skip } = parsePagination(query.page, query.limit, 20, 100);
  const isAdmin = actorRole === UserRole.ADMIN;
  const where = buildAdminOrderWhere(query);

  const [orders, total] = await Promise.all([
    prisma.order.findMany({
      where,
      select: staffOrderSelect,
      orderBy: { createdAt: "desc" },
      skip,
      take: limit,
    }),
    prisma.order.count({ where }),
  ]);

  const riskMap = await computePhoneRiskSnapshots(
    orders.map((o) => o.customerPhone),
  );

  return {
    items: orders.map((order) => {
      const phoneKey =
        normalizeBangladeshPhone(order.customerPhone) ?? order.customerPhone;
      return {
        ...formatStaffOrder(order, isAdmin),
        customerRisk: riskMap.get(phoneKey) ?? null,
      };
    }),
    meta: buildPaginationMeta(page, limit, total),
  };
};

export const getAdminOrder = async (
  identifier: string,
  actorRole: UserRole,
) => {
  const order = await prisma.order.findFirst({
    where: buildOrderIdentifierWhere(identifier),
    select: staffOrderSelect,
  });

  if (!order) {
    throw new ApiError(HTTP_STATUS.NOT_FOUND, "Order not found.");
  }

  const riskMap = await computePhoneRiskSnapshots([order.customerPhone]);
  const phoneKey =
    normalizeBangladeshPhone(order.customerPhone) ?? order.customerPhone;

  return {
    ...formatStaffOrder(order, actorRole === UserRole.ADMIN),
    customerRisk: (riskMap.get(phoneKey) ?? null) as PhoneRiskSummary | null,
  };
};

export const updateOrderStatusAdmin = async (
  identifier: string,
  input: UpdateOrderStatusInput,
  actor: { id: string; email?: string; role: UserRole },
) => {
  const isAdmin = actor.role === UserRole.ADMIN;

  if (input.status === OrderStatus.REFUNDED && !isAdmin) {
    throw new ApiError(
      HTTP_STATUS.FORBIDDEN,
      "Only admins can mark orders as refunded.",
    );
  }

  if (input.courierLossAmount !== undefined && !isAdmin) {
    throw new ApiError(
      HTTP_STATUS.FORBIDDEN,
      "Only admins can log courier loss expenses.",
    );
  }

  const updatedOrder = await prisma.$transaction(async (tx) => {
    const lockFilter = UUID_REGEX.test(identifier)
      ? Prisma.sql`id = ${identifier}::uuid`
      : Prisma.sql`"orderNumber" = ${identifier.toUpperCase()}`;

    await tx.$queryRaw`
      SELECT id FROM orders WHERE ${lockFilter} FOR UPDATE
    `;

    const existing = await tx.order.findFirst({
      where: buildOrderIdentifierWhere(identifier),
      select: {
        id: true,
        status: true,
        couponId: true,
        offerId: true,
        items: {
          select: {
            variantId: true,
            flashSaleId: true,
            quantity: true,
            variant: {
              select: {
                productId: true,
              },
            },
          },
        },
        payment: {
          select: {
            id: true,
            method: true,
            status: true,
          },
        },
      },
    });

    if (!existing) {
      throw new ApiError(HTTP_STATUS.NOT_FOUND, "Order not found.");
    }

    if (existing.status === input.status) {
      throw new ApiError(
        HTTP_STATUS.BAD_REQUEST,
        `Order is already ${input.status}.`,
      );
    }

    const allowedNext = ORDER_STATUS_TRANSITIONS[existing.status] ?? [];
    if (!allowedNext.includes(input.status)) {
      throw new ApiError(
        HTTP_STATUS.BAD_REQUEST,
        `Cannot transition order from ${existing.status} to ${input.status}.`,
      );
    }

    const sortedItems = [...existing.items].sort((a, b) =>
      (a.variantId ?? "").localeCompare(b.variantId ?? ""),
    );

    const existingFulfillmentCount = await tx.inventoryMovement.count({
      where: {
        referenceType: "ORDER",
        referenceId: existing.id,
        type: InventoryMovementType.ORDER_FULFILLMENT,
      },
    });
    const isAlreadyFulfilled = existingFulfillmentCount > 0;

    // 1. Entering SHIPPED / DELIVERED deducts reserved & physical stock once.
    if (FULFILLED_STATUSES.has(input.status) && !isAlreadyFulfilled) {
      for (const item of sortedItems) {
        if (!item.variantId) continue;
        await fulfillReservedStockInTx(tx, {
          variantId: item.variantId,
          quantity: item.quantity,
          referenceType: "ORDER",
          referenceId: existing.id,
          performedById: actor.id,
        });
      }
    }

    // 2. Cancelling before fulfillment releases reserved stock back to available.
    if (
      input.status === OrderStatus.CANCELLED &&
      PRE_FULFILLMENT_STATUSES.has(existing.status) &&
      !isAlreadyFulfilled
    ) {
      for (const item of sortedItems) {
        if (!item.variantId) continue;
        await releaseReservedStockInTx(tx, {
          variantId: item.variantId,
          quantity: item.quantity,
          referenceType: "ORDER",
          referenceId: existing.id,
          performedById: actor.id,
        });
      }
    }

    // 2b. Release consumed promo quota when cancelling an order.
    if (
      input.status === OrderStatus.CANCELLED &&
      existing.status !== OrderStatus.CANCELLED
    ) {
      if (existing.couponId) {
        await tx.$executeRaw`
          UPDATE coupons
          SET "usedCount" = GREATEST(0, "usedCount" - 1)
          WHERE id = ${existing.couponId}::uuid
        `;
      }
      if (existing.offerId) {
        await tx.$executeRaw`
          UPDATE offers
          SET "usedCount" = GREATEST(0, "usedCount" - 1)
          WHERE id = ${existing.offerId}::uuid
        `;
      }
      for (const item of sortedItems) {
        if (!item.flashSaleId || !item.variantId) continue;
        await tx.$executeRaw`
          UPDATE flash_sale_items
          SET "soldCount" = GREATEST(0, "soldCount" - ${item.quantity})
          WHERE "flashSaleId" = ${item.flashSaleId}::uuid
            AND "variantId" = ${item.variantId}::uuid
        `;
      }
    }

    // 3. Marking RETURNED after fulfillment optionally restocks physical inventory.
    if (
      input.status === OrderStatus.RETURNED &&
      isAlreadyFulfilled &&
      input.restockOnReturn !== false
    ) {
      const existingRestockCount = await tx.inventoryMovement.count({
        where: {
          referenceType: "ORDER",
          referenceId: existing.id,
          type: InventoryMovementType.RETURN_RESTOCK,
        },
      });

      if (existingRestockCount === 0) {
        for (const item of sortedItems) {
          if (!item.variantId) continue;
          await restockReturnedStockInTx(tx, {
            variantId: item.variantId,
            quantity: item.quantity,
            referenceType: "ORDER",
            referenceId: existing.id,
            performedById: actor.id,
          });
        }
      }
    }

    // 3b. Record courier return shipping loss expense if specified
    if (
      input.status === OrderStatus.RETURNED &&
      input.courierLossAmount &&
      input.courierLossAmount > 0
    ) {
      await tx.expense.create({
        data: {
          title: `Courier return loss (${existing.id.slice(0, 8)})`,
          category: ExpenseCategory.COURIER_LOSS,
          amount: new Prisma.Decimal(input.courierLossAmount.toFixed(2)),
          note: `Auto-logged when order ${existing.id} was marked RETURNED.`,
          recordedById: actor.id,
        },
      });
    }

    // 4. Reverse product salesCount when transitioning to CANCELLED, RETURNED, or REFUNDED for the first time
    const REVERSAL_STATUSES = new Set<OrderStatus>([
      OrderStatus.CANCELLED,
      OrderStatus.RETURNED,
      OrderStatus.REFUNDED,
    ]);
    if (
      REVERSAL_STATUSES.has(input.status) &&
      !REVERSAL_STATUSES.has(existing.status)
    ) {
      const productDecrements = new Map<string, number>();
      for (const item of existing.items) {
        if (!item.variant?.productId) continue;
        productDecrements.set(
          item.variant.productId,
          (productDecrements.get(item.variant.productId) ?? 0) + item.quantity,
        );
      }

      for (const [productId, decQty] of productDecrements.entries()) {
        await tx.$executeRaw`
          UPDATE products
          SET "salesCount" = GREATEST(0, "salesCount" - ${decQty})
          WHERE id = ${productId}::uuid
        `;
      }
    }

    // 5. COD orders delivered automatically collect & mark payment PAID if still UNPAID/PENDING.
    if (
      input.status === OrderStatus.DELIVERED &&
      existing.payment &&
      existing.payment.method === PaymentMethod.COD &&
      (existing.payment.status === PaymentStatus.UNPAID ||
        existing.payment.status === PaymentStatus.PENDING)
    ) {
      await tx.payment.update({
        where: { id: existing.payment.id },
        data: {
          status: PaymentStatus.PAID,
          verifiedById: actor.id,
          verifiedAt: new Date(),
          verificationNote: "Cash collected upon delivery.",
        },
      });
    }

    return tx.order.update({
      where: { id: existing.id },
      data: {
        status: input.status,
        ...(input.internalNote !== undefined && {
          internalNote: input.internalNote,
        }),
        statusHistory: {
          create: {
            fromStatus: existing.status,
            toStatus: input.status,
            note: input.note ?? `Order status updated to ${input.status}.`,
            changedById: actor.id,
          },
        },
      },
      select: staffOrderSelect,
    });
  });

  const formatted = formatStaffOrder(updatedOrder, isAdmin);

  await recordAuditLog({
    actor,
    action: "ORDER_STATUS_UPDATED",
    entityType: "Order",
    entityId: formatted.id,
    summary: `Changed ${formatted.orderNumber} status to ${formatted.status}`,
    metadata: {
      orderNumber: formatted.orderNumber,
      toStatus: formatted.status,
      courierLossAmount: input.courierLossAmount ?? null,
    },
  });

  const reviewLinks =
    formatted.status === OrderStatus.DELIVERED
      ? Array.from(
          new Map(
            updatedOrder.items
              .filter((item) => item.variant?.product?.slug)
              .map((item) => [
                item.variant!.product.id,
                {
                  productName: item.variant!.product.name,
                  reviewUrl: `${env.CLIENT_URL}/products/${item.variant!.product.slug}?review=1#reviews`,
                },
              ]),
          ).values(),
        )
      : undefined;

  void sendOrderStatusUpdateEmail({
    to: formatted.customerEmail,
    orderNumber: formatted.orderNumber,
    customerName: formatted.customerName,
    newStatus: formatted.status,
    totalAmount: formatted.totalAmount,
    note: input.note,
    reviewLinks,
  });

  void sendOrderStatusSms({
    to: formatted.customerPhone,
    orderNumber: formatted.orderNumber,
    status: formatted.status,
  });

  publishRealtimeNotification({
    type: "ORDER_STATUS",
    severity:
      formatted.status === "CANCELLED" || formatted.status === "RETURNED"
        ? "warning"
        : "info",
    title: `${formatted.orderNumber} → ${formatted.status}`,
    message: `Order for ${formatted.customerName} updated by ${actor.email ?? actor.role}.`,
    href: `/admin/orders/${formatted.id}`,
  });

  return formatted;
};

export const updateOrderNoteAdmin = async (
  identifier: string,
  internalNote: string | null,
  actor: { id: string; email?: string; role: UserRole },
) => {
  const existing = await prisma.order.findFirst({
    where: buildOrderIdentifierWhere(identifier),
    select: { id: true, orderNumber: true },
  });

  if (!existing) {
    throw new ApiError(HTTP_STATUS.NOT_FOUND, "Order not found.");
  }

  const updated = await prisma.order.update({
    where: { id: existing.id },
    data: { internalNote },
    select: staffOrderSelect,
  });

  await recordAuditLog({
    actor,
    action: "ORDER_NOTE_UPDATED",
    entityType: "Order",
    entityId: existing.id,
    summary: `Updated internal note on order ${existing.orderNumber}`,
    metadata: { orderNumber: existing.orderNumber },
  });

  return formatStaffOrder(updated, actor.role === UserRole.ADMIN);
};

const generateManualOrderNumber = (): string => {
  const datePart = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  const suffix = randomBytes(3).toString("hex").toUpperCase();
  return `OZY-${datePart}-${suffix}`;
};

export const createManualOrderAdmin = async (
  input: CreateAdminOrderInput,
  actor: { id: string; email?: string; role: UserRole },
) => {
  const settings = await getStoreSettings();
  const now = new Date();

  const consolidated = new Map<string, number>();
  for (const item of input.items) {
    consolidated.set(
      item.variantId,
      (consolidated.get(item.variantId) ?? 0) + item.quantity,
    );
  }

  const createdOrder = await prisma.$transaction(async (tx) => {
    const matchedUsers = await tx.user.findMany({
      where: {
        OR: [{ email: input.customerEmail }, { phone: input.customerPhone }],
      },
      select: { id: true, email: true, status: true },
    });

    if (matchedUsers.length > 1) {
      throw new ApiError(
        HTTP_STATUS.CONFLICT,
        "Email and phone belong to different existing accounts.",
      );
    }

    let userId: string;
    const existingUser = matchedUsers[0];
    if (existingUser) {
      if (existingUser.email !== input.customerEmail) {
        throw new ApiError(
          HTTP_STATUS.CONFLICT,
          "Phone number is already registered under a different email.",
        );
      }
      userId = existingUser.id;
    } else {
      const createdUser = await tx.user.create({
        data: {
          name: input.customerName,
          email: input.customerEmail,
          phone: input.customerPhone,
          role: UserRole.USER,
          status: UserStatus.ACTIVE,
          emailVerifiedAt: now,
        },
        select: { id: true },
      });
      userId = createdUser.id;
    }

    const variantIds = Array.from(consolidated.keys()).sort((a, b) =>
      a.localeCompare(b),
    );
    const liveVariants = await tx.productVariant.findMany({
      where: { id: { in: variantIds } },
      select: {
        id: true,
        productId: true,
        name: true,
        sku: true,
        price: true,
        costPrice: true,
        isActive: true,
        product: { select: { name: true, status: true } },
      },
    });
    const variantMap = new Map(liveVariants.map((v) => [v.id, v]));

    const orderId = randomUUID();
    const orderNumber = generateManualOrderNumber();
    let subtotal = new Prisma.Decimal(0);
    const salesIncrements = new Map<string, number>();

    const orderItemsData: Array<{
      variantId: string;
      productName: string;
      variantName: string;
      sku: string;
      unitPrice: Prisma.Decimal;
      costPrice: Prisma.Decimal | null;
      quantity: number;
      lineTotal: Prisma.Decimal;
    }> = [];

    for (const [variantId, quantity] of consolidated.entries()) {
      const variant = variantMap.get(variantId);
      if (
        !variant ||
        !variant.isActive ||
        variant.product.status === ProductStatus.ARCHIVED
      ) {
        throw new ApiError(
          HTTP_STATUS.BAD_REQUEST,
          "One or more selected variants are inactive or unavailable.",
        );
      }

      await reserveStockInTx(tx, {
        variantId: variant.id,
        quantity,
        referenceType: "ORDER",
        referenceId: orderId,
        performedById: actor.id,
      });

      const lineTotal = variant.price.mul(quantity);
      subtotal = subtotal.add(lineTotal);
      salesIncrements.set(
        variant.productId,
        (salesIncrements.get(variant.productId) ?? 0) + quantity,
      );

      orderItemsData.push({
        variantId: variant.id,
        productName: variant.product.name,
        variantName: variant.name,
        sku: variant.sku,
        unitPrice: variant.price,
        costPrice: variant.costPrice,
        quantity,
        lineTotal,
      });
    }

    const baseDelivery =
      input.deliveryZone === "INSIDE_DHAKA"
        ? settings.insideDhakaDeliveryCharge
        : settings.outsideDhakaDeliveryCharge;
    const deliveryCharge = input.freeDelivery
      ? new Prisma.Decimal(0)
      : baseDelivery;

    let discountAmount = new Prisma.Decimal(
      (input.discountAmount ?? 0).toFixed(2),
    );
    if (discountAmount.gt(subtotal)) {
      discountAmount = subtotal;
    }

    const totalAmount = subtotal.add(deliveryCharge).sub(discountAmount);
    const paymentStatus = input.markAsPaid
      ? PaymentStatus.PAID
      : input.customerTransactionRef
        ? PaymentStatus.PENDING
        : PaymentStatus.UNPAID;

    for (const [productId, qty] of salesIncrements.entries()) {
      await tx.product.update({
        where: { id: productId },
        data: { salesCount: { increment: qty } },
      });
    }

    const shippingSnapshot = {
      fullName: input.customerName,
      phone: input.customerPhone,
      division: input.shippingAddress.division,
      district: input.shippingAddress.district,
      upazila: input.shippingAddress.upazila ?? null,
      area: input.shippingAddress.area ?? null,
      street: input.shippingAddress.street,
      postalCode: input.shippingAddress.postalCode ?? null,
    };

    return tx.order.create({
      data: {
        id: orderId,
        orderNumber,
        userId,
        status: input.initialStatus,
        deliveryZone: input.deliveryZone,
        customerName: input.customerName,
        customerEmail: input.customerEmail,
        customerPhone: input.customerPhone,
        shippingAddress: shippingSnapshot as Prisma.InputJsonValue,
        subtotalAmount: subtotal,
        deliveryCharge,
        discountAmount,
        freeDeliveryApplied: Boolean(input.freeDelivery),
        totalAmount,
        currency: settings.currency,
        internalNote: input.internalNote ?? "Manual order created via Admin.",
        items: { create: orderItemsData },
        statusHistory: {
          create: {
            fromStatus: null,
            toStatus: input.initialStatus,
            note: "Order created manually by store staff.",
            changedById: actor.id,
          },
        },
        payment: {
          create: {
            method: input.paymentMethod,
            status: paymentStatus,
            amount: totalAmount,
            currency: settings.currency,
            customerTransactionRef: input.customerTransactionRef ?? null,
            ...(input.markAsPaid && {
              verifiedById: actor.id,
              verifiedAt: now,
              verificationNote: "Marked paid upon manual order entry.",
            }),
          },
        },
      },
      select: staffOrderSelect,
    });
  });

  const formatted = formatStaffOrder(createdOrder, actor.role === UserRole.ADMIN);

  await recordAuditLog({
    actor,
    action: "MANUAL_ORDER_CREATED",
    entityType: "Order",
    entityId: formatted.id,
    summary: `Created manual order ${formatted.orderNumber} (${formatted.totalAmount} BDT) for ${formatted.customerPhone}`,
    metadata: {
      orderNumber: formatted.orderNumber,
      totalAmount: formatted.totalAmount,
      paymentMethod: input.paymentMethod,
      markAsPaid: Boolean(input.markAsPaid),
    },
  });

  void sendOrderConfirmationEmail(formatted.customerEmail, {
    orderNumber: formatted.orderNumber,
    customerName: formatted.customerName,
    customerPhone: formatted.customerPhone,
    deliveryZone: formatted.deliveryZone,
    subtotalAmount: formatted.subtotalAmount,
    deliveryCharge: formatted.deliveryCharge,
    discountAmount: formatted.discountAmount,
    totalAmount: formatted.totalAmount,
    currency: formatted.currency,
    payment: formatted.payment,
    shippingAddress: formatted.shippingAddress as {
      street?: string;
      area?: string | null;
      upazila?: string | null;
      district?: string;
      division?: string;
    },
    items: formatted.items,
  });

  void sendOrderConfirmedSms({
    to: formatted.customerPhone,
    orderNumber: formatted.orderNumber,
    totalAmount: formatted.totalAmount,
  });

  publishRealtimeNotification({
    id: `order_${formatted.id}`,
    type: "NEW_ORDER",
    severity: "success",
    title: `Manual Order ${formatted.orderNumber}`,
    message: `${formatted.customerName} · ৳${Number(formatted.totalAmount).toLocaleString()} (${input.paymentMethod}).`,
    href: `/admin/orders/${formatted.id}`,
  });

  return formatted;
};

export const bulkUpdateOrderStatusAdmin = async (
  input: BulkUpdateOrderStatusInput,
  actor: { id: string; email?: string; role: UserRole },
) => {
  const uniqueIds = Array.from(new Set(input.orderIds));
  const updatedIds: string[] = [];
  const failed: Array<{ id: string; reason: string }> = [];

  for (const id of uniqueIds) {
    try {
      await updateOrderStatusAdmin(
        id,
        {
          status: input.status,
          note: input.note ?? `Bulk updated to ${input.status}.`,
        },
        actor,
      );
      updatedIds.push(id);
    } catch (err) {
      failed.push({
        id,
        reason: err instanceof Error ? err.message : "Failed to transition order.",
      });
    }
  }

  return {
    updatedCount: updatedIds.length,
    updatedIds,
    failed,
  };
};
