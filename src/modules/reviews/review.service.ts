import { HTTP_STATUS } from "../../constants/http-status.constants.js";
import {
  OrderStatus,
  Prisma,
  ProductStatus,
  ReviewStatus,
} from "../../generated/prisma/client.js";
import { prisma } from "../../lib/prisma.js";
import { ApiError } from "../../utils/ApiError.js";
import { buildPaginationMeta, parsePagination } from "../../utils/pagination.js";
import {
  AuditActor,
  recordAuditLog,
} from "../audit-logs/audit-log.service.js";
import { publishRealtimeNotification } from "../notifications/realtime-notification.service.js";
import {
  CreateReviewInput,
  ListAdminReviewsQuery,
  ModerateReviewInput,
  PublicProductReviewsQuery,
} from "./review.validation.js";

const recomputeProductReviewStatsInTx = async (
  tx: Prisma.TransactionClient,
  productId: string,
): Promise<void> => {
  await tx.$queryRaw`
    SELECT id FROM products WHERE id = ${productId}::uuid FOR UPDATE
  `;

  const agg = await tx.productReview.aggregate({
    where: { productId, status: ReviewStatus.APPROVED },
    _avg: { rating: true },
    _count: { _all: true },
  });

  const avg = agg._avg.rating ?? 0;
  await tx.product.update({
    where: { id: productId },
    data: {
      averageRating: new Prisma.Decimal(avg.toFixed(2)),
      reviewCount: agg._count._all,
    },
  });
};

export const checkProductReviewEligibility = async (
  userId: string,
  productId: string,
) => {
  const [existing, deliveredOrder] = await Promise.all([
    prisma.productReview.findUnique({
      where: {
        productId_userId: { productId, userId },
      },
      select: { id: true },
    }),
    prisma.order.findFirst({
      where: {
        userId,
        status: OrderStatus.DELIVERED,
        items: {
          some: {
            variant: { productId },
          },
        },
      },
      select: { id: true },
    }),
  ]);

  const alreadyReviewed = Boolean(existing);
  const hasDeliveredOrder = Boolean(deliveredOrder);

  return {
    eligible: hasDeliveredOrder && !alreadyReviewed,
    hasDeliveredOrder,
    alreadyReviewed,
  };
};

export const createVerifiedReview = async (
  userId: string,
  input: CreateReviewInput,
) => {
  const product = await prisma.product.findUnique({
    where: { id: input.productId },
    select: { id: true, name: true, status: true },
  });

  if (!product || product.status !== ProductStatus.ACTIVE) {
    throw new ApiError(HTTP_STATUS.NOT_FOUND, "Active product not found.");
  }

  const existing = await prisma.productReview.findUnique({
    where: {
      productId_userId: {
        productId: input.productId,
        userId,
      },
    },
    select: { id: true },
  });

  if (existing) {
    throw new ApiError(
      HTTP_STATUS.CONFLICT,
      "You have already reviewed this product.",
    );
  }

  const deliveredOrder = await prisma.order.findFirst({
    where: {
      userId,
      status: OrderStatus.DELIVERED,
      items: {
        some: {
          variant: {
            productId: input.productId,
          },
        },
      },
    },
    orderBy: { createdAt: "desc" },
    select: { id: true },
  });

  if (!deliveredOrder) {
    throw new ApiError(
      HTTP_STATUS.FORBIDDEN,
      "Only verified customers with a delivered order containing this product can submit a review.",
    );
  }

  const created = await prisma.$transaction(async (tx) => {
    const review = await tx.productReview.create({
      data: {
        productId: input.productId,
        userId,
        orderId: deliveredOrder.id,
        rating: input.rating,
        title: input.title ?? null,
        comment: input.comment,
        isVerifiedPurchase: true,
        status: ReviewStatus.APPROVED,
      },
      include: {
        user: { select: { id: true, name: true } },
        product: { select: { name: true } },
      },
    });

    await recomputeProductReviewStatsInTx(tx, input.productId);
    return review;
  });

  publishRealtimeNotification({
    id: `review_${created.id}`,
    type: "NEW_REVIEW",
    severity: created.rating <= 2 ? "warning" : "info",
    title: `New ${created.rating}★ Verified Review`,
    message: `${created.user.name} reviewed ${created.product.name}.`,
    href: "/admin/reviews",
  });

  return created;
};

