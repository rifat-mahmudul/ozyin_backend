import { HTTP_STATUS } from "../../constants/http-status.constants.js";
import { OrderStatus, Prisma } from "../../generated/prisma/client.js";
import { prisma } from "../../lib/prisma.js";
import { ApiError } from "../../utils/ApiError.js";
import { buildPaginationMeta, parsePagination } from "../../utils/pagination.js";
import { resolveUniqueSlug } from "../../utils/slug.js";
import { AuditActor, recordAuditLog } from "../audit-logs/audit-log.service.js";
import {
  CreateFlashSaleInput,
  ListFlashSalesQuery,
  UpdateFlashSaleInput,
} from "./flash-sale.validation.js";

export interface ActiveFlashDealInfo {
  flashSaleId: string;
  flashSaleName: string;
  flashSaleItemId: string;
  salePrice: Prisma.Decimal;
  startsAt: Date;
  endsAt: Date;
  maxQtyPerOrder: number | null;
  remainingCap: number | null;
}

const flashSaleSelect = {
  id: true,
  name: true,
  slug: true,
  description: true,
  bannerText: true,
  startsAt: true,
  endsAt: true,
  isActive: true,
  createdAt: true,
  updatedAt: true,
  items: {
    select: {
      id: true,
      variantId: true,
      salePrice: true,
      maxQtyPerOrder: true,
      stockCap: true,
      soldCount: true,
      variant: {
        select: {
          id: true,
          name: true,
          sku: true,
          price: true,
          compareAtPrice: true,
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
          inventory: {
            select: {
              quantity: true,
              reservedQuantity: true,
              trackInventory: true,
              allowBackorder: true,
            },
          },
        },
      },
    },
    orderBy: { salePrice: "asc" as const },
  },
} as const;

type LoadedFlashSale = Prisma.FlashSaleGetPayload<{
  select: typeof flashSaleSelect;
}>;

const computeRuntimeStatus = (
  sale: { isActive: boolean; startsAt: Date; endsAt: Date },
  now: Date,
): "LIVE" | "SCHEDULED" | "ENDED" | "PAUSED" => {
  if (!sale.isActive) return "PAUSED";
  if (now < sale.startsAt) return "SCHEDULED";
  if (now >= sale.endsAt) return "ENDED";
  return "LIVE";
};

const formatFlashSale = (
  sale: LoadedFlashSale,
  revenueStats?: { unitsSold: number; revenue: string },
) => {
  const now = new Date();
  return {
    id: sale.id,
    name: sale.name,
    slug: sale.slug,
    description: sale.description,
    bannerText: sale.bannerText,
    startsAt: sale.startsAt,
    endsAt: sale.endsAt,
    isActive: sale.isActive,
    runtimeStatus: computeRuntimeStatus(sale, now),
    createdAt: sale.createdAt,
    updatedAt: sale.updatedAt,
    stats: revenueStats ?? { unitsSold: 0, revenue: "0.00" },
    items: sale.items.map((item) => {
      const regularPrice = item.variant.price;
      const discountPercent = regularPrice.gt(0)
        ? Math.max(
            0,
            Math.round(
              ((Number(regularPrice) - Number(item.salePrice)) /
                Number(regularPrice)) *
                100,
            ),
          )
        : 0;
      const inv = item.variant.inventory;
      const availableStock = inv
        ? Math.max(0, inv.quantity - inv.reservedQuantity)
        : 0;

      return {
        id: item.id,
        variantId: item.variantId,
        salePrice: item.salePrice.toFixed(2),
        regularPrice: regularPrice.toFixed(2),
        discountPercent,
        maxQtyPerOrder: item.maxQtyPerOrder,
        stockCap: item.stockCap,
        soldCount: item.soldCount,
        remainingCap:
          item.stockCap !== null
            ? Math.max(0, item.stockCap - item.soldCount)
            : null,
        sku: item.variant.sku,
        variantName: item.variant.name,
        availableStock,
        product: {
          id: item.variant.product.id,
          name: item.variant.product.name,
          slug: item.variant.product.slug,
          image:
            item.variant.image ?? item.variant.product.images[0]?.url ?? null,
        },
      };
    }),
  };
};

