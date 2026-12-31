import { CatalogService } from './catalog.service';

describe('CatalogService.assertMenuWrite', () => {
  const prisma = (role: string) => ({
    menu: { findUnique: jest.fn().mockResolvedValue({ brand_id: 44 }) },
    store: {
      findMany: jest.fn(({ where }) =>
        Promise.resolve(where.id.in.map((id: number) => ({ brand_id: id === 1 ? 1 : 44 }))),
      ),
    },
    brand: { findUnique: jest.fn().mockResolvedValue({ id: 44 }) },
    user: { findUnique: jest.fn().mockResolvedValue({ role: { name: role } }) },
  });
  const check = (role: string, activeBrand: number, storeIds?: number[]) =>
    new CatalogService(prisma(role) as any).assertMenuWrite(
      { sub: 5, active_brand_id: activeBrand },
      { menuId: 9, storeIds },
    );

  it("rejects another brand's owner", async () => {
    await expect(check('Brand Owner', 1)).rejects.toThrow('do not have access');
  });
  it('allows the owning brand and Super Admin', async () => {
    await expect(check('Brand Owner', 44, [55])).resolves.toBeUndefined();
    await expect(check('Super Admin', 1)).resolves.toBeUndefined();
  });
  it('refuses a branch of another brand', async () => {
    await expect(check('Super Admin', 1, [1])).rejects.toThrow('same brand');
  });
});