export const listPublicProductReviews = async (
  productId: string,
  query: PublicProductReviewsQuery,
) => {
  const { page, limit, skip } = parsePagination(query.page, query.limit, 10, 50);

  const where: Prisma.ProductReviewWhereInput = {
    productId,
    status: ReviewStatus.APPROVED,
  };

  const [product, total, reviews, ratingGroups] = await Promise.all([
    prisma.product.findUnique({
      where: { id: productId },
      select: { averageRating: true, reviewCount: true },
    }),
    prisma.productReview.count({ where }),
    prisma.productReview.findMany({
      where,
      skip,
      take: limit,
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        rating: true,
        title: true,
        comment: true,
        isVerifiedPurchase: true,
        adminReply: true,
        adminRepliedAt: true,
        createdAt: true,
        user: { select: { name: true } },
      },
    }),
    prisma.productReview.groupBy({
      by: ["rating"],
      where,
      _count: { _all: true },
    }),
  ]);

  const breakdown: Record<number, number> = { 5: 0, 4: 0, 3: 0, 2: 0, 1: 0 };
  for (const g of ratingGroups) {
    breakdown[g.rating] = g._count._all;
  }

  return {
    items: reviews,
    summary: {
      averageRating: product ? Number(product.averageRating.toFixed(2)) : 0,
      reviewCount: product?.reviewCount ?? 0,
      breakdown,
    },
    meta: buildPaginationMeta(page, limit, total),
  };
};

export const listAdminReviews = async (query: ListAdminReviewsQuery) => {
  const { page, limit, skip } = parsePagination(query.page, query.limit);

  const where: Prisma.ProductReviewWhereInput = {
    ...(query.status && { status: query.status }),
    ...(query.rating && { rating: query.rating }),
    ...(query.search && {
      OR: [
        { comment: { contains: query.search, mode: "insensitive" } },
        { title: { contains: query.search, mode: "insensitive" } },
        { product: { name: { contains: query.search, mode: "insensitive" } } },
        { user: { name: { contains: query.search, mode: "insensitive" } } },
        { user: { email: { contains: query.search, mode: "insensitive" } } },
      ],
    }),
  };

  const [total, reviews] = await Promise.all([
    prisma.productReview.count({ where }),
    prisma.productReview.findMany({
      where,
      skip,
      take: limit,
      orderBy: { createdAt: "desc" },
      include: {
        product: { select: { id: true, name: true, slug: true } },
        user: { select: { id: true, name: true, email: true } },
        order: { select: { id: true, orderNumber: true } },
      },
    }),
  ]);

  return {
    items: reviews,
    meta: buildPaginationMeta(page, limit, total),
  };
};

export const moderateReviewAdmin = async (
  id: string,
  input: ModerateReviewInput,
  actor?: AuditActor | null,
  ipAddress?: string | null,
) => {
  const updated = await prisma.$transaction(async (tx) => {
    const existing = await tx.productReview.findUnique({
      where: { id },
      include: { product: { select: { id: true, name: true } } },
    });

    if (!existing) {
      throw new ApiError(HTTP_STATUS.NOT_FOUND, "Review not found.");
    }

    const replyData =
      input.adminReply === undefined
        ? {}
        : input.adminReply === null || input.adminReply === ""
          ? { adminReply: null, adminRepliedAt: null }
          : { adminReply: input.adminReply, adminRepliedAt: new Date() };

    const review = await tx.productReview.update({
      where: { id },
      data: {
        ...(input.status !== undefined && { status: input.status }),
        ...replyData,
      },
      include: {
        product: { select: { id: true, name: true, slug: true } },
        user: { select: { id: true, name: true, email: true } },
        order: { select: { id: true, orderNumber: true } },
      },
    });

    await recomputeProductReviewStatsInTx(tx, existing.productId);
    return review;
  });

  await recordAuditLog({
    actor,
    action: "REVIEW_MODERATED",
    entityType: "ProductReview",
    entityId: updated.id,
    summary: `Moderated review on "${updated.product.name}" (status: ${updated.status})`,
    metadata: {
      productId: updated.productId,
      status: updated.status,
      hasReply: Boolean(updated.adminReply),
    },
    ipAddress,
  });

  return updated;
};

export const deleteReviewAdmin = async (
  id: string,
  actor?: AuditActor | null,
  ipAddress?: string | null,
) => {
  const existing = await prisma.$transaction(async (tx) => {
    const found = await tx.productReview.findUnique({
      where: { id },
      include: { product: { select: { id: true, name: true } } },
    });
    if (!found) {
      throw new ApiError(HTTP_STATUS.NOT_FOUND, "Review not found.");
    }
    await tx.productReview.delete({ where: { id } });
    await recomputeProductReviewStatsInTx(tx, found.productId);
    return found;
  });

  await recordAuditLog({
    actor,
    action: "REVIEW_DELETED",
    entityType: "ProductReview",
    entityId: existing.id,
    summary: `Deleted review by ${existing.userId} on "${existing.product.name}"`,
    metadata: { productId: existing.productId, rating: existing.rating },
    ipAddress,
  });
};
