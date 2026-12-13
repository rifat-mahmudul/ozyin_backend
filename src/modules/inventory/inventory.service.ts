import { HTTP_STATUS } from "../../constants/http-status.constants.js";
import {
  InventoryMovementType,
  Prisma,
} from "../../generated/prisma/client.js";
import { prisma } from "../../lib/prisma.js";
import { ApiError } from "../../utils/ApiError.js";
import { buildPaginationMeta, parsePagination } from "../../utils/pagination.js";
import {
  AdjustInventoryInput,
  ListInventoryQuery,
  ListMovementsQuery,
  UpdateInventorySettingsInput,
} from "./inventory.validation.js";
import { publishRealtimeNotification } from "../notifications/realtime-notification.service.js";

interface LockedInventoryRow {
  id: string;
  variantId: string;
  quantity: number;
  reservedQuantity: number;
  trackInventory: boolean;
  allowBackorder: boolean;
}

const buildWhereConditionsSql = (query: ListInventoryQuery): Prisma.Sql => {
  const conditions: Prisma.Sql[] = [Prisma.sql`1=1`];

  if (query.search) {
    const pattern = `%${query.search}%`;
    conditions.push(
      Prisma.sql`(
        pv.sku ILIKE ${pattern}
        OR pv.name ILIKE ${pattern}
        OR p.name ILIKE ${pattern}
      )`,
    );
  }

  if (query.trackInventory !== undefined) {
    conditions.push(Prisma.sql`i."trackInventory" = ${query.trackInventory}`);
  }

  if (query.lowStockOnly) {
    conditions.push(
      Prisma.sql`i."trackInventory" = true AND (i.quantity - i."reservedQuantity") <= i."lowStockThreshold"`,
    );
  }

  if (query.outOfStockOnly) {
    conditions.push(
      Prisma.sql`i."trackInventory" = true AND i."allowBackorder" = false AND (i.quantity - i."reservedQuantity") <= 0`,
    );
  }

  return Prisma.join(conditions, " AND ");
};

const formatInventoryItem = (inv: {
  id: string;
  variantId: string;
  quantity: number;
  reservedQuantity: number;
  lowStockThreshold: number;
  trackInventory: boolean;
  allowBackorder: boolean;
  updatedAt: Date;
  variant: {
    id: string;
    name: string;
    sku: string;
    price: Prisma.Decimal;
    isActive: boolean;
    product: {
      id: string;
      name: string;
      slug: string;
      status: string;
      fulfillmentType: string;
    };
  };
}) => {
  const availableQuantity = Math.max(0, inv.quantity - inv.reservedQuantity);
  const isLowStock =
    inv.trackInventory && availableQuantity <= inv.lowStockThreshold;
  const isOutOfStock =
    inv.trackInventory && !inv.allowBackorder && availableQuantity <= 0;

  return {
    id: inv.id,
    variantId: inv.variantId,
    quantity: inv.quantity,
    reservedQuantity: inv.reservedQuantity,
    availableQuantity,
    lowStockThreshold: inv.lowStockThreshold,
    trackInventory: inv.trackInventory,
    allowBackorder: inv.allowBackorder,
    isLowStock,
    isOutOfStock,
    updatedAt: inv.updatedAt,
    variant: {
      ...inv.variant,
      price: inv.variant.price.toFixed(2),
    },
  };
};

