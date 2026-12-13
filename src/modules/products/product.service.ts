import { HTTP_STATUS } from "../../constants/http-status.constants.js";
import {
  Prisma,
  ProductStatus,
  UserRole,
} from "../../generated/prisma/client.js";
import { prisma } from "../../lib/prisma.js";
import { ApiError } from "../../utils/ApiError.js";
import { buildPaginationMeta, parsePagination } from "../../utils/pagination.js";
import { resolveUniqueSlug, UUID_REGEX } from "../../utils/slug.js";
import {
  ActiveFlashDealInfo,
  getActiveFlashSaleMap,
} from "../flash-sales/flash-sale.service.js";
import { mediaService } from "../media/media.service.js";
import { queryRankedProductsBySellingAlgorithm } from "./product-ranking.js";
import {
  BulkUpdateProductStatusInput,
  CreateProductInput,
  ListProductsQuery,
  ProductImageInput,
  UpdateProductImageInput,
  UpdateProductInput,
  UpdateVariantInput,
  VariantInput,
} from "./product.validation.js";

export interface CatalogViewerContext {
  role?: UserRole;
}

export const isStaff = (viewer: CatalogViewerContext): boolean =>
  viewer.role === UserRole.ADMIN || viewer.role === UserRole.MODERATOR;

const isAdmin = (viewer: CatalogViewerContext): boolean =>
  viewer.role === UserRole.ADMIN;

export const buildProductSelect = (viewer: CatalogViewerContext) => {
  const staff = isStaff(viewer);
  const admin = isAdmin(viewer);

  return {
    id: true,
    name: true,
    slug: true,
    shortDescription: true,
    description: true,
    status: true,
    fulfillmentType: true,
    isFeatured: true,
    salesCount: true,
    viewCount: true,
    averageRating: true,
    reviewCount: true,
    metaTitle: true,
    metaDescription: true,
    metaKeywords: true,
    ogImage: true,
    categoryId: true,
    brandId: true,
    createdAt: true,
    updatedAt: true,
    category: {
      select: { id: true, name: true, slug: true },
    },
    brand: {
      select: { id: true, name: true, slug: true, logo: true },
    },
    images: {
      select: {
        id: true,
        url: true,
        publicId: true,
        mediaType: true,
        thumbnailUrl: true,
        altText: true,
        sortOrder: true,
        isPrimary: true,
      },
      orderBy: [{ isPrimary: "desc" as const }, { sortOrder: "asc" as const }],
    },
    variants: {
      where: staff ? undefined : { isActive: true },
      select: {
        id: true,
        name: true,
        sku: true,
        barcode: true,
        price: true,
        compareAtPrice: true,
        ...(admin && { costPrice: true }),
        attributes: true,
        image: true,
        isDefault: true,
        isActive: true,
        createdAt: true,
        updatedAt: true,
        inventory: {
          select: {
            quantity: true,
            reservedQuantity: true,
            lowStockThreshold: true,
            trackInventory: true,
            allowBackorder: true,
          },
        },
      },
      orderBy: [{ isDefault: "desc" as const }, { createdAt: "asc" as const }],
    },
  };
};

export type SelectedProduct = Prisma.ProductGetPayload<{
  select: ReturnType<typeof buildProductSelect>;
}>;

const formatProductResponse = (
  product: SelectedProduct,
  viewer: CatalogViewerContext,
  flashMap?: Map<string, ActiveFlashDealInfo>,
) => {
  const staff = isStaff(viewer);

  const variants = product.variants.map((variant) => {
    const inv = variant.inventory;
    const availableQuantity = inv
      ? Math.max(0, inv.quantity - inv.reservedQuantity)
      : 0;
    const inStock = inv
      ? !inv.trackInventory || inv.allowBackorder || availableQuantity > 0
      : false;
    const lowStockUrgency = inv
      ? inv.trackInventory &&
        !inv.allowBackorder &&
        availableQuantity > 0 &&
        availableQuantity <= inv.lowStockThreshold
      : false;
    const flash = flashMap?.get(variant.id);
    const effectivePriceDecimal = flash ? flash.salePrice : variant.price;

    return {
      ...variant,
      price: variant.price.toFixed(2),
      effectivePrice: effectivePriceDecimal.toFixed(2),
      compareAtPrice: variant.compareAtPrice
        ? variant.compareAtPrice.toFixed(2)
        : null,
      ...("costPrice" in variant && {
        costPrice: variant.costPrice ? variant.costPrice.toFixed(2) : null,
      }),
      inStock,
      lowStockUrgency,
      flashSale: flash
        ? {
            flashSaleId: flash.flashSaleId,
            flashSaleName: flash.flashSaleName,
            salePrice: flash.salePrice.toFixed(2),
            startsAt: flash.startsAt,
            endsAt: flash.endsAt,
            remainingCap: flash.remainingCap,
            maxQtyPerOrder: flash.maxQtyPerOrder,
          }
        : null,
      ...(staff
        ? {
            inventory: inv
              ? {
                  ...inv,
                  availableQuantity,
                }
              : null,
          }
        : {
            inventory: inv
              ? {
                  trackInventory: inv.trackInventory,
                  allowBackorder: inv.allowBackorder,
                  availableQuantity,
                }
              : null,
          }),
    };
  });

  const activePrices = variants
    .filter((v) => v.isActive)
    .map((v) => new Prisma.Decimal(v.effectivePrice));

  const minPrice =
    activePrices.length > 0
      ? Prisma.Decimal.min(...activePrices).toFixed(2)
      : null;

  return {
    ...product,
    minPrice,
    inStock: variants.some((v) => v.isActive && v.inStock),
    variants,
  };
};

