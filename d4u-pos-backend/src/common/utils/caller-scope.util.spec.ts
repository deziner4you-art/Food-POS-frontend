import { ForbiddenException } from '@nestjs/common';
import {
  resolveCallerScope,
  isRoleAssignableBy,
  assertRoleAssignableBy,
  CallerScope,
} from './caller-scope.util';

const prismaWith = (user: any) => ({ user: { findUnique: jest.fn().mockResolvedValue(user) } }) as any;

describe('caller-scope util', () => {
  it('resolves role from the DB and brand from active_brand_id (JWT has no role)', async () => {
    const prisma = prismaWith({ brand_id: 9, role: { name: 'Brand Owner' } });
    const scope = await resolveCallerScope(prisma, { sub: 5, active_brand_id: 2 });
    expect(scope).toEqual({ roleName: 'Brand Owner', isSuperAdmin: false, brandId: 2 });
  });

  it('falls back to the user row brand and flags Super Admin', async () => {
    const prisma = prismaWith({ brand_id: 9, role: { name: 'Super Admin' } });
    const scope = await resolveCallerScope(prisma, { sub: 1 });
    expect(scope).toEqual({ roleName: 'Super Admin', isSuperAdmin: true, brandId: 9 });
  });

  it('fails closed when there is no usable subject', async () => {
    const scope = await resolveCallerScope(prismaWith(null), {});
    expect(scope).toEqual({ roleName: null, isSuperAdmin: false, brandId: null });
  });

  describe('role assignment', () => {
    const owner: CallerScope = { roleName: 'Brand Owner', isSuperAdmin: false, brandId: 2 };
    const root: CallerScope = { roleName: 'Super Admin', isSuperAdmin: true, brandId: null };

    it.each(['Super Admin', 'Business Owner', 'Business Admin', 'Brand Owner', ' super admin '])(
      'blocks %s for a Brand Owner',
      (name) => {
        expect(isRoleAssignableBy(name, owner)).toBe(false);
        expect(() => assertRoleAssignableBy(name, owner)).toThrow(ForbiddenException);
      },
    );

    it.each(['Cashier', 'Manager', 'Branch Manager', 'Chef', 'Rider'])('allows %s', (name) => {
      expect(isRoleAssignableBy(name, owner)).toBe(true);
    });

    it('lets Super Admin assign anything', () => {
      expect(isRoleAssignableBy('Super Admin', root)).toBe(true);
    });
  });
});
