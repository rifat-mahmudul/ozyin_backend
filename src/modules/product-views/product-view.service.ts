import { env } from "../../config/env.config.js";
import { HTTP_STATUS } from "../../constants/http-status.constants.js";
import { OrderStatus, Prisma, ProductStatus } from "../../generated/prisma/client.js";
import { prisma } from "../../lib/prisma.js";
import { ApiError } from "../../utils/ApiError.js";
import { buildPaginationMeta, parsePagination } from "../../utils/pagination.js";
import { normalizeBangladeshPhone } from "../../utils/phone.js";
import { UUID_REGEX } from "../../utils/slug.js";
import {
  AuditActor,
  recordAuditLog,
} from "../audit-logs/audit-log.service.js";
import {
  hasSmtpConfiguration,
  sendProductMarketingEmail,
} from "../notifications/mailer.service.js";
import { smsDeliveryService } from "../notifications/sms.service.js";
import {
  ListProductViewsQuery,
  RecordProductViewInput,
  SendProductViewMarketingInput,
} from "./product-view.validation.js";

const toWhatsAppUrl = (
  phone: string | null | undefined,
  message: string,
): string | null => {
  if (!phone) return null;
  const bd = normalizeBangladeshPhone(phone);
  const waDigits = bd ? `88${bd}` : phone.replace(/\D/g, "");
  if (waDigits.length < 10) return null;
  return `https://wa.me/${waDigits}?text=${encodeURIComponent(message)}`;
};

export const recordProductView = async (
  identifier: string,
  userId?: string,
  input?: RecordProductViewInput,
) => {
  const product = await prisma.product.findFirst({
    where: {
      ...(UUID_REGEX.test(identifier) ? { id: identifier } : { slug: identifier }),
      status: ProductStatus.ACTIVE,
    },
    select: {
      id: true,
      variants: { select: { id: true } },
    },
  });

  if (!product) {
    throw new ApiError(HTTP_STATUS.NOT_FOUND, "Product not found.");
  }

  await prisma.product.update({
    where: { id: product.id },
    data: { viewCount: { increment: 1 } },
  });

  if (!userId) {
    return {
      tracked: true,
      authenticated: false,
      viewId: null,
    };
  }

  const validVariantId =
    input?.variantId &&
    product.variants.some((v) => v.id === input.variantId)
      ? input.variantId
      : undefined;

  const view = await prisma.productView.upsert({
    where: {
      userId_productId: {
        userId,
        productId: product.id,
      },
    },
    create: {
      userId,
      productId: product.id,
      lastVariantId: validVariantId ?? null,
      lastSource: input?.source?.trim() || null,
      viewCount: 1,
    },
    update: {
      viewCount: { increment: 1 },
      lastViewedAt: new Date(),
      ...(validVariantId && { lastVariantId: validVariantId }),
      ...(input?.source && { lastSource: input.source.trim() }),
    },
    select: {
      id: true,
      viewCount: true,
      lastViewedAt: true,
    },
  });

  return {
    tracked: true,
    authenticated: true,
    viewId: view.id,
    viewCount: view.viewCount,
    lastViewedAt: view.lastViewedAt,
  };
};

export const getMyRecentlyViewedProducts = async (userId: string, limit = 12) => {
  const rows = await prisma.productView.findMany({
    where: {
      userId,
      product: { status: ProductStatus.ACTIVE },
    },
    orderBy: { lastViewedAt: "desc" },
    take: Math.min(30, Math.max(1, limit)),
    select: {
      id: true,
      viewCount: true,
      lastViewedAt: true,
      product: {
        select: {
          id: true,
          name: true,
          slug: true,
          images: {
            where: { mediaType: "IMAGE" },
            orderBy: [{ isPrimary: "desc" }, { sortOrder: "asc" }],
            take: 1,
            select: { url: true, altText: true },
          },
          variants: {
            where: { isActive: true },
            select: { price: true },
          },
        },
      },
    },
  });

  return rows.map((r) => {
    const prices = r.product.variants.map((v) => v.price);
    const minPrice =
      prices.length > 0 ? Prisma.Decimal.min(...prices).toFixed(2) : null;
    return {
      viewId: r.id,
      viewCount: r.viewCount,
      lastViewedAt: r.lastViewedAt,
      product: {
        id: r.product.id,
        name: r.product.name,
        slug: r.product.slug,
        minPrice,
        thumbnailUrl: r.product.images[0]?.url ?? null,
      },
    };
  });
};

