import { HTTP_STATUS } from "../../constants/http-status.constants.js";
import { Prisma, ProductStatus } from "../../generated/prisma/client.js";
import { prisma } from "../../lib/prisma.js";
import { ApiError } from "../../utils/ApiError.js";
import { buildPaginationMeta, parsePagination } from "../../utils/pagination.js";
import { UUID_REGEX } from "../../utils/slug.js";
import { queryRankedProductsBySellingAlgorithm } from "./product-ranking.js";
import {
  buildProductSelect,
  CatalogViewerContext,
  formatProductsWithFlashSales,
  isStaff,
  SelectedProduct,
} from "./product.service.js";

const hydrateProductsInOrder = async (
  orderedIds: string[],
  viewer: CatalogViewerContext,
) => {
  if (orderedIds.length === 0) return [];
  const select = buildProductSelect(viewer);
  const rows = await prisma.product.findMany({
    where: { id: { in: orderedIds } },
    select,
  });
  const byId = new Map(rows.map((p) => [p.id, p]));
  const ordered = orderedIds
    .map((id) => byId.get(id))
    .filter((p): p is SelectedProduct => Boolean(p));
  return formatProductsWithFlashSales(ordered, viewer);
};

export const getTrendingProducts = async (
  query: { page?: number; limit?: number; category?: string },
  viewer: CatalogViewerContext,
) => {
  const { page, limit, skip } = parsePagination(query.page, query.limit, 12, 50);
  const staff = isStaff(viewer);

  let categoryIds: string[] | undefined;
  if (query.category) {
    const cat = await prisma.category.findFirst({
      where: {
        ...(UUID_REGEX.test(query.category)
          ? { id: query.category }
          : { slug: query.category }),
        ...(!staff && { isActive: true }),
      },
      select: {
        id: true,
        children: {
          where: staff ? undefined : { isActive: true },
          select: { id: true },
        },
      },
    });
    if (!cat) {
      return { items: [], meta: buildPaginationMeta(page, limit, 0) };
    }
    categoryIds = [cat.id, ...cat.children.map((c) => c.id)];
  }

  const [ranked, total] = await Promise.all([
    queryRankedProductsBySellingAlgorithm({
      staff,
      limit,
      offset: skip,
      categoryIds,
    }),
    prisma.product.count({
      where: {
        ...(!staff && { status: ProductStatus.ACTIVE }),
        ...(categoryIds && { categoryId: { in: categoryIds } }),
      },
    }),
  ]);

  const items = await hydrateProductsInOrder(
    ranked.map((r) => r.id),
    viewer,
  );
  const scoreMap = new Map(ranked.map((r) => [r.id, r]));

  return {
    items: items.map((item) => {
      const rank = scoreMap.get(item.id);
      return {
        ...item,
        sellingScore: rank ? Number(rank.sellingScore.toFixed(1)) : 0,
        recentUnits14d: rank?.recentUnits14d ?? 0,
      };
    }),
    meta: buildPaginationMeta(page, limit, total),
  };
};

export const getPersonalizedProducts = async (
  viewer: CatalogViewerContext & { userId?: string },
  limit = 12,
) => {
  const safeLimit = Math.min(30, Math.max(1, limit));
  let preferredCategoryIds: string[] = [];
  let preferredBrandIds: string[] = [];
  let recentlyBoughtProductIds: string[] = [];

  if (viewer.userId) {
    const [recentViews, recentOrderItems] = await Promise.all([
      prisma.productView.findMany({
        where: { userId: viewer.userId },
        orderBy: { lastViewedAt: "desc" },
        take: 15,
        select: {
          product: {
            select: { id: true, categoryId: true, brandId: true },
          },
        },
      }),
      prisma.orderItem.findMany({
        where: {
          order: {
            userId: viewer.userId,
            status: { not: "CANCELLED" },
          },
          variantId: { not: null },
        },
        orderBy: { createdAt: "desc" },
        take: 20,
        select: {
          variant: {
            select: {
              productId: true,
              product: { select: { categoryId: true, brandId: true } },
            },
          },
        },
      }),
    ]);

    const catSet = new Set<string>();
    const brandSet = new Set<string>();
    const boughtSet = new Set<string>();

    for (const rv of recentViews) {
      catSet.add(rv.product.categoryId);
      if (rv.product.brandId) brandSet.add(rv.product.brandId);
    }
    for (const oi of recentOrderItems) {
      if (!oi.variant) continue;
      boughtSet.add(oi.variant.productId);
      catSet.add(oi.variant.product.categoryId);
      if (oi.variant.product.brandId) brandSet.add(oi.variant.product.brandId);
    }

    preferredCategoryIds = Array.from(catSet);
    preferredBrandIds = Array.from(brandSet);
    recentlyBoughtProductIds = Array.from(boughtSet);
  }

  const ranked = await queryRankedProductsBySellingAlgorithm({
    staff: isStaff(viewer),
    limit: safeLimit,
    preferredCategoryIds,
    preferredBrandIds,
    excludeIds:
      recentlyBoughtProductIds.length > 0 &&
      recentlyBoughtProductIds.length < 10
        ? recentlyBoughtProductIds
        : undefined,
  });

  // Backfill if excluding bought items leaves fewer than limit
  let finalIds = ranked.map((r) => r.id);
  if (finalIds.length < safeLimit && recentlyBoughtProductIds.length > 0) {
    const backfill = await queryRankedProductsBySellingAlgorithm({
      staff: isStaff(viewer),
      limit: safeLimit - finalIds.length,
      excludeIds: finalIds,
    });
    finalIds = [...finalIds, ...backfill.map((b) => b.id)];
  }

  const products = await hydrateProductsInOrder(finalIds, viewer);
  return {
    personalized: Boolean(
      viewer.userId &&
        (preferredCategoryIds.length > 0 || preferredBrandIds.length > 0),
    ),
    products,
  };
};

