import { PosOrdersService } from './pos-orders.service';

describe('POST /pos-orders idempotency + offline sync stock', () => {
  const existing = { id: 35, store_id: 1, client_request_id: 'abc', items: [] };
  const prisma: any = { order: { findFirst: jest.fn() }, $transaction: jest.fn(), customer: { findUnique: jest.fn() }, store: { findUnique: jest.fn() } };
  const inventory: any = { deductForOrder: jest.fn().mockResolvedValue({ deducted: true }) };
  let svc: PosOrdersService;

  beforeEach(() => {
    jest.clearAllMocks();
    inventory.deductForOrder.mockResolvedValue({ deducted: true });
    // constructor order: prisma, gateway, inventory, customers, pricing, tables
    const pricing = { calculatePricing: jest.fn().mockResolvedValue({ total: 100, discount: 0, tax: 0, deliveryFee: 0 }) };
    svc = new (PosOrdersService as any)(prisma, {}, inventory, {}, pricing, {});
  });

  it('a repeated submit with the same key returns the existing order and creates nothing', async () => {
    prisma.order.findFirst.mockResolvedValue(existing);
    const res: any = await svc.createOrder({ store_id: 1, created_by: 2, items: [{ product_id: 1, quantity: 1, price: 10 }], client_request_id: ' abc ' } as any);
    expect(res).toEqual({ success: true, order: existing, duplicate: true });
    expect(prisma.order.findFirst.mock.calls[0][0].where).toEqual({ store_id: 1, client_request_id: 'abc' });
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(inventory.deductForOrder).not.toHaveBeenCalled();
  });

  it('offline sync skips an already-synced KOT and deducts stock for newly created ones', async () => {
    const tx: any = {
      order: {
        findFirst: jest.fn().mockImplementation(({ where }: any) => Promise.resolve(where.client_request_id === 'dup' ? { id: 5 } : null)),
        create: jest.fn().mockResolvedValue({ id: 77, items: [] }),
      },
      businessDay: { findFirst: jest.fn().mockResolvedValue({ id: 3 }) },
      customer: { findUnique: jest.fn() },
      kOT: { create: jest.fn() },
      store: { findUnique: jest.fn().mockResolvedValue({ brand_id: 1 }) },
      // The product is not in the mocked catalog: a queued sale still syncs as it was.
      product: { findMany: jest.fn().mockResolvedValue([]) },
    };
    prisma.$transaction.mockImplementation((fn: any) => fn(tx));
    const base = { store_id: 1, type: 'Take Away', status: 'NEW', totalAmount: 100, itemsData: JSON.stringify([{ id: 4, qty: 2, price: 50 }]) };
    const res: any = await svc.syncOfflineOrders([{ ...base, client_request_id: 'dup' }, { ...base, client_request_id: 'new1' }]);
    expect(res.syncedCount).toBe(1);
    expect(tx.order.create).toHaveBeenCalledTimes(1);
    expect(tx.order.create.mock.calls[0][0].data.client_request_id).toBe('new1');
    expect(inventory.deductForOrder).toHaveBeenCalledTimes(1);
    expect(inventory.deductForOrder).toHaveBeenCalledWith(77);
  });
});
