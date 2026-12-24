import { HTTP_STATUS } from "../../constants/http-status.constants.js";
import { Prisma, ProductStatus } from "../../generated/prisma/client.js";
import { cacheGetOrSet, cacheInvalidatePrefixes } from "../../lib/cache.js";
import { prisma } from "../../lib/prisma.js";
import { ApiError } from "../../utils/ApiError.js";
import { buildPaginationMeta, parsePagination } from "../../utils/pagination.js";
import { slugify, UUID_REGEX } from "../../utils/slug.js";
import {
  CreateCategoryInput,
  ListCategoriesQuery,
  UpdateCategoryInput,
} from "./category.validation.js";

const categorySelect = {
  id: true,
  name: true,
  slug: true,
  description: true,
  image: true,
  imagePublicId: true,
  parentId: true,
  sortOrder: true,
  isActive: true,
  metaTitle: true,
  metaDescription: true,
  createdAt: true,
  updatedAt: true,
  _count: {
    select: {
      products: true,
      children: true,
    },
  },
} as const;

const ensureValidParent = async (
  parentId: string,
  categoryId?: string,
): Promise<void> => {
  if (categoryId && parentId === categoryId) {
    throw new ApiError(
      HTTP_STATUS.BAD_REQUEST,
      "A category cannot be its own parent.",
    );
  }

  let currentId: string | null = parentId;
  const visited = new Set<string>(categoryId ? [categoryId] : []);

  // Walk ancestor chain to verify existence and prevent circular hierarchies.
  while (currentId) {
    if (visited.has(currentId)) {
      throw new ApiError(
        HTTP_STATUS.BAD_REQUEST,
        "Circular category hierarchy is not allowed.",
      );
    }
    visited.add(currentId);

    const ancestor: { id: string; parentId: string | null } | null =
      await prisma.category.findUnique({
        where: { id: currentId },
        select: { id: true, parentId: true },
      });

    if (!ancestor) {
      throw new ApiError(
        HTTP_STATUS.NOT_FOUND,
        "Parent category not found.",
      );
    }

    currentId = ancestor.parentId;
  }
};

export const createCategory = async (input: CreateCategoryInput) => {
  const resolvedSlug = input.slug ?? slugify(input.name);
  if (resolvedSlug.length < 2) {
    throw new ApiError(
      HTTP_STATUS.BAD_REQUEST,
      "Could not derive a valid slug from category name. Please provide a slug.",
    );
  }

  if (input.parentId) {
    await ensureValidParent(input.parentId);
  }

  const existingSlug = await prisma.category.findUnique({
    where: { slug: resolvedSlug },
    select: { id: true },
  });

  if (existingSlug) {
    throw new ApiError(
      HTTP_STATUS.CONFLICT,
      "A category with this slug already exists.",
    );
  }

  const created = await prisma.category.create({
    data: {
      name: input.name,
      slug: resolvedSlug,
      description: input.description,
      image: input.image,
      imagePublicId: input.imagePublicId,
      parentId: input.parentId ?? null,
      sortOrder: input.sortOrder ?? 0,
      isActive: input.isActive ?? true,
      metaTitle: input.metaTitle ?? null,
      metaDescription: input.metaDescription ?? null,
    },
    select: categorySelect,
  });
  await cacheInvalidatePrefixes(["categories:", "products:"]);
  return created;
};

export const listCategories = async (
  query: ListCategoriesQuery,
  canViewInactive: boolean,
) => {
  const execute = async () => {
    const { page, limit, skip } = parsePagination(query.page, query.limit);

    const where: Prisma.CategoryWhereInput = {
      ...(!(canViewInactive && query.includeInactive) && { isActive: true }),
      ...(query.parentId !== undefined && {
        parentId: query.parentId === "null" ? null : query.parentId,
      }),
      ...(query.search && {
        OR: [
          { name: { contains: query.search, mode: "insensitive" } },
          { slug: { contains: query.search, mode: "insensitive" } },
        ],
      }),
    };

    const productCountFilter = canViewInactive
      ? true
      : { where: { status: ProductStatus.ACTIVE } };

    const [rawItems, total] = await Promise.all([
      prisma.category.findMany({
        where,
        select: {
          ...categorySelect,
          _count: {
            select: {
              products: productCountFilter,
              children: true,
            },
          },
          parent: {
            select: { id: true, name: true, slug: true },
          },
          children: {
            where: canViewInactive ? undefined : { isActive: true },
            select: {
              _count: {
                select: {
                  products: productCountFilter,
                },
              },
            },
          },
        },
        orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
        skip,
        take: limit,
      }),
      prisma.category.count({ where }),
    ]);

    const items = rawItems.map(({ children, ...cat }) => {
      const childrenProducts = children.reduce(
        (sum, child) => sum + child._count.products,
        0,
      );
      return {
        ...cat,
        _count: {
          ...cat._count,
          products: cat._count.products + childrenProducts,
        },
      };
    });

    return {
      items,
      meta: buildPaginationMeta(page, limit, total),
    };
  };

  if (canViewInactive) {
    return execute();
  }
  const cacheKey = `categories:public:${JSON.stringify(query)}`;
  return cacheGetOrSet(cacheKey, 90, execute);
};

