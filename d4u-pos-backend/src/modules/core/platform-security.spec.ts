import 'reflect-metadata';
import { ForbiddenException } from '@nestjs/common';
import { SubscriptionController } from './subscription/subscription.controller';
import { SubscriptionService } from './subscription/subscription.service';
import { AuthController } from './auth/auth.controller';
import { AuthService } from './auth/auth.service';
import { IS_PUBLIC_KEY } from '../../common/decorators/public.decorator';

// Platform-level (SaaS) endpoints that previously let any logged-in user -- or
// even an anonymous caller -- manage other tenants.
const prismaFor = (roleName: string, brandId = 1) => ({
  user: {
    findUnique: jest.fn(async ({ where }: any) =>
      where.id === 2 ? { brand_id: 2 } : { brand_id: brandId, store_id: null, role: { name: roleName } },
    ),
  },
  brand: { findUnique: jest.fn(async ({ where }: any) => ({ id: where.id })) },
  store: { findUnique: jest.fn() },
}) as any;

describe('Subscription controller - platform actions are Super Admin only', () => {
  const build = (role: string) => {
    const prisma = prismaFor(role);
    const svc = new SubscriptionService(prisma);
    const inner = {
      onboardClient: jest.spyOn(svc, 'onboardClient').mockResolvedValue({} as any),
      renewSubscription: jest.spyOn(svc, 'renewSubscription').mockResolvedValue({} as any),
      suspendSubscription: jest.spyOn(svc, 'suspendSubscription').mockResolvedValue({} as any),
      getSubscription: jest.spyOn(svc, 'getSubscription').mockResolvedValue({} as any),
    };
    return { ctrl: new SubscriptionController(svc, {} as any), inner };
  };
  const USER = { sub: 5, active_brand_id: 1 };

  it('onboarding is no longer @Public', () => {
    expect(Reflect.getMetadata(IS_PUBLIC_KEY, SubscriptionController.prototype.onboardClient)).toBeFalsy();
  });

  it.each(['Cashier', 'Brand Owner', 'Business Owner'])('%s cannot onboard / renew / suspend', async (role) => {
    const { ctrl, inner } = build(role);
    await expect(ctrl.onboardClient({} as any, USER)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(ctrl.renewSubscription('1', {}, { user: USER })).rejects.toBeInstanceOf(ForbiddenException);
    await expect(ctrl.suspendSubscription('1', { reason: 'x' }, USER)).rejects.toBeInstanceOf(ForbiddenException);
    expect(inner.onboardClient).not.toHaveBeenCalled();
    expect(inner.renewSubscription).not.toHaveBeenCalled();
    expect(inner.suspendSubscription).not.toHaveBeenCalled();
  });

  it('Super Admin can', async () => {
    const { ctrl, inner } = build('Super Admin');
    await ctrl.renewSubscription('1', {}, { user: USER });
    await ctrl.suspendSubscription('1', { reason: 'x' }, USER);
    expect(inner.renewSubscription).toHaveBeenCalledWith(1, expect.objectContaining({ recorded_by: 5 }));
    expect(inner.suspendSubscription).toHaveBeenCalled();
  });

  it('reading a subscription is limited to your own brand', async () => {
    const { ctrl } = build('Brand Owner');
    await expect(ctrl.getSubscription('2', USER)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(ctrl.getSubscription('1', USER)).resolves.toBeDefined();
  });
});

describe('Auth controller - credential + session endpoints', () => {
  it('offline-credentials is no longer @Public', () => {
    expect(Reflect.getMetadata(IS_PUBLIC_KEY, AuthController.prototype.getOfflineCredentials)).toBeFalsy();
  });

  it('offline-credentials only serves the caller\'s own store', async () => {
    const svc: any = { getOfflineCredentials: jest.fn().mockResolvedValue([]) };
    const ctrl = new AuthController(svc, {} as any);
    await expect(ctrl.getOfflineCredentials(9, { sub: 1, active_store_id: 3 })).rejects.toBeInstanceOf(ForbiddenException);
    expect(svc.getOfflineCredentials).not.toHaveBeenCalled();
    await ctrl.getOfflineCredentials(3, { sub: 1, active_store_id: 3 });
    expect(svc.getOfflineCredentials).toHaveBeenCalledWith(3);
  });

  describe('revokeSessionsAs', () => {
    const build = (role: string) => {
      const svc: any = Object.create(AuthService.prototype);
      svc.prisma = prismaFor(role);
      svc.revokeAllSessions = jest.fn().mockResolvedValue({ success: true });
      return svc as AuthService & { revokeAllSessions: jest.Mock };
    };
    it('allows yourself', async () => {
      const svc = build('Cashier');
      await svc.revokeSessionsAs({ sub: 7 }, 7);
      expect(svc.revokeAllSessions).toHaveBeenCalledWith(7);
    });
    it('blocks a user of another brand', async () => {
      const svc = build('Brand Owner'); // caller brand 1, target #2 is brand 2
      await expect(svc.revokeSessionsAs({ sub: 7, active_brand_id: 1 }, 2)).rejects.toBeInstanceOf(ForbiddenException);
    });
    it('allows Super Admin', async () => {
      const svc = build('Super Admin');
      await svc.revokeSessionsAs({ sub: 1 }, 2);
      expect(svc.revokeAllSessions).toHaveBeenCalledWith(2);
    });
  });
});
