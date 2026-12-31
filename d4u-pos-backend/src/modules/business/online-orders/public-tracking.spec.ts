import { OnlineOrdersService } from './online-orders.service';

describe('public order tracking', () => {
  it('returns progress but no phone, address or notes', async () => {
    const order = {
      id: 7, store_id: 1, status: 'PENDING', kdsStatus: 'PENDING', customer: 'Ali Raza Khan',
      customerPhone: '03001234567', customerAddress: 'House 1', notes: 'gate code 12',
      delivery: { address: 'House 1' }, totalAmount: '100', items: '[]',
    };
    const service = Object.create(OnlineOrdersService.prototype);
    service.prisma = { onlineOrder: { findUnique: jest.fn().mockResolvedValue(order), findFirst: jest.fn() } };

    const result = await service.trackOrder('7');

    expect(result).toMatchObject({ id: 7, status: 'PENDING', customer: 'Ali', delivery: true, totalAmount: '100' });
    expect(JSON.stringify(result)).not.toMatch(/03001234567|House 1|gate code|Raza/);
  });
});
