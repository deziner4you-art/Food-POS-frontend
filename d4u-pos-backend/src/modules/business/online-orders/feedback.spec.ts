import { ForbiddenException, ConflictException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { OnlineOrdersService } from './online-orders.service';
import { PostFeedbackDto } from './dto/post-feedback.dto';
import { feedbackToken } from './feedback-token.util';

process.env.JWT_SECRET ||= 'test-secret';

const order = {
  id: 7, store_id: 1, status: 'DELIVERED', createdAt: new Date('2026-12-30T10:00:00Z'),
  customer: 'Ali Raza', customerPhone: '03001234567', customerAddress: 'House 1', feedback: null,
};

function make(row: any = order, updated = 1) {
  const prisma: any = {
    onlineOrder: {
      findUnique: jest.fn().mockResolvedValue(row),
      updateMany: jest.fn().mockResolvedValue({ count: updated }),
    },
    customer: { findUnique: jest.fn().mockResolvedValue({ phone: '03001234567', brand_id: 10 }) },
    store: { findUnique: jest.fn().mockResolvedValue({ brand_id: 10 }) },
  };
  const service = Object.create(OnlineOrdersService.prototype);
  service.prisma = prisma;
  return { service: service as OnlineOrdersService, prisma };
}
const token = feedbackToken(order);

describe('public order feedback', () => {
  it('saves with the order token and returns nothing about the order', async () => {
    const out = await make().service.postFeedback(7, 4, 'Good', { token });
    expect(out).toEqual({ success: true });
  });

  it('accepts the signed-in customer who owns the order', async () => {
    await expect(make().service.postFeedback(7, 4, '', { customerId: 3 })).resolves.toEqual({ success: true });
  });

  it('refuses a stranger, a wrong token, another phone and a missing order alike', async () => {
    const cases: [any, any][] = [
      [order, {}],
      [order, { token: 'x'.repeat(token.length) }],
      [order, { token: feedbackToken({ ...order, id: 8 }) }],
      [{ ...order, customerPhone: '03119999999' }, { customerId: 3 }],
      [null, { token }],
    ];
    for (const [row, proof] of cases) {
      const { service, prisma } = make(row);
      await expect(service.postFeedback(7, 4, '', proof)).rejects.toThrow(ForbiddenException);
      expect(prisma.onlineOrder.updateMany).not.toHaveBeenCalled();
    }
  });

  it('waits until the order is delivered', async () => {
    await expect(make({ ...order, status: 'PENDING' }).service.postFeedback(7, 4, '', { token })).rejects.toThrow(ConflictException);
  });

  it('takes one review only', async () => {
    await expect(make(order, 0).service.postFeedback(7, 1, 'again', { token })).rejects.toThrow(ConflictException);
  });

  it('validates rating and comment', () => {
    const bad = (body: any) => validateSync(plainToInstance(PostFeedbackDto, body)).length > 0;
    expect(bad({ rating: '5', comment: 'ok' })).toBe(false);
    expect(bad({})).toBe(true);
    expect(bad({ rating: 9 })).toBe(true);
    expect(bad({ rating: 5, comment: 'x'.repeat(501) })).toBe(true);
  });
});
