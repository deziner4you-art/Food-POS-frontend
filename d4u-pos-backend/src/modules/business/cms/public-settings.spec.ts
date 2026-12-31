import { CmsService } from './cms.service';
import { CAMPAIGN_INCLUDE } from '../pos-orders/campaign-resolver.service';

describe('public CMS settings', () => {
  const sensitive = [
    'owner_name', 'owner_phone', 'owner_email', 'status_reason', 'status_changed_by',
    'deleted_by', 'deleted_reason', 'restored_by', 'saas_package_id',
  ];

  function check(include: any) {
    expect(include.brand.select.currency).toBe(true);
    expect(include.brand.select.vat_percentage).toBe(true);
    expect(include.brand.select.deleted_reason).toBeUndefined();
    for (const field of sensitive) expect(include.store.select[field]).toBeUndefined();
  }

  it('reads only public store / brand columns', async () => {
    const findFirst = jest.fn().mockResolvedValue({ id: 1 });
    await new CmsService({ cmsSettings: { findFirst } } as any).getSettings(1);
    check(findFirst.mock.calls[0][0].include);
  });

  it('does the same when the settings row is first created', async () => {
    const create = jest.fn().mockResolvedValue({ id: 1 });
    await new CmsService({
      cmsSettings: { findFirst: jest.fn().mockResolvedValue(null), create },
      store: { findUnique: jest.fn().mockResolvedValue({ id: 1, brand_id: 1 }) },
    } as any).getSettings(1);
    check(create.mock.calls[0][0].include);
  });

  it('public campaigns never carry the full store row', () => {
    expect(CAMPAIGN_INCLUDE.target_stores.select).toEqual({ id: true, name: true, brand_id: true });
  });
});
