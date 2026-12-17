import { BadRequestException, ConflictException } from '@nestjs/common';
import { consumeCoupon, evaluateCoupon, generateCouponCode, normalizeCouponCode, CouponLike } from './coupon.util';

const base: CouponLike = {
  id: 1, code: 'D4U-ABCD-2345', status: 'ACTIVE', discount_type: 'PERCENT', discount_value: 10,
  max_discount_amount: null, min_order_amount: 0, max_uses: 1, used_count: 0, valid_from: null, valid_until: null,
};

describe('coupon.util', () => {
  it('generates readable, unambiguous, unique codes', () => {
    const codes = new Set(Array.from({ length: 500 }, () => generateCouponCode()));
    expect(codes.size).toBe(500);
    codes.forEach((c) => expect(c).toMatch(/^D4U-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/));
  });

  describe('normalizeCouponCode (QR scan and typed input resolve to the same code)', () => {
    it.each([
      ['D4U-ABCD-2345', 'D4U-ABCD-2345'],
      ['  d4u-abcd-2345 ', 'D4U-ABCD-2345'],
      ['d4uabcd2345', 'D4U-ABCD-2345'],
      ['D4U ABCD 2345', 'D4U-ABCD-2345'],
      ['https://pos.example.com/redeem?code=d4u-abcd-2345&x=1', 'D4U-ABCD-2345'],
    ])('%s -> %s', (input, expected) => expect(normalizeCouponCode(input)).toBe(expected));
  });

  describe('evaluateCoupon', () => {
    it('percent discount', () => expect(evaluateCoupon(base, 1000)).toBe(100));
    it('percent capped by max_discount_amount', () =>
      expect(evaluateCoupon({ ...base, discount_value: 50, max_discount_amount: 200 }, 1000)).toBe(200));
    it('fixed discount never exceeds the eligible amount', () =>
      expect(evaluateCoupon({ ...base, discount_type: 'FIXED', discount_value: 500 }, 300)).toBe(300));
    it.each([
      ['disabled', { status: 'DISABLED' }],
      ['not yet valid', { valid_from: new Date(Date.now() + 86_400_000) }],
      ['expired', { valid_until: new Date(Date.now() - 1000) }],
      ['used up', { used_count: 1 }],
      ['below minimum order', { min_order_amount: 5000 }],
    ])('rejects %s', (_n, patch) => {
      expect(() => evaluateCoupon({ ...base, ...(patch as any) }, 1000)).toThrow(BadRequestException);
    });
    it('rejects when no eligible (non-promoted) amount is left', () =>
      expect(() => evaluateCoupon(base, 0)).toThrow(/already have a promotion/));
  });

  describe('consumeCoupon (atomic)', () => {
    const tx = (claimed: any[]) => ({
      $queryRaw: jest.fn().mockResolvedValue(claimed),
      couponRedemption: { create: jest.fn().mockResolvedValue({}) },
    });
    it('records a redemption when the claim wins', async () => {
      const t = tx([{ id: 1 }]);
      await consumeCoupon(t, { couponId: 1, discount: 100, storeId: 3, orderId: 9 });
      expect(t.couponRedemption.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ coupon_id: 1, order_id: 9, store_id: 3, discount_amount: 100 }),
      });
    });
    it('throws Conflict (order rolls back) when someone else took the last use', async () => {
      const t = tx([]);
      await expect(consumeCoupon(t, { couponId: 1, discount: 100, storeId: 3, orderId: 9 })).rejects.toBeInstanceOf(ConflictException);
      expect(t.couponRedemption.create).not.toHaveBeenCalled();
    });
  });
});
