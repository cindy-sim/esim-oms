-- CreateEnum
CREATE TYPE "Channel" AS ENUM ('WEBSITE', 'SHOPEE_MY', 'LAZADA_MY');

-- CreateEnum
CREATE TYPE "PackType" AS ENUM ('DAILY_PACK', 'DATA_PACK');

-- CreateEnum
CREATE TYPE "OrderStatus" AS ENUM ('PENDING', 'PROCESSING', 'PARTIALLY_FULFILLED', 'FULFILLED', 'FAILED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "EsimUnitStatus" AS ENUM ('PENDING_ORDER', 'ORDERED', 'DELIVERED', 'FAILED', 'REVOKED');

-- CreateEnum
CREATE TYPE "RefundReason" AS ENUM ('PRE_ACTIVATION', 'POST_ACTIVATION', 'PARTIAL_CANCELLATION', 'FULFILLMENT_FAILED');

-- CreateEnum
CREATE TYPE "RefundStatus" AS ENUM ('PENDING_PROVIDER_CREDIT', 'COMPLETED');

-- CreateTable
CREATE TABLE "SystemConfig" (
    "id" TEXT NOT NULL DEFAULT 'default',
    "usdToMyrRate" DECIMAL(10,4) NOT NULL DEFAULT 4.0000,
    "defaultMarkup" DECIMAL(10,4) NOT NULL DEFAULT 1.5000,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SystemConfig_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProviderProduct" (
    "id" TEXT NOT NULL,
    "providerProductCode" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "countryCode" TEXT NOT NULL,
    "countryName" TEXT NOT NULL,
    "countryCodes" TEXT[],
    "packType" "PackType" NOT NULL,
    "dataAllowanceMb" INTEGER,
    "dataLabel" TEXT NOT NULL,
    "isUnlimited" BOOLEAN NOT NULL DEFAULT false,
    "validityDays" INTEGER NOT NULL,
    "netPriceUsd" DECIMAL(12,4) NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "dropReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProviderProduct_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ChannelListing" (
    "id" TEXT NOT NULL,
    "channel" "Channel" NOT NULL,
    "externalListingId" TEXT,
    "title" TEXT NOT NULL,
    "countryCode" TEXT NOT NULL,
    "packType" "PackType" NOT NULL,
    "tier1Name" TEXT NOT NULL,
    "tier2Name" TEXT,
    "minPriceMyr" DECIMAL(12,2) NOT NULL,
    "maxPriceMyr" DECIMAL(12,2) NOT NULL,
    "priceRatio" DECIMAL(10,4) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ChannelListing_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ListingVariation" (
    "id" TEXT NOT NULL,
    "listingId" TEXT NOT NULL,
    "providerProductId" TEXT NOT NULL,
    "channel" "Channel" NOT NULL,
    "externalSkuId" TEXT,
    "tier1Value" TEXT NOT NULL,
    "tier2Value" TEXT NOT NULL DEFAULT '',
    "overridePriceMyr" DECIMAL(12,2),
    "effectivePriceMyr" DECIMAL(12,2) NOT NULL,
    "lastPushedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ListingVariation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Order" (
    "id" TEXT NOT NULL,
    "channel" "Channel" NOT NULL,
    "externalOrderId" TEXT NOT NULL,
    "buyerName" TEXT,
    "buyerEmail" TEXT,
    "status" "OrderStatus" NOT NULL DEFAULT 'PENDING',
    "fxRateSnapshot" DECIMAL(10,4) NOT NULL,
    "grossAmountMyr" DECIMAL(12,2) NOT NULL,
    "channelFeeMyr" DECIMAL(12,2) NOT NULL DEFAULT 0.00,
    "netChannelPayoutMyr" DECIMAL(12,2) NOT NULL,
    "payoutSource" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Order_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OrderItem" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "listingVariationId" TEXT NOT NULL,
    "providerProductId" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "unitPriceMyr" DECIMAL(12,2) NOT NULL,
    "unitCostUsd" DECIMAL(12,4) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OrderItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EsimUnit" (
    "id" TEXT NOT NULL,
    "orderItemId" TEXT NOT NULL,
    "unitIndex" INTEGER NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "channelOrderNo" TEXT NOT NULL,
    "providerOrderNo" TEXT,
    "status" "EsimUnitStatus" NOT NULL DEFAULT 'PENDING_ORDER',
    "iccid" TEXT,
    "lpaString" TEXT,
    "qrCodeUrl" TEXT,
    "latestActivationTime" TIMESTAMP(3),
    "profileState" TEXT,
    "installedAt" TIMESTAMP(3),
    "providerOrderStatus" TEXT,
    "costUsd" DECIMAL(12,4) NOT NULL,
    "deliveredAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "failureReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EsimUnit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Refund" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "externalRefundId" TEXT,
    "reason" "RefundReason" NOT NULL,
    "status" "RefundStatus" NOT NULL DEFAULT 'PENDING_PROVIDER_CREDIT',
    "buyerRefundMyr" DECIMAL(12,2) NOT NULL,
    "providerCreditUsd" DECIMAL(12,4) NOT NULL DEFAULT 0.0000,
    "providerCreditMyr" DECIMAL(12,2) NOT NULL DEFAULT 0.00,
    "fxRateUsed" DECIMAL(10,4) NOT NULL,
    "adminNotes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Refund_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RefundUnit" (
    "id" TEXT NOT NULL,
    "refundId" TEXT NOT NULL,
    "esimUnitId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RefundUnit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WebhookEvent" (
    "id" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "processedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WebhookEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ProviderProduct_providerProductCode_key" ON "ProviderProduct"("providerProductCode");

-- CreateIndex
CREATE INDEX "ProviderProduct_countryCode_packType_idx" ON "ProviderProduct"("countryCode", "packType");

-- CreateIndex
CREATE INDEX "ChannelListing_channel_countryCode_packType_idx" ON "ChannelListing"("channel", "countryCode", "packType");

-- CreateIndex
CREATE UNIQUE INDEX "ChannelListing_channel_externalListingId_key" ON "ChannelListing"("channel", "externalListingId");

-- CreateIndex
CREATE INDEX "ListingVariation_channel_externalSkuId_idx" ON "ListingVariation"("channel", "externalSkuId");

-- CreateIndex
CREATE UNIQUE INDEX "ListingVariation_channel_providerProductId_key" ON "ListingVariation"("channel", "providerProductId");

-- CreateIndex
CREATE UNIQUE INDEX "ListingVariation_listingId_tier1Value_tier2Value_key" ON "ListingVariation"("listingId", "tier1Value", "tier2Value");

-- CreateIndex
CREATE INDEX "Order_createdAt_channel_idx" ON "Order"("createdAt", "channel");

-- CreateIndex
CREATE UNIQUE INDEX "Order_channel_externalOrderId_key" ON "Order"("channel", "externalOrderId");

-- CreateIndex
CREATE INDEX "OrderItem_orderId_idx" ON "OrderItem"("orderId");

-- CreateIndex
CREATE UNIQUE INDEX "EsimUnit_idempotencyKey_key" ON "EsimUnit"("idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "EsimUnit_channelOrderNo_key" ON "EsimUnit"("channelOrderNo");

-- CreateIndex
CREATE UNIQUE INDEX "EsimUnit_providerOrderNo_key" ON "EsimUnit"("providerOrderNo");

-- CreateIndex
CREATE INDEX "EsimUnit_status_idx" ON "EsimUnit"("status");

-- CreateIndex
CREATE INDEX "EsimUnit_iccid_idx" ON "EsimUnit"("iccid");

-- CreateIndex
CREATE UNIQUE INDEX "EsimUnit_orderItemId_unitIndex_key" ON "EsimUnit"("orderItemId", "unitIndex");

-- CreateIndex
CREATE INDEX "Refund_orderId_idx" ON "Refund"("orderId");

-- CreateIndex
CREATE UNIQUE INDEX "Refund_orderId_externalRefundId_key" ON "Refund"("orderId", "externalRefundId");

-- CreateIndex
CREATE UNIQUE INDEX "RefundUnit_esimUnitId_key" ON "RefundUnit"("esimUnitId");

-- CreateIndex
CREATE INDEX "WebhookEvent_source_eventType_idx" ON "WebhookEvent"("source", "eventType");

-- CreateIndex
CREATE UNIQUE INDEX "WebhookEvent_source_eventId_key" ON "WebhookEvent"("source", "eventId");

-- AddForeignKey
ALTER TABLE "ListingVariation" ADD CONSTRAINT "ListingVariation_listingId_fkey" FOREIGN KEY ("listingId") REFERENCES "ChannelListing"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ListingVariation" ADD CONSTRAINT "ListingVariation_providerProductId_fkey" FOREIGN KEY ("providerProductId") REFERENCES "ProviderProduct"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderItem" ADD CONSTRAINT "OrderItem_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderItem" ADD CONSTRAINT "OrderItem_listingVariationId_fkey" FOREIGN KEY ("listingVariationId") REFERENCES "ListingVariation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderItem" ADD CONSTRAINT "OrderItem_providerProductId_fkey" FOREIGN KEY ("providerProductId") REFERENCES "ProviderProduct"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EsimUnit" ADD CONSTRAINT "EsimUnit_orderItemId_fkey" FOREIGN KEY ("orderItemId") REFERENCES "OrderItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Refund" ADD CONSTRAINT "Refund_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RefundUnit" ADD CONSTRAINT "RefundUnit_refundId_fkey" FOREIGN KEY ("refundId") REFERENCES "Refund"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RefundUnit" ADD CONSTRAINT "RefundUnit_esimUnitId_fkey" FOREIGN KEY ("esimUnitId") REFERENCES "EsimUnit"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
