import {
  FulfillmentType,
  MediaType,
  Prisma,
  ProductStatus,
} from "../generated/prisma/client.js";
import { cacheInvalidatePrefixes } from "../lib/cache.js";
import { prisma } from "../lib/prisma.js";
import { slugify } from "../utils/slug.js";
import {
  classifyGadgetSubcategory,
  fetchMohasagorJson,
  getMohasagorCredentials,
  isTechOrWatchProduct,
  MOHASAGOR_PAGE_DELAY_MS,
  MohasagorProduct,
  MohasagorProductPageResponse,
  sleep,
} from "./mohasagor-client.js";

function parseArgs() {
  const args = process.argv.slice(2);
  const dryRun = args.includes("--dry-run");
  const limitArg = args.find((a) => a.startsWith("--limit="));
  const markupArg = args.find((a) => a.startsWith("--markup="));
  const limit = limitArg ? Math.max(1, Number(limitArg.split("=")[1]) || 0) : null;
  const markup = markupArg
    ? Math.max(1.05, Number(markupArg.split("=")[1]) || 1.3)
    : 1.3;
  return { dryRun, limit, markup };
}

function buildSellingPrice(
  suggestedPrice: number,
  wholesalePrice: number,
  markup: number,
): { price: number; compareAtPrice: number | null } {
  const safeCost = Math.max(1, Math.round(wholesalePrice));
  const rawSelling =
    suggestedPrice > safeCost
      ? Math.round(suggestedPrice)
      : Math.ceil((safeCost * markup) / 10) * 10;
  const compareAtPrice = Math.ceil((rawSelling * 1.15) / 10) * 10;
  return {
    price: rawSelling,
    compareAtPrice: compareAtPrice > rawSelling ? compareAtPrice : null,
  };
}

function collectProductImages(product: MohasagorProduct): string[] {
  const seen = new Set<string>();
  const urls: string[] = [];
  if (product.thumbnail_img?.startsWith("http")) {
    seen.add(product.thumbnail_img);
    urls.push(product.thumbnail_img);
  }
  for (const img of product.product_images ?? []) {
    if (img.product_image?.startsWith("http") && !seen.has(img.product_image)) {
      seen.add(img.product_image);
      urls.push(img.product_image);
    }
  }
  return urls;
}

async function ensureParentTechCategory(): Promise<string> {
  const existing = await prisma.category.findFirst({
    where: {
      OR: [{ slug: "electronics-tech" }, { name: "Electronics & Tech" }],
    },
    select: { id: true },
  });
  if (existing) return existing.id;

  const created = await prisma.category.create({
    data: {
      name: "Electronics & Tech",
      slug: "electronics-tech",
      description: "Smart gadgets, audio, power, and everyday tech hardware",
      isActive: true,
      sortOrder: 1,
    },
    select: { id: true },
  });
  return created.id;
}

async function ensureCategoryId(
  name: string,
  slug: string,
  parentId: string,
  cache: Map<string, string>,
): Promise<string> {
  const cached = cache.get(slug);
  if (cached) return cached;

  const existing = await prisma.category.findFirst({
    where: { OR: [{ slug }, { name }] },
    select: { id: true },
  });
  if (existing) {
    cache.set(slug, existing.id);
    return existing.id;
  }

  const created = await prisma.category.create({
    data: {
      name,
      slug,
      parentId,
      isActive: true,
    },
    select: { id: true },
  });
  cache.set(slug, created.id);
  return created.id;
}

async function buildUniqueProductSlug(baseName: string, code: number): Promise<string> {
  const baseSlug = slugify(baseName) || `product-${code}`;
  const existing = await prisma.product.findUnique({
    where: { slug: baseSlug },
    select: { id: true },
  });
  if (!existing) return baseSlug;
  return `${baseSlug}-${code}`;
}

