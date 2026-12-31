import { BadRequestException, ConflictException } from '@nestjs/common';
import { randomBytes } from 'crypto';

// No 0/O/1/I so a printed/typed code is never ambiguous.
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/** Human-readable code: D4U-XXXX-XXXX. The QR code encodes exactly this string. */
export function generateCouponCode(prefix = 'D4U'): string {
  const pick = (n: number) => Array.from(randomBytes(n), (b) => ALPHABET[b % ALPHABET.length]).join('');
  return `${prefix}-${pick(4)}-${pick(4)}`;
}

/**
 * Accepts whatever a scanner or a human produced: stray spaces, lowercase,
 * missing dashes, or a scanned URL/`code=` payload. Returns the canonical form.
 */
export function normalizeCouponCode(input: string): string {
  let v = String(input ?? '').trim();
  const m = v.match(/[?&]code=([^&#\s]+)/i);
  if (m) v = decodeURIComponent(m[1]);
  v = v.toUpperCase().replace(/[^A-Z0-9]/g, '');
  // re-insert dashes for the standard PREFIX-XXXX-XXXX shape (3+4+4)
  if (v.length === 11) return `${v.slice(0, 3)}-${v.slice(3, 7)}-${v.slice(7)}`;
  return v;
}

export interface CouponLike {
  id: number;
  code: string;
  status: string;
  discount_type: string;
  discount_value: number;
  max_discount_amount: number | null;
  min_order_amount: number;
  max_uses: number;
  used_count: number;
  valid_from: Date | null;
  valid_until: Date | null;
}

/** Validates a coupon against an eligible subtotal; returns the discount or throws a clear 400. */
export function evaluateCoupon(coupon: CouponLike, eligibleSubtotal: number, now = new Date()): number {
  if (coupon.status !== 'ACTIVE') throw new BadRequestException('This coupon is disabled.');
  if (coupon.valid_from && now < coupon.valid_from) throw new BadRequestException('This coupon is not valid yet.');
  if (coupon.valid_until && now > coupon.valid_until) throw new BadRequestException('This coupon has expired.');
  if (coupon.used_count >= coupon.max_uses) throw new BadRequestException('This coupon has already been used.');
  if (eligibleSubtotal <= 0) {
    throw new BadRequestException('Coupons cannot be combined with items that already have a promotion.');
  }
  if (eligibleSubtotal < coupon.min_order_amount) {
    throw new BadRequestException(`Minimum order of Rs. ${coupon.min_order_amount} required for this coupon.`);
  }
  let discount =
    coupon.discount_type === 'FIXED'
      ? coupon.discount_value
      : (eligibleSubtotal * coupon.discount_value) / 100;
  if (coupon.discount_type !== 'FIXED' && coupon.max_discount_amount != null) {
    discount = Math.min(discount, coupon.max_discount_amount);
  }
  discount = Math.min(discount, eligibleSubtotal); // never more than the eligible amount
  return Math.round(discount * 100) / 100;
}

/**
 * Atomically consumes one use inside the order transaction. The guarded
 * updateMany makes two simultaneous redemptions of a single-use coupon
 * impossible: exactly one wins, the other rolls its whole order back.
 */
export async function consumeCoupon(
  tx: any,
  args: {
    couponId: number;
    discount: number;
    storeId: number;
    redeemedBy?: number | null;
    orderId?: number;
    onlineOrderId?: number;
  },
) {
  const claimed = await tx.$queryRaw`
    UPDATE "Coupon" SET "used_count" = "used_count" + 1, "updatedAt" = NOW()
    WHERE "id" = ${args.couponId} AND "status" = 'ACTIVE' AND "used_count" < "max_uses"
    RETURNING "id"`;
  if (!Array.isArray(claimed) || claimed.length !== 1) {
    throw new ConflictException('This coupon has just been used. Please remove it and try again.');
  }
  await tx.couponRedemption.create({
    data: {
      coupon_id: args.couponId,
      order_id: args.orderId ?? null,
      online_order_id: args.onlineOrderId ?? null,
      store_id: args.storeId,
      redeemed_by: args.redeemedBy ?? null,
      discount_amount: args.discount,
    },
  });
}

/** Gives the use back when the order it was spent on is cancelled or voided. Safe to call twice. */
export async function releaseCoupon(db: any, args: { orderId?: number; onlineOrderId?: number }) {
  const where = args.orderId ? { order_id: args.orderId } : { online_order_id: args.onlineOrderId };
  const redemption = await db.couponRedemption?.findUnique({ where });
  if (!redemption) return;
  const { count } = await db.couponRedemption.deleteMany({ where: { id: redemption.id } });
  if (count !== 1) return;
  await db.coupon.updateMany({
    where: { id: redemption.coupon_id, used_count: { gt: 0 } },
    data: { used_count: { decrement: 1 } },
  });
}
