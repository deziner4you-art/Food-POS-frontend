import { ForbiddenException } from '@nestjs/common';
import { UsersService } from './users.service';

describe('UsersService.listUsers tenant scope + secret stripping', () => {
  const prisma: any = {
    user: { findUnique: jest.fn(), findMany: jest.fn() },
    store: { findUnique: jest.fn() },
  };
  let svc: UsersService;
  const asCaller = (role: string, brand: number | null) =>
    prisma.user.findUnique.mockResolvedValue({ brand_id: brand, store_id: null, role: { name: role } });

  beforeEach(() => {
    jest.clearAllMocks();
    prisma.user.findMany.mockResolvedValue([{ id: 1, name: 'a', hashedPin: 'x', totp_secret: 's', totp_recovery_hashes: [], totp_last_step: 1 }]);
    svc = new (UsersService as any)(prisma);
  });

  it('never returns PIN hash / TOTP secrets', async () => {
    asCaller('Super Admin', null);
    const res: any[] = await svc.listUsers({ sub: 1 }, {});
    expect(res[0]).toEqual({ id: 1, name: 'a' });
  });

  it('Brand Owner is confined to own brand (users with null brand_id counted via store)', async () => {
    asCaller('Brand Owner', 10);
    await svc.listUsers({ sub: 2, active_brand_id: 10 }, {});
    expect(prisma.user.findMany.mock.calls[0][0].where).toEqual({ OR: [{ brand_id: 10 }, { store: { brand_id: 10 } }] });
  });

  it('refuses another brand or another brand\'s store', async () => {
    asCaller('Brand Owner', 10);
    await expect(svc.listUsers({ sub: 2, active_brand_id: 10 }, { brand_id: 99 })).rejects.toThrow(ForbiddenException);
    prisma.store.findUnique.mockResolvedValue({ brand_id: 99 });
    await expect(svc.listUsers({ sub: 2, active_brand_id: 10 }, { store_id: 5 })).rejects.toThrow(ForbiddenException);
    expect(prisma.user.findMany).not.toHaveBeenCalled();
  });

  it('caller with no resolvable brand gets nothing (fail closed)', async () => {
    asCaller('Cashier', null);
    expect(await svc.listUsers({ sub: 3 }, {})).toEqual([]);
  });

  it('Super Admin may filter by brand', async () => {
    asCaller('Super Admin', null);
    await svc.listUsers({ sub: 1 }, { brand_id: 7 });
    expect(prisma.user.findMany.mock.calls[0][0].where).toEqual({ brand_id: 7 });
  });
});
