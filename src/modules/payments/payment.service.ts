import { HTTP_STATUS } from "../../constants/http-status.constants.js";
import {
  OrderStatus,
  PaymentStatus,
  Prisma,
  UserRole,
} from "../../generated/prisma/client.js";
import { prisma } from "../../lib/prisma.js";
import { ApiError } from "../../utils/ApiError.js";
import { buildPaginationMeta, parsePagination } from "../../utils/pagination.js";
import { ListPaymentsQuery, VerifyPaymentInput } from "./payment.validation.js";
import { publishRealtimeNotification } from "../notifications/realtime-notification.service.js";

const paymentSelect = {
  id: true,
  orderId: true,
  method: true,
  status: true,
  amount: true,
  currency: true,
  customerTransactionRef: true,
  screenshotUrl: true,
  gatewayTransactionId: true,
  verifiedAt: true,
  verificationNote: true,
  createdAt: true,
  updatedAt: true,
  verifiedBy: {
    select: {
      id: true,
      name: true,
      email: true,
    },
  },
  order: {
    select: {
      id: true,
      orderNumber: true,
      status: true,
      deliveryZone: true,
      customerName: true,
      customerEmail: true,
      customerPhone: true,
      totalAmount: true,
      createdAt: true,
    },
  },
} as const;

type LoadedPayment = Prisma.PaymentGetPayload<{
  select: typeof paymentSelect;
}>;

const formatPayment = (payment: LoadedPayment) => ({
  ...payment,
  amount: payment.amount.toFixed(2),
  order: {
    ...payment.order,
    totalAmount: payment.order.totalAmount.toFixed(2),
  },
});

export const listPaymentsAdmin = async (query: ListPaymentsQuery) => {
  const { page, limit, skip } = parsePagination(query.page, query.limit, 20, 100);

  const where: Prisma.PaymentWhereInput = {
    ...(query.status && { status: query.status }),
    ...(query.method && { method: query.method }),
    ...(query.search && {
      OR: [
        {
          customerTransactionRef: {
            contains: query.search,
            mode: "insensitive",
          },
        },
        {
          gatewayTransactionId: {
            contains: query.search,
            mode: "insensitive",
          },
        },
        {
          order: {
            orderNumber: { contains: query.search, mode: "insensitive" },
          },
        },
        {
          order: {
            customerName: { contains: query.search, mode: "insensitive" },
          },
        },
        {
          order: {
            customerPhone: { contains: query.search, mode: "insensitive" },
          },
        },
      ],
    }),
  };

  const [payments, total] = await Promise.all([
    prisma.payment.findMany({
      where,
      select: paymentSelect,
      orderBy: { createdAt: "desc" },
      skip,
      take: limit,
    }),
    prisma.payment.count({ where }),
  ]);

  return {
    items: payments.map(formatPayment),
    meta: buildPaginationMeta(page, limit, total),
  };
};

export const getPaymentAdmin = async (id: string) => {
  const payment = await prisma.payment.findUnique({
    where: { id },
    select: paymentSelect,
  });

  if (!payment) {
    throw new ApiError(HTTP_STATUS.NOT_FOUND, "Payment record not found.");
  }

  return formatPayment(payment);
};

