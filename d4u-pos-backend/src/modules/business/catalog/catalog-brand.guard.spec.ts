import { ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { CatalogBrandGuard, CatalogResource } from './catalog-brand.guard';

// Ids below 100 belong to brand 1, the rest to brand 2.
const brandOf = (id: number) => (id < 100 ? 1 : 2);
const delegate = (shape: (id: number) => object) => ({
  findMany: jest.fn(({ where }) => Promise.resolve(where.id.in.map((id: number) => ({ id, ...shape(id) })))),
});
const byStore = (id: number) => ({ store: { brand_id: brandOf(id) } });

function setup(role: string) {
  const prisma = {
    user: { findUnique: jest.fn().mockResolvedValue({ brand_id: 1, store_id: 1, role: { name: role } }) },
    store: {
      ...delegate((id) => ({ brand_id: brandOf(id) })),
      findUnique: jest.fn(({ where }) => Promise.resolve({ brand_id: brandOf(where.id) })),
    },
    menu: delegate((id) => ({ brand_id: brandOf(id) })),
    categoryGroup: delegate((id) => ({ menu: { brand_id: brandOf(id) } })),
    category: delegate((id) => ({ store_id: id })),
    product: delegate(byStore),
    modifierGroup: delegate(byStore),
    modifier: delegate((id) => ({ modifierGroup: byStore(id) })),
    availabilityRule: delegate(byStore),
    recipe: delegate(byStore),
  };
  const run = (req: object, ownedId?: CatalogResource, isPublic = false) => {
    const reflector = {
      getAllAndOverride: () => isPublic,
      get: () => ownedId,
    } as unknown as Reflector;
    const context = {
      getHandler: () => null,
      getClass: () => null,
      switchToHttp: () => ({ getRequest: () => ({ user: { sub: 5, active_brand_id: 1 }, params: {}, query: {}, ...req }) }),
    } as any;
    return new CatalogBrandGuard(prisma as any, reflector).canActivate(context);
  };
  return { run };
}

describe('CatalogBrandGuard', () => {
  const { run } = setup('Brand Owner');

  it.each<CatalogResource>(['menu', 'categoryGroup', 'category', 'product', 'modifierGroup', 'modifier', 'availabilityRule'])(
    "allows its own %s and refuses another brand's",
    async (resource) => {
      await expect(run({ params: { id: '7' } }, resource)).resolves.toBe(true);
      await expect(run({ params: { id: '107' } }, resource)).rejects.toThrow(ForbiddenException);
    },
  );

  it.each([
    { query: { store_id: '101' } },
    { body: { store_id: 101 } },
    { body: { store_id: 1, category_ids: [2, 103] } },
    { body: { assigned_store_ids: [1, 101] } },
    { body: { variants: [{ recipe_id: 104 }] } },
    { body: { items: [{ id: 2 }, { id: 102 }] } },
    { params: { product_id: '3', group_id: '103' } },
    { body: { brand_id: 2 } },
  ])("refuses a request naming another brand's record: %j", async (req) => {
    await expect(run(req)).rejects.toThrow(ForbiddenException);
  });

  it('ignores empty values and leaves public routes and Super Admin alone', async () => {
    await expect(run({ query: { store_id: 'null' }, body: { category_group_id: null } })).resolves.toBe(true);
    await expect(run({ params: { store_id: '101' } }, undefined, true)).resolves.toBe(true);
    await expect(setup('Super Admin').run({ params: { id: '107' } }, 'product')).resolves.toBe(true);
  });
});
