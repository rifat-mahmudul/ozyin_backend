import { HTTP_STATUS } from "../../constants/http-status.constants.js";
import {
  DiscountType,
  OrderStatus,
  Prisma,
} from "../../generated/prisma/client.js";
import { prisma } from "../../lib/prisma.js";
import { ApiError } from "../../utils/ApiError.js";
import { buildPaginationMeta, parsePagination } from "../../utils/pagination.js";
import {
  CreateCouponInput,
  ListCouponsQuery,
  UpdateCouponInput,
} from "./coupon.validation.js";

const couponSelect = {
  id: true,
  code: true,
  description: true,
  discountType: true,
  discountValue: true,
  maxDiscountAmount: true,
  minOrderAmount: true,
  usageLimit: true,
  usedCount: true,
  perUserLimit: true,
  startsAt: true,
  expiresAt: true,
  isActive: true,
  createdAt: true,
  updatedAt: true,
  _count: {
    select: {
      orders: true,
    },
  },
} as const;

type LoadedCoupon = Prisma.CouponGetPayload<{ select: typeof couponSelect }>;

const formatCoupon = (coupon: LoadedCoupon) => ({
  ...coupon,
  discountValue: coupon.discountValue.toFixed(2),
  maxDiscountAmount: coupon.maxDiscountAmount
    ? coupon.maxDiscountAmount.toFixed(2)
    : null,
  minOrderAmount: coupon.minOrderAmount
    ? coupon.minOrderAmount.toFixed(2)
    : null,
});

const computeDiscountAmount = (
  coupon: {
    discountType: DiscountType;
    discountValue: Prisma.Decimal;
    maxDiscountAmount: Prisma.Decimal | null;
  },
  subtotal: Prisma.Decimal,
): Prisma.Decimal => {
  if (subtotal.lte(0)) {
    return new Prisma.Decimal(0);
  }

  let discount =
    coupon.discountType === DiscountType.PERCENTAGE
      ? subtotal.mul(coupon.discountValue).div(100).toDecimalPlaces(2)
      : coupon.discountValue;

  if (
    coupon.discountType === DiscountType.PERCENTAGE &&
    coupon.maxDiscountAmount &&
    discount.gt(coupon.maxDiscountAmount)
  ) {
    discount = coupon.maxDiscountAmount;
  }

  if (discount.gt(subtotal)) {
    discount = subtotal;
  }

  return discount.toDecimalPlaces(2);
};

export const validateCouponForCheckout = async (input: {
  code: string;
  subtotal: Prisma.Decimal;
  userId?: string;
  customerEmail?: string;
  customerPhone?: string;
}) => {
  const normalizedCode = input.code.trim().toUpperCase();
  const coupon = await prisma.coupon.findUnique({
    where: { code: normalizedCode },
    select: couponSelect,
  });

  if (!coupon || !coupon.isActive) {
    throw new ApiError(
      HTTP_STATUS.BAD_REQUEST,
      "Invalid or inactive promo code.",
    );
  }

  const now = new Date();
  if (coupon.startsAt && coupon.startsAt > now) {
    throw new ApiError(
      HTTP_STATUS.BAD_REQUEST,
      "This promo code is not active yet.",
    );
  }

  if (coupon.expiresAt && coupon.expiresAt <= now) {
    throw new ApiError(HTTP_STATUS.BAD_REQUEST, "This promo code has expired.");
  }

  if (coupon.usageLimit !== null && coupon.usedCount >= coupon.usageLimit) {
    throw new ApiError(
      HTTP_STATUS.CONFLICT,
      "This promo code has reached its usage limit.",
    );
  }

  if (coupon.minOrderAmount && input.subtotal.lt(coupon.minOrderAmount)) {
    throw new ApiError(
      HTTP_STATUS.BAD_REQUEST,
      `Minimum order amount of ৳${coupon.minOrderAmount.toFixed(2)} is required for this promo code.`,
    );
  }

  const identityMatchers: Prisma.OrderWhereInput[] = [
    ...(input.userId ? [{ userId: input.userId }] : []),
    ...(input.customerEmail ? [{ customerEmail: input.customerEmail }] : []),
    ...(input.customerPhone ? [{ customerPhone: input.customerPhone }] : []),
  ];

  if (coupon.perUserLimit !== null && identityMatchers.length > 0) {
    const userUses = await prisma.order.count({
      where: {
        OR: identityMatchers,
        couponId: coupon.id,
        status: { not: OrderStatus.CANCELLED },
      },
    });
    if (userUses >= coupon.perUserLimit) {
      throw new ApiError(
        HTTP_STATUS.CONFLICT,
        "You have already used this promo code the maximum number of times.",
      );
    }
  }

  const discountAmount = computeDiscountAmount(coupon, input.subtotal);

  return {
    coupon: formatCoupon(coupon),
    discountAmount,
  };
};

