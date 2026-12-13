import { HTTP_STATUS } from "../../constants/http-status.constants.js";
import {
  BundleDiscountType,
  OrderStatus,
  Prisma,
} from "../../generated/prisma/client.js";
import { prisma } from "../../lib/prisma.js";
import { ApiError } from "../../utils/ApiError.js";
import { buildPaginationMeta, parsePagination } from "../../utils/pagination.js";
import { resolveUniqueSlug } from "../../utils/slug.js";
import { AuditActor, recordAuditLog } from "../audit-logs/audit-log.service.js";
import {
  CreateBundleInput,
  ListBundlesQuery,
  UpdateBundleInput,
} from "./bundle.validation.js";

const bundleSelect = {
  id: true,
  name: true,
  slug: true,
  description: true,
  badgeText: true,
  discountType: true,
  discountValue: true,
  isActive: true,
  startsAt: true,
  endsAt: true,
  priority: true,
  createdAt: true,
  updatedAt: true,
  items: {
    select: {
      id: true,
      variantId: true,
      quantity: true,
      variant: {
        select: {
          id: true,
          name: true,
          sku: true,
          price: true,
          image: true,
          isActive: true,
          product: {
            select: {
              id: true,
              name: true,
              slug: true,
              status: true,
              images: {
                where: { isPrimary: true },
                select: { url: true },
                take: 1,
              },
            },
          },
        },
      },
    },
  },
} as const;

type LoadedBundle = Prisma.ProductBundleGetPayload<{
  select: typeof bundleSelect;
}>;

const computeBundleEconomics = (bundle: LoadedBundle) => {
  let originalTotal = new Prisma.Decimal(0);
  for (const item of bundle.items) {
    originalTotal = originalTotal.add(item.variant.price.mul(item.quantity));
  }

  let estimatedSavings =
    bundle.discountType === BundleDiscountType.PERCENTAGE
      ? originalTotal.mul(bundle.discountValue).div(100).toDecimalPlaces(2)
      : bundle.discountValue;

  if (estimatedSavings.gt(originalTotal)) {
    estimatedSavings = originalTotal;
  }

  const bundlePrice = originalTotal.sub(estimatedSavings).toDecimalPlaces(2);
  return {
    originalTotal: originalTotal.toFixed(2),
    estimatedSavings: estimatedSavings.toFixed(2),
    bundlePrice: bundlePrice.toFixed(2),
  };
};

const formatBundle = (
  bundle: LoadedBundle,
  stats?: { ordersCount: number; revenueGenerated: string },
) => {
  const econ = computeBundleEconomics(bundle);
  return {
    id: bundle.id,
    name: bundle.name,
    slug: bundle.slug,
    description: bundle.description,
    badgeText: bundle.badgeText,
    discountType: bundle.discountType,
    discountValue: bundle.discountValue.toFixed(2),
    isActive: bundle.isActive,
    startsAt: bundle.startsAt,
    endsAt: bundle.endsAt,
    priority: bundle.priority,
    createdAt: bundle.createdAt,
    updatedAt: bundle.updatedAt,
    ...econ,
    stats: stats ?? { ordersCount: 0, revenueGenerated: "0.00" },
    items: bundle.items.map((item) => ({
      id: item.id,
      variantId: item.variantId,
      quantity: item.quantity,
      sku: item.variant.sku,
      variantName: item.variant.name,
      unitPrice: item.variant.price.toFixed(2),
      product: {
        id: item.variant.product.id,
        name: item.variant.product.name,
        slug: item.variant.product.slug,
        image:
          item.variant.image ?? item.variant.product.images[0]?.url ?? null,
      },
    })),
  };
};

export interface EvaluatedBundleResult {
  appliedBundle: {
    bundleId: string;
    bundleName: string;
    discountAmount: Prisma.Decimal;
  } | null;
  upsellSuggestions: Array<{
    bundleId: string;
    name: string;
    badgeText: string | null;
    estimatedSavings: string;
    missingItems: Array<{
      variantId: string;
      productName: string;
      variantName: string;
      sku: string;
      unitPrice: string;
      neededQuantity: number;
    }>;
  }>;
}