export const listProductViewsAdmin = async (query: ListProductViewsQuery) => {
  const { page, limit, skip } = parsePagination(query.page, query.limit, 20, 100);
  const search = query.search?.trim();

  const where: Prisma.ProductViewWhereInput = {
    ...(query.productId && { productId: query.productId }),
    ...(query.minViews !== undefined && { viewCount: { gte: query.minViews } }),
    ...(query.marketingStatus === "SENT" && {
      lastMarketingSentAt: { not: null },
    }),
    ...(query.marketingStatus === "PENDING" && {
      lastMarketingSentAt: null,
    }),
    ...(search && {
      OR: [
        { user: { name: { contains: search, mode: "insensitive" } } },
        { user: { email: { contains: search, mode: "insensitive" } } },
        { user: { phone: { contains: search, mode: "insensitive" } } },
        { product: { name: { contains: search, mode: "insensitive" } } },
        { product: { slug: { contains: search, mode: "insensitive" } } },
      ],
    }),
  };

  const rows = await prisma.productView.findMany({
    where,
    orderBy: [{ lastViewedAt: "desc" }, { viewCount: "desc" }],
    take: 300,
    select: {
      id: true,
      userId: true,
      productId: true,
      viewCount: true,
      firstViewedAt: true,
      lastViewedAt: true,
      lastSource: true,
      lastMarketingSentAt: true,
      lastMarketingChannel: true,
      lastMarketingCouponCode: true,
      user: {
        select: {
          id: true,
          name: true,
          email: true,
          phone: true,
        },
      },
      product: {
        select: {
          id: true,
          name: true,
          slug: true,
          status: true,
          images: {
            where: { mediaType: "IMAGE" },
            orderBy: [{ isPrimary: "desc" }, { sortOrder: "asc" }],
            take: 1,
            select: { url: true },
          },
          variants: {
            where: { isActive: true },
            select: { price: true },
          },
        },
      },
      lastVariant: {
        select: { id: true, name: true, sku: true, price: true },
      },
    },
  });

  const userIds = Array.from(new Set(rows.map((r) => r.userId)));
  const purchasedItems =
    userIds.length > 0
      ? await prisma.orderItem.findMany({
          where: {
            variant: { isNot: null },
            order: {
              userId: { in: userIds },
              status: {
                notIn: [
                  OrderStatus.CANCELLED,
                  OrderStatus.REFUNDED,
                  OrderStatus.RETURNED,
                ],
              },
            },
          },
          select: {
            order: {
              select: {
                userId: true,
                customerPhone: true,
              },
            },
            variant: {
              select: { productId: true },
            },
          },
        })
      : [];

  const purchasedPairs = new Set<string>();
  const orderPhoneByUser = new Map<string, string>();
  for (const oi of purchasedItems) {
    if (oi.variant) {
      purchasedPairs.add(`${oi.order.userId}:${oi.variant.productId}`);
    }
    if (oi.order.customerPhone && !orderPhoneByUser.has(oi.order.userId)) {
      orderPhoneByUser.set(oi.order.userId, oi.order.customerPhone);
    }
  }

  const enriched = rows
    .map((r) => {
      const hasPurchasedProduct = purchasedPairs.has(`${r.userId}:${r.productId}`);
      const contactPhone = r.user.phone || orderPhoneByUser.get(r.userId) || null;
      const prices = r.product.variants.map((v) => v.price);
      const minPrice =
        r.lastVariant?.price.toFixed(2) ??
        (prices.length > 0 ? Prisma.Decimal.min(...prices).toFixed(2) : null);
      const productUrl = `${env.CLIENT_URL}/products/${r.product.slug}`;
      const waMsg = `Hi ${r.user.name}, thanks for checking out ${r.product.name} at OZYIN! Let us know if you need any specs or want us to confirm your order: ${productUrl}`;

      return {
        id: r.id,
        viewCount: r.viewCount,
        firstViewedAt: r.firstViewedAt,
        lastViewedAt: r.lastViewedAt,
        lastSource: r.lastSource,
        lastMarketingSentAt: r.lastMarketingSentAt,
        lastMarketingChannel: r.lastMarketingChannel,
        lastMarketingCouponCode: r.lastMarketingCouponCode,
        hasPurchasedProduct,
        contactPhone,
        whatsappUrl: toWhatsAppUrl(contactPhone, waMsg),
        user: r.user,
        product: {
          id: r.product.id,
          name: r.product.name,
          slug: r.product.slug,
          status: r.product.status,
          minPrice,
          thumbnailUrl: r.product.images[0]?.url ?? null,
        },
        lastVariant: r.lastVariant
          ? {
              ...r.lastVariant,
              price: r.lastVariant.price.toFixed(2),
            }
          : null,
      };
    })
    .filter((item) => {
      if (query.purchaseStatus === "NOT_PURCHASED" && item.hasPurchasedProduct) {
        return false;
      }
      if (query.purchaseStatus === "PURCHASED" && !item.hasPurchasedProduct) {
        return false;
      }
      return true;
    });

  const hotUnpurchasedLeads = enriched.filter((i) => !i.hasPurchasedProduct).length;
  const repeatHighIntentLeads = enriched.filter(
    (i) => i.viewCount >= 2 && !i.hasPurchasedProduct,
  ).length;
  const marketingSentCount = enriched.filter((i) =>
    Boolean(i.lastMarketingSentAt),
  ).length;
  const totalViewsCount = enriched.reduce((sum, i) => sum + i.viewCount, 0);

  const paged = enriched.slice(skip, skip + limit);

  return {
    items: paged,
    meta: buildPaginationMeta(page, limit, enriched.length),
    summary: {
      totalTrackedLeads: enriched.length,
      hotUnpurchasedLeads,
      repeatHighIntentLeads,
      marketingSentCount,
      totalViewsCount,
    },
  };
};

