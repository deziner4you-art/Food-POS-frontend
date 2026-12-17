import { BadRequestException } from '@nestjs/common';
import { PricingService } from './pricing.service';

// Coupon behaviour inside the real pricing engine.
function build(opts: { campaigns?: any[]; coupon?: any | null; loyalty?: number } = {}) {
  const prisma: any = {
    store: { findUnique: jest.fn().mockResolvedValue({ brand_id: 1 }) },
    coupon: { findUnique: jest.fn().mockResolvedValue(opts.coupon === undefined ? coupon() : opts.coupon) },
    cmsSettings: { findUnique: jest.fn().mockResolvedValue({ tax_percentage: 0, loyalty_point_value: 1, module_loyalty_enabled: true, delivery_fee: 0 }) },
    customer: { findUnique: jest.fn().mockResolvedValue({ loyalty_points: opts.loyalty ?? 0 }) },
  };
  const campaignResolver: any = { getCoreActiveCampaigns: jest.fn().mockResolvedValue(opts.campaigns ?? []) };
  return { svc: new PricingService(prisma, {} as any, campaignResolver), prisma };
}
const coupon = (p: any = {}) => ({
  id: 7, code: 'D4U-AAAA-BBBB', status: 'ACTIVE', discount_type: 'PERCENT', discount_value: 10,
  max_discount_amount: null, min_order_amount: 0, max_uses: 1, used_count: 0, valid_from: null, valid_until: null, ...p,
});
const cart = [{ product_id: 1, price: 500, quantity: 2 }]; // 1000

describe('PricingService - coupons', () => {
  it('applies a % coupon to total, discount and attribution fields', async () => {
    const { svc } = build();
    const r = await svc.calculatePricing({ store_id: 1, items: cart, couponCode: 'd4u aaaa bbbb', orderType: 'OTHER' });
    expect(r.couponId).toBe(7);
    expect(r.couponDiscount).toBe(100);
    expect(r.discount).toBe(100);
    expect(r.total).toBe(900);
    expect(r.promotionDiscount).toBe(0); // campaign attribution stays campaign-only
  });

  it('looks the code up inside the STORE\'s brand only', async () => {
    const { svc, prisma } = build();
    await svc.calculatePricing({ store_id: 1, items: cart, couponCode: 'D4U-AAAA-BBBB', orderType: 'OTHER' });
    expect(prisma.coupon.findUnique).toHaveBeenCalledWith({ where: { brand_id_code: { brand_id: 1, code: 'D4U-AAAA-BBBB' } } });
  });

  it('unknown code -> 400, order is not silently priced without it', async () => {
    const { svc } = build({ coupon: null });
    await expect(svc.calculatePricing({ store_id: 1, items: cart, couponCode: 'NOPE', orderType: 'OTHER' })).rejects.toBeInstanceOf(BadRequestException);
  });

  it('used-up / expired coupons are rejected', async () => {
    await expect(build({ coupon: coupon({ used_count: 1 }) }).svc.calculatePricing({ store_id: 1, items: cart, couponCode: 'X', orderType: 'OTHER' })).rejects.toThrow(/already been used/);
    await expect(build({ coupon: coupon({ valid_until: new Date(Date.now() - 1000) }) }).svc.calculatePricing({ store_id: 1, items: cart, couponCode: 'X', orderType: 'OTHER' })).rejects.toThrow(/expired/);
  });

  it('does not stack on an item that already has a company promotion', async () => {
    const campaign = {
      id: 1, title: '20% off', campaign_type: 'PERCENTAGE', discount_pct: 20, priority: 1, allow_stacking: false,
      target_products: [{ id: 1 }], target_categories: [], bundle_products: [],
    };
    const { svc } = build({ campaigns: [campaign] });
    await expect(svc.calculatePricing({ store_id: 1, items: cart, couponCode: 'X', orderType: 'OTHER' })).rejects.toThrow(/already have a promotion/);
  });

  it('coupon + loyalty together can never discount more than the eligible subtotal', async () => {
    const { svc } = build({ coupon: coupon({ discount_value: 90 }), loyalty: 100000 });
    const r = await svc.calculatePricing({ store_id: 1, items: cart, couponCode: 'X', orderType: 'OTHER', customer_id: 5, pointsToRedeem: 100000 });
    expect(r.couponDiscount).toBe(900);
    expect(r.couponDiscount + r.loyaltyDiscount).toBeLessThanOrEqual(1000);
    expect(r.total).toBeGreaterThanOrEqual(0);
  });

  it('CAMP-xx legacy references are still just recorded, never hit the coupon table', async () => {
    const { svc, prisma } = build();
    await svc.calculatePricing({ store_id: 1, items: cart, couponCode: 'CAMP-3', orderType: 'OTHER' });
    expect(prisma.coupon.findUnique).not.toHaveBeenCalled();
  });
});