export const formatProductsWithFlashSales = async (
  products: SelectedProduct[],
  viewer: CatalogViewerContext,
) => {
  const variantIds = products.flatMap((p) => p.variants.map((v) => v.id));
  const flashMap = await getActiveFlashSaleMap(variantIds);
  return products.map((p) => formatProductResponse(p, viewer, flashMap));
};

const normalizeVariantDefaults = (variants: VariantInput[]): VariantInput[] => {
  const defaultCount = variants.filter((v) => v.isDefault).length;
  if (defaultCount > 1) {
    throw new ApiError(
      HTTP_STATUS.BAD_REQUEST,
      "Only one product variant can be marked as default.",
    );
  }

  if (defaultCount === 1) {
    return variants;
  }

  const firstActiveIndex = variants.findIndex((v) => v.isActive !== false);
  const targetIndex = firstActiveIndex >= 0 ? firstActiveIndex : 0;

  return variants.map((v, idx) =>
    idx === targetIndex ? { ...v, isDefault: true } : v,
  );
};

const normalizePrimaryImage = (
  images: ProductImageInput[],
): ProductImageInput[] => {
  const primaryCount = images.filter((img) => img.isPrimary).length;
  if (primaryCount > 1) {
    throw new ApiError(
      HTTP_STATUS.BAD_REQUEST,
      "Only one product image can be marked as primary.",
    );
  }

  if (primaryCount === 1 || images.length === 0) {
    return images;
  }

  return images.map((img, idx) =>
    idx === 0 ? { ...img, isPrimary: true } : img,
  );
};

const assertUniqueRequestSkusAndBarcodes = (variants: VariantInput[]): void => {
  const skus = new Set<string>();
  const barcodes = new Set<string>();

  for (const variant of variants) {
    if (skus.has(variant.sku)) {
      throw new ApiError(
        HTTP_STATUS.BAD_REQUEST,
        `Duplicate SKU in request: ${variant.sku}`,
      );
    }
    skus.add(variant.sku);

    if (variant.barcode) {
      if (barcodes.has(variant.barcode)) {
        throw new ApiError(
          HTTP_STATUS.BAD_REQUEST,
          `Duplicate barcode in request: ${variant.barcode}`,
        );
      }
      barcodes.add(variant.barcode);
    }
  }
};

const verifyCategoryAndBrandExist = async (
  categoryId?: string,
  brandId?: string | null,
): Promise<void> => {
  if (categoryId) {
    const category = await prisma.category.findUnique({
      where: { id: categoryId },
      select: { id: true },
    });
    if (!category) {
      throw new ApiError(HTTP_STATUS.NOT_FOUND, "Category not found.");
    }
  }

  if (brandId) {
    const brand = await prisma.brand.findUnique({
      where: { id: brandId },
      select: { id: true },
    });
    if (!brand) {
      throw new ApiError(HTTP_STATUS.NOT_FOUND, "Brand not found.");
    }
  }
};