export const verifyPaymentAdmin = async (
  id: string,
  input: VerifyPaymentInput,
  actor: { id: string; role: UserRole },
) => {
  const isRefundAction =
    input.status === PaymentStatus.REFUNDED ||
    input.status === PaymentStatus.PARTIALLY_REFUNDED;

  if (isRefundAction && actor.role !== UserRole.ADMIN) {
    throw new ApiError(
      HTTP_STATUS.FORBIDDEN,
      "Only admins can mark payments as refunded.",
    );
  }

  const updated = await prisma.$transaction(async (tx) => {
    // Acquire lock on orders row BEFORE payments row to match updateOrderStatusAdmin and prevent 40P01 deadlocks.
    await tx.$queryRaw`
      SELECT o.id
      FROM orders o
      JOIN payments p ON p."orderId" = o.id
      WHERE p.id = ${id}::uuid
      FOR UPDATE
    `;

    await tx.$queryRaw`
      SELECT id FROM payments WHERE id = ${id}::uuid FOR UPDATE
    `;

    const existing = await tx.payment.findUnique({
      where: { id },
      select: {
        id: true,
        orderId: true,
        status: true,
        order: {
          select: {
            id: true,
            status: true,
          },
        },
      },
    });

    if (!existing) {
      throw new ApiError(HTTP_STATUS.NOT_FOUND, "Payment record not found.");
    }

    if (
      actor.role !== UserRole.ADMIN &&
      (existing.status === PaymentStatus.REFUNDED ||
        existing.status === PaymentStatus.PARTIALLY_REFUNDED)
    ) {
      throw new ApiError(
        HTTP_STATUS.FORBIDDEN,
        "Only admins can modify refunded payment records.",
      );
    }

    if (
      existing.status === PaymentStatus.REFUNDED &&
      input.status !== PaymentStatus.REFUNDED
    ) {
      throw new ApiError(
        HTTP_STATUS.CONFLICT,
        "A refunded payment cannot transition back to an active state.",
      );
    }

    if (
      existing.status === PaymentStatus.PAID &&
      existing.order.status === OrderStatus.DELIVERED &&
      (input.status === PaymentStatus.PENDING ||
        input.status === PaymentStatus.FAILED)
    ) {
      throw new ApiError(
        HTTP_STATUS.CONFLICT,
        "Cannot revert a PAID payment on a DELIVERED order back to PENDING or FAILED.",
      );
    }

    if (
      (existing.order.status === OrderStatus.CANCELLED ||
        existing.order.status === OrderStatus.RETURNED ||
        existing.order.status === OrderStatus.REFUNDED) &&
      input.status === PaymentStatus.PAID
    ) {
      throw new ApiError(
        HTTP_STATUS.CONFLICT,
        `Cannot mark payment PAID for a ${existing.order.status.toLowerCase()} order.`,
      );
    }

    const updatedPayment = await tx.payment.update({
      where: { id },
      data: {
        status: input.status,
        ...(input.gatewayTransactionId !== undefined && {
          gatewayTransactionId: input.gatewayTransactionId,
        }),
        ...(input.verificationNote !== undefined && {
          verificationNote: input.verificationNote,
        }),
        verifiedById: actor.id,
        verifiedAt: new Date(),
      },
      select: paymentSelect,
    });

    // Auto-confirm pending orders when payment is verified PAID (unless disabled)
    if (
      input.status === PaymentStatus.PAID &&
      input.autoConfirmOrder !== false
    ) {
      const confirmed = await tx.order.updateMany({
        where: {
          id: existing.orderId,
          status: OrderStatus.PENDING,
        },
        data: {
          status: OrderStatus.CONFIRMED,
        },
      });
      if (confirmed.count === 1) {
        await tx.orderStatusHistory.create({
          data: {
            orderId: existing.orderId,
            fromStatus: OrderStatus.PENDING,
            toStatus: OrderStatus.CONFIRMED,
            note: "Order confirmed after payment verification.",
            changedById: actor.id,
          },
        });
      }
    }

    return tx.payment.findUniqueOrThrow({
      where: { id: updatedPayment.id },
      select: paymentSelect,
    });
  });

  const formatted = formatPayment(updated);

  publishRealtimeNotification({
    type: "PAYMENT_VERIFIED",
    severity: formatted.status === PaymentStatus.PAID ? "success" : "warning",
    title: `Payment ${formatted.status} (${formatted.method})`,
    message: `Order ${formatted.order.orderNumber} · ৳${Number(formatted.amount).toLocaleString()} marked ${formatted.status}.`,
    href: `/admin/orders/${formatted.orderId}`,
  });

  return formatted;
};
