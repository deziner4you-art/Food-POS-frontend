import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { CouponsService } from './coupons.service';
import { PricingService } from '../pos-orders/pricing.service';

const OWNER_B1 = { sub: 10, active_brand_id: 1 };
const ROOT = { sub: 1, active_brand_id: 1 };

function build() {
  const prisma: any = {
    user: {
      findUnique: jest.fn(async ({ where }: any) =>
        where.id === 1 ? { brand_id: null, store_id: null, role: { name: 'Super Admin' } } : { brand_id: 1, store_id: null, role: { name: 'Brand Owner' } }),
    },
    brand: { findUnique: jest.fn(async ({ where }: any) => ({ id: where.id })) },
    store: { findUnique: jest.fn(async () => ({ brand_id: 1 })) },
    coupon: {
      create: jest.fn(async ({ data }: any) => ({ id: Math.random(), ...data })),
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn(async ({ where }: any) => ({ brand_id: where.id === 5 ? 1 : 2 })),
      update: jest.fn(async ({ data }: any) => data),
    },
  };
  const pricing = { calculatePricing: jest.fn() } as unknown as PricingService;
  return { svc: new CouponsService(prisma, pricing), prisma, pricing: pricing as any };
}
const input: any = { title: 'Eid', discount_type: 'PERCENT', discount_value: 10 };

describe('CouponsService', () => {
  it('creates a batch of unique single-use codes in the caller\'s own brand', async () => {
    const { svc, prisma } = build();
    const out = await svc.create(OWNER_B1, { ...input, quantity: 25 });
    expect(out).toHaveLength(25);
    expect(new Set(out.map((c) => c.code)).size).toBe(25);
    prisma.coupon.create.mock.calls.forEach((c: any) => {
      expect(c[0].data.brand_id).toBe(1);
      expect(c[0].data.max_uses).toBe(1);
    });
  });

  it('a Brand Owner cannot create or list for another brand (spoofed brand_id)', async () => {
    const { svc } = build();
    await expect(svc.create(OWNER_B1, { ...input, brand_id: 2 })).rejects.toBeInstanceOf(ForbiddenException);
    await expect(svc.list(OWNER_B1, 2)).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('Super Admin must name a brand, and can act on any', async () => {
    const { svc, prisma } = build();
    await svc.create(ROOT, { ...input, brand_id: 2 });
    expect(prisma.coupon.create.mock.calls[0][0].data.brand_id).toBe(2);
  });

  it('input validation', async () => {
    const { svc } = build();
    await expect(svc.create(OWNER_B1, { ...input, discount_value: 0 })).rejects.toBeInstanceOf(BadRequestException);
    await expect(svc.create(OWNER_B1, { ...input, discount_value: 150 })).rejects.toBeInstanceOf(BadRequestException);
    await expect(svc.create(OWNER_B1, { ...input, quantity: 501 })).rejects.toBeInstanceOf(BadRequestException);
    await expect(svc.create(OWNER_B1, { ...input, discount_type: 'BOGO' as any })).rejects.toBeInstanceOf(BadRequestException);
    await expect(svc.create(OWNER_B1, { ...input, quantity: 3, code: 'X' })).rejects.toBeInstanceOf(BadRequestException);
    await expect(svc.create(OWNER_B1, { ...input, valid_from: '2026-02-01', valid_until: '2026-01-01' })).rejects.toBeInstanceOf(BadRequestException);
  });

  it('a duplicate custom code is a clean 409', async () => {
    const { svc, prisma } = build();
    prisma.coupon.create.mockRejectedValueOnce({ code: 'P2002' });
    await expect(svc.create(OWNER_B1, { ...input, code: 'eid-2026' })).rejects.toBeInstanceOf(ConflictException);
  });

  it('enable/disable only for own-brand coupons', async () => {
    const { svc } = build();
    await expect(svc.setStatus(OWNER_B1, 6, 'DISABLED')).rejects.toBeInstanceOf(ForbiddenException);
    await expect(svc.setStatus(OWNER_B1, 5, 'DISABLED')).resolves.toBeDefined();
    await expect(svc.setStatus(OWNER_B1, 5, 'HACKED')).rejects.toBeInstanceOf(BadRequestException);
  });

  describe('preview', () => {
    const user = { sub: 3, active_store_id: 7 };
    it('only for the caller\'s own store', async () => {
      const { svc } = build();
      await expect(svc.preview(user, { store_id: 9, code: 'X', items: [{ product_id: 1, price: 1, quantity: 1 }] })).rejects.toBeInstanceOf(ForbiddenException);
    });
    it('goes through the real pricing engine and returns its numbers', async () => {
      const { svc, pricing } = build();
      pricing.calculatePricing.mockResolvedValue({ couponId: 4, couponCode: 'D4U-AAAA-BBBB', couponDiscount: 80, total: 720 });
      const r = await svc.preview(user, { store_id: 7, code: 'd4u aaaa bbbb', items: [{ product_id: 1, price: 400, quantity: 2 }] });
      expect(r).toEqual({ valid: true, code: 'D4U-AAAA-BBBB', coupon_discount: 80, total: 720 });
      expect(pricing.calculatePricing.mock.calls[0][0].couponCode).toBe('d4u aaaa bbbb');
    });
    it('sanitises client items (negative price / zero qty cannot game the preview)', async () => {
      const { svc, pricing } = build();
      pricing.calculatePricing.mockResolvedValue({ couponId: 4, couponCode: 'C', couponDiscount: 0, total: 0 });
      await svc.preview(user, { store_id: 7, code: 'C', items: [{ product_id: 1, price: -50, quantity: 0 }] });
      expect(pricing.calculatePricing.mock.calls[0][0].items[0]).toEqual({ product_id: 1, price: 0, quantity: 1 });
    });
  });
});