export const createProduct = async (input: CreateProductInput) => {
  const isManualSlug = Boolean(input.slug?.trim());
  const resolvedSlug = isManualSlug
    ? input.slug!.trim().toLowerCase()
    : await resolveUniqueSlug(input.name, async (candidate) => {
        const hit = await prisma.product.findUnique({
          where: { slug: candidate },
          select: { id: true },
        });
        return Boolean(hit);
      });

  if (resolvedSlug.length < 2) {
    throw new ApiError(
      HTTP_STATUS.BAD_REQUEST,
      "Could not derive a valid slug from product name. Please provide a slug.",
    );
  }

  assertUniqueRequestSkusAndBarcodes(input.variants);
  const normalizedVariants = normalizeVariantDefaults(input.variants);
  const normalizedImages = normalizePrimaryImage(input.images ?? []);

  if (
    input.status === ProductStatus.ACTIVE &&
    !normalizedVariants.some((v) => v.isActive !== false)
  ) {
    throw new ApiError(
      HTTP_STATUS.BAD_REQUEST,
      "An active product must have at least one active variant.",
    );
  }

  await verifyCategoryAndBrandExist(input.categoryId, input.brandId);

  const [existingSlug, existingSku] = await Promise.all([
    isManualSlug
      ? prisma.product.findUnique({
          where: { slug: resolvedSlug },
          select: { id: true },
        })
      : Promise.resolve(null),
    prisma.productVariant.findFirst({
      where: {
        OR: [
          { sku: { in: normalizedVariants.map((v) => v.sku) } },
          ...(normalizedVariants.some((v) => v.barcode)
            ? [
                {
                  barcode: {
                    in: normalizedVariants
                      .map((v) => v.barcode)
                      .filter((b): b is string => Boolean(b)),
                  },
                },
              ]
            : []),
        ],
      },
      select: { sku: true, barcode: true },
    }),
  ]);

  if (existingSlug) {
    throw new ApiError(
      HTTP_STATUS.CONFLICT,
      "A product with this slug already exists.",
    );
  }

  if (existingSku) {
    throw new ApiError(
      HTTP_STATUS.CONFLICT,
      "A variant with this SKU or barcode already exists.",
    );
  }

  const created = await prisma.$transaction(async (tx) => {
    return tx.product.create({
      data: {
        name: input.name,
        slug: resolvedSlug,
        shortDescription: input.shortDescription,
        description: input.description,
        status: input.status,
        fulfillmentType: input.fulfillmentType,
        isFeatured: input.isFeatured,
        metaTitle: input.metaTitle ?? null,
        metaDescription: input.metaDescription ?? null,
        metaKeywords: input.metaKeywords ?? null,
        ogImage: input.ogImage ?? null,
        categoryId: input.categoryId,
        brandId: input.brandId ?? null,
        variants: {
          create: normalizedVariants.map((v) => ({
            name: v.name,
            sku: v.sku,
            barcode: v.barcode,
            price: v.price,
            compareAtPrice: v.compareAtPrice,
            costPrice: v.costPrice,
            attributes: v.attributes as Prisma.InputJsonValue | undefined,
            image: v.image,
            isDefault: v.isDefault ?? false,
            isActive: v.isActive ?? true,
            inventory: {
              create: {
                quantity: v.inventory?.quantity ?? 0,
                lowStockThreshold: v.inventory?.lowStockThreshold ?? 5,
                trackInventory: v.inventory?.trackInventory ?? true,
                allowBackorder: v.inventory?.allowBackorder ?? false,
              },
            },
          })),
        },
        ...(normalizedImages.length > 0 && {
          images: {
            create: normalizedImages.map((img, idx) => ({
              url: img.url,
              publicId: img.publicId,
              mediaType: img.mediaType ?? "IMAGE",
              thumbnailUrl: img.thumbnailUrl,
              altText: img.altText,
              sortOrder: img.sortOrder ?? idx,
              isPrimary: img.isPrimary ?? false,
            })),
          },
        }),
      },
      select: buildProductSelect({ role: UserRole.ADMIN }),
    });
  });

  return formatProductResponse(created, { role: UserRole.ADMIN });
};

