import { StoresService } from './stores.service';

describe('Stores public vs authenticated listing', () => {
  const prisma: any = {
    store: { findMany: jest.fn().mockResolvedValue([{ id: 1 }]) },
    brand: { findMany: jest.fn().mockResolvedValue([{ id: 1 }]) },
    user: { findUnique: jest.fn() },
  };
  const svc = new StoresService(prisma);
  beforeEach(() => jest.clearAllMocks());

  it('anonymous GET /stores returns a whitelist only (no package/modules/business days/owner data)', async () => {
    await svc.getAllStores(undefined);
    const q = prisma.store.findMany.mock.calls[0][0];
    expect(q.include).toBeUndefined();
    expect(Object.keys(q.select)).not.toEqual(expect.arrayContaining(['owner_phone']));
    for (const f of ['owner_name', 'owner_phone', 'owner_email', 'saas_package', 'businessDays', 'saas_package_id', 'vat_percentage']) {
      expect(q.select[f]).toBeUndefined();
    }
    expect(q.where.status).toBe('ACTIVE');
    expect(q.select.id).toBe(true);
    expect(q.select.name).toBe(true);
  });

  it('anonymous GET /stores/brands exposes only id/name/currency (no subscription/package)', async () => {
    await svc.getAllBrands(undefined);
    const q = prisma.brand.findMany.mock.calls[0][0];
    expect(q.include).toBeUndefined();
    expect(Object.keys(q.select).sort()).toEqual(['currency', 'id', 'name']);
  });
});