async function run() {
  const { dryRun, limit, markup } = parseArgs();
  const creds = getMohasagorCredentials();

  console.log(
    `[Mohasagor Import] Starting (${dryRun ? "DRY RUN" : "LIVE"}, limit=${limit ?? "ALL"}, fallbackMarkup=${markup}x)...`,
  );

  const firstPage = await fetchMohasagorJson<MohasagorProductPageResponse>(
    "/api/reseller/product?page=1",
    creds,
  );

  const lastPage = firstPage.last_page || 1;
  console.log(
    `[Mohasagor Import] Catalog has ${firstPage.total} total products across ${lastPage} pages.`,
  );

  const gadgetProducts: MohasagorProduct[] = [];
  let scannedCount = 0;
  let skippedUnavailable = 0;
  let skippedNonGadget = 0;

  const collectFromPage = (items: MohasagorProduct[]) => {
    for (const item of items) {
      scannedCount += 1;
      if (!isTechOrWatchProduct(item)) {
        skippedNonGadget += 1;
        continue;
      }
      if (item.status !== "active" || (!item.in_stock && !item.available)) {
        skippedUnavailable += 1;
        continue;
      }
      gadgetProducts.push(item);
    }
  };

  collectFromPage(firstPage.products ?? []);

  for (let page = 2; page <= lastPage; page += 1) {
    if (limit && gadgetProducts.length >= limit) break;
    await sleep(MOHASAGOR_PAGE_DELAY_MS);
    const res = await fetchMohasagorJson<MohasagorProductPageResponse>(
      `/api/reseller/product?page=${page}`,
      creds,
    );
    collectFromPage(res.products ?? []);
    if (page % 5 === 0 || page === lastPage) {
      console.log(
        `[Mohasagor Import] Scanned page ${page}/${lastPage} — matched ${gadgetProducts.length} active/in-stock gadgets & watches (scanned=${scannedCount}, unavailable=${skippedUnavailable}, nonGadget=${skippedNonGadget}).`,
      );
    }
  }

  const targetItems = limit ? gadgetProducts.slice(0, limit) : gadgetProducts;
  console.log(
    `[Mohasagor Import] Ready to process ${targetItems.length} Gadgets & Electronics products.`,
  );

  if (dryRun) {
    const counts = new Map<string, number>();
    for (const item of targetItems) {
      const cat = classifyGadgetSubcategory(item.name);
      counts.set(cat.name, (counts.get(cat.name) ?? 0) + 1);
    }
    console.log("[Mohasagor Import] Dry-run category breakdown:");
    for (const [catName, count] of counts.entries()) {
      console.log(`  - ${catName}: ${count}`);
    }
    return;
  }

  const parentTechId = await ensureParentTechCategory();
  const categoryCache = new Map<string, string>();

  let createdCount = 0;
  let skippedCount = 0;

  for (const item of targetItems) {
    const sku = `MHS-${item.product_code}`;
    const existingVariant = await prisma.productVariant.findUnique({
      where: { sku },
      select: { id: true },
    });
    if (existingVariant) {
      skippedCount += 1;
      continue;
    }

    const subcat = classifyGadgetSubcategory(item.name);
    const categoryId = await ensureCategoryId(
      subcat.name,
      subcat.slug,
      parentTechId,
      categoryCache,
    );
    const slug = await buildUniqueProductSlug(item.name, item.product_code);
    const imageUrls = collectProductImages(item);
    const { price, compareAtPrice } = buildSellingPrice(
      item.price,
      item.sale_price,
      markup,
    );
    const plainDesc = (item.details ?? "").trim();

    await prisma.product.create({
      data: {
        name: item.name.trim(),
        slug,
        shortDescription: plainDesc ? plainDesc.slice(0, 240) : null,
        description: item.details_html?.trim() || plainDesc || null,
        status: ProductStatus.ACTIVE,
        fulfillmentType: FulfillmentType.SUPPLIER,
        isFeatured: false,
        categoryId,
        ogImage: imageUrls[0] ?? null,
        images: {
          create: imageUrls.map((url, idx) => ({
            url,
            mediaType: MediaType.IMAGE,
            altText: item.name.trim(),
            sortOrder: idx,
            isPrimary: idx === 0,
          })),
        },
        variants: {
          create: {
            name: "Standard",
            sku,
            price: new Prisma.Decimal(price),
            compareAtPrice: compareAtPrice
              ? new Prisma.Decimal(compareAtPrice)
              : null,
            costPrice: new Prisma.Decimal(Math.max(0, item.sale_price)),
            image: imageUrls[0] ?? null,
            isDefault: true,
            isActive: true,
            inventory: {
              create: {
                quantity: 10,
                lowStockThreshold: 3,
                trackInventory: true,
                allowBackorder: false,
              },
            },
          },
        },
      },
    });

    createdCount += 1;
    if (createdCount % 25 === 0) {
      console.log(`[Mohasagor Import] Imported ${createdCount} products...`);
    }
  }

  await cacheInvalidatePrefixes(["products:", "categories:"]);
  console.log(
    `[Mohasagor Import] Completed! Created=${createdCount}, Skipped(already exists)=${skippedCount}.`,
  );
}

run()
  .catch((err) => {
    console.error("[Mohasagor Import] Fatal error:", err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
    process.exit();
  });
