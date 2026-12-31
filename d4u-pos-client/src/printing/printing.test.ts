import { describe, expect, it } from 'vitest';
import { columns, encodeEscPos, wrap } from './escpos';
import { billReceipt } from './receipt';

const store = { brand_name: 'Cafe One', store_name: 'Cafe One DHA', address: 'Plot 7, Phase 5', phone: '042-111', footer: 'No refunds' };
const data = {
  orderId: 42, orderType: 'Take Away', time: 'now', cart: [{ name: 'Burger', qty: 2, price: 250 }],
  subTotal: 500, promoDiscount: 50, manualDiscount: 45, taxPercent: 10, tax: 40.5, grandTotal: 445.5,
  cashGiven: 500, returnAmount: 54.5, paymentMethod: 'Cash',
};
const printed = (bytes: Uint8Array) => String.fromCharCode(...bytes);

describe('receipt printing', () => {
  it('uses the branch address and phone and the order amounts', () => {
    const out = printed(encodeEscPos(billReceipt(data, store), { width: 80 }));
    for (const s of ['Cafe One DHA', 'Plot 7, Phase 5', 'TEL: 042-111', 'ORDER: 42', '-45.00', '-50.00', '445.50', 'No refunds']) {
      expect(out).toContain(s);
    }
    expect(out).not.toContain('Food Street');
    expect(out).not.toContain('0300-1234567');
  });

  it('fits the paper width', () => {
    for (const line of columns('A very long product name with many extra toppings added', '1250.00', 32)) {
      expect(line.length).toBeLessThanOrEqual(32);
    }
    expect(columns('Tea', '50.00', 32)[0]).toHaveLength(32);
    expect(wrap('x'.repeat(70), 32)).toHaveLength(3);
  });

  it('replaces characters the printer cannot show, cuts, and kicks the drawer only when asked', () => {
    const plain = encodeEscPos([{ kind: 'text', text: 'چائے' }], { width: 58 });
    expect(printed(plain)).toContain('????');
    expect(Array.from(plain.slice(-3))).toEqual([0x1d, 0x56, 0x01]);
    expect(printed(plain)).not.toContain('\x1bp');
    expect(printed(encodeEscPos([], { width: 58, openDrawer: true }))).toContain('\x1bp');
  });
});