export const getProductRecommendations = async (
  identifier: string,
  viewer: CatalogViewerContext,
  limit = 8,
) => {
  const safeLimit = Math.min(12, Math.max(1, limit));
  const staff = isStaff(viewer);

  const target = await prisma.product.findFirst({
    where: {
      ...(UUID_REGEX.test(identifier) ? { id: identifier } : { slug: identifier }),
      ...(!staff && { status: ProductStatus.ACTIVE }),
    },
    select: {
      id: true,
      name: true,
      categoryId: true,
      brandId: true,
      variants: {
        where: { isActive: true },
        select: { id: true, price: true },
      },
    },
  });

  if (!target) {
    throw new ApiError(HTTP_STATUS.NOT_FOUND, "Product not found.");
  }

  // 1. Co-purchase mining (Frequently Bought Together)
  const coPurchased = await prisma.$queryRaw<
    Array<{ product_id: string; co_count: number }>
  >`
    SELECT
      pv2."productId" AS product_id,
      COUNT(DISTINCT oi1."orderId")::int AS co_count
    FROM order_items oi1
    JOIN product_variants pv1 ON pv1.id = oi1."variantId"
    JOIN order_items oi2 ON oi2."orderId" = oi1."orderId" AND oi2."variantId" IS NOT NULL
    JOIN product_variants pv2 ON pv2.id = oi2."variantId"
    JOIN products p2 ON p2.id = pv2."productId"
    JOIN orders o ON o.id = oi1."orderId"
    WHERE pv1."productId" = ${target.id}::uuid
      AND pv2."productId" <> ${target.id}::uuid
      AND p2.status = 'ACTIVE'
      AND o.status::text NOT IN ('CANCELLED', 'REFUNDED', 'RETURNED')
    GROUP BY pv2."productId"
    ORDER BY co_count DESC, MAX(o."createdAt") DESC
    LIMIT ${safeLimit}
  `;

  let fbtIds = coPurchased.map((c) => c.product_id);
  if (fbtIds.length < safeLimit) {
    const complementary = await queryRankedProductsBySellingAlgorithm({
      staff: false,
      limit: safeLimit - fbtIds.length,
      excludeIds: [target.id, ...fbtIds],
    });
    fbtIds = [...fbtIds, ...complementary.map((c) => c.id)];
  }

  // 2. Similar products: same category -> child/sibling categories (same parent) -> same brand -> ranked backfill
  const targetCategory = await prisma.category.findUnique({
    where: { id: target.categoryId },
    select: {
      parentId: true,
      children: {
        where: { isActive: true },
        select: { id: true },
      },
    },
  });

  const similarRanked = await queryRankedProductsBySellingAlgorithm({
    staff: false,
    limit: safeLimit,
    categoryIds: [target.categoryId],
    excludeIds: [target.id],
    preferredBrandIds: target.brandId ? [target.brandId] : undefined,
  });

  let similarIds = similarRanked.map((s) => s.id);

  if (similarIds.length < safeLimit && (targetCategory?.children.length ?? 0) > 0) {
    const childIds = targetCategory!.children.map((c) => c.id);
    const childMatches = await queryRankedProductsBySellingAlgorithm({
      staff: false,
      limit: safeLimit - similarIds.length,
      categoryIds: childIds,
      excludeIds: [target.id, ...similarIds],
      preferredBrandIds: target.brandId ? [target.brandId] : undefined,
    });
    similarIds = [...similarIds, ...childMatches.map((m) => m.id)];
  }

  if (similarIds.length < safeLimit && targetCategory?.parentId) {
    const siblingCats = await prisma.category.findMany({
      where: {
        parentId: targetCategory.parentId,
        isActive: true,
        id: { not: target.categoryId },
      },
      select: { id: true },
    });
    const siblingIds = siblingCats.map((c) => c.id);
    if (siblingIds.length > 0) {
      const siblingMatches = await queryRankedProductsBySellingAlgorithm({
        staff: false,
        limit: safeLimit - similarIds.length,
        categoryIds: siblingIds,
        excludeIds: [target.id, ...similarIds],
        preferredBrandIds: target.brandId ? [target.brandId] : undefined,
      });
      similarIds = [...similarIds, ...siblingMatches.map((m) => m.id)];
    }
  }

  if (similarIds.length < safeLimit && target.brandId) {
    const brandMatches = await queryRankedProductsBySellingAlgorithm({
      staff: false,
      limit: safeLimit - similarIds.length,
      brandId: target.brandId,
      excludeIds: [target.id, ...similarIds],
    });
    similarIds = [...similarIds, ...brandMatches.map((b) => b.id)];
  }

  if (similarIds.length < safeLimit) {
    const backfill = await queryRankedProductsBySellingAlgorithm({
      staff: false,
      limit: safeLimit - similarIds.length,
      excludeIds: [target.id, ...similarIds],
    });
    similarIds = [...similarIds, ...backfill.map((b) => b.id)];
  }

  // 3. Active Bundles containing any variant of this product
  const now = new Date();
  const variantIds = target.variants.map((v) => v.id);
  const activeBundles = variantIds.length
    ? await prisma.productBundle.findMany({
        where: {
          isActive: true,
          AND: [
            { OR: [{ startsAt: null }, { startsAt: { lte: now } }] },
            { OR: [{ endsAt: null }, { endsAt: { gt: now } }] },
          ],
          items: { some: { variantId: { in: variantIds } } },
        },
        select: {
          id: true,
          name: true,
          slug: true,
          badgeText: true,
          discountType: true,
          discountValue: true,
          items: {
            select: {
              variantId: true,
              quantity: true,
              variant: {
                select: {
                  name: true,
                  sku: true,
                  price: true,
                  product: { select: { id: true, name: true, slug: true } },
                },
              },
            },
          },
        },
        orderBy: [{ priority: "desc" }],
        take: 4,
      })
    : [];

  const [frequentlyBoughtTogether, similarProducts] = await Promise.all([
    hydrateProductsInOrder(fbtIds, viewer),
    hydrateProductsInOrder(similarIds, viewer),
  ]);

  return {
    productId: target.id,
    frequentlyBoughtTogether,
    similarProducts,
    activeBundles: activeBundles.map((b) => ({
      ...b,
      discountValue: b.discountValue.toFixed(2),
      items: b.items.map((it) => ({
        ...it,
        variant: { ...it.variant, price: it.variant.price.toFixed(2) },
      })),
    })),
  };
};