interface LockedCouponRow {
  id: string;
  code: string;
  discountType: DiscountType;
  discountValue: Prisma.Decimal;
  maxDiscountAmount: Prisma.Decimal | null;
  minOrderAmount: Prisma.Decimal | null;
  usageLimit: number | null;
  usedCount: number;
  perUserLimit: number | null;
  startsAt: Date | null;
  expiresAt: Date | null;
  isActive: boolean;
}

/**
 * Atomically validates and consumes a coupon inside an active order transaction
 * using `SELECT ... FOR UPDATE` on the coupon row.
 */
export const consumeCouponInTx = async (
  tx: Prisma.TransactionClient,
  input: {
    couponId: string;
    userId: string;
    customerEmail?: string;
    customerPhone?: string;
    subtotal: Prisma.Decimal;
  },
): Promise<{ couponId: string; couponCode: string; discountAmount: Prisma.Decimal }> => {
  const locked = await tx.$queryRaw<LockedCouponRow[]>`
    SELECT
      id,
      code,
      "discountType",
      "discountValue",
      "maxDiscountAmount",
      "minOrderAmount",
      "usageLimit",
      "usedCount",
      "perUserLimit",
      "startsAt",
      "expiresAt",
      "isActive"
    FROM coupons
    WHERE id = ${input.couponId}::uuid
    FOR UPDATE
  `;

  const row = locked[0];
  const now = new Date();

  if (!row || !row.isActive) {
    throw new ApiError(
      HTTP_STATUS.CONFLICT,
      "Promo code is no longer active.",
    );
  }

  if (row.startsAt && row.startsAt > now) {
    throw new ApiError(
      HTTP_STATUS.CONFLICT,
      "Promo code is not active yet.",
    );
  }

  if (row.expiresAt && row.expiresAt <= now) {
    throw new ApiError(HTTP_STATUS.CONFLICT, "Promo code has expired.");
  }

  if (row.usageLimit !== null && row.usedCount >= row.usageLimit) {
    throw new ApiError(
      HTTP_STATUS.CONFLICT,
      "Promo code has reached its usage limit.",
    );
  }

  if (row.minOrderAmount && input.subtotal.lt(new Prisma.Decimal(row.minOrderAmount))) {
    throw new ApiError(
      HTTP_STATUS.CONFLICT,
      "Order subtotal no longer meets the promo code minimum requirement.",
    );
  }

  if (row.perUserLimit !== null) {
    const txIdentityMatchers: Prisma.OrderWhereInput[] = [
      { userId: input.userId },
      ...(input.customerEmail ? [{ customerEmail: input.customerEmail }] : []),
      ...(input.customerPhone ? [{ customerPhone: input.customerPhone }] : []),
    ];
    const userUses = await tx.order.count({
      where: {
        OR: txIdentityMatchers,
        couponId: row.id,
        status: { not: OrderStatus.CANCELLED },
      },
    });
    if (userUses >= row.perUserLimit) {
      throw new ApiError(
        HTTP_STATUS.CONFLICT,
        "You have reached the per-user limit for this promo code.",
      );
    }
  }

  const discountAmount = computeDiscountAmount(
    {
      discountType: row.discountType,
      discountValue: new Prisma.Decimal(row.discountValue),
      maxDiscountAmount: row.maxDiscountAmount
        ? new Prisma.Decimal(row.maxDiscountAmount)
        : null,
    },
    input.subtotal,
  );

  await tx.coupon.update({
    where: { id: row.id },
    data: { usedCount: { increment: 1 } },
  });

  return {
    couponId: row.id,
    couponCode: row.code,
    discountAmount,
  };
};

export const listCouponsAdmin = async (query: ListCouponsQuery) => {
  const { page, limit, skip } = parsePagination(query.page, query.limit, 20, 100);

  const where: Prisma.CouponWhereInput = {
    ...(query.isActive !== undefined && {
      isActive: query.isActive === "true",
    }),
    ...(query.search && {
      OR: [
        { code: { contains: query.search, mode: "insensitive" } },
        { description: { contains: query.search, mode: "insensitive" } },
      ],
    }),
  };

  const [coupons, total] = await Promise.all([
    prisma.coupon.findMany({
      where,
      select: couponSelect,
      orderBy: { createdAt: "desc" },
      skip,
      take: limit,
    }),
    prisma.coupon.count({ where }),
  ]);

  return {
    items: coupons.map(formatCoupon),
    meta: buildPaginationMeta(page, limit, total),
  };
};

export const getCouponAdmin = async (id: string) => {
  const coupon = await prisma.coupon.findUnique({
    where: { id },
    select: couponSelect,
  });

  if (!coupon) {
    throw new ApiError(HTTP_STATUS.NOT_FOUND, "Coupon not found.");
  }

  return formatCoupon(coupon);
};