export const sendProductViewMarketingAdmin = async (
  viewId: string,
  input: SendProductViewMarketingInput,
  actor?: AuditActor | null,
  ipAddress?: string | null,
) => {
  const now = new Date();
  const view = await prisma.productView.findUnique({
    where: { id: viewId },
    include: {
      user: { select: { id: true, name: true, email: true, phone: true } },
      product: {
        select: {
          id: true,
          name: true,
          slug: true,
          images: {
            where: { mediaType: "IMAGE" },
            orderBy: [{ isPrimary: "desc" }, { sortOrder: "asc" }],
            take: 1,
            select: { url: true },
          },
          variants: {
            where: { isActive: true },
            select: { price: true },
          },
        },
      },
      lastVariant: { select: { price: true } },
    },
  });

  if (!view) {
    throw new ApiError(
      HTTP_STATUS.NOT_FOUND,
      "Tracked product view record not found.",
    );
  }

  if (input.couponCode) {
    const coupon = await prisma.coupon.findUnique({
      where: { code: input.couponCode },
      select: {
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

  let contactPhone = view.user.phone;
  if (!contactPhone) {
    const latestOrder = await prisma.order.findFirst({
      where: { userId: view.userId },
      orderBy: { createdAt: "desc" },
      select: { customerPhone: true },
    });
    contactPhone = latestOrder?.customerPhone ?? null;
  }

  if (
    (input.channel === "SMS" || input.channel === "BOTH") &&
    !contactPhone
  ) {
    throw new ApiError(
      HTTP_STATUS.BAD_REQUEST,
      "Customer does not have a phone number on file for SMS marketing.",
    );
  }

  const prices = view.product.variants.map((v) => v.price);
  const displayPrice =
    view.lastVariant?.price.toFixed(2) ??
    (prices.length > 0 ? Prisma.Decimal.min(...prices).toFixed(2) : null);
  const productUrl = `${env.CLIENT_URL}/products/${view.product.slug}`;

  let emailDelivered = false;
  let smsDelivered = false;

  if (input.channel === "EMAIL" || input.channel === "BOTH") {
    emailDelivered = await sendProductMarketingEmail({
      to: view.user.email,
      customerName: view.user.name,
      productName: view.product.name,
      productUrl,
      productPrice: displayPrice,
      productImageUrl: view.product.images[0]?.url ?? null,
      couponCode: input.couponCode ?? null,
      customMessage: input.customMessage ?? null,
    });
    if (env.NODE_ENV !== "test" && hasSmtpConfiguration() && !emailDelivered) {
      throw new ApiError(
        HTTP_STATUS.SERVICE_UNAVAILABLE,
        "Unable to deliver marketing email via SMTP.",
      );
    }
  }

  const smsText = input.customMessage
    ? `Hi ${view.user.name}, ${input.customMessage}${input.couponCode ? ` Code: ${input.couponCode}` : ""} - ${productUrl}`
    : `Hi ${view.user.name}, still eyeing ${view.product.name}? Order now at OZYIN${input.couponCode ? ` with code ${input.couponCode}` : ""}: ${productUrl}`;

  if (input.channel === "SMS" || input.channel === "BOTH") {
    await smsDeliveryService.sendSms({
      to: contactPhone!,
      message: smsText,
      metadata: {
        type: "PRODUCT_RETARGETING",
        productId: view.productId,
        couponCode: input.couponCode ?? null,
      },
    });
    smsDelivered = true;
  }

  const deliveredAny = emailDelivered || smsDelivered || env.NODE_ENV === "test";

  const updated = await prisma.productView.update({
    where: { id: view.id },
    data: {
      ...(deliveredAny
        ? {
            lastMarketingSentAt: now,
            lastMarketingChannel: input.channel,
          }
        : {}),
      lastMarketingCouponCode: input.couponCode ?? null,
    },
  });

  await recordAuditLog({
    actor,
    action: "PRODUCT_VIEW_MARKETING_SENT",
    entityType: "ProductView",
    entityId: view.id,
    summary: `Sent ${input.channel} marketing for "${view.product.name}" to ${view.user.email}${input.couponCode ? ` (coupon ${input.couponCode})` : ""}`,
    metadata: {
      channel: input.channel,
      emailDelivered,
      smsDelivered,
      couponCode: input.couponCode ?? null,
    },
    ipAddress,
  });

  return {
    id: updated.id,
    channel: input.channel,
    emailDelivered,
    smsDelivered,
    whatsappUrl: toWhatsAppUrl(contactPhone, smsText),
    lastMarketingSentAt: updated.lastMarketingSentAt,
    lastMarketingChannel: updated.lastMarketingChannel,
    lastMarketingCouponCode: updated.lastMarketingCouponCode,
  };
};
