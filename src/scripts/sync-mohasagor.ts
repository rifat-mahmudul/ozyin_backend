import { Prisma } from "../generated/prisma/client.js";
import { cacheInvalidatePrefixes } from "../lib/cache.js";
import { prisma } from "../lib/prisma.js";
import {
  fetchMohasagorJson,
  getMohasagorCredentials,
  MOHASAGOR_PAGE_DELAY_MS,
  MohasagorAvailabilityResponse,
  sleep,
} from "./mohasagor-client.js";

async function run() {
  const creds = getMohasagorCredentials();

  const variants = await prisma.productVariant.findMany({
    where: { sku: { startsWith: "MHS-" } },
    select: {
      id: true,
      sku: true,
      inventory: { select: { id: true, quantity: true } },
    },
  });

  if (variants.length === 0) {
    console.log("[Mohasagor Sync] No MHS-* products found to sync.");
    return;
  }

  const byCode = new Map<number, (typeof variants)[number]>();
  const codes: number[] = [];
  for (const v of variants) {
    const code = Number(v.sku.replace("MHS-", ""));
    if (Number.isInteger(code) && code > 0) {
      byCode.set(code, v);
      codes.push(code);
    }
  }

  console.log(`[Mohasagor Sync] Checking availability for ${codes.length} products...`);
  let updated = 0;

  for (let i = 0; i < codes.length; i += 100) {
    if (i > 0) await sleep(MOHASAGOR_PAGE_DELAY_MS);
    const batch = codes.slice(i, i + 100);
    const res = await fetchMohasagorJson<MohasagorAvailabilityResponse>(
      `/api/reseller/product/availability?codes=${batch.join(",")}`,
      creds,
    );

    for (const item of res.data ?? []) {
      const variant = byCode.get(item.product_code);
      if (!variant) continue;

      const isAvailable =
        item.available && item.in_stock && item.status === "active";
      const nextQty = isAvailable ? 10 : 0;

      await prisma.productVariant.update({
        where: { id: variant.id },
        data: {
          costPrice: new Prisma.Decimal(Math.max(0, item.your_price)),
          ...(variant.inventory && {
            inventory: {
              update: {
                quantity: nextQty,
              },
            },
          }),
        },
      });
      updated += 1;
    }
  }

  await cacheInvalidatePrefixes(["products:", "categories:"]);
  console.log(`[Mohasagor Sync] Synced ${updated} variants.`);
}

run()
  .catch((err) => {
    console.error("[Mohasagor Sync] Fatal error:", err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
    process.exit();
  });