/**
 * Evaluates active bundles against cart/checkout lines:
 * - Returns the highest-benefit satisfied bundle discount (if all items/qtys are present).
 * - Returns partial-match upsell suggestions showing what else to add to unlock savings.
 */
export const evaluateBundlesForItems = async (
  lines: Array<{
    variantId: string;
    quantity: number;
    unitPrice: Prisma.Decimal;
  }>,
  db: Prisma.TransactionClient | typeof prisma = prisma,
): Promise<EvaluatedBundleResult> => {
  const now = new Date();
  const activeBundles = await db.productBundle.findMany({
    where: {
      isActive: true,
      AND: [
        { OR: [{ startsAt: null }, { startsAt: { lte: now } }] },
        { OR: [{ endsAt: null }, { endsAt: { gt: now } }] },
      ],
    },
    select: bundleSelect,
    orderBy: [{ priority: "desc" }, { createdAt: "desc" }],
  });

  const qtyByVariant = new Map<string, number>();
  const priceByVariant = new Map<string, Prisma.Decimal>();
  for (const line of lines) {
    qtyByVariant.set(
      line.variantId,
      (qtyByVariant.get(line.variantId) ?? 0) + line.quantity,
    );
    priceByVariant.set(line.variantId, line.unitPrice);
  }

  let bestApplied: EvaluatedBundleResult["appliedBundle"] = null;
  const upsellSuggestions: EvaluatedBundleResult["upsellSuggestions"] = [];

  for (const bundle of activeBundles) {
    if (bundle.items.length < 2) continue;

    let allSatisfied = true;
    let matchedAny = false;
    let bundleLinesSubtotal = new Prisma.Decimal(0);
    const missingItems: EvaluatedBundleResult["upsellSuggestions"][number]["missingItems"] =
      [];

    for (const reqItem of bundle.items) {
      const presentQty = qtyByVariant.get(reqItem.variantId) ?? 0;
      if (presentQty > 0) matchedAny = true;

      if (presentQty >= reqItem.quantity) {
        const unitPrice =
          priceByVariant.get(reqItem.variantId) ?? reqItem.variant.price;
        bundleLinesSubtotal = bundleLinesSubtotal.add(
          unitPrice.mul(reqItem.quantity),
        );
      } else {
        allSatisfied = false;
        missingItems.push({
          variantId: reqItem.variantId,
          productName: reqItem.variant.product.name,
          variantName: reqItem.variant.name,
          sku: reqItem.variant.sku,
          unitPrice: reqItem.variant.price.toFixed(2),
          neededQuantity: reqItem.quantity - presentQty,
        });
      }
    }

    if (allSatisfied && bundleLinesSubtotal.gt(0)) {
      let discount =
        bundle.discountType === BundleDiscountType.PERCENTAGE
          ? bundleLinesSubtotal
              .mul(bundle.discountValue)
              .div(100)
              .toDecimalPlaces(2)
          : bundle.discountValue;

      if (discount.gt(bundleLinesSubtotal)) {
        discount = bundleLinesSubtotal;
      }

      if (
        discount.gt(0) &&
        (!bestApplied || discount.gt(bestApplied.discountAmount))
      ) {
        bestApplied = {
          bundleId: bundle.id,
          bundleName: bundle.name,
          discountAmount: discount.toDecimalPlaces(2),
        };
      }
    } else if (matchedAny && missingItems.length > 0) {
      const econ = computeBundleEconomics(bundle);
      upsellSuggestions.push({
        bundleId: bundle.id,
        name: bundle.name,
        badgeText: bundle.badgeText,
        estimatedSavings: econ.estimatedSavings,
        missingItems,
      });
    }
  }

  return {
    appliedBundle: bestApplied,
    upsellSuggestions: upsellSuggestions.slice(0, 3),
  };
};

export const listActiveBundlesPublic = async () => {
  const now = new Date();
  const bundles = await prisma.productBundle.findMany({
    where: {
      isActive: true,
      AND: [
        { OR: [{ startsAt: null }, { startsAt: { lte: now } }] },
        { OR: [{ endsAt: null }, { endsAt: { gt: now } }] },
      ],
    },
    select: bundleSelect,
    orderBy: [{ priority: "desc" }, { createdAt: "desc" }],
    take: 20,
  });

  return bundles.map((b) => formatBundle(b));
};

