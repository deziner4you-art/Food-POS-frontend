import { PosOrdersService } from './pos-orders.service';

describe('PosOrdersService.getOrders — "Settled by" shows a name', () => {
  it('adds the settling user\'s name and leaves unsettled orders alone', async () => {
    const prisma: any = {
      order: {
        findMany: jest.fn().mockResolvedValue([
          { id: 1, delivery_info: { settled_by: 7 } },
          { id: 2, delivery_info: null },
        ]),
      },
      user: { findMany: jest.fn().mockResolvedValue([{ id: 7, name: 'Ali' }]) },
    };
    const service = Object.create(PosOrdersService.prototype);
    service.prisma = prisma;

    const orders = await service.getOrders(67, 3);

    expect(orders[0].delivery_info).toEqual({ settled_by: 7, settled_by_name: 'Ali' });
    expect(orders[1].delivery_info).toBeNull();
  });
});