export const getAdminMerchandisingInsights = async (limit = 20) => {
  const ranked = await queryRankedProductsBySellingAlgorithm({
    staff: false,
    limit: Math.min(50, Math.max(1, limit)),
  });

  const hydrated = await hydrateProductsInOrder(
    ranked.map((r) => r.id),
    { role: "ADMIN" },
  );
  const byId = new Map(hydrated.map((p) => [p.id, p]));

  return ranked
    .map((row) => {
      const product = byId.get(row.id);
      if (!product) return null;
      const conversionRatePercent =
        row.viewCount > 0
          ? Math.min(100, (row.salesCount / row.viewCount) * 100).toFixed(1)
          : "0.0";
      return {
        id: product.id,
        name: product.name,
        slug: product.slug,
        minPrice: product.minPrice,
        categoryName: product.category?.name ?? "Uncategorized",
        thumbnailUrl:
          product.images.find((i) => i.mediaType !== "VIDEO" && i.isPrimary)
            ?.url ??
          product.images.find((i) => i.mediaType !== "VIDEO")?.url ??
          null,
        sellingScore: Number(row.sellingScore.toFixed(1)),
        recentUnits14d: row.recentUnits14d,
        viewCount: row.viewCount,
        salesCount: row.salesCount,
        averageRating: Number(row.averageRating.toFixed(2)),
        conversionRatePercent,
        inStock: row.inStock,
        hasFlashSale: row.hasFlashSale,
      };
    })
    .filter((item): item is NonNullable<typeof item> => Boolean(item));
};