export const listBundlesAdmin = async (query: ListBundlesQuery) => {
  const { page, limit, skip } = parsePagination(query.page, query.limit, 20, 100);

  const where: Prisma.ProductBundleWhereInput = {
    ...(query.isActive !== undefined && {
      isActive: query.isActive === "true",
    }),
    ...(query.search && {
      OR: [
        { name: { contains: query.search, mode: "insensitive" } },
        { badgeText: { contains: query.search, mode: "insensitive" } },
        {
          items: {
            some: {
              variant: {
                OR: [
                  { sku: { contains: query.search, mode: "insensitive" } },
                  {
                    product: {
                      name: { contains: query.search, mode: "insensitive" },
                    },
                  },
                ],
              },
            },
          },
        },
      ],
    }),
  };

  const [rows, total] = await Promise.all([
    prisma.productBundle.findMany({
      where,
      select: bundleSelect,
      orderBy: [{ priority: "desc" }, { createdAt: "desc" }],
      skip,
      take: limit,
    }),
    prisma.productBundle.count({ where }),
  ]);

  const bundleIds = rows.map((b) => b.id);
  const orderStats = bundleIds.length
    ? await prisma.order.groupBy({
        by: ["bundleId"],
        where: {
          bundleId: { in: bundleIds },
          status: {
            notIn: [
              OrderStatus.CANCELLED,
              OrderStatus.REFUNDED,
              OrderStatus.RETURNED,
            ],
          },
        },
        _count: { id: true },
        _sum: { totalAmount: true },
      })
    : [];

  const statsMap = new Map<
    string,
    { ordersCount: number; revenueGenerated: string }
  >();
  for (const row of orderStats) {
    if (!row.bundleId) continue;
    statsMap.set(row.bundleId, {
      ordersCount: row._count.id,
      revenueGenerated: (
        row._sum.totalAmount ?? new Prisma.Decimal(0)
      ).toFixed(2),
    });
  }

  return {
    items: rows.map((b) => formatBundle(b, statsMap.get(b.id))),
    meta: buildPaginationMeta(page, limit, total),
  };
};

const validateAndNormalizeBundleItems = async (
  items: Array<{ variantId: string; quantity: number }>,
) => {
  const merged = new Map<string, number>();
  for (const item of items) {
    merged.set(item.variantId, (merged.get(item.variantId) ?? 0) + item.quantity);
  }

  if (merged.size < 2) {
    throw new ApiError(
      HTTP_STATUS.BAD_REQUEST,
      "A bundle must combine at least 2 distinct product variants.",
    );
  }

  const variantIds = Array.from(merged.keys());
  const existingCount = await prisma.productVariant.count({
    where: { id: { in: variantIds } },
  });
  if (existingCount !== variantIds.length) {
    throw new ApiError(
      HTTP_STATUS.BAD_REQUEST,
      "One or more selected product variants do not exist.",
    );
  }

  return Array.from(merged.entries()).map(([variantId, quantity]) => ({
    variantId,
    quantity,
  }));
};

export const createBundleAdmin = async (
  input: CreateBundleInput,
  actor?: AuditActor | null,
  ipAddress?: string | null,
) => {
  const normalizedItems = await validateAndNormalizeBundleItems(input.items);

  const slug = input.slug
    ? input.slug
    : await resolveUniqueSlug(input.name, async (candidate) => {
        const count = await prisma.productBundle.count({
          where: { slug: candidate },
        });
        return count > 0;
      });

  if (!slug) {
    throw new ApiError(
      HTTP_STATUS.BAD_REQUEST,
      "Unable to generate valid slug from bundle name.",
    );
  }

  const existingSlug = await prisma.productBundle.findUnique({ where: { slug } });
  if (existingSlug) {
    throw new ApiError(
      HTTP_STATUS.CONFLICT,
      "A bundle with this slug already exists.",
    );
  }

  const created = await prisma.productBundle.create({
    data: {
      name: input.name,
      slug,
      description: input.description ?? null,
      badgeText: input.badgeText ?? null,
      discountType: input.discountType,
      discountValue: new Prisma.Decimal(input.discountValue.toFixed(2)),
      isActive: input.isActive ?? true,
      startsAt: input.startsAt ?? null,
      endsAt: input.endsAt ?? null,
      priority: input.priority ?? 0,
      items: {
        create: normalizedItems,
      },
    },
    select: bundleSelect,
  });

  await recordAuditLog({
    actor,
    action: "BUNDLE_CREATED",
    entityType: "ProductBundle",
    entityId: created.id,
    summary: `Created product bundle "${created.name}" (${created.items.length} items)`,
    ipAddress,
  });

  return formatBundle(created);
};