/**
 * Returns the best currently active flash sale price per variantId.
 * Guarantees salePrice only overrides when salePrice < regularPrice.
 */
export const getActiveFlashSaleMap = async (
  variantIds: string[],
  db: Prisma.TransactionClient | typeof prisma = prisma,
): Promise<Map<string, ActiveFlashDealInfo>> => {
  const result = new Map<string, ActiveFlashDealInfo>();
  if (variantIds.length === 0) return result;

  const now = new Date();
  const activeItems = await db.flashSaleItem.findMany({
    where: {
      variantId: { in: variantIds },
      flashSale: {
        isActive: true,
        startsAt: { lte: now },
        endsAt: { gt: now },
      },
    },
    select: {
      id: true,
      flashSaleId: true,
      variantId: true,
      salePrice: true,
      maxQtyPerOrder: true,
      stockCap: true,
      soldCount: true,
      variant: {
        select: { price: true },
      },
      flashSale: {
        select: {
          name: true,
          startsAt: true,
          endsAt: true,
        },
      },
    },
  });

  for (const item of activeItems) {
    if (item.stockCap !== null && item.soldCount >= item.stockCap) {
      continue;
    }
    if (item.salePrice.gte(item.variant.price)) {
      continue;
    }

    const remainingCap =
      item.stockCap !== null ? Math.max(0, item.stockCap - item.soldCount) : null;
    const prev = result.get(item.variantId);
    if (!prev || item.salePrice.lt(prev.salePrice)) {
      result.set(item.variantId, {
        flashSaleId: item.flashSaleId,
        flashSaleName: item.flashSale.name,
        flashSaleItemId: item.id,
        salePrice: item.salePrice,
        startsAt: item.flashSale.startsAt,
        endsAt: item.flashSale.endsAt,
        maxQtyPerOrder: item.maxQtyPerOrder,
        remainingCap,
      });
    }
  }

  return result;
};

export const listActiveFlashSalesPublic = async () => {
  const now = new Date();
  const sales = await prisma.flashSale.findMany({
    where: {
      isActive: true,
      startsAt: { lte: now },
      endsAt: { gt: now },
    },
    select: flashSaleSelect,
    orderBy: [{ endsAt: "asc" }],
    take: 10,
  });

  return sales.map((s) => formatFlashSale(s));
};

