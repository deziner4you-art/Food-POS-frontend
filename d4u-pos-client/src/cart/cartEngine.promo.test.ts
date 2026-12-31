import { describe, it, expect } from 'vitest';
import { getProductDiscount, calculateOrderTotals } from './cartEngine';

const tenPercent = [{ published_pos: true, campaign_type: 'PERCENTAGE', discount_pct: 10, target_products: [{ id: 7 }] }];

describe('offline promotion estimate matches server pricing', () => {
  it('discounts a chosen size of a promoted product', () => {
    expect(getProductDiscount({ id: 7, variant_id: 3, price: 800 }, tenPercent, 1)).toBe(10);
    const totals = calculateOrderTotals([{ id: 7, variant_id: 3, price: 800, qty: 1 } as any], tenPercent, 1, 0, 0.1);
    expect(totals.grandTotal).toBe(792);
  });
});
