import { Prisma } from "../../generated/prisma/client.js";
import { prisma } from "../../lib/prisma.js";

export interface RankedProductRow {
  id: string;
  sellingScore: number;
  recentUnits14d: number;
  viewCount: number;
  salesCount: number;
  averageRating: number;
  inStock: boolean;
  hasFlashSale: boolean;
}

export interface TrendingRankOptions {
  staff?: boolean;
  limit?: number;
  offset?: number;
  statusSql?: Prisma.Sql;
  categoryIds?: string[];
  brandId?: string;
  fulfillmentType?: string;
  isFeatured?: boolean;
  minPrice?: number;
  maxPrice?: number;
  inStock?: boolean;
  candidateIds?: string[];
  excludeIds?: string[];
  preferredCategoryIds?: string[];
  preferredBrandIds?: string[];
}

export const queryRankedProductsBySellingAlgorithm = async (
  opts: TrendingRankOptions = {},
): Promise<RankedProductRow[]> => {
  if (opts.candidateIds && opts.candidateIds.length === 0) {
    return [];
  }

  const limit = Math.min(100, Math.max(1, opts.limit ?? 20));
  const offset = Math.max(0, opts.offset ?? 0);

  const conditions: Prisma.Sql[] = [];

  if (opts.statusSql) {
    conditions.push(opts.statusSql);
  } else if (!opts.staff) {
    conditions.push(Prisma.sql`p.status = 'ACTIVE'`);
  }

  if (opts.categoryIds && opts.categoryIds.length > 0) {
    conditions.push(
      Prisma.sql`p."categoryId" IN (${Prisma.join(
        opts.categoryIds.map((id) => Prisma.sql`${id}::uuid`),
      )})`,
    );
  }

  if (opts.brandId) {
    conditions.push(Prisma.sql`p."brandId" = ${opts.brandId}::uuid`);
  }

  if (opts.fulfillmentType) {
    conditions.push(
      Prisma.sql`p."fulfillmentType"::text = ${opts.fulfillmentType}`,
    );
  }

  if (opts.isFeatured !== undefined) {
    conditions.push(Prisma.sql`p."isFeatured" = ${opts.isFeatured}`);
  }

  if (opts.minPrice !== undefined || opts.maxPrice !== undefined) {
    const activeClause = !opts.staff
      ? Prisma.sql`AND pv_p."isActive" = true`
      : Prisma.empty;
    const minClause =
      opts.minPrice !== undefined
        ? Prisma.sql`AND pv_p.price >= ${opts.minPrice}`
        : Prisma.empty;
    const maxClause =
      opts.maxPrice !== undefined
        ? Prisma.sql`AND pv_p.price <= ${opts.maxPrice}`
        : Prisma.empty;
    conditions.push(
      Prisma.sql`EXISTS (
        SELECT 1 FROM product_variants pv_p
        WHERE pv_p."productId" = p.id
        ${activeClause}
        ${minClause}
        ${maxClause}
      )`,
    );
  }

  if (opts.inStock === true) {
    conditions.push(Prisma.sql`COALESCE(sf.in_stock, false) = true`);
  }

  if (opts.candidateIds && opts.candidateIds.length > 0) {
    conditions.push(
      Prisma.sql`p.id IN (${Prisma.join(
        opts.candidateIds.map((id) => Prisma.sql`${id}::uuid`),
      )})`,
    );
  }

  if (opts.excludeIds && opts.excludeIds.length > 0) {
    conditions.push(
      Prisma.sql`p.id NOT IN (${Prisma.join(
        opts.excludeIds.map((id) => Prisma.sql`${id}::uuid`),
      )})`,
    );
  }

  const whereClause =
    conditions.length > 0
      ? Prisma.sql`WHERE ${Prisma.join(conditions, " AND ")}`
      : Prisma.empty;

  const prefCatBoost =
    opts.preferredCategoryIds && opts.preferredCategoryIds.length > 0
      ? Prisma.sql`CASE WHEN p."categoryId" IN (${Prisma.join(
          opts.preferredCategoryIds.map((id) => Prisma.sql`${id}::uuid`),
        )}) THEN 28.0 ELSE 0.0 END`
      : Prisma.sql`0.0`;

  const prefBrandBoost =
    opts.preferredBrandIds && opts.preferredBrandIds.length > 0
      ? Prisma.sql`CASE WHEN p."brandId" IN (${Prisma.join(
          opts.preferredBrandIds.map((id) => Prisma.sql`${id}::uuid`),
        )}) THEN 14.0 ELSE 0.0 END`
      : Prisma.sql`0.0`;

  return prisma.$queryRaw<RankedProductRow[]>`
    WITH recent_sales AS (
      SELECT
        pv."productId" AS product_id,
        COALESCE(SUM(oi.quantity), 0)::int AS recent_units
      FROM order_items oi
      JOIN orders o ON o.id = oi."orderId"
      JOIN product_variants pv ON pv.id = oi."variantId"
      WHERE o.status::text NOT IN ('CANCELLED', 'REFUNDED', 'RETURNED')
        AND o."createdAt" >= NOW() - INTERVAL '14 days'
      GROUP BY pv."productId"
    ),
    stock_flags AS (
      SELECT
        pv."productId" AS product_id,
        BOOL_OR(
          inv.id IS NULL
          OR inv."trackInventory" = false
          OR inv."allowBackorder" = true
          OR (inv.quantity - inv."reservedQuantity") > 0
        ) AS in_stock
      FROM product_variants pv
      LEFT JOIN inventories inv ON inv."variantId" = pv.id
      WHERE pv."isActive" = true
      GROUP BY pv."productId"
    ),
    flash_flags AS (
      SELECT DISTINCT pv."productId" AS product_id
      FROM flash_sale_items fsi
      JOIN flash_sales fs ON fs.id = fsi."flashSaleId"
      JOIN product_variants pv ON pv.id = fsi."variantId"
      WHERE fs."isActive" = true
        AND fs."startsAt" <= NOW()
        AND fs."endsAt" > NOW()
        AND (fsi."stockCap" IS NULL OR fsi."soldCount" < fsi."stockCap")
    )
    SELECT
      p.id,
      COALESCE(rs.recent_units, 0)::int AS "recentUnits14d",
      p."viewCount"::int AS "viewCount",
      p."salesCount"::int AS "salesCount",
      p."averageRating"::float8 AS "averageRating",
      COALESCE(sf.in_stock, false) AS "inStock",
      (ff.product_id IS NOT NULL) AS "hasFlashSale",
      (
        COALESCE(rs.recent_units, 0) * 6.0 +
        LEAST(p."salesCount", 500) * 0.4 +
        LEAST(p."viewCount", 2000) * 0.15 +
        p."averageRating"::float8 * 3.0 +
        LEAST(p."reviewCount", 50) * 0.25 +
        CASE WHEN COALESCE(sf.in_stock, false) THEN 30.0 ELSE -40.0 END +
        CASE WHEN p."isFeatured" THEN 8.0 ELSE 0.0 END +
        CASE WHEN ff.product_id IS NOT NULL THEN 15.0 ELSE 0.0 END +
        CASE
          WHEN p."createdAt" >= NOW() - INTERVAL '14 days' THEN 12.0
          WHEN p."createdAt" >= NOW() - INTERVAL '30 days' THEN 5.0
          ELSE 0.0
        END +
        ${prefCatBoost} +
        ${prefBrandBoost}
      )::float8 AS "sellingScore"
    FROM products p
    LEFT JOIN recent_sales rs ON rs.product_id = p.id
    LEFT JOIN stock_flags sf ON sf.product_id = p.id
    LEFT JOIN flash_flags ff ON ff.product_id = p.id
    ${whereClause}
    ORDER BY "sellingScore" DESC, p."salesCount" DESC, p."createdAt" DESC
    LIMIT ${limit}
    OFFSET ${offset}
  `;
};