const findRankedSearchProductIds = async (
  rawSearch: string,
  staff: boolean,
): Promise<Array<{ id: string; score: number }>> => {
  const searchTerm = rawSearch.trim();
  const tokens = searchTerm
    .toLowerCase()
    .split(/[^a-z0-9]+/i)
    .map((t) => t.replace(/[^a-z0-9]/gi, ""))
    .filter((t) => t.length >= 1)
    .slice(0, 6);

  const prefixPattern = `${searchTerm}%`;
  const containsPattern = `%${searchTerm}%`;
  const prefixTsQuery =
    tokens.length > 0 ? tokens.map((t) => `${t}:*`).join(" & ") : "";

  const tokenConditions = tokens.map((token) => {
    const pat = `%${token}%`;
    return Prisma.sql`(
      p.name ILIKE ${pat}
      OR COALESCE(p."shortDescription", '') ILIKE ${pat}
      OR COALESCE(p.description, '') ILIKE ${pat}
      OR COALESCE(p."metaKeywords", '') ILIKE ${pat}
      OR COALESCE(c.name, '') ILIKE ${pat}
      OR COALESCE(b.name, '') ILIKE ${pat}
      OR EXISTS (
        SELECT 1 FROM product_variants pv
        WHERE pv."productId" = p.id
          ${staff ? Prisma.empty : Prisma.sql`AND pv."isActive" = true`}
          AND (pv.sku ILIKE ${pat} OR pv.name ILIKE ${pat})
      )
    )`;
  });

  const multiTokenClause =
    tokenConditions.length > 0
      ? Prisma.sql`(${Prisma.join(tokenConditions, " AND ")})`
      : Prisma.sql`FALSE`;

  const tsQueryClause = prefixTsQuery
    ? Prisma.sql`OR (
        setweight(to_tsvector('simple', p.name), 'A') ||
        setweight(to_tsvector('simple', coalesce(p."shortDescription", '')), 'B') ||
        setweight(to_tsvector('simple', coalesce(p.description, '')), 'C')
      ) @@ to_tsquery('simple', ${prefixTsQuery})`
    : Prisma.empty;

  // Tier 1: Exact SKU, Full-Text Search & Multi-Token Relevance Ranking
  const exactAndFtsRows = await prisma.$queryRaw<
    Array<{ id: string; score: number }>
  >`
    SELECT
      p.id,
      (
        CASE WHEN LOWER(p.name) = LOWER(${searchTerm}) THEN 120.0 ELSE 0.0 END +
        CASE WHEN p.name ILIKE ${prefixPattern} THEN 60.0 ELSE 0.0 END +
        CASE WHEN p.name ILIKE ${containsPattern} THEN 25.0 ELSE 0.0 END +
        CASE WHEN EXISTS (
          SELECT 1 FROM product_variants pv
          WHERE pv."productId" = p.id AND UPPER(pv.sku) = UPPER(${searchTerm})
        ) THEN 150.0 ELSE 0.0 END +
        CASE WHEN EXISTS (
          SELECT 1 FROM product_variants pv
          WHERE pv."productId" = p.id AND pv.sku ILIKE ${containsPattern}
        ) THEN 40.0 ELSE 0.0 END +
        COALESCE(ts_rank_cd(
          setweight(to_tsvector('simple', p.name), 'A') ||
          setweight(to_tsvector('simple', coalesce(p."shortDescription", '')), 'B') ||
          setweight(to_tsvector('simple', coalesce(p.description, '')), 'C'),
          websearch_to_tsquery('simple', ${searchTerm})
        ), 0.0) * 30.0 +
        LEAST(p."salesCount", 500) * 0.05
      )::float8 AS score
    FROM products p
    LEFT JOIN categories c ON c.id = p."categoryId"
    LEFT JOIN brands b ON b.id = p."brandId"
    WHERE ${staff ? Prisma.empty : Prisma.sql`p.status = 'ACTIVE' AND`} (
      (
        setweight(to_tsvector('simple', p.name), 'A') ||
        setweight(to_tsvector('simple', coalesce(p."shortDescription", '')), 'B') ||
        setweight(to_tsvector('simple', coalesce(p.description, '')), 'C')
      ) @@ websearch_to_tsquery('simple', ${searchTerm})
      ${tsQueryClause}
      OR ${multiTokenClause}
    )
    ORDER BY score DESC, p."salesCount" DESC, p."createdAt" DESC
    LIMIT 500
  `;

  if (exactAndFtsRows.length > 0 || tokens.length === 0) {
    return exactAndFtsRows;
  }

  // Tier 2: Typo-tolerant pg_trgm fallback when FTS/token search returns 0 matches
  const fuzzyTokenConditions = tokens.map(
    (token) => Prisma.sql`word_similarity(${token}, p.name) >= 0.42`,
  );

  return prisma.$queryRaw<Array<{ id: string; score: number }>>`
    SELECT
      p.id,
      (
        GREATEST(similarity(p.name, ${searchTerm}), word_similarity(${searchTerm}, p.name)) * 20.0 +
        LEAST(p."salesCount", 500) * 0.05
      )::float8 AS score
    FROM products p
    WHERE ${staff ? Prisma.empty : Prisma.sql`p.status = 'ACTIVE' AND`} (
      (${Prisma.join(fuzzyTokenConditions, " AND ")})
      OR similarity(p.name, ${searchTerm}) >= 0.30
    )
    ORDER BY score DESC, p."salesCount" DESC, p."createdAt" DESC
    LIMIT 200
  `;
};

