import { InventoryService } from './inventory.service';

describe('InventoryService stock deduction happens once per real order', () => {
  const makeOrder = (over: any = {}) => ({
    id: 35,
    store_id: 1,
    created_by: 2,
    status: 'PENDING',
    kot: { status: 'NEW' },
    items: [{ quantity: 3, product: { recipe: { ingredients: [{ inventory_id: 9, quantity: 2 }] } } }],
    ...over,
  });
  let logs: any[];
  let prisma: any;
  let gateway: any;
  let svc: InventoryService;

  beforeEach(() => {
    logs = [];
    const tx = {
      $executeRaw: jest.fn().mockResolvedValue(1),
      inventoryTransactionLog: {
        findFirst: jest.fn(({ where }: any) => Promise.resolve(logs.find((l) => l.reason === where.reason) ?? null)),
        findMany: jest.fn(({ where }: any) => Promise.resolve(logs.filter((l) => l.reason === where.reason))),
        create: jest.fn(({ data }: any) => { logs.push(data); return Promise.resolve(data); }),
      },
      inventoryItem: { update: jest.fn().mockResolvedValue({ id: 9, name: 'Zinger', quantity: 10 }) },
    };
    prisma = { order: { findUnique: jest.fn() }, $transaction: jest.fn((fn: any) => fn(tx)), _tx: tx };
    gateway = { server: { emit: jest.fn() } };
    svc = new InventoryService(prisma, gateway);
  });

  it('deducts once, and a repeated/retried call is a no-op', async () => {
    prisma.order.findUnique.mockResolvedValue(makeOrder());
    expect(await svc.deductForOrder(35)).toEqual({ deducted: true });
    expect(await svc.deductForOrder(35)).toMatchObject({ deducted: false, reason: 'ALREADY_DEDUCTED' });
    expect(prisma._tx.inventoryItem.update).toHaveBeenCalledTimes(1);
    expect(prisma._tx.inventoryItem.update.mock.calls[0][0].data).toEqual({ quantity: { decrement: 6 } });
  });

  it('never deducts for a VOIDED order or a CANCELLED kitchen ticket', async () => {
    prisma.order.findUnique.mockResolvedValue(makeOrder({ status: 'VOIDED' }));
    expect(await svc.deductForOrder(35)).toMatchObject({ deducted: false, reason: 'ORDER_VOIDED' });
    prisma.order.findUnique.mockResolvedValue(makeOrder({ kot: { status: 'CANCELLED' } }));
    expect(await svc.deductForOrder(35)).toMatchObject({ deducted: false, reason: 'KOT_CANCELLED' });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('void restores exactly what was deducted, once', async () => {
    prisma.order.findUnique.mockResolvedValue(makeOrder());
    await svc.deductForOrder(35);
    expect(await svc.restoreForVoidedOrder(35, 1)).toEqual({ restored: true });
    expect(await svc.restoreForVoidedOrder(35, 1)).toMatchObject({ restored: false });
    const inc = prisma._tx.inventoryItem.update.mock.calls.filter((c: any) => c[0].data.quantity.increment);
    expect(inc).toHaveLength(1);
    expect(inc[0][0].data.quantity.increment).toBe(6);
  });

  it('restore does nothing for an order that never deducted', async () => {
    expect(await svc.restoreForVoidedOrder(77)).toMatchObject({ restored: false, reason: 'NOTHING_TO_RESTORE' });
  });
});