export const listFlashSalesAdmin = async (query: ListFlashSalesQuery) => {
  const { page, limit, skip } = parsePagination(query.page, query.limit, 20, 100);
  const now = new Date();

  const statusFilter: Prisma.FlashSaleWhereInput =
    query.status === "LIVE"
      ? { isActive: true, startsAt: { lte: now }, endsAt: { gt: now } }
      : query.status === "SCHEDULED"
        ? { isActive: true, startsAt: { gt: now } }
        : query.status === "ENDED"
          ? { isActive: true, endsAt: { lte: now } }
          : query.status === "PAUSED"
            ? { isActive: false }
            : {};

  const where: Prisma.FlashSaleWhereInput = {
    ...statusFilter,
    ...(query.search && {
      OR: [
        { name: { contains: query.search, mode: "insensitive" } },
        { bannerText: { contains: query.search, mode: "insensitive" } },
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
    prisma.flashSale.findMany({
      where,
      select: flashSaleSelect,
      orderBy: [{ startsAt: "desc" }, { createdAt: "desc" }],
      skip,
      take: limit,
    }),
    prisma.flashSale.count({ where }),
  ]);

  const saleIds = rows.map((r) => r.id);
  const orderStatsRows = saleIds.length
    ? await prisma.orderItem.findMany({
        where: {
          flashSaleId: { in: saleIds },
          order: {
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
          flashSaleId: true,
          quantity: true,
          lineTotal: true,
        },
      })
    : [];

  const statsMap = new Map<
    string,
    { unitsSold: number; revenue: Prisma.Decimal }
  >();
  for (const row of orderStatsRows) {
    if (!row.flashSaleId) continue;
    const prev = statsMap.get(row.flashSaleId) ?? {
      unitsSold: 0,
      revenue: new Prisma.Decimal(0),
    };
    prev.unitsSold += row.quantity;
    prev.revenue = prev.revenue.add(row.lineTotal);
    statsMap.set(row.flashSaleId, prev);
  }

  return {
    items: rows.map((sale) => {
      const s = statsMap.get(sale.id);
      return formatFlashSale(sale, {
        unitsSold: s?.unitsSold ?? 0,
        revenue: (s?.revenue ?? new Prisma.Decimal(0)).toFixed(2),
      });
    }),
    meta: buildPaginationMeta(page, limit, total),
  };
};

const validateAndNormalizeFlashItems = async (
  items: Array<{
    variantId: string;
    salePrice: number;
    maxQtyPerOrder?: number | null;
    stockCap?: number | null;
  }>,
) => {
  const uniqueMap = new Map<
    string,
    {
      variantId: string;
      salePrice: number;
      maxQtyPerOrder?: number | null;
      stockCap?: number | null;
    }
  >();
  for (const item of items) {
    uniqueMap.set(item.variantId, item);
  }
  const deduped = Array.from(uniqueMap.values());
  const variantIds = deduped.map((i) => i.variantId);

  const variants = await prisma.productVariant.findMany({
    where: { id: { in: variantIds } },
    select: { id: true, name: true, sku: true, price: true },
  });
  const variantMap = new Map(variants.map((v) => [v.id, v]));

  for (const item of deduped) {
    const variant = variantMap.get(item.variantId);
    if (!variant) {
      throw new ApiError(
        HTTP_STATUS.BAD_REQUEST,
        `Product variant ${item.variantId} not found.`,
      );
    }
    if (new Prisma.Decimal(item.salePrice).gte(variant.price)) {
      throw new ApiError(
        HTTP_STATUS.BAD_REQUEST,
        `Flash sale price for SKU ${variant.sku} (${item.salePrice} BDT) must be lower than its regular price (${variant.price.toFixed(2)} BDT).`,
      );
    }
  }

  return deduped;
};

export const createFlashSaleAdmin = async (
  input: CreateFlashSaleInput,
  actor?: AuditActor | null,
  ipAddress?: string | null,
) => {
  const normalizedItems = await validateAndNormalizeFlashItems(input.items);

  const slug = input.slug
    ? input.slug
    : await resolveUniqueSlug(input.name, async (candidate) => {
        const count = await prisma.flashSale.count({
          where: { slug: candidate },
        });
        return count > 0;
      });

  if (!slug) {
    throw new ApiError(
      HTTP_STATUS.BAD_REQUEST,
      "Unable to generate a valid slug from campaign name.",
    );
  }

  const existingSlug = await prisma.flashSale.findUnique({ where: { slug } });
  if (existingSlug) {
    throw new ApiError(
      HTTP_STATUS.CONFLICT,
      "A flash sale with this slug already exists.",
    );
  }

  const created = await prisma.flashSale.create({
    data: {
      name: input.name,
      slug,
      description: input.description ?? null,
      bannerText: input.bannerText ?? null,
      startsAt: input.startsAt,
      endsAt: input.endsAt,
      isActive: input.isActive ?? true,
      items: {
        create: normalizedItems.map((it) => ({
          variantId: it.variantId,
          salePrice: new Prisma.Decimal(it.salePrice.toFixed(2)),
          maxQtyPerOrder: it.maxQtyPerOrder ?? null,
          stockCap: it.stockCap ?? null,
        })),
      },
    },
    select: flashSaleSelect,
  });

  await recordAuditLog({
    actor,
    action: "FLASH_SALE_CREATED",
    entityType: "FlashSale",
    entityId: created.id,
    summary: `Created flash sale "${created.name}" (${created.items.length} variants)`,
    metadata: {
      slug: created.slug,
      startsAt: created.startsAt,
      endsAt: created.endsAt,
    },
    ipAddress,
  });

  return formatFlashSale(created);
};

export const updateFlashSaleAdmin = async (
  id: string,
  input: UpdateFlashSaleInput,
  actor?: AuditActor | null,
  ipAddress?: string | null,
) => {
  const existing = await prisma.flashSale.findUnique({ where: { id } });
  if (!existing) {
    throw new ApiError(HTTP_STATUS.NOT_FOUND, "Flash sale not found.");
  }

  const nextStartsAt = input.startsAt ?? existing.startsAt;
  const nextEndsAt = input.endsAt ?? existing.endsAt;
  if (nextEndsAt <= nextStartsAt) {
    throw new ApiError(
      HTTP_STATUS.BAD_REQUEST,
      "End time must be after start time.",
    );
  }

  const normalizedItems = input.items
    ? await validateAndNormalizeFlashItems(input.items)
    : null;

  const updated = await prisma.$transaction(async (tx) => {
    let existingSoldMap = new Map<string, number>();
    if (normalizedItems) {
      const existingItems = await tx.flashSaleItem.findMany({
        where: { flashSaleId: id },
        select: { variantId: true, soldCount: true },
      });
      existingSoldMap = new Map(
        existingItems.map((it) => [it.variantId, it.soldCount]),
      );

      for (const it of normalizedItems) {
        const prevSold = existingSoldMap.get(it.variantId) ?? 0;
        if (
          it.stockCap !== undefined &&
          it.stockCap !== null &&
          it.stockCap < prevSold
        ) {
          throw new ApiError(
            HTTP_STATUS.BAD_REQUEST,
            `Stock cap (${it.stockCap}) cannot be less than already sold count (${prevSold}).`,
          );
        }
      }

      await tx.flashSaleItem.deleteMany({ where: { flashSaleId: id } });
    }

    return tx.flashSale.update({
      where: { id },
      data: {
        ...(input.name !== undefined && { name: input.name }),
        ...(input.description !== undefined && {
          description: input.description,
        }),
        ...(input.bannerText !== undefined && { bannerText: input.bannerText }),
        ...(input.startsAt !== undefined && { startsAt: input.startsAt }),
        ...(input.endsAt !== undefined && { endsAt: input.endsAt }),
        ...(input.isActive !== undefined && { isActive: input.isActive }),
        ...(normalizedItems && {
          items: {
            create: normalizedItems.map((it) => ({
              variantId: it.variantId,
              salePrice: new Prisma.Decimal(it.salePrice.toFixed(2)),
              maxQtyPerOrder: it.maxQtyPerOrder ?? null,
              stockCap: it.stockCap ?? null,
              soldCount: existingSoldMap.get(it.variantId) ?? 0,
            })),
          },
        }),
      },
      select: flashSaleSelect,
    });
  });

  await recordAuditLog({
    actor,
    action: "FLASH_SALE_UPDATED",
    entityType: "FlashSale",
    entityId: updated.id,
    summary: `Updated flash sale "${updated.name}"`,
    ipAddress,
  });

  return formatFlashSale(updated);
};

export const deleteFlashSaleAdmin = async (
  id: string,
  actor?: AuditActor | null,
  ipAddress?: string | null,
) => {
  const existing = await prisma.flashSale.findUnique({
    where: { id },
    select: { id: true, name: true },
  });
  if (!existing) {
    throw new ApiError(HTTP_STATUS.NOT_FOUND, "Flash sale not found.");
  }

  await prisma.flashSale.delete({ where: { id } });

  await recordAuditLog({
    actor,
    action: "FLASH_SALE_DELETED",
    entityType: "FlashSale",
    entityId: id,
    summary: `Deleted flash sale "${existing.name}"`,
    ipAddress,
  });

  return { deletedId: id };
};