export const createCouponAdmin = async (input: CreateCouponInput) => {
  const exists = await prisma.coupon.findUnique({
    where: { code: input.code },
    select: { id: true },
  });

  if (exists) {
    throw new ApiError(
      HTTP_STATUS.CONFLICT,
      `Coupon code "${input.code}" already exists.`,
    );
  }

  const created = await prisma.coupon.create({
    data: {
      code: input.code,
      description: input.description ?? null,
      discountType: input.discountType,
      discountValue: new Prisma.Decimal(input.discountValue.toFixed(2)),
      maxDiscountAmount:
        input.maxDiscountAmount != null
          ? new Prisma.Decimal(input.maxDiscountAmount.toFixed(2))
          : null,
      minOrderAmount:
        input.minOrderAmount != null
          ? new Prisma.Decimal(input.minOrderAmount.toFixed(2))
          : null,
      usageLimit: input.usageLimit ?? null,
      perUserLimit: input.perUserLimit ?? null,
      startsAt: input.startsAt ?? null,
      expiresAt: input.expiresAt ?? null,
      isActive: input.isActive ?? true,
    },
    select: couponSelect,
  });

  return formatCoupon(created);
};

export const updateCouponAdmin = async (
  id: string,
  input: UpdateCouponInput,
) => {
  const existing = await prisma.coupon.findUnique({
    where: { id },
    select: {
      id: true,
      discountType: true,
      discountValue: true,
      startsAt: true,
      expiresAt: true,
    },
  });

  if (!existing) {
    throw new ApiError(HTTP_STATUS.NOT_FOUND, "Coupon not found.");
  }

  const nextType = input.discountType ?? existing.discountType;
  const nextValue =
    input.discountValue !== undefined
      ? input.discountValue
      : Number(existing.discountValue);

  if (nextType === DiscountType.PERCENTAGE && (nextValue <= 0 || nextValue > 100)) {
    throw new ApiError(
      HTTP_STATUS.BAD_REQUEST,
      "Percentage discount must be between 0.01 and 100.",
    );
  }
  if (nextType === DiscountType.FIXED && nextValue <= 0) {
    throw new ApiError(
      HTTP_STATUS.BAD_REQUEST,
      "Fixed discount amount must be greater than zero.",
    );
  }

  const nextStartsAt =
    input.startsAt !== undefined ? input.startsAt : existing.startsAt;
  const nextExpiresAt =
    input.expiresAt !== undefined ? input.expiresAt : existing.expiresAt;
  if (nextStartsAt && nextExpiresAt && nextExpiresAt <= nextStartsAt) {
    throw new ApiError(
      HTTP_STATUS.BAD_REQUEST,
      "Expiry date must be after start date.",
    );
  }

  if (input.code) {
    const conflict = await prisma.coupon.findFirst({
      where: { code: input.code, id: { not: id } },
      select: { id: true },
    });
    if (conflict) {
      throw new ApiError(
        HTTP_STATUS.CONFLICT,
        `Coupon code "${input.code}" is already in use.`,
      );
    }
  }

  const updated = await prisma.coupon.update({
    where: { id },
    data: {
      ...(input.code !== undefined && { code: input.code }),
      ...(input.description !== undefined && { description: input.description }),
      ...(input.discountType !== undefined && {
        discountType: input.discountType,
      }),
      ...(input.discountValue !== undefined && {
        discountValue: new Prisma.Decimal(input.discountValue.toFixed(2)),
      }),
      ...(input.maxDiscountAmount !== undefined && {
        maxDiscountAmount:
          input.maxDiscountAmount !== null
            ? new Prisma.Decimal(input.maxDiscountAmount.toFixed(2))
            : null,
      }),
      ...(input.minOrderAmount !== undefined && {
        minOrderAmount:
          input.minOrderAmount !== null
            ? new Prisma.Decimal(input.minOrderAmount.toFixed(2))
            : null,
      }),
      ...(input.usageLimit !== undefined && { usageLimit: input.usageLimit }),
      ...(input.perUserLimit !== undefined && {
        perUserLimit: input.perUserLimit,
      }),
      ...(input.startsAt !== undefined && { startsAt: input.startsAt }),
      ...(input.expiresAt !== undefined && { expiresAt: input.expiresAt }),
      ...(input.isActive !== undefined && { isActive: input.isActive }),
    },
    select: couponSelect,
  });

  return formatCoupon(updated);
};

export const deleteCouponAdmin = async (id: string) => {
  const existing = await prisma.coupon.findUnique({
    where: { id },
    select: {
      id: true,
      usedCount: true,
      _count: { select: { orders: true } },
    },
  });

  if (!existing) {
    throw new ApiError(HTTP_STATUS.NOT_FOUND, "Coupon not found.");
  }

  if (existing.usedCount > 0 || existing._count.orders > 0) {
    throw new ApiError(
      HTTP_STATUS.CONFLICT,
      "Cannot delete a coupon that has already been used on orders. Deactivate it instead.",
    );
  }

  await prisma.coupon.delete({ where: { id } });
};