export const getCategoryByIdentifier = async (
  identifier: string,
  canViewInactive: boolean,
) => {
  const where: Prisma.CategoryWhereInput = {
    ...(UUID_REGEX.test(identifier) ? { id: identifier } : { slug: identifier }),
    ...(!canViewInactive && { isActive: true }),
  };

  const productCountFilter = canViewInactive
    ? true
    : { where: { status: ProductStatus.ACTIVE } };

  const category = await prisma.category.findFirst({
    where,
    select: {
      ...categorySelect,
      _count: {
        select: {
          products: productCountFilter,
          children: true,
        },
      },
      parent: {
        select: { id: true, name: true, slug: true },
      },
      children: {
        where: canViewInactive ? undefined : { isActive: true },
        select: {
          id: true,
          name: true,
          slug: true,
          image: true,
          sortOrder: true,
          isActive: true,
          _count: {
            select: {
              products: productCountFilter,
            },
          },
        },
        orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
      },
    },
  });

  if (!category) {
    throw new ApiError(HTTP_STATUS.NOT_FOUND, "Category not found.");
  }

  const childrenProducts = category.children.reduce(
    (sum, child) => sum + child._count.products,
    0,
  );

  return {
    ...category,
    _count: {
      ...category._count,
      products: category._count.products + childrenProducts,
    },
  };
};

export const updateCategory = async (
  id: string,
  input: UpdateCategoryInput,
) => {
  const existing = await prisma.category.findUnique({
    where: { id },
    select: { id: true, slug: true },
  });

  if (!existing) {
    throw new ApiError(HTTP_STATUS.NOT_FOUND, "Category not found.");
  }

  if (input.parentId) {
    await ensureValidParent(input.parentId, id);
  }

  if (input.slug && input.slug !== existing.slug) {
    const slugConflict = await prisma.category.findUnique({
      where: { slug: input.slug },
      select: { id: true },
    });
    if (slugConflict) {
      throw new ApiError(
        HTTP_STATUS.CONFLICT,
        "A category with this slug already exists.",
      );
    }
  }

  const updated = await prisma.category.update({
    where: { id },
    data: {
      ...(input.name !== undefined && { name: input.name }),
      ...(input.slug !== undefined && { slug: input.slug }),
      ...(input.description !== undefined && { description: input.description }),
      ...(input.image !== undefined && { image: input.image }),
      ...(input.imagePublicId !== undefined && {
        imagePublicId: input.imagePublicId,
      }),
      ...(input.parentId !== undefined && { parentId: input.parentId }),
      ...(input.sortOrder !== undefined && { sortOrder: input.sortOrder }),
      ...(input.isActive !== undefined && { isActive: input.isActive }),
      ...(input.metaTitle !== undefined && { metaTitle: input.metaTitle }),
      ...(input.metaDescription !== undefined && {
        metaDescription: input.metaDescription,
      }),
    },
    select: categorySelect,
  });
  await cacheInvalidatePrefixes(["categories:", "products:"]);
  return updated;
};

export const deleteCategory = async (id: string): Promise<void> => {
  const category = await prisma.category.findUnique({
    where: { id },
    select: {
      id: true,
      _count: {
        select: {
          children: true,
          products: true,
        },
      },
    },
  });

  if (!category) {
    throw new ApiError(HTTP_STATUS.NOT_FOUND, "Category not found.");
  }

  if (category._count.children > 0) {
    throw new ApiError(
      HTTP_STATUS.CONFLICT,
      "Cannot delete a category that has subcategories.",
    );
  }

  if (category._count.products > 0) {
    throw new ApiError(
      HTTP_STATUS.CONFLICT,
      "Cannot delete a category that still has products.",
    );
  }

  await prisma.category.delete({ where: { id } });
  await cacheInvalidatePrefixes(["categories:", "products:"]);
};
