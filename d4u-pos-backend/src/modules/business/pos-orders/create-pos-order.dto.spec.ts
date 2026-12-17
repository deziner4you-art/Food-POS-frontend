import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreatePosOrderDto } from './dto/create-pos-order.dto';

const make = (items: any[]) =>
  plainToInstance(CreatePosOrderDto, { store_id: 1, created_by: 1, items });

describe('CreatePosOrderDto - order integrity', () => {
  it('accepts a normal order', async () => {
    expect(await validate(make([{ product_id: 1, quantity: 2, price: 150 }]))).toHaveLength(0);
  });
  it.each([
    ['zero quantity', { product_id: 1, quantity: 0, price: 10 }],
    ['negative quantity', { product_id: 1, quantity: -3, price: 10 }],
    ['fractional quantity', { product_id: 1, quantity: 1.5, price: 10 }],
    ['absurd quantity', { product_id: 1, quantity: 100000, price: 10 }],
    ['negative price', { product_id: 1, quantity: 1, price: -500 }],
  ])('rejects %s', async (_n, item) => {
    expect((await validate(make([item]))).length).toBeGreaterThan(0);
  });
  it('rejects an empty cart', async () => {
    expect((await validate(make([]))).length).toBeGreaterThan(0);
  });
});
