import { HTTP_STATUS } from "../../constants/http-status.constants.js";
import {
  OfferDiscountType,
  OrderStatus,
  Prisma,
} from "../../generated/prisma/client.js";
import { prisma } from "../../lib/prisma.js";
import { ApiError } from "../../utils/ApiError.js";
import { buildPaginationMeta, parsePagination } from "../../utils/pagination.js";
import { mediaService } from "../media/media.service.js";
import {
  CreateOfferInput,
  ListOffersQuery,
  UpdateOfferInput,
} from "./offer.validation.js";

const offerSelect = {
  id: true,
  title: true,
  subtitle: true,
  badgeText: true,
  popupTitle: true,
  popupDescription: true,
  popupImage: true,
  popupImagePublicId: true,
  ctaText: true,
  ctaUrl: true,
  showPopup: true,
  firstOrderOnly: true,
  autoApply: true,
  discountType: true,
  discountValue: true,
  maxDiscountAmount: true,
  freeDelivery: true,
  minOrderAmount: true,
  usageLimit: true,
  usedCount: true,
  priority: true,
  startsAt: true,
  expiresAt: true,
  isActive: true,
  createdAt: true,
  updatedAt: true,
  _count: {
    select: { orders: true },
  },
} as const;

type LoadedOffer = Prisma.OfferGetPayload<{ select: typeof offerSelect }>;

const formatOffer = (offer: LoadedOffer) => ({
  ...offer,
  discountValue: offer.discountValue.toFixed(2),
  maxDiscountAmount: offer.maxDiscountAmount
    ? offer.maxDiscountAmount.toFixed(2)
    : null,
  minOrderAmount: offer.minOrderAmount ? offer.minOrderAmount.toFixed(2) : null,
});

const computeOfferDiscount = (
  offer: {
    discountType: OfferDiscountType;
    discountValue: Prisma.Decimal;
    maxDiscountAmount: Prisma.Decimal | null;
  },
  subtotal: Prisma.Decimal,
): Prisma.Decimal => {
  if (offer.discountType === OfferDiscountType.NONE || subtotal.lte(0)) {
    return new Prisma.Decimal(0);
  }

  let discount =
    offer.discountType === OfferDiscountType.PERCENTAGE
      ? subtotal.mul(offer.discountValue).div(100).toDecimalPlaces(2)
      : offer.discountValue;

  if (
    offer.discountType === OfferDiscountType.PERCENTAGE &&
    offer.maxDiscountAmount &&
    discount.gt(offer.maxDiscountAmount)
  ) {
    discount = offer.maxDiscountAmount;
  }

  if (discount.gt(subtotal)) {
    discount = subtotal;
  }

  return discount.toDecimalPlaces(2);
};

const hasCustomerPlacedPriorOrder = async (
  db: Prisma.TransactionClient | typeof prisma,
  identity: {
    userId?: string;
    customerEmail?: string;
    customerPhone?: string;
  },
): Promise<boolean> => {
  const orConditions: Prisma.OrderWhereInput[] = [];
  if (identity.userId) orConditions.push({ userId: identity.userId });
  if (identity.customerEmail)
    orConditions.push({ customerEmail: identity.customerEmail.toLowerCase() });
  if (identity.customerPhone)
    orConditions.push({ customerPhone: identity.customerPhone });

  if (orConditions.length === 0) return false;

  const priorCount = await db.order.count({
    where: {
      OR: orConditions,
      status: { not: OrderStatus.CANCELLED },
    },
  });

  return priorCount > 0;
};