export const listInventory = async (query: ListInventoryQuery) => {
  const { page, limit, skip } = parsePagination(query.page, query.limit);
  const whereSql = buildWhereConditionsSql(query);

  const countRows = await prisma.$queryRaw<Array<{ total: bigint }>>`
    SELECT COUNT(*)::bigint AS total
    FROM inventories i
    INNER JOIN product_variants pv ON pv.id = i."variantId"
    INNER JOIN products p ON p.id = pv."productId"
    WHERE ${whereSql}
  `;

  const total = Number(countRows[0]?.total ?? 0);

  if (total === 0) {
    return {
      items: [],
      meta: buildPaginationMeta(page, limit, 0),
    };
  }

  const idRows = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT i.id
    FROM inventories i
    INNER JOIN product_variants pv ON pv.id = i."variantId"
    INNER JOIN products p ON p.id = pv."productId"
    WHERE ${whereSql}
    ORDER BY (i.quantity - i."reservedQuantity") ASC, i."updatedAt" DESC
    LIMIT ${limit} OFFSET ${skip}
  `;

  const orderedIds = idRows.map((r) => r.id);

  const records = await prisma.inventory.findMany({
    where: { id: { in: orderedIds } },
    select: {
      id: true,
      variantId: true,
      quantity: true,
      reservedQuantity: true,
      lowStockThreshold: true,
      trackInventory: true,
      allowBackorder: true,
      updatedAt: true,
      variant: {
        select: {
          id: true,
          name: true,
          sku: true,
          price: true,
          isActive: true,
          product: {
            select: {
              id: true,
              name: true,
              slug: true,
              status: true,
              fulfillmentType: true,
            },
          },
        },
      },
    },
  });

  const recordMap = new Map(records.map((r) => [r.id, r]));
  const items = orderedIds
    .map((id) => recordMap.get(id))
    .filter((r): r is NonNullable<typeof r> => Boolean(r))
    .map(formatInventoryItem);

  return {
    items,
    meta: buildPaginationMeta(page, limit, total),
  };
};

export const getInventoryAlerts = async () => {
  const [summaryRows, lowStockIdRows] = await Promise.all([
    prisma.$queryRaw<
      Array<{
        totalSkus: bigint;
        trackedSkus: bigint;
        lowStockCount: bigint;
        outOfStockCount: bigint;
        backorderEnabledCount: bigint;
      }>
    >`
      SELECT
        COUNT(*)::bigint AS "totalSkus",
        COUNT(*) FILTER (WHERE "trackInventory" = true)::bigint AS "trackedSkus",
        COUNT(*) FILTER (
          WHERE "trackInventory" = true
            AND (quantity - "reservedQuantity") <= "lowStockThreshold"
        )::bigint AS "lowStockCount",
        COUNT(*) FILTER (
          WHERE "trackInventory" = true
            AND "allowBackorder" = false
            AND (quantity - "reservedQuantity") <= 0
        )::bigint AS "outOfStockCount",
        COUNT(*) FILTER (WHERE "allowBackorder" = true)::bigint AS "backorderEnabledCount"
      FROM inventories
    `,
    prisma.$queryRaw<Array<{ id: string }>>`
      SELECT i.id
      FROM inventories i
      WHERE i."trackInventory" = true
        AND (i.quantity - i."reservedQuantity") <= i."lowStockThreshold"
      ORDER BY (i.quantity - i."reservedQuantity") ASC, i."updatedAt" DESC
      LIMIT 10
    `,
  ]);

  const summary = summaryRows[0];
  const ids = lowStockIdRows.map((r) => r.id);

  const itemsRaw =
    ids.length > 0
      ? await prisma.inventory.findMany({
          where: { id: { in: ids } },
          select: {
            id: true,
            variantId: true,
            quantity: true,
            reservedQuantity: true,
            lowStockThreshold: true,
            trackInventory: true,
            allowBackorder: true,
            updatedAt: true,
            variant: {
              select: {
                id: true,
                name: true,
                sku: true,
                price: true,
                isActive: true,
                product: {
                  select: {
                    id: true,
                    name: true,
                    slug: true,
                    status: true,
                    fulfillmentType: true,
                  },
                },
              },
            },
          },
        })
      : [];

  const itemMap = new Map(itemsRaw.map((r) => [r.id, r]));
  const lowStockItems = ids
    .map((id) => itemMap.get(id))
    .filter((r): r is NonNullable<typeof r> => Boolean(r))
    .map(formatInventoryItem);

  return {
    summary: {
      totalSkus: Number(summary?.totalSkus ?? 0),
      trackedSkus: Number(summary?.trackedSkus ?? 0),
      lowStockCount: Number(summary?.lowStockCount ?? 0),
      outOfStockCount: Number(summary?.outOfStockCount ?? 0),
      backorderEnabledCount: Number(summary?.backorderEnabledCount ?? 0),
    },
    lowStockItems,
  };
};

export const listInventoryMovements = async (query: ListMovementsQuery) => {
  const { page, limit, skip } = parsePagination(query.page, query.limit);

  const where: Prisma.InventoryMovementWhereInput = {
    ...(query.variantId && { variantId: query.variantId }),
    ...(query.type && { type: query.type }),
  };

  const [movements, total] = await Promise.all([
    prisma.inventoryMovement.findMany({
      where,
      select: {
        id: true,
        variantId: true,
        type: true,
        quantityDelta: true,
        previousQty: true,
        newQty: true,
        reason: true,
        referenceType: true,
        referenceId: true,
        createdAt: true,
        variant: {
          select: {
            id: true,
            name: true,
            sku: true,
            product: {
              select: {
                id: true,
                name: true,
                slug: true,
              },
            },
          },
        },
        performedBy: {
          select: {
            id: true,
            name: true,
            email: true,
          },
        },
      },
      orderBy: { createdAt: "desc" },
      skip,
      take: limit,
    }),
    prisma.inventoryMovement.count({ where }),
  ]);

  return {
    items: movements,
    meta: buildPaginationMeta(page, limit, total),
  };
};

export const adjustVariantInventory = async (
  variantId: string,
  input: AdjustInventoryInput,
  performedById: string,
) => {
  const result = await prisma.$transaction(async (tx) => {
    const locked = await tx.$queryRaw<LockedInventoryRow[]>`
      SELECT id, "variantId", quantity, "reservedQuantity", "trackInventory", "allowBackorder"
      FROM inventories
      WHERE "variantId" = ${variantId}::uuid
      FOR UPDATE
    `;

    const row = locked[0];
    if (!row) {
      throw new ApiError(
        HTTP_STATUS.NOT_FOUND,
        "Inventory record for this variant was not found.",
      );
    }

    const previousQty = row.quantity;
    const newQty = previousQty + input.quantityDelta;

    if (newQty < 0) {
      throw new ApiError(
        HTTP_STATUS.BAD_REQUEST,
        "Stock quantity cannot become negative.",
      );
    }

    if (input.quantityDelta < 0 && newQty < row.reservedQuantity) {
      throw new ApiError(
        HTTP_STATUS.BAD_REQUEST,
        `Stock quantity cannot be lower than reserved quantity (${row.reservedQuantity}).`,
      );
    }

    const updated = await tx.inventory.update({
      where: { id: row.id },
      data: { quantity: newQty },
      select: {
        id: true,
        variantId: true,
        quantity: true,
        reservedQuantity: true,
        lowStockThreshold: true,
        trackInventory: true,
        allowBackorder: true,
        updatedAt: true,
        variant: {
          select: {
            id: true,
            name: true,
            sku: true,
            price: true,
            isActive: true,
            product: {
              select: {
                id: true,
                name: true,
                slug: true,
                status: true,
                fulfillmentType: true,
              },
            },
          },
        },
      },
    });

    const movement = await tx.inventoryMovement.create({
      data: {
        inventoryId: row.id,
        variantId,
        type: input.type,
        quantityDelta: input.quantityDelta,
        previousQty,
        newQty,
        reason: input.reason,
        performedById,
      },
    });

    return {
      inventory: formatInventoryItem(updated),
      movement,
    };
  });

  if (
    result.inventory.trackInventory &&
    result.inventory.availableQuantity <= result.inventory.lowStockThreshold
  ) {
    const out = result.inventory.availableQuantity <= 0;
    publishRealtimeNotification({
      id: `stock_${result.inventory.id}`,
      type: "LOW_STOCK",
      severity: out ? "danger" : "warning",
      title: out ? "Out of Stock Alert" : "Low Stock Warning",
      message: `${result.inventory.variant.product.name} (${result.inventory.variant.sku}) has ${result.inventory.availableQuantity} unit(s) available.`,
      href: "/admin/inventory",
    });
  }

  return result;
};

export const updateInventorySettings = async (
  variantId: string,
  input: UpdateInventorySettingsInput,
) => {
  const existing = await prisma.inventory.findUnique({
    where: { variantId },
    select: { id: true },
  });

  if (!existing) {
    throw new ApiError(
      HTTP_STATUS.NOT_FOUND,
      "Inventory record for this variant was not found.",
    );
  }

  const updated = await prisma.inventory.update({
    where: { variantId },
    data: {
      ...(input.lowStockThreshold !== undefined && {
        lowStockThreshold: input.lowStockThreshold,
      }),
      ...(input.trackInventory !== undefined && {
        trackInventory: input.trackInventory,
      }),
      ...(input.allowBackorder !== undefined && {
        allowBackorder: input.allowBackorder,
      }),
    },
    select: {
      id: true,
      variantId: true,
      quantity: true,
      reservedQuantity: true,
      lowStockThreshold: true,
      trackInventory: true,
      allowBackorder: true,
      updatedAt: true,
      variant: {
        select: {
          id: true,
          name: true,
          sku: true,
          price: true,
          isActive: true,
          product: {
            select: {
              id: true,
              name: true,
              slug: true,
              status: true,
              fulfillmentType: true,
            },
          },
        },
      },
    },
  });

  return formatInventoryItem(updated);
};

const lockInventoryRowInTx = async (
  tx: Prisma.TransactionClient,
  variantId: string,
): Promise<LockedInventoryRow> => {
  const locked = await tx.$queryRaw<LockedInventoryRow[]>`
    SELECT id, "variantId", quantity, "reservedQuantity", "trackInventory", "allowBackorder"
    FROM inventories
    WHERE "variantId" = ${variantId}::uuid
    FOR UPDATE
  `;

  const row = locked[0];
  if (!row) {
    throw new ApiError(
      HTTP_STATUS.NOT_FOUND,
      "Inventory record for this variant was not found.",
    );
  }

  return row;
};

/**
 * Concurrency-safe stock reservation primitive for checkout/order placement.
 * Uses PostgreSQL row-level locking (`FOR UPDATE`) inside the caller's transaction.
 */
export const reserveStockInTx = async (
  tx: Prisma.TransactionClient,
  input: {
    variantId: string;
    quantity: number;
    referenceType: string;
    referenceId: string;
    performedById?: string;
  },
) => {
  if (input.quantity <= 0) {
    throw new ApiError(
      HTTP_STATUS.BAD_REQUEST,
      "Reservation quantity must be greater than zero.",
    );
  }

  const row = await lockInventoryRowInTx(tx, input.variantId);
  const availableBefore = row.quantity - row.reservedQuantity;

  if (row.trackInventory && !row.allowBackorder && availableBefore < input.quantity) {
    throw new ApiError(
      HTTP_STATUS.CONFLICT,
      "Insufficient available stock for the requested variant.",
    );
  }

  const newReserved = row.reservedQuantity + input.quantity;
  const availableAfter = row.quantity - newReserved;

  await tx.inventory.update({
    where: { id: row.id },
    data: { reservedQuantity: newReserved },
  });

  await tx.inventoryMovement.create({
    data: {
      inventoryId: row.id,
      variantId: input.variantId,
      type: InventoryMovementType.ORDER_RESERVATION,
      quantityDelta: -input.quantity,
      previousQty: availableBefore,
      newQty: availableAfter,
      reason: `Reserved ${input.quantity} unit(s) for ${input.referenceType}`,
      referenceType: input.referenceType,
      referenceId: input.referenceId,
      performedById: input.performedById,
    },
  });

  return {
    reservedQuantity: newReserved,
    availableQuantity: Math.max(0, availableAfter),
  };
};

/**
 * Releases previously reserved stock (e.g. order cancelled before fulfillment).
 */
export const releaseReservedStockInTx = async (
  tx: Prisma.TransactionClient,
  input: {
    variantId: string;
    quantity: number;
    referenceType: string;
    referenceId: string;
    performedById?: string;
  },
) => {
  if (input.quantity <= 0) {
    throw new ApiError(
      HTTP_STATUS.BAD_REQUEST,
      "Release quantity must be greater than zero.",
    );
  }

  const row = await lockInventoryRowInTx(tx, input.variantId);
  const releaseQty = Math.min(input.quantity, row.reservedQuantity);
  const availableBefore = row.quantity - row.reservedQuantity;
  const newReserved = row.reservedQuantity - releaseQty;
  const availableAfter = row.quantity - newReserved;

  await tx.inventory.update({
    where: { id: row.id },
    data: { reservedQuantity: newReserved },
  });

  if (releaseQty > 0) {
    await tx.inventoryMovement.create({
      data: {
        inventoryId: row.id,
        variantId: input.variantId,
        type: InventoryMovementType.ORDER_RELEASE,
        quantityDelta: releaseQty,
        previousQty: availableBefore,
        newQty: availableAfter,
        reason: `Released ${releaseQty} unit(s) from ${input.referenceType}`,
        referenceType: input.referenceType,
        referenceId: input.referenceId,
        performedById: input.performedById,
      },
    });
  }

  return {
    reservedQuantity: newReserved,
    availableQuantity: Math.max(0, availableAfter),
  };
};

/**
 * Deducts reserved & physical on-hand stock when an order is shipped or delivered.
 */
export const fulfillReservedStockInTx = async (
  tx: Prisma.TransactionClient,
  input: {
    variantId: string;
    quantity: number;
    referenceType: string;
    referenceId: string;
    performedById?: string;
  },
) => {
  if (input.quantity <= 0) {
    throw new ApiError(
      HTTP_STATUS.BAD_REQUEST,
      "Fulfillment quantity must be greater than zero.",
    );
  }

  const row = await lockInventoryRowInTx(tx, input.variantId);
  const releaseFromReserved = Math.min(input.quantity, row.reservedQuantity);
  const newReserved = row.reservedQuantity - releaseFromReserved;
  const newQuantity = Math.max(0, row.quantity - input.quantity);

  await tx.inventory.update({
    where: { id: row.id },
    data: {
      quantity: newQuantity,
      reservedQuantity: newReserved,
    },
  });

  await tx.inventoryMovement.create({
    data: {
      inventoryId: row.id,
      variantId: input.variantId,
      type: InventoryMovementType.ORDER_FULFILLMENT,
      quantityDelta: -input.quantity,
      previousQty: row.quantity,
      newQty: newQuantity,
      reason: `Fulfilled ${input.quantity} unit(s) for ${input.referenceType}`,
      referenceType: input.referenceType,
      referenceId: input.referenceId,
      performedById: input.performedById,
    },
  });

  return {
    quantity: newQuantity,
    reservedQuantity: newReserved,
    availableQuantity: Math.max(0, newQuantity - newReserved),
  };
};

/**
 * Restocks returned physical units back to inventory when an order is returned.
 */
export const restockReturnedStockInTx = async (
  tx: Prisma.TransactionClient,
  input: {
    variantId: string;
    quantity: number;
    referenceType: string;
    referenceId: string;
    performedById?: string;
  },
) => {
  if (input.quantity <= 0) {
    throw new ApiError(
      HTTP_STATUS.BAD_REQUEST,
      "Restock quantity must be greater than zero.",
    );
  }

  const row = await lockInventoryRowInTx(tx, input.variantId);
  const newQuantity = row.quantity + input.quantity;

  await tx.inventory.update({
    where: { id: row.id },
    data: { quantity: newQuantity },
  });

  await tx.inventoryMovement.create({
    data: {
      inventoryId: row.id,
      variantId: input.variantId,
      type: InventoryMovementType.RETURN_RESTOCK,
      quantityDelta: input.quantity,
      previousQty: row.quantity,
      newQty: newQuantity,
      reason: `Restocked ${input.quantity} unit(s) from returned ${input.referenceType}`,
      referenceType: input.referenceType,
      referenceId: input.referenceId,
      performedById: input.performedById,
    },
  });

  return {
    quantity: newQuantity,
    reservedQuantity: row.reservedQuantity,
    availableQuantity: Math.max(0, newQuantity - row.reservedQuantity),
  };
};
