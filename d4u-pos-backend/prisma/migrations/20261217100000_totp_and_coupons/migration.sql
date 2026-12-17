-- Google Authenticator (TOTP) columns on User. Additive, all nullable/defaulted.
ALTER TABLE "User" ADD COLUMN "totp_secret" TEXT,
ADD COLUMN "totp_enabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "totp_enabled_at" TIMESTAMP(3),
ADD COLUMN "totp_last_step" INTEGER,
ADD COLUMN "totp_recovery_hashes" JSONB;

-- CreateTable
CREATE TABLE "Coupon" (
    "id" SERIAL NOT NULL,
    "brand_id" INTEGER NOT NULL,
    "code" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "discount_type" TEXT NOT NULL DEFAULT 'PERCENT',
    "discount_value" DOUBLE PRECISION NOT NULL,
    "max_discount_amount" DOUBLE PRECISION,
    "min_order_amount" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "max_uses" INTEGER NOT NULL DEFAULT 1,
    "used_count" INTEGER NOT NULL DEFAULT 0,
    "valid_from" TIMESTAMP(3),
    "valid_until" TIMESTAMP(3),
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "created_by" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Coupon_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CouponRedemption" (
    "id" SERIAL NOT NULL,
    "coupon_id" INTEGER NOT NULL,
    "order_id" INTEGER,
    "online_order_id" INTEGER,
    "store_id" INTEGER NOT NULL,
    "redeemed_by" INTEGER,
    "discount_amount" DOUBLE PRECISION NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CouponRedemption_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Coupon_brand_id_code_key" ON "Coupon"("brand_id", "code");
CREATE INDEX "Coupon_brand_id_status_idx" ON "Coupon"("brand_id", "status");
CREATE UNIQUE INDEX "CouponRedemption_order_id_key" ON "CouponRedemption"("order_id");
CREATE UNIQUE INDEX "CouponRedemption_online_order_id_key" ON "CouponRedemption"("online_order_id");
CREATE INDEX "CouponRedemption_coupon_id_idx" ON "CouponRedemption"("coupon_id");

-- AddForeignKey
ALTER TABLE "Coupon" ADD CONSTRAINT "Coupon_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "Brand"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CouponRedemption" ADD CONSTRAINT "CouponRedemption_coupon_id_fkey" FOREIGN KEY ("coupon_id") REFERENCES "Coupon"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
