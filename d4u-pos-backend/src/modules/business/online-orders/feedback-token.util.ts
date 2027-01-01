import { createHmac, timingSafeEqual } from 'crypto';

/**
 * The key a customer gets with their order, so only they can review it. Signed
 * from the order itself (nothing to store), and useless for any other order.
 */
export function feedbackToken(order: { id: number; createdAt: Date }): string {
  if (!process.env.JWT_SECRET) throw new Error('JWT_SECRET must be set.');
  return createHmac('sha256', process.env.JWT_SECRET)
    .update(`order-feedback:${order.id}:${new Date(order.createdAt).getTime()}`)
    .digest('base64url');
}

export function isFeedbackToken(order: { id: number; createdAt: Date }, token: unknown): boolean {
  if (typeof token !== 'string') return false;
  const expected = Buffer.from(feedbackToken(order));
  const given = Buffer.from(token);
  return given.length === expected.length && timingSafeEqual(given, expected);
}
