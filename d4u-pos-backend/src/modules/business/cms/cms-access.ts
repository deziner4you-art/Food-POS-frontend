import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../../database/prisma/prisma.service';
import { BRAND_WIDE_ROLES, getRoleName } from '../../../common/utils/store-role.util';
import { assertTenantBrandAccess } from '../../../common/utils/tenant.util';

/**
 * Banner writes. `targets` are the branches the request points the banner at
 * (undefined = targeting is not being changed). A banner with no branches is
 * brand-wide, so only brand-level roles may create or touch one.
 */
export async function assertBannerWrite(
  prisma: PrismaService,
  user: any,
  opts: { bannerId?: number; brandId?: number; targets?: number[] },
): Promise<void> {
  let brandId = opts.brandId;
  let current: number[] | undefined;
  if (opts.bannerId !== undefined) {
    const banner = await prisma.cmsBanner.findUnique({
      where: { id: opts.bannerId },
      select: { brand_id: true, target_stores: { select: { id: true } } },
    });
    if (!banner) throw new NotFoundException('Banner not found.');
    brandId = banner.brand_id;
    current = banner.target_stores.map((s) => s.id);
  }
  if (!brandId && opts.targets?.length) {
    const first = await prisma.store.findUnique({ where: { id: opts.targets[0] }, select: { brand_id: true } });
    brandId = first?.brand_id;
  }
  if (!brandId) throw new BadRequestException('brand_id is required (select at least one branch).');

  await assertTenantBrandAccess(prisma, user, brandId);

  const targets = opts.targets ?? [];
  if (targets.length) {
    const stores = await prisma.store.findMany({ where: { id: { in: targets } }, select: { id: true, brand_id: true } });
    if (stores.length !== new Set(targets).size || stores.some((s) => s.brand_id !== brandId)) {
      throw new ForbiddenException('A selected branch does not belong to this brand.');
    }
  }

  const role = await getRoleName(prisma, user);
  if (role === 'Super Admin' || (role && BRAND_WIDE_ROLES.includes(role))) return;

  const own = Number(user.active_store_id);
  const onlyOwn = (ids: number[]) => ids.length > 0 && ids.every((id) => id === own);
  if ((current !== undefined && !onlyOwn(current)) || (opts.targets !== undefined && !onlyOwn(opts.targets))
    || (current === undefined && opts.targets === undefined)) {
    throw new ForbiddenException('You can only manage banners of your own branch.');
  }
}
