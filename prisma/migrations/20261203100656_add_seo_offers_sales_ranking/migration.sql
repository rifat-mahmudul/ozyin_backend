-- CreateEnum
CREATE TYPE "OfferDiscountType" AS ENUM ('NONE', 'PERCENTAGE', 'FIXED');

-- AlterTable
ALTER TABLE "categories" ADD COLUMN     "metaDescription" TEXT,
ADD COLUMN     "metaTitle" TEXT;

-- AlterTable
ALTER TABLE "checkout_sessions" ADD COLUMN     "freeDeliveryApplied" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "offerId" UUID,
ADD COLUMN     "offerTitle" TEXT;

-- AlterTable
ALTER TABLE "orders" ADD COLUMN     "freeDeliveryApplied" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "offerId" UUID,
ADD COLUMN     "offerTitle" TEXT;

-- AlterTable
ALTER TABLE "products" ADD COLUMN     "metaDescription" TEXT,
ADD COLUMN     "metaKeywords" TEXT,
ADD COLUMN     "metaTitle" TEXT,
ADD COLUMN     "ogImage" TEXT,
ADD COLUMN     "salesCount" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "offers" (
    "id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "subtitle" TEXT,
    "badgeText" TEXT,
    "popupTitle" TEXT,
    "popupDescription" TEXT,
    "popupImage" TEXT,
    "popupImagePublicId" TEXT,
    "ctaText" TEXT,
    "ctaUrl" TEXT,
    "showPopup" BOOLEAN NOT NULL DEFAULT false,
    "firstOrderOnly" BOOLEAN NOT NULL DEFAULT false,
    "autoApply" BOOLEAN NOT NULL DEFAULT true,
    "discountType" "OfferDiscountType" NOT NULL DEFAULT 'NONE',
    "discountValue" DECIMAL(12,2) NOT NULL DEFAULT 0.00,
    "maxDiscountAmount" DECIMAL(12,2),
    "freeDelivery" BOOLEAN NOT NULL DEFAULT false,
    "minOrderAmount" DECIMAL(12,2),
    "usageLimit" INTEGER,
    "usedCount" INTEGER NOT NULL DEFAULT 0,
    "priority" INTEGER NOT NULL DEFAULT 0,
    "startsAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3),
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "offers_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "offers_isActive_autoApply_priority_idx" ON "offers"("isActive", "autoApply", "priority");

-- CreateIndex
CREATE INDEX "offers_isActive_showPopup_expiresAt_idx" ON "offers"("isActive", "showPopup", "expiresAt");

-- CreateIndex
CREATE INDEX "products_status_salesCount_idx" ON "products"("status", "salesCount" DESC);

-- AddForeignKey
ALTER TABLE "checkout_sessions" ADD CONSTRAINT "checkout_sessions_offerId_fkey" FOREIGN KEY ("offerId") REFERENCES "offers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "orders" ADD CONSTRAINT "orders_offerId_fkey" FOREIGN KEY ("offerId") REFERENCES "offers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Enable PostgreSQL trigram & full-text search indexes for fast product search
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE INDEX "products_name_trgm_idx" ON "products" USING GIN ("name" gin_trgm_ops);
CREATE INDEX "products_fts_idx" ON "products" USING GIN (
  (
    setweight(to_tsvector('simple', coalesce("name", '')), 'A') ||
    setweight(to_tsvector('simple', coalesce("shortDescription", '')), 'B') ||
    setweight(to_tsvector('simple', coalesce("description", '')), 'C')
  )
);
