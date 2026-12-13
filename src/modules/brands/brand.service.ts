import { HTTP_STATUS } from "../../constants/http-status.constants.js";
import { Prisma } from "../../generated/prisma/client.js";
import { cacheGetOrSet, cacheInvalidatePrefixes } from "../../lib/cache.js";
import { prisma } from "../../lib/prisma.js";
import { ApiError } from "../../utils/ApiError.js";
import { buildPaginationMeta, parsePagination } from "../../utils/pagination.js";
import { slugify, UUID_REGEX } from "../../utils/slug.js";
import {
  CreateBrandInput,
  ListBrandsQuery,
  UpdateBrandInput,
} from "./brand.validation.js";

const brandSelect = {
  id: true,
  name: true,
  slug: true,
  description: true,
  logo: true,
  logoPublicId: true,
  isActive: true,
  createdAt: true,
  updatedAt: true,
  _count: {
    select: {
      products: true,
    },
  },
} as const;

export const createBrand = async (input: CreateBrandInput) => {
  const resolvedSlug = input.slug ?? slugify(input.name);
  if (resolvedSlug.length < 2) {
    throw new ApiError(
      HTTP_STATUS.BAD_REQUEST,
      "Could not derive a valid slug from brand name. Please provide a slug.",
    );
  }

  const existingSlug = await prisma.brand.findUnique({
    where: { slug: resolvedSlug },
    select: { id: true },
  });

  if (existingSlug) {
    throw new ApiError(
      HTTP_STATUS.CONFLICT,
      "A brand with this slug already exists.",
    );
  }

  const created = await prisma.brand.create({
    data: {
      name: input.name,
      slug: resolvedSlug,
      description: input.description,
      logo: input.logo,
      logoPublicId: input.logoPublicId,
      isActive: input.isActive ?? true,
    },
    select: brandSelect,
  });
  await cacheInvalidatePrefixes(["brands:", "products:"]);
  return created;
};

export const listBrands = async (
  query: ListBrandsQuery,
  canViewInactive: boolean,
) => {
  const execute = async () => {
    const { page, limit, skip } = parsePagination(query.page, query.limit);

    const where: Prisma.BrandWhereInput = {
      ...(!(canViewInactive && query.includeInactive) && { isActive: true }),
      ...(query.search && {
        OR: [
          { name: { contains: query.search, mode: "insensitive" } },
          { slug: { contains: query.search, mode: "insensitive" } },
        ],
      }),
    };

    const [items, total] = await Promise.all([
      prisma.brand.findMany({
        where,
        select: brandSelect,
        orderBy: [{ name: "asc" }],
        skip,
        take: limit,
      }),
      prisma.brand.count({ where }),
    ]);

    return {
      items,
      meta: buildPaginationMeta(page, limit, total),
    };
  };

  if (canViewInactive) {
    return execute();
  }
  const cacheKey = `brands:public:${JSON.stringify(query)}`;
  return cacheGetOrSet(cacheKey, 90, execute);
};

export const getBrandByIdentifier = async (
  identifier: string,
  canViewInactive: boolean,
) => {
  const where: Prisma.BrandWhereInput = {
    ...(UUID_REGEX.test(identifier) ? { id: identifier } : { slug: identifier }),
    ...(!canViewInactive && { isActive: true }),
  };

  const brand = await prisma.brand.findFirst({
    where,
    select: brandSelect,
  });

  if (!brand) {
    throw new ApiError(HTTP_STATUS.NOT_FOUND, "Brand not found.");
  }

  return brand;
};

export const updateBrand = async (id: string, input: UpdateBrandInput) => {
  const existing = await prisma.brand.findUnique({
    where: { id },
    select: { id: true, slug: true },
  });

  if (!existing) {
    throw new ApiError(HTTP_STATUS.NOT_FOUND, "Brand not found.");
  }

  if (input.slug && input.slug !== existing.slug) {
    const slugConflict = await prisma.brand.findUnique({
      where: { slug: input.slug },
      select: { id: true },
    });
    if (slugConflict) {
      throw new ApiError(
        HTTP_STATUS.CONFLICT,
        "A brand with this slug already exists.",
      );
    }
  }

  const updated = await prisma.brand.update({
    where: { id },
    data: {
      ...(input.name !== undefined && { name: input.name }),
      ...(input.slug !== undefined && { slug: input.slug }),
      ...(input.description !== undefined && { description: input.description }),
      ...(input.logo !== undefined && { logo: input.logo }),
      ...(input.logoPublicId !== undefined && {
        logoPublicId: input.logoPublicId,
      }),
      ...(input.isActive !== undefined && { isActive: input.isActive }),
    },
    select: brandSelect,
  });
  await cacheInvalidatePrefixes(["brands:", "products:"]);
  return updated;
};

export const deleteBrand = async (id: string): Promise<void> => {
  const existing = await prisma.brand.findUnique({
    where: { id },
    select: { id: true },
  });

  if (!existing) {
    throw new ApiError(HTTP_STATUS.NOT_FOUND, "Brand not found.");
  }

  await prisma.brand.delete({ where: { id } });
  await cacheInvalidatePrefixes(["brands:", "products:"]);
};
