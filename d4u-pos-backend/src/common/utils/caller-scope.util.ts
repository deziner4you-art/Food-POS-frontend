import { ForbiddenException } from '@nestjs/common';
import { PrismaService } from '../../database/prisma/prisma.service';

/**
 * The JWT carries only identity (sub, active_brand_id, active_store_id) -- no
 * role and no `brand_id`. Reading `req.user.role` / `req.user.brand_id` is
 * therefore always undefined, which silently turned every "scope to my
 * brand" filter into "no filter" (a Brand Owner saw every tenant).
 * Role and brand are resolved here from the database, server-side.
 */
export interface CallerScope {
  roleName: string | null;
  isSuperAdmin: boolean;
  /** Active workspace brand, or the user's own brand; null if unresolved. */
  brandId: number | null;
}

function positiveInt(v: unknown): number | null {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : null;
}

export async function resolveCallerScope(
  prisma: PrismaService,
  jwtUser: any,
): Promise<CallerScope> {
  const userId = positiveInt(jwtUser?.sub);
  if (!userId) return { roleName: null, isSuperAdmin: false, brandId: null };

  const dbUser = await prisma.user.findUnique({
    where: { id: userId },
    select: { brand_id: true, store_id: true, role: { select: { name: true } } },
  });
  const roleName = dbUser?.role?.name ?? null;
  let brandId = positiveInt(jwtUser?.active_brand_id) ?? positiveInt(dbUser?.brand_id);
  // brand_id is nullable on User; fall back to the brand of the user's store
  // so branch-level users are not locked out by the new scoping.
  const storeId = positiveInt(jwtUser?.active_store_id) ?? positiveInt(dbUser?.store_id);
  if (!brandId && storeId) {
    const store = await prisma.store.findUnique({ where: { id: storeId }, select: { brand_id: true } });
    brandId = positiveInt(store?.brand_id);
  }
  return { roleName, isSuperAdmin: roleName === 'Super Admin', brandId };
}

/**
 * Roles that only a Super Admin may hand out. A Brand Owner (or anyone below)
 * must not be able to create or promote a user to the same tier or above.
 */
export const SUPER_ADMIN_ONLY_ROLES: readonly string[] = [
  'Super Admin',
  'Business Owner',
  'Business Admin',
  'Brand Owner',
  'Owner',
  'HeadOffice',
  'Head Office',
];

export function isRoleAssignableBy(roleName: string, scope: CallerScope): boolean {
  if (scope.isSuperAdmin) return true;
  const target = roleName.trim().toLowerCase();
  return !SUPER_ADMIN_ONLY_ROLES.some((r) => r.toLowerCase() === target);
}

export function assertRoleAssignableBy(roleName: string, scope: CallerScope): void {
  if (!isRoleAssignableBy(roleName, scope)) {
    throw new ForbiddenException(`You are not allowed to assign the "${roleName}" role.`);
  }
}