export const getActivePopupOffers = async () => {
  const now = new Date();
  const offers = await prisma.offer.findMany({
    where: {
      isActive: true,
      showPopup: true,
      AND: [
        { OR: [{ startsAt: null }, { startsAt: { lte: now } }] },
        { OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
      ],
    },
    select: offerSelect,
    orderBy: [{ priority: "desc" }, { createdAt: "desc" }],
    take: 5,
  });

  return offers
    .filter((o) => o.usageLimit === null || o.usedCount < o.usageLimit)
    .map(formatOffer);
};

export const evaluateBestAutoOffer = async (input: {
  subtotal: Prisma.Decimal;
  userId?: string;
  customerEmail?: string;
  customerPhone?: string;
}) => {
  const now = new Date();
  const activeOffers = await prisma.offer.findMany({
    where: {
      isActive: true,
      autoApply: true,
      AND: [
        { OR: [{ startsAt: null }, { startsAt: { lte: now } }] },
        { OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
      ],
    },
    select: offerSelect,
    orderBy: [{ priority: "desc" }, { createdAt: "desc" }],
  });

  const eligibleOffers = activeOffers.filter(
    (o) => o.usageLimit === null || o.usedCount < o.usageLimit,
  );

  if (eligibleOffers.length === 0) {
    return null;
  }

  let hasPriorOrder: boolean | null = null;

  for (const offer of eligibleOffers) {
    if (offer.minOrderAmount && input.subtotal.lt(offer.minOrderAmount)) {
      continue;
    }

    if (offer.firstOrderOnly) {
      if (hasPriorOrder === null) {
        hasPriorOrder = await hasCustomerPlacedPriorOrder(prisma, {
          userId: input.userId,
          customerEmail: input.customerEmail,
          customerPhone: input.customerPhone,
        });
      }
      if (hasPriorOrder) {
        continue;
      }
    }

    const discountAmount = computeOfferDiscount(offer, input.subtotal);
    if (!offer.freeDelivery && discountAmount.lte(0)) {
      continue;
    }

    return {
      offer: formatOffer(offer),
      discountAmount,
      freeDelivery: offer.freeDelivery,
    };
  }

  return null;
};

interface LockedOfferRow {
  id: string;
  title: string;
  firstOrderOnly: boolean;
  discountType: OfferDiscountType;
  discountValue: Prisma.Decimal;
  maxDiscountAmount: Prisma.Decimal | null;
  freeDelivery: boolean;
  minOrderAmount: Prisma.Decimal | null;
  usageLimit: number | null;
  usedCount: number;
  startsAt: Date | null;
  expiresAt: Date | null;
  isActive: boolean;
}

export const consumeOfferInTx = async (
  tx: Prisma.TransactionClient,
  input: {
    offerId: string;
    userId: string;
    customerEmail: string;
    customerPhone: string;
    subtotal: Prisma.Decimal;
  },
): Promise<{
  applied: boolean;
  offerId: string | null;
  offerTitle: string | null;
  discountAmount: Prisma.Decimal;
  freeDelivery: boolean;
}> => {
  const locked = await tx.$queryRaw<LockedOfferRow[]>`
    SELECT
      id,
      title,
      "firstOrderOnly",
      "discountType",
      "discountValue",
      "maxDiscountAmount",
      "freeDelivery",
      "minOrderAmount",
      "usageLimit",
      "usedCount",
      "startsAt",
      "expiresAt",
      "isActive"
    FROM offers
    WHERE id = ${input.offerId}::uuid
    FOR UPDATE
  `;

  const row = locked[0];
  const now = new Date();

  if (
    !row ||
    !row.isActive ||
    (row.startsAt && row.startsAt > now) ||
    (row.expiresAt && row.expiresAt <= now) ||
    (row.usageLimit !== null && row.usedCount >= row.usageLimit) ||
    (row.minOrderAmount &&
      input.subtotal.lt(new Prisma.Decimal(row.minOrderAmount)))
  ) {
    return {
      applied: false,
      offerId: null,
      offerTitle: null,
      discountAmount: new Prisma.Decimal(0),
      freeDelivery: false,
    };
  }

  if (row.firstOrderOnly) {
    const prior = await hasCustomerPlacedPriorOrder(tx, {
      userId: input.userId,
      customerEmail: input.customerEmail,
      customerPhone: input.customerPhone,
    });
    if (prior) {
      throw new ApiError(
        HTTP_STATUS.CONFLICT,
        "First-order promotional offer is no longer eligible for this account.",
      );
    }
  }

  const discountAmount = computeOfferDiscount(
    {
      discountType: row.discountType,
      discountValue: new Prisma.Decimal(row.discountValue),
      maxDiscountAmount: row.maxDiscountAmount
        ? new Prisma.Decimal(row.maxDiscountAmount)
        : null,
    },
    input.subtotal,
  );

  await tx.offer.update({
    where: { id: row.id },
    data: { usedCount: { increment: 1 } },
  });

  return {
    applied: true,
    offerId: row.id,
    offerTitle: row.title,
    discountAmount,
    freeDelivery: row.freeDelivery,
  };
};

export const listOffersAdmin = async (query: ListOffersQuery) => {
  const { page, limit, skip } = parsePagination(query.page, query.limit, 20, 100);

  const where: Prisma.OfferWhereInput = {
    ...(query.isActive !== undefined && {
      isActive: query.isActive === "true",
    }),
    ...(query.showPopup !== undefined && {
      showPopup: query.showPopup === "true",
    }),
    ...(query.search && {
      OR: [
        { title: { contains: query.search, mode: "insensitive" } },
        { subtitle: { contains: query.search, mode: "insensitive" } },
        { popupTitle: { contains: query.search, mode: "insensitive" } },
      ],
    }),
  };

  const [offers, total] = await Promise.all([
    prisma.offer.findMany({
      where,
      select: offerSelect,
      orderBy: [{ priority: "desc" }, { createdAt: "desc" }],
      skip,
      take: limit,
    }),
    prisma.offer.count({ where }),
  ]);

  return {
    items: offers.map(formatOffer),
    meta: buildPaginationMeta(page, limit, total),
  };
};

export const getOfferAdmin = async (id: string) => {
  const offer = await prisma.offer.findUnique({
    where: { id },
    select: offerSelect,
  });

  if (!offer) {
    throw new ApiError(HTTP_STATUS.NOT_FOUND, "Offer not found.");
  }

  return formatOffer(offer);
};

export const createOfferAdmin = async (input: CreateOfferInput) => {
  const created = await prisma.offer.create({
    data: {
      title: input.title,
      subtitle: input.subtitle ?? null,
      badgeText: input.badgeText ?? null,
      popupTitle: input.popupTitle ?? null,
      popupDescription: input.popupDescription ?? null,
      popupImage: input.popupImage ?? null,
      popupImagePublicId: input.popupImagePublicId ?? null,
      ctaText: input.ctaText ?? null,
      ctaUrl: input.ctaUrl ?? null,
      showPopup: input.showPopup,
      firstOrderOnly: input.firstOrderOnly,
      autoApply: input.autoApply,
      discountType: input.discountType,
      discountValue: new Prisma.Decimal(input.discountValue.toFixed(2)),
      maxDiscountAmount:
        input.maxDiscountAmount != null
          ? new Prisma.Decimal(input.maxDiscountAmount.toFixed(2))
          : null,
      freeDelivery: input.freeDelivery,
      minOrderAmount:
        input.minOrderAmount != null
          ? new Prisma.Decimal(input.minOrderAmount.toFixed(2))
          : null,
      usageLimit: input.usageLimit ?? null,
      priority: input.priority,
      startsAt: input.startsAt ?? null,
      expiresAt: input.expiresAt ?? null,
      isActive: input.isActive,
    },
    select: offerSelect,
  });

  return formatOffer(created);
};

export const updateOfferAdmin = async (id: string, input: UpdateOfferInput) => {
  const existing = await prisma.offer.findUnique({
    where: { id },
    select: {
      id: true,
      popupImagePublicId: true,
      discountType: true,
      discountValue: true,
      startsAt: true,
      expiresAt: true,
    },
  });

  if (!existing) {
    throw new ApiError(HTTP_STATUS.NOT_FOUND, "Offer not found.");
  }

  const nextType = input.discountType ?? existing.discountType;
  const nextVal =
    input.discountValue !== undefined
      ? input.discountValue
      : Number(existing.discountValue);

  if (
    nextType === OfferDiscountType.PERCENTAGE &&
    (nextVal <= 0 || nextVal > 100)
  ) {
    throw new ApiError(
      HTTP_STATUS.BAD_REQUEST,
      "Percentage discount must be between 0.01 and 100.",
    );
  }
  if (nextType === OfferDiscountType.FIXED && nextVal <= 0) {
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

  const updated = await prisma.offer.update({
    where: { id },
    data: {
      ...(input.title !== undefined && { title: input.title }),
      ...(input.subtitle !== undefined && { subtitle: input.subtitle }),
      ...(input.badgeText !== undefined && { badgeText: input.badgeText }),
      ...(input.popupTitle !== undefined && { popupTitle: input.popupTitle }),
      ...(input.popupDescription !== undefined && {
        popupDescription: input.popupDescription,
      }),
      ...(input.popupImage !== undefined && { popupImage: input.popupImage }),
      ...(input.popupImagePublicId !== undefined && {
        popupImagePublicId: input.popupImagePublicId,
      }),
      ...(input.ctaText !== undefined && { ctaText: input.ctaText }),
      ...(input.ctaUrl !== undefined && { ctaUrl: input.ctaUrl }),
      ...(input.showPopup !== undefined && { showPopup: input.showPopup }),
      ...(input.firstOrderOnly !== undefined && {
        firstOrderOnly: input.firstOrderOnly,
      }),
      ...(input.autoApply !== undefined && { autoApply: input.autoApply }),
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
      ...(input.freeDelivery !== undefined && {
        freeDelivery: input.freeDelivery,
      }),
      ...(input.minOrderAmount !== undefined && {
        minOrderAmount:
          input.minOrderAmount !== null
            ? new Prisma.Decimal(input.minOrderAmount.toFixed(2))
            : null,
      }),
      ...(input.usageLimit !== undefined && { usageLimit: input.usageLimit }),
      ...(input.priority !== undefined && { priority: input.priority }),
      ...(input.startsAt !== undefined && { startsAt: input.startsAt }),
      ...(input.expiresAt !== undefined && { expiresAt: input.expiresAt }),
      ...(input.isActive !== undefined && { isActive: input.isActive }),
    },
    select: offerSelect,
  });

  if (
    input.popupImagePublicId &&
    existing.popupImagePublicId &&
    input.popupImagePublicId !== existing.popupImagePublicId
  ) {
    await mediaService
      .deleteImage(existing.popupImagePublicId)
      .catch(() => undefined);
  }

  return formatOffer(updated);
};

export const deleteOfferAdmin = async (id: string) => {
  const existing = await prisma.offer.findUnique({
    where: { id },
    select: {
      id: true,
      popupImagePublicId: true,
    },
  });

  if (!existing) {
    throw new ApiError(HTTP_STATUS.NOT_FOUND, "Offer not found.");
  }

  await prisma.offer.delete({ where: { id } });

  if (existing.popupImagePublicId) {
    await mediaService
      .deleteImage(existing.popupImagePublicId)
      .catch(() => undefined);
  }
};
