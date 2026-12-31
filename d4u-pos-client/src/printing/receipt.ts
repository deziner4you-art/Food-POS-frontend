import type { StoreInfo } from '../pos/storeInfo';

/** Printer-independent receipt: the ESC/POS encoder turns these into bytes. */
export type ReceiptLine =
  | { kind: 'text'; text: string; align?: 'center'; bold?: boolean; big?: boolean }
  | { kind: 'row'; left: string; right: string; bold?: boolean; big?: boolean }
  | { kind: 'rule' }
  | { kind: 'feed' };

const text = (t: string, extra: Partial<Extract<ReceiptLine, { kind: 'text' }>> = {}): ReceiptLine => ({ kind: 'text', text: t, ...extra });
const center = (t: string, bold = false, big = false) => text(t, { align: 'center', bold, big });
const row = (left: string, right: string, bold = false, big = false): ReceiptLine => ({ kind: 'row', left, right, bold, big });
const rule: ReceiptLine = { kind: 'rule' };
const money = (n: unknown) => Number(n || 0).toFixed(2);

function header(store: StoreInfo | null | undefined): ReceiptLine[] {
  const lines: ReceiptLine[] = [center(store?.brand_name || store?.store_name || 'D4U POS', true, true)];
  if (store?.store_name && store.store_name !== store.brand_name) lines.push(center(store.store_name, true));
  if (store?.address) lines.push(center(store.address));
  if (store?.phone) lines.push(center(`TEL: ${store.phone}`));
  return lines;
}

export function billReceipt(data: any, store: StoreInfo | null | undefined): ReceiptLine[] {
  const lines = header(store);
  lines.push(rule);
  lines.push(row(`ORDER: ${data.orderId ?? ''}`, String(data.orderType ?? '')));
  lines.push(text(`DATE: ${data.time ?? ''}`), rule);

  if (data.orderType === 'Cash Out Receipt') {
    lines.push(center('CASH OUT AMOUNT', true), center(`Rs. ${money(data.cashOutAmount)}`, true, true));
    if (data.cashOutReason) lines.push(text(`REASON: ${data.cashOutReason}`));
  } else {
    for (const item of data.cart || []) {
      lines.push(row(`${item.qty} x ${item.name}`, money(item.price * item.qty)));
    }
    lines.push(rule, row('SUBTOTAL', money(data.subTotal)));
    if (data.promoDiscount > 0) lines.push(row('PROMO DISCOUNTS', `-${money(data.promoDiscount)}`));
    if (data.manualDiscount > 0) lines.push(row('DISCOUNT', `-${money(data.manualDiscount)}`));
    if (data.couponDiscount > 0) lines.push(row('COUPON', `-${money(data.couponDiscount)}`));
    if (data.loyaltyDiscount > 0) lines.push(row('LOYALTY DISCOUNT', `-${money(data.loyaltyDiscount)}`));
    lines.push(row(`TAX (${data.taxPercent ?? 0}%)`, money(data.tax)));
    if (data.deliveryFee > 0) lines.push(row('DELIVERY FEE', money(data.deliveryFee)));
    lines.push(row('TOTAL', money(data.grandTotal), true, true), rule);
    lines.push(row(`PAID VIA (${String(data.paymentMethod || 'CASH').toUpperCase()})`, money(data.cashGiven)));
    lines.push(row('CHANGE', money(data.returnAmount), true));
  }

  lines.push(rule);
  if (store?.footer) lines.push(center(store.footer));
  lines.push(center('*** THANK YOU ***', true), center('POWERED BY D4U POS'));
  return lines;
}

export function kotReceipt(data: any, store: StoreInfo | null | undefined): ReceiptLine[] {
  const lines: ReceiptLine[] = [center('-- KITCHEN TICKET --', true, true)];
  if (store?.store_name) lines.push(center(store.store_name));
  if (data.isDuplicate) lines.push(center('DUPLICATE REPRINT', true));
  lines.push(center(`ORDER: ${data.orderId ?? ''}`, true, true), rule);
  lines.push(row(String(data.type ?? ''), String(data.time ?? '').split(', ')[1] || String(data.time ?? ''), true), rule);
  for (const item of String(data.items || '').split(', ').filter(Boolean)) {
    lines.push(text(item, { bold: true, big: true }));
  }
  if (data.notes) lines.push(text(`NOTE: ${data.notes}`, { bold: true }));
  lines.push(rule, center('-- END OF TICKET --'));
  return lines;
}

export function shiftCloseReceipt(data: any, store: StoreInfo | null | undefined): ReceiptLine[] {
  const lines = header(store);
  lines.push(center('SHIFT / DAY CLOSE & HANDOVER', true), text(`DATE: ${data.time ?? ''}`));
  if (data.dayId) lines.push(text(`DAY SESSION #: ${data.dayId}`));
  lines.push(rule, row('CASHIER', data.cashierName || 'N/A'), row('HANDOVER TO', data.managerName || 'Manager'), rule);
  lines.push(
    row('OPENING FLOAT', money(data.openingFloat)),
    row('TOTAL ORDERS', String(data.totalOrders || 0)),
    row('CASH SALES', money(data.cashSales)),
    row('CARD SALES', money(data.cardSales)),
    row('ONLINE/OTHER', money(data.onlineSales)),
    row('TOTAL NET SALES', money(data.totalNetSales), true),
    row('CASH OUT/EXPENSES', money(data.cashOutAmount)),
    rule,
  );
  for (const denom of [5000, 1000, 500, 100, 50, 20, 10, 5, 2, 1]) {
    const count = data.denominations?.[denom] || 0;
    if (count) lines.push(row(`Rs ${denom} x ${count}`, String(denom * count)));
  }
  lines.push(
    rule,
    row('EXPECTED CASH', money(data.expectedCash)),
    row('COUNTED CASH', money(data.countedCash), true),
    row('VARIANCE', money(data.variance)),
    { kind: 'feed' },
    text('Cashier Signature: ____________'),
    { kind: 'feed' },
    text('Manager Signature: ____________'),
  );
  return lines;
}