export const listProducts = async (
  query: ListProductsQuery,
  viewer: CatalogViewerContext,
) => {
  const { page, limit, skip } = parsePagination(query.page, query.limit);
  const staff = isStaff(viewer);

  let categoryIdsFilter: string[] | undefined;
  if (query.category) {
    const category = await prisma.category.findFirst({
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

    if (!category) {
      return {
        items: [],
        meta: buildPaginationMeta(page, limit, 0),
      };
    }

    categoryIdsFilter = [
      category.id,
      ...category.children.map((c) => c.id),
    ];
  }

  let brandIdFilter: string | undefined;
  if (query.brand) {
    const brand = await prisma.brand.findFirst({
      where: {
        ...(UUID_REGEX.test(query.brand)
          ? { id: query.brand }
          : { slug: query.brand }),
        ...(!staff && { isActive: true }),
      },
      select: { id: true },
    });

    if (!brand) {
      return {
        items: [],
        meta: buildPaginationMeta(page, limit, 0),
      };
    }

    brandIdFilter = brand.id;
  }

  let searchRankOrder: Map<string, number> | null = null;
  let searchCandidateIds: string[] | undefined;

  if (query.search) {
    const ranked = await findRankedSearchProductIds(query.search, staff);
    if (ranked.length === 0) {
      return {
        items: [],
        meta: buildPaginationMeta(page, limit, 0),
      };
    }
    searchCandidateIds = ranked.map((r) => r.id);
    searchRankOrder = new Map(ranked.map((r, index) => [r.id, index]));
  }

  let inStockProductIds: string[] | undefined;
  if (query.inStock === true) {
    const activeClause = !staff
      ? Prisma.sql`AND pv."isActive" = true`
      : Prisma.empty;
    const stockRows = await prisma.$queryRaw<Array<{ productId: string }>>`
      SELECT DISTINCT pv."productId"
      FROM product_variants pv
      LEFT JOIN inventories inv ON inv."variantId" = pv.id
      WHERE (
        inv.id IS NULL
        OR inv."trackInventory" = false
        OR inv."allowBackorder" = true
        OR (inv.quantity - inv."reservedQuantity") > 0
      )
      ${activeClause}
    `;
    inStockProductIds = stockRows.map((row) => row.productId);
  }

  const variantFilter: Prisma.ProductVariantWhereInput = {
    ...(!staff && { isActive: true }),
    ...(query.minPrice !== undefined || query.maxPrice !== undefined
      ? {
          price: {
            ...(query.minPrice !== undefined && { gte: query.minPrice }),
            ...(query.maxPrice !== undefined && { lte: query.maxPrice }),
          },
        }
      : {}),
  };

  const hasVariantFilter = Object.keys(variantFilter).length > 0;
  const effectiveCandidateIds =
    searchCandidateIds && inStockProductIds
      ? searchCandidateIds.filter((id) => inStockProductIds.includes(id))
      : searchCandidateIds ?? inStockProductIds;

  if (effectiveCandidateIds && effectiveCandidateIds.length === 0) {
    return {
      items: [],
      meta: buildPaginationMeta(page, limit, 0),
    };
  }

  const where: Prisma.ProductWhereInput = {
    status: staff ? (query.status ?? undefined) : ProductStatus.ACTIVE,
    ...(query.fulfillmentType && { fulfillmentType: query.fulfillmentType }),
    ...(query.isFeatured !== undefined && { isFeatured: query.isFeatured }),
    ...(categoryIdsFilter && { categoryId: { in: categoryIdsFilter } }),
    ...(brandIdFilter && { brandId: brandIdFilter }),
    ...(hasVariantFilter && { variants: { some: variantFilter } }),
    ...(effectiveCandidateIds && { id: { in: effectiveCandidateIds } }),
  };

  const select = buildProductSelect(viewer);

  // When searching with default/relevance/best_selling sort, return results strictly ordered by FTS+trigram+best-seller rank
  if (
    searchRankOrder &&
    (query.sortBy === "relevance" || query.sortBy === "best_selling")
  ) {
    const matchedProducts = await prisma.product.findMany({
      where,
      select,
    });

    matchedProducts.sort(
      (a, b) =>
        (searchRankOrder!.get(a.id) ?? Number.MAX_SAFE_INTEGER) -
        (searchRankOrder!.get(b.id) ?? Number.MAX_SAFE_INTEGER),
    );

    const paged = matchedProducts.slice(skip, skip + limit);
    return {
      items: await formatProductsWithFlashSales(paged, viewer),
      meta: buildPaginationMeta(page, limit, matchedProducts.length),
    };
  }

  if (query.sortBy === "trending") {
    const [total, ranked] = await Promise.all([
      prisma.product.count({ where }),
      queryRankedProductsBySellingAlgorithm({
        staff,
        limit,
        offset: skip,
        statusSql: staff
          ? query.status
            ? Prisma.sql`p.status::text = ${query.status}`
            : undefined
          : Prisma.sql`p.status = 'ACTIVE'`,
        categoryIds: categoryIdsFilter,
        brandId: brandIdFilter,
        fulfillmentType: query.fulfillmentType,
        isFeatured: query.isFeatured,
        minPrice:
          query.minPrice !== undefined ? Number(query.minPrice) : undefined,
        maxPrice:
          query.maxPrice !== undefined ? Number(query.maxPrice) : undefined,
        inStock: query.inStock,
        candidateIds: effectiveCandidateIds,
      }),
    ]);

    if (ranked.length === 0) {
      return {
        items: [],
        meta: buildPaginationMeta(page, limit, total),
      };
    }

    const orderedIds = ranked.map((r) => r.id);
    const products = await prisma.product.findMany({
      where: { id: { in: orderedIds } },
      select,
    });
    const productMap = new Map(products.map((p) => [p.id, p]));
    const orderedProducts = orderedIds
      .map((id) => productMap.get(id))
      .filter((p): p is SelectedProduct => Boolean(p));

    return {
      items: await formatProductsWithFlashSales(orderedProducts, viewer),
      meta: buildPaginationMeta(page, limit, total),
    };
  }

  if (query.sortBy === "price_asc" || query.sortBy === "price_desc") {
    const [total, grouped] = await Promise.all([
      prisma.product.count({ where }),
      prisma.productVariant.groupBy({
        by: ["productId"],
        where: {
          ...variantFilter,
          product: where,
        },
        _min: { price: true },
        orderBy: {
          _min: {
            price: query.sortBy === "price_asc" ? "asc" : "desc",
          },
        },
        skip,
        take: limit,
      }),
    ]);

    if (grouped.length === 0) {
      return {
        items: [],
        meta: buildPaginationMeta(page, limit, total),
      };
    }

    const orderedIds = grouped.map((g) => g.productId);
    const products = await prisma.product.findMany({
      where: { id: { in: orderedIds } },
      select,
    });

    const productMap = new Map(products.map((p) => [p.id, p]));
    const orderedProducts = orderedIds
      .map((id) => productMap.get(id))
      .filter((p): p is SelectedProduct => Boolean(p));

    return {
      items: await formatProductsWithFlashSales(orderedProducts, viewer),
      meta: buildPaginationMeta(page, limit, total),
    };
  }

  const orderByMap: Record<
    Exclude<ListProductsQuery["sortBy"], "price_asc" | "price_desc" | "trending">,
    | Prisma.ProductOrderByWithRelationInput
    | Prisma.ProductOrderByWithRelationInput[]
  > = {
    best_selling: [
      { salesCount: "desc" },
      { isFeatured: "desc" },
      { createdAt: "desc" },
    ],
    relevance: [
      { salesCount: "desc" },
      { isFeatured: "desc" },
      { createdAt: "desc" },
    ],
    newest: { createdAt: "desc" },
    oldest: { createdAt: "asc" },
    name_asc: { name: "asc" },
    name_desc: { name: "desc" },
  };

  const [items, total] = await Promise.all([
    prisma.product.findMany({
      where,
      select,
      orderBy: orderByMap[query.sortBy],
      skip,
      take: limit,
    }),
    prisma.product.count({ where }),
  ]);

  return {
    items: await formatProductsWithFlashSales(items, viewer),
    meta: buildPaginationMeta(page, limit, total),
  };
};

export const getProductByIdentifier = async (
  identifier: string,
  viewer: CatalogViewerContext,
) => {
  const staff = isStaff(viewer);

  const product = await prisma.product.findFirst({
    where: {
      ...(UUID_REGEX.test(identifier) ? { id: identifier } : { slug: identifier }),
      ...(!staff && { status: ProductStatus.ACTIVE }),
    },
    select: buildProductSelect(viewer),
  });

  if (!product) {
    throw new ApiError(HTTP_STATUS.NOT_FOUND, "Product not found.");
  }

  const flashMap = await getActiveFlashSaleMap(
    product.variants.map((v) => v.id),
  );
  return formatProductResponse(product, viewer, flashMap);
};

export const updateProduct = async (
  id: string,
  input: UpdateProductInput,
) => {
  const existing = await prisma.product.findUnique({
    where: { id },
    select: {
      id: true,
      slug: true,
      variants: {
        where: { isActive: true },
        select: { id: true },
      },
    },
  });

  if (!existing) {
    throw new ApiError(HTTP_STATUS.NOT_FOUND, "Product not found.");
  }

  if (
    input.status === ProductStatus.ACTIVE &&
    existing.variants.length === 0
  ) {
    throw new ApiError(
      HTTP_STATUS.BAD_REQUEST,
      "Cannot publish a product without at least one active variant.",
    );
  }

  await verifyCategoryAndBrandExist(input.categoryId, input.brandId);

  if (input.slug && input.slug !== existing.slug) {
    const slugConflict = await prisma.product.findUnique({
      where: { slug: input.slug },
      select: { id: true },
    });
    if (slugConflict) {
      throw new ApiError(
        HTTP_STATUS.CONFLICT,
        "A product with this slug already exists.",
      );
    }
  }

  const updated = await prisma.product.update({
    where: { id },
    data: {
      ...(input.name !== undefined && { name: input.name }),
      ...(input.slug !== undefined && { slug: input.slug }),
      ...(input.shortDescription !== undefined && {
        shortDescription: input.shortDescription,
      }),
      ...(input.description !== undefined && { description: input.description }),
      ...(input.status !== undefined && { status: input.status }),
      ...(input.fulfillmentType !== undefined && {
        fulfillmentType: input.fulfillmentType,
      }),
      ...(input.isFeatured !== undefined && { isFeatured: input.isFeatured }),
      ...(input.metaTitle !== undefined && { metaTitle: input.metaTitle }),
      ...(input.metaDescription !== undefined && {
        metaDescription: input.metaDescription,
      }),
      ...(input.metaKeywords !== undefined && {
        metaKeywords: input.metaKeywords,
      }),
      ...(input.ogImage !== undefined && { ogImage: input.ogImage }),
      ...(input.categoryId !== undefined && { categoryId: input.categoryId }),
      ...(input.brandId !== undefined && { brandId: input.brandId }),
    },
    select: buildProductSelect({ role: UserRole.ADMIN }),
  });

  return formatProductResponse(updated, { role: UserRole.ADMIN });
};

export const deleteProduct = async (id: string): Promise<void> => {
  const product = await prisma.product.findUnique({
    where: { id },
    select: {
      id: true,
      images: {
        select: { publicId: true, mediaType: true },
      },
    },
  });

  if (!product) {
    throw new ApiError(HTTP_STATUS.NOT_FOUND, "Product not found.");
  }

  await prisma.product.delete({ where: { id } });

  // Best-effort media cleanup after DB deletion succeeds.
  await Promise.allSettled(
    product.images
      .filter((img) => Boolean(img.publicId))
      .map((img) =>
        mediaService.deleteImage(
          img.publicId!,
          img.mediaType === "VIDEO" ? "video" : "image",
        ),
      ),
  );
};

export const addProductVariant = async (
  productId: string,
  input: VariantInput,
) => {
  const product = await prisma.product.findUnique({
    where: { id: productId },
    select: { id: true },
  });

  if (!product) {
    throw new ApiError(HTTP_STATUS.NOT_FOUND, "Product not found.");
  }

  const conflict = await prisma.productVariant.findFirst({
    where: {
      OR: [
        { sku: input.sku },
        ...(input.barcode ? [{ barcode: input.barcode }] : []),
      ],
    },
    select: { id: true },
  });

  if (conflict) {
    throw new ApiError(
      HTTP_STATUS.CONFLICT,
      "A variant with this SKU or barcode already exists.",
    );
  }

  return prisma.$transaction(async (tx) => {
    if (input.isDefault) {
      await tx.productVariant.updateMany({
        where: { productId, isDefault: true },
        data: { isDefault: false },
      });
    }

    return tx.productVariant.create({
      data: {
        productId,
        name: input.name,
        sku: input.sku,
        barcode: input.barcode,
        price: input.price,
        compareAtPrice: input.compareAtPrice,
        costPrice: input.costPrice,
        attributes: input.attributes as Prisma.InputJsonValue | undefined,
        image: input.image,
        isDefault: input.isDefault ?? false,
        isActive: input.isActive ?? true,
        inventory: {
          create: {
            quantity: input.inventory?.quantity ?? 0,
            lowStockThreshold: input.inventory?.lowStockThreshold ?? 5,
            trackInventory: input.inventory?.trackInventory ?? true,
            allowBackorder: input.inventory?.allowBackorder ?? false,
          },
        },
      },
      include: { inventory: true },
    });
  });
};

export const updateProductVariant = async (
  productId: string,
  variantId: string,
  input: UpdateVariantInput,
) => {
  const variant = await prisma.productVariant.findFirst({
    where: { id: variantId, productId },
    include: {
      product: {
        select: {
          status: true,
          variants: {
            where: { isActive: true },
            select: { id: true },
          },
        },
      },
    },
  });

  if (!variant) {
    throw new ApiError(HTTP_STATUS.NOT_FOUND, "Product variant not found.");
  }

  const effectivePrice = input.price ?? variant.price.toFixed(2);
  const effectiveCompareAt =
    input.compareAtPrice !== undefined
      ? input.compareAtPrice
      : variant.compareAtPrice?.toFixed(2) ?? null;

  if (
    effectiveCompareAt !== null &&
    new Prisma.Decimal(effectiveCompareAt).lt(effectivePrice)
  ) {
    throw new ApiError(
      HTTP_STATUS.BAD_REQUEST,
      "compareAtPrice must be greater than or equal to selling price.",
    );
  }

  if (input.isActive === false && variant.product.status === ProductStatus.ACTIVE) {
    const remainingActive = variant.product.variants.filter(
      (v) => v.id !== variantId,
    );
    if (remainingActive.length === 0) {
      throw new ApiError(
        HTTP_STATUS.BAD_REQUEST,
        "Cannot deactivate the last active variant of an active product.",
      );
    }
  }

  if (
    (input.sku && input.sku !== variant.sku) ||
    (input.barcode && input.barcode !== variant.barcode)
  ) {
    const conflict = await prisma.productVariant.findFirst({
      where: {
        id: { not: variantId },
        OR: [
          ...(input.sku ? [{ sku: input.sku }] : []),
          ...(input.barcode ? [{ barcode: input.barcode }] : []),
        ],
      },
      select: { id: true },
    });

    if (conflict) {
      throw new ApiError(
        HTTP_STATUS.CONFLICT,
        "A variant with this SKU or barcode already exists.",
      );
    }
  }

  return prisma.$transaction(async (tx) => {
    if (input.isDefault === true) {
      await tx.productVariant.updateMany({
        where: { productId, id: { not: variantId }, isDefault: true },
        data: { isDefault: false },
      });
    }

    return tx.productVariant.update({
      where: { id: variantId },
      data: {
        ...(input.name !== undefined && { name: input.name }),
        ...(input.sku !== undefined && { sku: input.sku }),
        ...(input.barcode !== undefined && { barcode: input.barcode }),
        ...(input.price !== undefined && { price: input.price }),
        ...(input.compareAtPrice !== undefined && {
          compareAtPrice: input.compareAtPrice,
        }),
        ...(input.costPrice !== undefined && { costPrice: input.costPrice }),
        ...(input.attributes !== undefined && {
          attributes:
            input.attributes === null
              ? Prisma.JsonNull
              : (input.attributes as Prisma.InputJsonValue),
        }),
        ...(input.image !== undefined && { image: input.image }),
        ...(input.isDefault !== undefined && { isDefault: input.isDefault }),
        ...(input.isActive !== undefined && { isActive: input.isActive }),
      },
      include: { inventory: true },
    });
  });
};

export const deleteProductVariant = async (
  productId: string,
  variantId: string,
): Promise<void> => {
  const product = await prisma.product.findUnique({
    where: { id: productId },
    select: {
      id: true,
      status: true,
      variants: {
        select: { id: true, isDefault: true, isActive: true },
        orderBy: { createdAt: "asc" },
      },
    },
  });

  if (!product) {
    throw new ApiError(HTTP_STATUS.NOT_FOUND, "Product not found.");
  }

  const target = product.variants.find((v) => v.id === variantId);
  if (!target) {
    throw new ApiError(HTTP_STATUS.NOT_FOUND, "Product variant not found.");
  }

  if (product.variants.length <= 1) {
    throw new ApiError(
      HTTP_STATUS.BAD_REQUEST,
      "Cannot delete the only variant of a product.",
    );
  }

  if (
    product.status === ProductStatus.ACTIVE &&
    !product.variants.some((v) => v.id !== variantId && v.isActive)
  ) {
    throw new ApiError(
      HTTP_STATUS.BAD_REQUEST,
      "Cannot delete the last active variant of an active product.",
    );
  }

  await prisma.$transaction(async (tx) => {
    await tx.productVariant.delete({ where: { id: variantId } });

    if (target.isDefault) {
      const replacement =
        product.variants.find((v) => v.id !== variantId && v.isActive) ??
        product.variants.find((v) => v.id !== variantId);

      if (replacement) {
        await tx.productVariant.update({
          where: { id: replacement.id },
          data: { isDefault: true },
        });
      }
    }
  });
};

export const addProductImage = async (
  productId: string,
  input: ProductImageInput,
) => {
  const product = await prisma.product.findUnique({
    where: { id: productId },
    select: {
      id: true,
      _count: { select: { images: true } },
    },
  });

  if (!product) {
    throw new ApiError(HTTP_STATUS.NOT_FOUND, "Product not found.");
  }

  const shouldBePrimary =
    input.mediaType !== "VIDEO" &&
    (input.isPrimary || product._count.images === 0);

  return prisma.$transaction(async (tx) => {
    if (shouldBePrimary) {
      await tx.productImage.updateMany({
        where: { productId, isPrimary: true },
        data: { isPrimary: false },
      });
    }

    return tx.productImage.create({
      data: {
        productId,
        url: input.url,
        publicId: input.publicId,
        mediaType: input.mediaType ?? "IMAGE",
        thumbnailUrl: input.thumbnailUrl,
        altText: input.altText,
        sortOrder: input.sortOrder ?? product._count.images,
        isPrimary: shouldBePrimary,
      },
    });
  });
};

export const updateProductImage = async (
  productId: string,
  imageId: string,
  input: UpdateProductImageInput,
) => {
  const existing = await prisma.productImage.findFirst({
    where: { id: imageId, productId },
    select: { id: true },
  });

  if (!existing) {
    throw new ApiError(HTTP_STATUS.NOT_FOUND, "Product image not found.");
  }

  return prisma.$transaction(async (tx) => {
    if (input.isPrimary === true) {
      await tx.productImage.updateMany({
        where: { productId, id: { not: imageId }, isPrimary: true },
        data: { isPrimary: false },
      });
    }

    return tx.productImage.update({
      where: { id: imageId },
      data: {
        ...(input.altText !== undefined && { altText: input.altText }),
        ...(input.sortOrder !== undefined && { sortOrder: input.sortOrder }),
        ...(input.isPrimary !== undefined && { isPrimary: input.isPrimary }),
      },
    });
  });
};

export const deleteProductImage = async (
  productId: string,
  imageId: string,
): Promise<void> => {
  const image = await prisma.productImage.findFirst({
    where: { id: imageId, productId },
    select: { id: true, publicId: true, mediaType: true, isPrimary: true },
  });

  if (!image) {
    throw new ApiError(HTTP_STATUS.NOT_FOUND, "Product image not found.");
  }

  await prisma.$transaction(async (tx) => {
    await tx.productImage.delete({ where: { id: imageId } });

    if (image.isPrimary) {
      const nextImage = await tx.productImage.findFirst({
        where: { productId },
        orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
        select: { id: true },
      });

      if (nextImage) {
        await tx.productImage.update({
          where: { id: nextImage.id },
          data: { isPrimary: true },
        });
      }
    }
  });

  if (image.publicId) {
    await mediaService
      .deleteImage(
        image.publicId,
        image.mediaType === "VIDEO" ? "video" : "image",
      )
      .catch(() => undefined);
  }
};

export const bulkUpdateProductStatus = async (
  input: BulkUpdateProductStatusInput,
) => {
  const uniqueIds = Array.from(new Set(input.productIds));
  const products = await prisma.product.findMany({
    where: { id: { in: uniqueIds } },
    select: {
      id: true,
      name: true,
      variants: {
        where: { isActive: true },
        select: { id: true },
      },
    },
  });

  const byId = new Map(products.map((p) => [p.id, p]));
  const eligibleIds: string[] = [];
  const failed: Array<{ id: string; reason: string }> = [];

  for (const id of uniqueIds) {
    const product = byId.get(id);
    if (!product) {
      failed.push({ id, reason: "Product not found." });
      continue;
    }
    if (
      input.status === ProductStatus.ACTIVE &&
      product.variants.length === 0
    ) {
      failed.push({
        id,
        reason: `"${product.name}" must have at least one active variant before publishing.`,
      });
      continue;
    }
    eligibleIds.push(id);
  }

  if (eligibleIds.length > 0) {
    await prisma.product.updateMany({
      where: { id: { in: eligibleIds } },
      data: { status: input.status },
    });
  }

  return {
    updatedCount: eligibleIds.length,
    updatedIds: eligibleIds,
    failed,
  };
};
