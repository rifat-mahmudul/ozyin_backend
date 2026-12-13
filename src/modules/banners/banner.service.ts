import { HTTP_STATUS } from "../../constants/http-status.constants.js";
import { BannerSlot, Prisma, ProductStatus } from "../../generated/prisma/client.js";
import { cacheGetOrSet, cacheInvalidatePrefix } from "../../lib/cache.js";
import { logger } from "../../lib/logger.js";
import { prisma } from "../../lib/prisma.js";
import { ApiError } from "../../utils/ApiError.js";
import {
  AuditActor,
  recordAuditLog,
} from "../audit-logs/audit-log.service.js";
import { mediaService } from "../media/media.service.js";
import type {
  CreateBannerInput,
  ListBannersQuery,
  UpdateBannerInput,
} from "./banner.validation.js";

const BANNERS_CACHE_PREFIX = "banners:";
const PUBLIC_BANNERS_KEY = "banners:public";

const bannerSelect = {
  id: true,
  slot: true,
  title: true,
  imageUrl: true,
  imagePublicId: true,
  productId: true,
  sortOrder: true,
  isActive: true,
  createdAt: true,
  updatedAt: true,
  product: {
    select: {
      id: true,
      name: true,
      slug: true,
      status: true,
      images: {
        where: { isPrimary: true },
        take: 1,
        select: { url: true },
      },
      variants: {
        where: { isActive: true },
        orderBy: [{ isDefault: "desc" }, { price: "asc" }],
        take: 1,
        select: { price: true },
      },
    },
  },
} satisfies Prisma.HeroBannerSelect;

type LoadedBanner = Prisma.HeroBannerGetPayload<{
  select: typeof bannerSelect;
}>;

const formatBanner = (banner: LoadedBanner) => ({
  id: banner.id,
  slot: banner.slot,
  title: banner.title,
  imageUrl: banner.imageUrl,
  imagePublicId: banner.imagePublicId,
  productId: banner.productId,
  sortOrder: banner.sortOrder,
  isActive: banner.isActive,
  createdAt: banner.createdAt,
  updatedAt: banner.updatedAt,
  product: {
    id: banner.product.id,
    name: banner.product.name,
    slug: banner.product.slug,
    status: banner.product.status,
    thumbnailUrl: banner.product.images[0]?.url ?? null,
    minPrice: banner.product.variants[0]?.price
      ? banner.product.variants[0].price.toFixed(2)
      : null,
  },
});

const safeDeleteMedia = async (publicId: string | null | undefined) => {
  if (!publicId) return;
  try {
    await mediaService.deleteImage(publicId, "image");
  } catch (err) {
    logger.warn({ err, publicId }, "Failed to delete replaced/removed banner media.");
  }
};

export const getPublicHeroBanners = async () => {
  return cacheGetOrSet(PUBLIC_BANNERS_KEY, 60, async () => {
    const banners = await prisma.heroBanner.findMany({
      where: {
        isActive: true,
        product: { status: ProductStatus.ACTIVE },
      },
      orderBy: [{ slot: "asc" }, { sortOrder: "asc" }, { createdAt: "desc" }],
      select: bannerSelect,
    });

    const formatted = banners.map(formatBanner);

    return {
      banners: formatted,
      slots: {
        main: formatted.filter((b) => b.slot === BannerSlot.MAIN),
        sideTop: formatted.filter((b) => b.slot === BannerSlot.SIDE_TOP),
        sideBottom: formatted.filter((b) => b.slot === BannerSlot.SIDE_BOTTOM),
      },
    };
  });
};

export const listBannersAdmin = async (query: ListBannersQuery) => {
  const where: Prisma.HeroBannerWhereInput = {
    ...(query.slot ? { slot: query.slot } : {}),
    ...(query.isActive !== undefined
      ? { isActive: query.isActive === "true" }
      : {}),
  };

  const rows = await prisma.heroBanner.findMany({
    where,
    orderBy: [{ slot: "asc" }, { sortOrder: "asc" }, { createdAt: "desc" }],
    select: bannerSelect,
  });

  return rows.map(formatBanner);
};

