import { ForbiddenException } from '@nestjs/common';
import { assertStoreInScope } from '../../../common/utils/store-role.util';
import { assertBannerWrite } from './cms-access';
import { CashFlowController } from '../cash-flow/cash-flow.controller';
import { ProductRequestsController } from '../product-requests/product-requests.controller';

// Stores 1 and 2 belong to brand 1, store 9 to brand 2.
const STORES: Record<number, number> = { 1: 1, 2: 1, 9: 2 };
const USERS: Record<number, string> = { 1: 'Super Admin', 2: 'Brand Owner', 3: 'Cashier' };
const BANNERS: Record<number, { brand_id: number; target_stores: { id: number }[] }> = {
  10: { brand_id: 1, target_stores: [] },
  11: { brand_id: 1, target_stores: [{ id: 1 }] },
  12: { brand_id: 2, target_stores: [{ id: 9 }] },
};

const prisma: any = {
  user: { findUnique: async ({ where }: any) => ({ role: { name: USERS[where.id] } }) },
  brand: { findUnique: async ({ where }: any) => ({ id: where.id }) },
  cmsBanner: { findUnique: async ({ where }: any) => BANNERS[where.id] ?? null },
  store: {
    findUnique: async ({ where }: any) => (STORES[where.id] ? { id: where.id, brand_id: STORES[where.id] } : null),
    findMany: async ({ where }: any) => where.id.in.filter((id: number) => STORES[id]).map((id: number) => ({ id, brand_id: STORES[id] })),
    count: async ({ where }: any) => where.id.in.filter((id: number) => STORES[id] === where.brand_id).length,
  },
};

const superAdmin = { sub: 1, active_brand_id: 1, active_store_id: 1 };
const owner = { sub: 2, active_brand_id: 1, active_store_id: 1 };
const staff = { sub: 3, active_brand_id: 1, active_store_id: 1 };

describe('branch / brand isolation', () => {
  it('store scope: staff own branch, brand owner own brand, super admin any', async () => {
    await expect(assertStoreInScope(prisma, staff, 1)).resolves.toBeUndefined();
    await expect(assertStoreInScope(prisma, staff, 2)).rejects.toThrow(ForbiddenException);
    await expect(assertStoreInScope(prisma, owner, 2)).resolves.toBeUndefined();
    await expect(assertStoreInScope(prisma, owner, 9)).rejects.toThrow(ForbiddenException);
    await expect(assertStoreInScope(prisma, owner, NaN)).rejects.toThrow(ForbiddenException);
    await expect(assertStoreInScope(prisma, superAdmin, 9)).resolves.toBeUndefined();
  });

  it('banners: no writes to another brand or another brand\'s branches', async () => {
    await expect(assertBannerWrite(prisma, owner, { bannerId: 12 })).rejects.toThrow(ForbiddenException);
    await expect(assertBannerWrite(prisma, owner, { brandId: 2, targets: [] })).rejects.toThrow(ForbiddenException);
    await expect(assertBannerWrite(prisma, owner, { bannerId: 11, targets: [9] })).rejects.toThrow(ForbiddenException);
    await expect(assertBannerWrite(prisma, owner, { brandId: 1, targets: [2] })).resolves.toBeUndefined();
    await expect(assertBannerWrite(prisma, owner, { bannerId: 10 })).resolves.toBeUndefined();
  });

  it('banners: branch staff cannot touch brand-wide or other-branch banners', async () => {
    await expect(assertBannerWrite(prisma, staff, { bannerId: 11 })).resolves.toBeUndefined();
    await expect(assertBannerWrite(prisma, staff, { bannerId: 10 })).rejects.toThrow(ForbiddenException);
    await expect(assertBannerWrite(prisma, staff, { bannerId: 11, targets: [] })).rejects.toThrow(ForbiddenException);
    await expect(assertBannerWrite(prisma, staff, { brandId: 1, targets: [2] })).rejects.toThrow(ForbiddenException);
    await expect(assertBannerWrite(prisma, staff, { brandId: 1, targets: [1] })).resolves.toBeUndefined();
  });

  it('cash flow: foreign store refused, user_id always the caller', async () => {
    const service: any = { cashOut: jest.fn(), getCashFlowByDay: jest.fn() };
    const controller = new CashFlowController(service, prisma);
    await expect(controller.cashOut(staff, { store_id: 9, user_id: 3, amount: 5 } as any)).rejects.toThrow(ForbiddenException);
    await expect(controller.getCashFlow(staff, '9')).rejects.toThrow(ForbiddenException);
    await controller.cashOut(staff, { store_id: 1, user_id: 999, amount: 5 } as any);
    expect(service.cashOut).toHaveBeenCalledTimes(1);
    expect(service.cashOut).toHaveBeenCalledWith({ store_id: 1, user_id: 3, amount: 5 });
    expect(service.getCashFlowByDay).not.toHaveBeenCalled();
  });

  it('product requests: approve / publish cannot reach another brand\'s branch', async () => {
    const service: any = { getById: async () => ({ id: 5, store_id: 1 }), approve: jest.fn(), publish: jest.fn() };
    const controller = new ProductRequestsController(service, prisma);
    await expect(controller.approve(superAdmin, '5', { target_store_ids: [1, 9] } as any)).rejects.toThrow(ForbiddenException);
    await expect(controller.publish(superAdmin, '5', { target_store_ids: [9] } as any)).rejects.toThrow(ForbiddenException);
    expect(service.approve).not.toHaveBeenCalled();
    await controller.publish(superAdmin, '5', { target_store_ids: [1, 2] } as any);
    expect(service.publish).toHaveBeenCalled();
  });
});
