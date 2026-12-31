import { BadRequestException } from '@nestjs/common';
import { OnlineOrdersService } from './online-orders.service';

// One online order may take recipe stock only once, however many times it is settled.
describe('OnlineOrdersService settlement stock + coupon preview', () => {
  const day = { id: 5, status: 'OPEN', dayStart: new Date(), started_by: 2 };
  const delivered = {
    id: 9, store_id: 67, status: 'DELIVERED', type: 'DELIVERY', posOrderId: 44,
    totalAmount: '500', items: '[{"product_id":1,"quantity":3}]', paymentMethod: 'CASH', createdAt: new Date(),
  };
  let prisma: any;
  let inventory: { deductForOrder: jest.Mock };
  let pricing: { calculatePricing: jest.Mock };
  let service: OnlineOrdersService;

  beforeEach(() => {
    prisma = {
      onlineOrder: {
        findUnique: jest.fn().mockResolvedValue(delivered),
        update: jest.fn().mockResolvedValue({ ...delivered, status: 'SETTLED' }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      order: { findUnique: jest.fn(), update: jest.fn(), create: jest.fn().mockResolvedValue({ id: 77 }) },
      orderEventLog: { create: jest.fn() },
      businessDay: { findFirst: jest.fn().mockResolvedValue(day), update: jest.fn() },
      cashFlow: { create: jest.fn() },
      inventoryItem: { update: jest.fn() },
      user: { findUnique: jest.fn() },
      store: { findUnique: jest.fn().mockResolvedValue({ brand_id: 3 }) },
      product: {
        findMany: jest.fn().mockResolvedValue([
          { id: 1, name: 'Pizza', price: 500, variants: [{ id: 4, price: 900 }], categories: [{ id: 8 }], modifierGroups: [] },
          {
            id: 2, name: 'Burger', price: 300, variants: [], categories: [],
            modifierGroups: [{ modifierGroup: { modifiers: [{ id: 6, additional_price: 50 }] } }],
          },
        ]),
      },
    };
    inventory = { deductForOrder: jest.fn() };
    pricing = { calculatePricing: jest.fn() };
    service = new OnlineOrdersService(prisma, { broadcast: jest.fn() } as any, pricing as any, {} as any, inventory as any);
  });

  it('takes stock through the once-only path of the linked POS order', async () => {
    await service.updateOrderStatus(9, { status: 'SETTLED' });
    expect(inventory.deductForOrder).toHaveBeenCalledTimes(1);
    expect(inventory.deductForOrder).toHaveBeenCalledWith(44);
    expect(prisma.inventoryItem.update).not.toHaveBeenCalled();
  });

  it('a racing second settle books no cash and no stock', async () => {
    prisma.onlineOrder.updateMany.mockResolvedValue({ count: 0 });
    await expect(service.updateOrderStatus(9, { status: 'SETTLED' })).rejects.toThrow(BadRequestException);
    expect(inventory.deductForOrder).not.toHaveBeenCalled();
    expect(prisma.cashFlow.create).not.toHaveBeenCalled();
  });

  it('also takes stock when settlement arrives as PAID', async () => {
    await service.updateOrderStatus(9, { status: 'PAID' });
    expect(inventory.deductForOrder).toHaveBeenCalledWith(44);
  });

  it('coupon preview returns server totals', async () => {
    pricing.calculatePricing.mockResolvedValue({
      couponId: 1, couponCode: 'D4U-AAAA-BBBB', subtotal: 500, discount: 50, couponDiscount: 50,
      loyaltyDiscount: 0, tax: 0, deliveryFee: 100, total: 550,
    });
    const res = await service.previewCoupon({ store_id: 67, code: 'd4uaaaabbbb', order_type: 'DELIVERY', items: [{ product_id: 1, price: 500, quantity: 1 }] });
    expect(res).toMatchObject({ valid: true, coupon_discount: 50, promo_discount: 0, total: 550 });
  });

  it('coupon preview rejects a code the pricing engine did not apply', async () => {
    pricing.calculatePricing.mockResolvedValue({ couponId: null });
    await expect(
      service.previewCoupon({ store_id: 67, code: 'CAMP-1', items: [{ product_id: 1, price: 1, quantity: 1 }] }),
    ).rejects.toThrow(BadRequestException);
  });

  const pricedItems = async (items: any[]) => {
    pricing.calculatePricing.mockResolvedValue({ couponId: 1 });
    await service.previewCoupon({ store_id: 67, code: 'X', items });
    return pricing.calculatePricing.mock.calls[0][0].items;
  };

  it('ignores a tampered price and negative quantity', async () => {
    const [a, b] = await pricedItems([
      { product_id: 1, price: 1, quantity: -5 },
      { product_id: 1, variant_id: 4, price: 1, quantity: 2 },
    ]);
    expect(a).toMatchObject({ price: 500, quantity: 1, category_id: 8 });
    expect(b).toMatchObject({ price: 900, quantity: 2 });
  });

  it('adds the chosen extras, and never prices below catalog for old clients', async () => {
    const [a, b] = await pricedItems([
      { product_id: 2, price: 1, quantity: 1, modifier_ids: [6] },
      { product_id: 2, price: 1, quantity: 1 },
    ]);
    expect(a.price).toBe(350);
    expect(b.price).toBe(300);
  });

  it('rejects a product, size or extra that is not in this catalog', async () => {
    for (const item of [{ product_id: 99 }, { product_id: 1, variant_id: 5 }, { product_id: 2, modifier_ids: [7] }]) {
      await expect(pricedItems([item])).rejects.toThrow(BadRequestException);
    }
  });
});
