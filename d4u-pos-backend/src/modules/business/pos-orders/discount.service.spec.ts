import * as bcrypt from 'bcryptjs';
import { DiscountService } from './discount.service';
import { PricingService } from './pricing.service';
import { PosOrdersService } from './pos-orders.service';

const keyHash = bcrypt.hashSync('OWNER-KEY-1', 4);
const users: Record<string, any> = {
  cashier: { id: 1, name: 'Cash', store_id: 5, status: 'ACTIVE', hashedPin: '1111', phone: '0301', role: { name: 'Cashier' } },
  manager: { id: 2, name: 'Mgr', store_id: 5, status: 'ACTIVE', hashedPin: '2222', phone: '0302', role: { name: 'Manager' } },
  other: { id: 3, name: 'Far', store_id: 9, status: 'ACTIVE', hashedPin: '3333', phone: '0303', role: { name: 'Manager' } },
};

function service(discountKeyHash: string | null = keyHash) {
  const prisma: any = {
    user: {
      findUnique: jest.fn(({ where }: any) =>
        Promise.resolve(Object.values(users).find((u) => u.id === where.id || u.phone === where.phone) ?? null),
      ),
    },
    cmsSettings: { findUnique: jest.fn().mockResolvedValue({ discountKeyHash }) },
    discountApproval: { create: jest.fn().mockResolvedValue({ id: 'appr-1' }) },
  };
  return { prisma, svc: new DiscountService(prisma) };
}
const asCashier = { sub: 1, active_store_id: 5 };
const asManager = { sub: 2, active_store_id: 5 };
const body = { store_id: 5, percent: 10, discount_key: 'OWNER-KEY-1' };

describe('DiscountService.approve', () => {
  it('a logged-in manager with the owner key gets an approval', async () => {
    const { svc, prisma } = service();
    await expect(svc.approve(asManager, body)).resolves.toMatchObject({ approval_id: 'appr-1', percent: 10 });
    expect(prisma.discountApproval.create.mock.calls[0][0].data).toEqual({ store_id: 5, percent: 10, approved_by: 2, cashier_id: 2 });
  });

  it('a cashier needs a manager of this branch as well as the key', async () => {
    const { svc } = service();
    await expect(svc.approve(asCashier, body)).rejects.toThrow('Only a manager');
    await expect(svc.approve(asCashier, { ...body, manager_phone: '0302', manager_pin: 'bad' })).rejects.toThrow('Only a manager');
    await expect(svc.approve(asCashier, { ...body, manager_phone: '0303', manager_pin: '3333' })).rejects.toThrow('Only a manager');
    await expect(svc.approve(asCashier, { ...body, manager_phone: '0302', manager_pin: '2222' })).resolves.toMatchObject({ success: true });
  });

  it('rejects a wrong key, a missing key and a waiter terminal', async () => {
    await expect(service().svc.approve(asManager, { ...body, discount_key: 'nope' })).rejects.toThrow('Wrong discount key');
    await expect(service(null).svc.approve(asManager, body)).rejects.toThrow('not set a discount key');
    await expect(service().svc.approve({ sub: 'terminal-session-1', active_store_id: 5 }, body)).rejects.toThrow('cannot give discounts');
  });
});

describe('manual and promotional discount pricing', () => {
  const campaign = {
    id: 1, title: 'Promo', campaign_type: 'PERCENTAGE', discount_pct: 20, published_pos: true, published_web: false,
    target_products: [{ id: 10 }], target_categories: [],
  };
  const prisma: any = {
    cmsSettings: { findUnique: jest.fn().mockResolvedValue({ tax_percentage: 10, module_loyalty_enabled: false }) },
  };
  const pricing = new PricingService(prisma, {} as any, { getCoreActiveCampaigns: jest.fn().mockResolvedValue([campaign]) } as any);
  const items = [
    { product_id: 10, price: 500, quantity: 1 },
    { product_id: 11, price: 300, quantity: 1 },
  ];

  it('applies the set promo % by itself and the manual % only to the other lines', async () => {
    const r = await pricing.calculatePricing({ store_id: 5, items, channel: 'pos', manualDiscountPercent: 10 });
    expect(r.promotionDiscount).toBe(100);
    expect(r.manualDiscount).toBe(30);
    expect(r.discount).toBe(130);
    expect(r.tax).toBe(67);
    expect(r.total).toBe(737);
  });

  it('a campaign not published to the channel does not change that channel', async () => {
    const r = await pricing.calculatePricing({ store_id: 5, items, channel: 'web' });
    expect(r.discount).toBe(0);
  });
});

describe('approval use in createOrder', () => {
  const svcWith = (row: any) => {
    const prisma: any = { discountApproval: { findUnique: jest.fn().mockResolvedValue(row) } };
    return new (PosOrdersService as any)(prisma, {}, {}, {}, {}, {});
  };
  const good = { store_id: 5, cashier_id: 1, used_at: null, createdAt: new Date(), percent: 10 };

  it.each([
    ['unknown', null],
    ['used', { ...good, used_at: new Date() }],
    ['other branch', { ...good, store_id: 9 }],
    ['other cashier', { ...good, cashier_id: 8 }],
    ['expired', { ...good, createdAt: new Date(Date.now() - 31 * 60 * 1000) }],
  ])('refuses an %s approval', async (_name, row) => {
    await expect((svcWith(row) as any).findUsableApproval('x', 5, 1)).rejects.toThrow('invalid or expired');
  });
});
