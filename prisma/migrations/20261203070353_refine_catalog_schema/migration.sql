/*
  Warnings:

  - You are about to drop the column `isActive` on the `products` table. All the data in the column will be lost.

*/
-- CreateEnum
CREATE TYPE "ProductStatus" AS ENUM ('DRAFT', 'ACTIVE', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "FulfillmentType" AS ENUM ('IN_HOUSE', 'SUPPLIER', 'HYBRID');

-- DropIndex
DROP INDEX "categories_isActive_idx";

-- DropIndex
DROP INDEX "products_isActive_isFeatured_idx";

-- AlterTable
ALTER TABLE "brands" ADD COLUMN     "logoPublicId" TEXT;

-- AlterTable
ALTER TABLE "categories" ADD COLUMN     "imagePublicId" TEXT,
ADD COLUMN     "parentId" UUID,
ADD COLUMN     "sortOrder" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "inventories" ADD COLUMN     "trackInventory" BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE "product_images" ADD COLUMN     "publicId" TEXT;

-- AlterTable
ALTER TABLE "product_variants" ADD COLUMN     "costPrice" DECIMAL(12,2);

-- AlterTable
ALTER TABLE "products" DROP COLUMN "isActive",
ADD COLUMN     "fulfillmentType" "FulfillmentType" NOT NULL DEFAULT 'SUPPLIER',
ADD COLUMN     "status" "ProductStatus" NOT NULL DEFAULT 'DRAFT';

-- CreateIndex
CREATE INDEX "categories_parentId_idx" ON "categories"("parentId");

-- CreateIndex
CREATE INDEX "categories_isActive_sortOrder_idx" ON "categories"("isActive", "sortOrder");

-- CreateIndex
CREATE INDEX "products_status_isFeatured_idx" ON "products"("status", "isFeatured");

-- CreateIndex
CREATE INDEX "products_name_idx" ON "products"("name");

-- AddForeignKey
ALTER TABLE "categories" ADD CONSTRAINT "categories_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "categories"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
