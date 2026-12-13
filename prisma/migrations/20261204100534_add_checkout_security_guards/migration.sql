-- AlterTable
ALTER TABLE "checkout_sessions" ADD COLUMN     "initiatedIp" TEXT,
ADD COLUMN     "lastOtpSentIp" TEXT,
ADD COLUMN     "otpChannel" "OtpChannel" NOT NULL DEFAULT 'EMAIL',
ADD COLUMN     "otpResendCount" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "store_settings" ADD COLUMN     "blockTorTraffic" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "checkoutOtpChannel" "OtpChannel" NOT NULL DEFAULT 'EMAIL',
ADD COLUMN     "maxCodOrderAmount" DECIMAL(12,2),
ADD COLUMN     "maxOrderQuantity" INTEGER NOT NULL DEFAULT 10,
ADD COLUMN     "maxOtpResendsPerSession" INTEGER NOT NULL DEFAULT 3;
