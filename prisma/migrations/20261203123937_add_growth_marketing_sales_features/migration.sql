-- CreateEnum
CREATE TYPE "BundleDiscountType" AS ENUM ('PERCENTAGE', 'FIXED_AMOUNT');

-- AlterTable
ALTER TABLE "carts" ADD COLUMN     "recoveryWhatsAppSentAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "checkout_sessions" ADD COLUMN     "bundleDiscount" DECIMAL(12,2) NOT NULL DEFAULT 0.00,
ADD COLUMN     "bundleId" UUID,
ADD COLUMN     "bundleName" TEXT,
ADD COLUMN     "recoveryWhatsAppSentAt" TIMESTAMP(3),
ADD COLUMN     "referrerUrl" TEXT,
ADD COLUMN     "utmCampaign" TEXT,
ADD COLUMN     "utmMedium" TEXT,
ADD COLUMN     "utmSource" TEXT;

-- AlterTable
ALTER TABLE "order_items" ADD COLUMN     "flashSaleId" UUID;

-- AlterTable
ALTER TABLE "orders" ADD COLUMN     "bundleId" UUID,
ADD COLUMN     "bundleName" TEXT,
ADD COLUMN     "referrerUrl" TEXT,
ADD COLUMN     "utmCampaign" TEXT,
ADD COLUMN     "utmMedium" TEXT,
ADD COLUMN     "utmSource" TEXT;

-- AlterTable
ALTER TABLE "store_settings" ADD COLUMN     "freeDeliveryThreshold" DECIMAL(12,2);

-- CreateTable
CREATE TABLE "product_bundles" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "description" TEXT,
    "badgeText" TEXT,
    "discountType" "BundleDiscountType" NOT NULL DEFAULT 'PERCENTAGE',
    "discountValue" DECIMAL(12,2) NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "startsAt" TIMESTAMP(3),
    "endsAt" TIMESTAMP(3),
    "priority" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "product_bundles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "bundle_items" (
    "id" UUID NOT NULL,
    "bundleId" UUID NOT NULL,
    "variantId" UUID NOT NULL,
    "quantity" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "bundle_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "flash_sales" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "description" TEXT,
    "bannerText" TEXT,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3) NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "flash_sales_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "flash_sale_items" (
    "id" UUID NOT NULL,
    "flashSaleId" UUID NOT NULL,
    "variantId" UUID NOT NULL,
    "salePrice" DECIMAL(12,2) NOT NULL,
    "maxQtyPerOrder" INTEGER,
    "stockCap" INTEGER,
    "soldCount" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "flash_sale_items_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "product_bundles_slug_key" ON "product_bundles"("slug");

-- CreateIndex
CREATE INDEX "product_bundles_isActive_priority_idx" ON "product_bundles"("isActive", "priority");

-- CreateIndex
CREATE INDEX "bundle_items_variantId_idx" ON "bundle_items"("variantId");

-- CreateIndex
CREATE UNIQUE INDEX "bundle_items_bundleId_variantId_key" ON "bundle_items"("bundleId", "variantId");

-- CreateIndex
CREATE UNIQUE INDEX "flash_sales_slug_key" ON "flash_sales"("slug");

-- CreateIndex
CREATE INDEX "flash_sales_isActive_startsAt_endsAt_idx" ON "flash_sales"("isActive", "startsAt", "endsAt");

-- CreateIndex
CREATE INDEX "flash_sale_items_variantId_idx" ON "flash_sale_items"("variantId");

-- CreateIndex
CREATE UNIQUE INDEX "flash_sale_items_flashSaleId_variantId_key" ON "flash_sale_items"("flashSaleId", "variantId");

-- CreateIndex
CREATE INDEX "order_items_flashSaleId_idx" ON "order_items"("flashSaleId");

-- CreateIndex
CREATE INDEX "orders_utmSource_createdAt_idx" ON "orders"("utmSource", "createdAt");

-- CreateIndex
CREATE INDEX "orders_utmCampaign_createdAt_idx" ON "orders"("utmCampaign", "createdAt");

-- CreateIndex
CREATE INDEX "orders_bundleId_idx" ON "orders"("bundleId");

-- AddForeignKey
ALTER TABLE "checkout_sessions" ADD CONSTRAINT "checkout_sessions_bundleId_fkey" FOREIGN KEY ("bundleId") REFERENCES "product_bundles"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "orders" ADD CONSTRAINT "orders_bundleId_fkey" FOREIGN KEY ("bundleId") REFERENCES "product_bundles"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_flashSaleId_fkey" FOREIGN KEY ("flashSaleId") REFERENCES "flash_sales"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bundle_items" ADD CONSTRAINT "bundle_items_bundleId_fkey" FOREIGN KEY ("bundleId") REFERENCES "product_bundles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bundle_items" ADD CONSTRAINT "bundle_items_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "product_variants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "flash_sale_items" ADD CONSTRAINT "flash_sale_items_flashSaleId_fkey" FOREIGN KEY ("flashSaleId") REFERENCES "flash_sales"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "flash_sale_items" ADD CONSTRAINT "flash_sale_items_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "product_variants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