export const createBannerAdmin = async (
  input: CreateBannerInput,
  actor?: AuditActor | null,
  ipAddress?: string | null,
) => {
  const product = await prisma.product.findUnique({
    where: { id: input.productId },
    select: { id: true, name: true },
  });

  if (!product) {
    throw new ApiError(HTTP_STATUS.NOT_FOUND, "Selected product was not found.");
  }

  const created = await prisma.heroBanner.create({
    data: {
      slot: input.slot,
      title: input.title || null,
      imageUrl: input.imageUrl,
      imagePublicId: input.imagePublicId || null,
      productId: input.productId,
      sortOrder: input.sortOrder,
      isActive: input.isActive,
    },
    select: bannerSelect,
  });

  await cacheInvalidatePrefix(BANNERS_CACHE_PREFIX);
  await recordAuditLog({
    actor,
    ipAddress,
    action: "HERO_BANNER_CREATED",
    entityType: "HeroBanner",
    entityId: created.id,
    summary: `Created ${created.slot} hero banner linked to ${product.name}`,
  });

  return formatBanner(created);
};

export const updateBannerAdmin = async (
  id: string,
  input: UpdateBannerInput,
  actor?: AuditActor | null,
  ipAddress?: string | null,
) => {
  const existing = await prisma.heroBanner.findUnique({
    where: { id },
    select: { id: true, imagePublicId: true },
  });

  if (!existing) {
    throw new ApiError(HTTP_STATUS.NOT_FOUND, "Hero banner not found.");
  }

  if (input.productId) {
    const product = await prisma.product.findUnique({
      where: { id: input.productId },
      select: { id: true },
    });
    if (!product) {
      throw new ApiError(HTTP_STATUS.NOT_FOUND, "Selected product was not found.");
    }
  }

  const updated = await prisma.heroBanner.update({
    where: { id },
    data: {
      ...(input.slot !== undefined ? { slot: input.slot } : {}),
      ...(input.title !== undefined ? { title: input.title || null } : {}),
      ...(input.imageUrl !== undefined ? { imageUrl: input.imageUrl } : {}),
      ...(input.imagePublicId !== undefined
        ? { imagePublicId: input.imagePublicId || null }
        : {}),
      ...(input.productId !== undefined ? { productId: input.productId } : {}),
      ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {}),
      ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
    },
    select: bannerSelect,
  });

  if (
    input.imagePublicId !== undefined &&
    existing.imagePublicId &&
    existing.imagePublicId !== updated.imagePublicId
  ) {
    await safeDeleteMedia(existing.imagePublicId);
  }

  await cacheInvalidatePrefix(BANNERS_CACHE_PREFIX);
  await recordAuditLog({
    actor,
    ipAddress,
    action: "HERO_BANNER_UPDATED",
    entityType: "HeroBanner",
    entityId: updated.id,
    summary: `Updated hero banner ${updated.id} (${updated.slot})`,
  });

  return formatBanner(updated);
};

export const deleteBannerAdmin = async (
  id: string,
  actor?: AuditActor | null,
  ipAddress?: string | null,
) => {
  const existing = await prisma.heroBanner.findUnique({
    where: { id },
    select: { id: true, slot: true, imagePublicId: true },
  });

  if (!existing) {
    throw new ApiError(HTTP_STATUS.NOT_FOUND, "Hero banner not found.");
  }

  await prisma.heroBanner.delete({ where: { id } });
  await safeDeleteMedia(existing.imagePublicId);
  await cacheInvalidatePrefix(BANNERS_CACHE_PREFIX);

  await recordAuditLog({
    actor,
    ipAddress,
    action: "HERO_BANNER_DELETED",
    entityType: "HeroBanner",
    entityId: existing.id,
    summary: `Deleted ${existing.slot} hero banner ${existing.id}`,
  });
};