export const updateBundleAdmin = async (
  id: string,
  input: UpdateBundleInput,
  actor?: AuditActor | null,
  ipAddress?: string | null,
) => {
  const existing = await prisma.productBundle.findUnique({ where: { id } });
  if (!existing) {
    throw new ApiError(HTTP_STATUS.NOT_FOUND, "Product bundle not found.");
  }

  const nextType = input.discountType ?? existing.discountType;
  const nextVal =
    input.discountValue !== undefined
      ? input.discountValue
      : Number(existing.discountValue);
  if (nextType === BundleDiscountType.PERCENTAGE && nextVal > 90) {
    throw new ApiError(
      HTTP_STATUS.BAD_REQUEST,
      "Percentage bundle discount cannot exceed 90%.",
    );
  }

  const nextStartsAt =
    input.startsAt !== undefined ? input.startsAt : existing.startsAt;
  const nextEndsAt =
    input.endsAt !== undefined ? input.endsAt : existing.endsAt;
  if (nextStartsAt && nextEndsAt && nextEndsAt <= nextStartsAt) {
    throw new ApiError(
      HTTP_STATUS.BAD_REQUEST,
      "Bundle end date must be after the start date.",
    );
  }

  const normalizedItems = input.items
    ? await validateAndNormalizeBundleItems(input.items)
    : null;

  const updated = await prisma.$transaction(async (tx) => {
    if (normalizedItems) {
      await tx.bundleItem.deleteMany({ where: { bundleId: id } });
    }

    return tx.productBundle.update({
      where: { id },
      data: {
        ...(input.name !== undefined && { name: input.name }),
        ...(input.description !== undefined && {
          description: input.description,
        }),
        ...(input.badgeText !== undefined && { badgeText: input.badgeText }),
        ...(input.discountType !== undefined && {
          discountType: input.discountType,
        }),
        ...(input.discountValue !== undefined && {
          discountValue: new Prisma.Decimal(input.discountValue.toFixed(2)),
        }),
        ...(input.isActive !== undefined && { isActive: input.isActive }),
        ...(input.startsAt !== undefined && { startsAt: input.startsAt }),
        ...(input.endsAt !== undefined && { endsAt: input.endsAt }),
        ...(input.priority !== undefined && { priority: input.priority }),
        ...(normalizedItems && {
          items: { create: normalizedItems },
        }),
      },
      select: bundleSelect,
    });
  });

  await recordAuditLog({
    actor,
    action: "BUNDLE_UPDATED",
    entityType: "ProductBundle",
    entityId: updated.id,
    summary: `Updated product bundle "${updated.name}"`,
    ipAddress,
  });

  return formatBundle(updated);
};

export const deleteBundleAdmin = async (
  id: string,
  actor?: AuditActor | null,
  ipAddress?: string | null,
) => {
  const existing = await prisma.productBundle.findUnique({
    where: { id },
    select: { id: true, name: true },
  });
  if (!existing) {
    throw new ApiError(HTTP_STATUS.NOT_FOUND, "Product bundle not found.");
  }

  await prisma.productBundle.delete({ where: { id } });

  await recordAuditLog({
    actor,
    action: "BUNDLE_DELETED",
    entityType: "ProductBundle",
    entityId: id,
    summary: `Deleted product bundle "${existing.name}"`,
    ipAddress,
  });

  return { deletedId: id };
};
