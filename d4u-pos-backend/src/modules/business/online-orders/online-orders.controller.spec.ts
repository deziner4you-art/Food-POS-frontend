import { Test, TestingModule } from '@nestjs/testing';
import { OnlineOrdersController } from './online-orders.controller';
import { OnlineOrdersService } from './online-orders.service';
import { CustomerAddressesService } from '../customer-addresses/customer-addresses.service';
import { CustomerFavoritesService } from '../customer-favorites/customer-favorites.service';
import { PERMISSIONS_KEY } from '../../../common/decorators/permissions.decorator';
import { IS_PUBLIC_KEY } from '../../../common/decorators/public.decorator';
import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import { CustomerWebAuthService } from './customer-web-auth.service';

// CI has no .env: the customer session needs a secret to sign with.
process.env.JWT_SECRET ||= 'test-secret';

describe('OnlineOrdersController', () => {
  let controller: OnlineOrdersController;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [OnlineOrdersController],
      providers: [
        { provide: OnlineOrdersService, useValue: {} },
        { provide: CustomerAddressesService, useValue: {} },
        { provide: CustomerFavoritesService, useValue: {} },
        { provide: CustomerWebAuthService, useValue: {} },
      ],
    })
      .overrideGuard(ThrottlerGuard)
      .useValue({ canActivate: () => true })
      .compile();

    controller = module.get<OnlineOrdersController>(OnlineOrdersController);
  });

  // Real PIN service over the same prisma mock the controller sees.
  function use(prisma: any) {
    (controller as any).service = { prisma };
    (controller as any).webAuth = new CustomerWebAuthService(prisma);
  }

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  describe('public customer registration tenant identity (P0.4-A)', () => {
    function prismaMock() {
      return {
        customer: {
          findFirst: jest.fn().mockResolvedValue(null),
          create: jest.fn().mockResolvedValue({ id: 7, brand_id: 22, addresses: [] }),
        },
        store: {
          findUnique: jest.fn().mockResolvedValue({ brand_id: 22 }),
        },
      };
    }

    it('derives the new customer brand from the selected store', async () => {
      const prisma = prismaMock();
      use(prisma);

      await controller.webRegister({ phone: '03001234567', name: 'Customer', brand_id: 1, pin: '1234', store_id: 9 } as any);

      expect(prisma.store.findUnique).toHaveBeenCalledWith({
        where: { id: 9 },
        select: { brand_id: true },
      });
      expect(prisma.customer.create).toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({ brand_id: 22, phone: '03001234567', name: 'Customer' }),
      }));
    });

    it('rejects registration without a valid store identity', async () => {
      const prisma = prismaMock();
      use(prisma);

      await expect(controller.webRegister({ phone: '03001234567', name: 'Customer' }))
        .rejects.toThrow(BadRequestException);
      expect(prisma.customer.create).not.toHaveBeenCalled();
      expect(prisma.store.findUnique).not.toHaveBeenCalled();
    });

    it('rejects an unknown store instead of fabricating a tenant', async () => {
      const prisma = prismaMock();
      prisma.store.findUnique.mockResolvedValue(null);
      use(prisma);

      await expect(controller.webRegister({ phone: '03001234567', name: 'Customer', store_id: 999 }))
        .rejects.toThrow(BadRequestException);
      expect(prisma.customer.create).not.toHaveBeenCalled();
    });
  });

  describe('existing customer login/history tenant isolation (P0.4-B)', () => {
    function prismaMock(customer: any = { id: 7, brand_id: 22, addresses: [] }) {
      return {
        customer: { findFirst: jest.fn().mockResolvedValue(customer), create: jest.fn() },
        store: { findUnique: jest.fn().mockResolvedValue({ brand_id: 22 }) },
        customerWebPin: { findUnique: jest.fn().mockResolvedValue(null) },
        onlineOrder: { findMany: jest.fn().mockResolvedValue([]) },
      };
    }

    it('login resolves the customer only inside the selected store brand', async () => {
      const prisma = prismaMock();
      use(prisma);

      await controller.webLogin({ phone: '03001234567', store_id: 9 });

      expect(prisma.customer.findFirst).toHaveBeenCalledWith(expect.objectContaining({
        where: { phone: '03001234567', brand_id: 22 },
      }));
    });

    it('login rejects when store context is missing', async () => {
      use(prismaMock());
      await expect(controller.webLogin({ phone: '03001234567' })).rejects.toThrow(BadRequestException);
    });

    it('cross-brand customer is not returned during registration', async () => {
      const prisma = prismaMock({ id: 7, brand_id: 99, addresses: [] });
      use(prisma);

      await expect(controller.webRegister({ phone: '03001234567', name: 'Customer', pin: '1234', store_id: 9 }))
        .resolves.toMatchObject({ success: false, message: 'Customer not found' });
      expect(prisma.customer.create).not.toHaveBeenCalled();
    });

    it('history filters both POS and online orders to the selected store', async () => {
      const prisma = prismaMock();
      use(prisma);
      (controller as any).webAuth = { customerFromToken: jest.fn().mockResolvedValue(7) };

      await controller.webHistory('03001234567', '9', 'session');

      expect(prisma.customer.findFirst).toHaveBeenCalledWith(expect.objectContaining({
        where: { id: 7, phone: '03001234567', brand_id: 22 },
      }));
      expect(prisma.onlineOrder.findMany).toHaveBeenCalledWith({
        where: { customerPhone: '03001234567', store_id: 9 },
        orderBy: { id: 'desc' },
        take: 50,
      });
    });
  });

  describe('website account routes need the customer session', () => {
    it('history refuses a caller without a session', async () => {
      use({ store: { findUnique: jest.fn().mockResolvedValue({ brand_id: 22 }) } });
      await expect(controller.webHistory('03001234567', '9')).rejects.toThrow(UnauthorizedException);
    });

    it('an order cannot spend another account\'s points', async () => {
      const service = { createOrder: jest.fn() };
      (controller as any).service = service;
      (controller as any).webAuth = { customerFromToken: jest.fn().mockResolvedValue(5) };

      await controller.createOrder({ store_id: 9, customer_id: 7, redeem_points: 100 } as any, 'token');
      expect(service.createOrder).toHaveBeenLastCalledWith({ store_id: 9 });

      await controller.createOrder({ store_id: 9, customer_id: 5, redeem_points: 100 } as any, 'token');
      expect(service.createOrder).toHaveBeenLastCalledWith({ store_id: 9, customer_id: 5, redeem_points: 100 });
    });
  });

  // Task #2Q-B2: delivery.dispatch.update_status added as an additional
  // accepted permission (OR semantics -- PermissionsGuard passes if the
  // caller holds ANY listed permission) so a Rider progressing their own
  // claimed delivery can reach this route without touching staff's existing
  // sales.update-based access at all. Rider-ownership enforcement (#2Q-B3)
  // lives in OnlineOrdersService.updateOrderStatus, untouched here.
  //
  // Task #2R-B2: pos.orders.update added alongside sales.update (still
  // additive, now a 3-way OR). #2R-A found sales.update is only reachable
  // via the posPermissions bridge; pos.orders.update is a real grant already
  // held by Cashier/Manager/Branch Manager. sales.update stays because
  // Business Admin/Business Owner/Branch Owner reach this route via the
  // bridge today and hold no real pos.orders.update grant.
  describe('@RequirePermissions metadata (Tasks #2Q-B2 / #2R-B2)', () => {
    it('PATCH /online-orders/:id accepts sales.update, pos.orders.update, and delivery.dispatch.update_status', () => {
      const metadata = Reflect.getMetadata(PERMISSIONS_KEY, controller.updateOrderStatus);
      expect(metadata).toEqual(['sales.update', 'pos.orders.update', 'delivery.dispatch.update_status']);
    });
  });

  // Task #2Q-E1: migrated off staff-only sales.create onto @Public(), matching
  // its 11 sibling customer-self-service routes in this same controller --
  // see #2Q-E's audit for the evidence (no auth token ever sent by the only
  // real caller, and the project's own migration handover doc describing
  // this as a customer-facing feature).
  describe('@Public() metadata (Task #2Q-E1)', () => {
    it('POST /online-orders/:id/feedback is public -- IS_PUBLIC_KEY is set to true', () => {
      const isPublic = Reflect.getMetadata(IS_PUBLIC_KEY, controller.postFeedback);
      expect(isPublic).toBe(true);
    });

    it('POST /online-orders/:id/feedback no longer carries any @RequirePermissions metadata', () => {
      const permissions = Reflect.getMetadata(PERMISSIONS_KEY, controller.postFeedback);
      expect(permissions).toBeUndefined();
    });

    it('handler delegation to the service is unchanged', async () => {
      const service = { postFeedback: jest.fn() };
      (controller as any).webAuth = { customerFromToken: jest.fn().mockResolvedValue(null) };
      (controller as any).service = service;

      await controller.postFeedback('42', { rating: 5, comment: 'Great!', feedback_token: 't' } as any);

      expect(service.postFeedback).toHaveBeenCalledWith(42, 5, 'Great!', { token: 't', customerId: null });
    });
  });

  // Task #2R-B1: pos.orders.read added alongside the legacy sales.view (OR
  // semantics, same additive pattern as #2Q-B2). #2R-A found sales.view is
  // only reachable via the posPermissions compatibility bridge; pos.orders.read
  // is a real catalog permission already granted to Cashier/Manager/Branch
  // Manager/Waiter. sales.view is kept, not removed, because Business
  // Admin/Business Owner/Branch Owner reach this route via the bridge today
  // and hold no real pos.orders.read grant -- a straight swap would have
  // silently dropped their access.
  describe('@RequirePermissions metadata (Task #2R-B1)', () => {
    it('GET /online-orders requires sales.view OR pos.orders.read', () => {
      const metadata = Reflect.getMetadata(PERMISSIONS_KEY, controller.getOrders);
      expect(metadata).toEqual(['sales.view', 'pos.orders.read']);
    });

    it('GET /online-orders/:id requires sales.view OR pos.orders.read', () => {
      const metadata = Reflect.getMetadata(PERMISSIONS_KEY, controller.getOrder);
      expect(metadata).toEqual(['sales.view', 'pos.orders.read']);
    });
  });

  // Unrelated routes retain their current authorization decorators,
  // confirming the #2R-B1/#2R-B2 changes were isolated to GET/PATCH above.
  describe('unrelated routes are unaffected (Tasks #2R-B1 / #2R-B2)', () => {
    it('trackOrder is still public (unrelated to this change, sanity check)', () => {
      const isPublic = Reflect.getMetadata(IS_PUBLIC_KEY, controller.trackOrder);
      expect(isPublic).toBe(true);
    });
  });
});
