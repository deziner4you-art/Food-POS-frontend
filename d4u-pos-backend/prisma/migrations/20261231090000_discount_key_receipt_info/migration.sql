-- Additive only: owner discount key, receipt footer, manual discount audit.
ALTER TABLE "CmsSettings" ADD COLUMN "discountKeyHash" TEXT;
ALTER TABLE "CmsSettings" ADD COLUMN "receiptFooter" TEXT;
ALTER TABLE "Order" ADD COLUMN "manual_discount" DOUBLE PRECISION NOT NULL DEFAULT 0;
ALTER TABLE "Order" ADD COLUMN "discount_approved_by" INTEGER;

CREATE TABLE "DiscountApproval" (
    "id" TEXT NOT NULL,
    "store_id" INTEGER NOT NULL,
    "percent" DOUBLE PRECISION NOT NULL,
    "approved_by" INTEGER NOT NULL,
    "cashier_id" INTEGER NOT NULL,
    "order_id" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "used_at" TIMESTAMP(3),
    CONSTRAINT "DiscountApproval_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "DiscountApproval_order_id_key" ON "DiscountApproval"("order_id");
CREATE INDEX "DiscountApproval_store_id_createdAt_idx" ON "DiscountApproval"("store_id", "createdAt");
