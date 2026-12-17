import { Test } from '@nestjs/testing';
import { ForbiddenException } from '@nestjs/common';
import { MarketingService } from './marketing.service';
import { PrismaService } from '../../../database/prisma/prisma.service';
import { AppGateway } from '../../../app.gateway';
import { PricingService } from '../pos-orders/pricing.service';
import { SubscriptionService } from '../../core/subscription/subscription.service';
import { CampaignResolverService } from '../pos-orders/campaign-resolver.service';

// Tenant-isolation regression tests: a Brand Owner of brand 1 must never read
// or mutate marketing data that belongs to brand 2.
describe('MarketingService - tenant isolation', () => {
  let service: MarketingService;
  let prisma: any;

  const OWNER_B1 = { sub: 10, active_brand_id: 1 };
  const ROOT = { sub: 1, active_brand_id: 1 };

  beforeEach(async () => {
    prisma = {
      user: {
        findUnique: jest.fn(async ({ where }: any) =>
          where.id === 1
            ? { brand_id: null, store_id: null, role: { name: 'Super Admin' } }
            : { brand_id: 1, store_id: null, role: { name: 'Brand Owner' } },
        ),
      },
      brand: { findUnique: jest.fn(async ({ where }: any) => ({ id: where.id })) },
      store: { findUnique: jest.fn(), count: jest.fn() },
      marketingCampaign: {
        findUnique: jest.fn(async ({ where }: any) => ({ id: where.id, brand_id: where.id === 500 ? 1 : 2, target_stores: [] })),
        update: jest.fn().mockResolvedValue({ target_stores: [] }),
        count: jest.fn().mockResolvedValue(0),
      },
      campaignAuditLog: { create: jest.fn().mockResolvedValue({}) },
      campaignAnalytics: { findMany: jest.fn().mockResolvedValue([]) },
      order: {
        findMany: jest.fn().mockResolvedValue([]),
        aggregate: jest.fn().mockResolvedValue({ _count: { _all: 0 }, _avg: { total_amount: 0 } }),
      },
      scheduledDiscount: {
        findUnique: jest.fn(async ({ where }: any) => ({ brand_id: where.id === 7 ? 1 : 2 })),
        findMany: jest.fn().mockResolvedValue([]),
        create: jest.fn(async ({ data }: any) => data),
        update: jest.fn().mockResolvedValue({}),
        delete: jest.fn().mockResolvedValue({}),
      },
    };
    const mod = await Test.createTestingModule({
      providers: [
        MarketingService,
        { provide: PrismaService, useValue: prisma },
        { provide: AppGateway, useValue: { server: { to: () => ({ emit: jest.fn() }), emit: jest.fn() }, broadcast: jest.fn() } },
        { provide: PricingService, useValue: {} },
        { provide: SubscriptionService, useValue: {} },
        { provide: CampaignResolverService, useValue: {} },
      ],
    }).compile();
    service = mod.get(MarketingService);
  });

  it('blocks pause/delete/approve on another brand\'s campaign', async () => {
    const meta = { userId: 10, user: OWNER_B1 };
    await expect(service.pauseCampaign(999, meta)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.deleteCampaign(999, meta)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.approveCampaign(999, meta)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.getCampaignHistory(999, meta)).rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.marketingCampaign.update).not.toHaveBeenCalled();
  });

  it('allows the owning brand, and Super Admin anywhere', async () => {
    await expect(service.pauseCampaign(500, { userId: 10, user: OWNER_B1 })).resolves.toBeDefined();
    await expect(service.pauseCampaign(999, { userId: 1, user: ROOT })).resolves.toBeDefined();
  });

  it('scheduled discounts: forces own brand on create, ignores spoofed brand_id', async () => {
    const created: any = await service.createScheduledDiscount(
      { brand_id: 2, title: 't', discount_pct: 10, start_date: '2026-01-01', end_date: '2026-01-02' },
      OWNER_B1,
    );
    expect(created.brand_id).toBe(1);
  });

  it('scheduled discounts: list is brand-scoped; update/delete of other brand blocked', async () => {
    await service.getScheduledDiscounts(OWNER_B1);
    expect(prisma.scheduledDiscount.findMany.mock.calls[0][0].where.brand_id).toBe(1);
    await expect(service.updateScheduledDiscount(8, { title: 'x' }, OWNER_B1)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.deleteScheduledDiscount(8, OWNER_B1)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.deleteScheduledDiscount(7, OWNER_B1)).resolves.toBeDefined();
  });

  it('scheduled discounts: brand_id cannot be re-assigned via update', async () => {
    await service.updateScheduledDiscount(7, { title: 'x', brand_id: 2 }, OWNER_B1);
    expect(prisma.scheduledDiscount.update.mock.calls[0][0].data.brand_id).toBeUndefined();
  });

  it('KPIs are filtered to the caller\'s brand; Super Admin is unfiltered', async () => {
    await service.getKPIs({}, OWNER_B1);
    expect(prisma.campaignAnalytics.findMany.mock.calls[0][0].where.campaign).toEqual({ brand_id: 1 });
    expect(prisma.order.findMany.mock.calls[0][0].where.store).toEqual({ brand_id: 1 });
    expect(prisma.marketingCampaign.count.mock.calls[0][0].where.brand_id).toBe(1);

    prisma.campaignAnalytics.findMany.mockClear();
    await service.getKPIs({}, ROOT);
    expect(prisma.campaignAnalytics.findMany.mock.calls[0][0].where.campaign).toBeUndefined();
  });
});
