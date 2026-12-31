import { BadRequestException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { priceFromCatalog } from './catalog-price.util';
import { PosOrderItemDto } from '../../modules/business/pos-orders/dto/create-pos-order.dto';

const catalog = [
  {
    id: 1,
    name: 'Pizza',
    price: 500,
    variants: [{ id: 11, price: 900 }],
    categories: [{ id: 7, name: 'Pizza' }],
    modifierGroups: [{ modifierGroup: { modifiers: [{ id: 21, additional_price: 50 }] } }],
  },
  { id: 2, name: 'Cheese', price: 80, variants: [], categories: [{ id: 8, name: 'Extra Toppings' }], modifierGroups: [] },
  { id: 3, name: 'Cola', price: 100, variants: [], categories: [{ id: 9, name: 'Drinks' }], modifierGroups: [] },
];

const prisma = { product: { findMany: jest.fn().mockResolvedValue(catalog) } };
const pos = { requireSellable: false, keepHigherClientPrice: 'always' as const };
const price = async (line: any) => (await priceFromCatalog(prisma, 1, 1, [line], pos))[0].price;

describe('priceFromCatalog', () => {
  it('replaces a tampered price with size + add-on + topping prices', async () => {
    await expect(
      price({ product_id: 1, variant_id: 11, modifier_ids: [21], topping_ids: [2], quantity: 1, price: 1 }),
    ).resolves.toBe(1030);
  });

  it('uses the catalog price for a plain line, whatever the client sent', async () => {
    await expect(price({ product_id: 3, modifier_ids: [], topping_ids: [], quantity: 2, price: 1 })).resolves.toBe(100);
  });

  it('keeps toppings billed for an older POS that sends no ids, but never goes below catalog', async () => {
    await expect(price({ product_id: 3, quantity: 1, price: 180 })).resolves.toBe(180);
    await expect(price({ product_id: 3, quantity: 1, price: 1 })).resolves.toBe(100);
  });

  it('rejects a topping that is not an extra-topping product, and unknown extras, sizes or products', async () => {
    await expect(price({ product_id: 1, topping_ids: [3], price: 1 })).rejects.toThrow(BadRequestException);
    await expect(price({ product_id: 1, modifier_ids: [999], price: 1 })).rejects.toThrow(BadRequestException);
    await expect(price({ product_id: 1, variant_id: 999, price: 1 })).rejects.toThrow(BadRequestException);
    await expect(price({ product_id: 999, price: 1 })).rejects.toThrow(BadRequestException);
  });

  it('the POS order DTO keeps the extra ids instead of the whitelist dropping them', () => {
    const dto = plainToInstance(PosOrderItemDto, { product_id: 1, quantity: 1, price: 1, modifier_ids: [21], topping_ids: [2] });
    expect(validateSync(dto, { whitelist: true })).toHaveLength(0);
    expect(dto).toMatchObject({ modifier_ids: [21], topping_ids: [2] });
  });
});
