import { stripCost } from './public-cost.interceptor';

describe('public responses', () => {
  it('drop cost and margin at any depth and keep everything else', () => {
    const at = new Date('2026-01-01T00:00:00Z');
    expect(
      stripCost({ success: true, at, items: [{ price: 100, cost: 40, product: { name: 'x', margin_pct: 60 } }], none: null }),
    ).toEqual({ success: true, at, items: [{ price: 100, product: { name: 'x' } }], none: null });
  });
});
