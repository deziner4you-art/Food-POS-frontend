import { ForbiddenException } from '@nestjs/common';
import { PrismaService } from '../../database/prisma/prisma.service';
import { assertTenantStoreAccess } from './tenant.util';

// Owners of a tenant (or of a franchise branch).
export const OWNER_ROLES = ['Super Admin', 'Brand Owner', 'Business Owner', 'Branch Owner', 'Owner'];
// Roles that may give a manual discount (with the owner's key).
export const MANAGER_ROLES = ['Manager', 'Branch Manager'];

/** Role of the caller, read from the database (tokens carry none). */
export async function getRoleName(prisma: PrismaService, user: any): Promise<string | null> {
  const id = Number(user?.sub);
  if (!Number.isInteger(id) || id <= 0) return null;
  const row = await prisma.user.findUnique({ where: { id }, select: { role: { select: { name: true } } } });
  return row?.role?.name ?? null;
}

/** Only an owner of this store (same brand, or the franchise branch itself). */
export async function assertStoreOwner(prisma: PrismaService, user: any, storeId: number): Promise<void> {
  const role = await getRoleName(prisma, user);
  if (!role || !OWNER_ROLES.includes(role)) throw new ForbiddenException('Only the owner can change this.');
  if (role === 'Super Admin') return;
  const store = await prisma.store.findUnique({ where: { id: storeId }, select: { brand_id: true } });
  if (!store || store.brand_id !== Number(user.active_brand_id)) {
    throw new ForbiddenException('You do not have access to this store.');
  }
  if (role === 'Branch Owner' && storeId !== Number(user.active_store_id)) {
    throw new ForbiddenException('You do not have access to this store.');
  }
}

// Roles that work across every branch of their own brand.
export const BRAND_WIDE_ROLES = ['Head Office', 'Brand Owner', 'Business Owner', 'Owner'];

/**
 * Super Admin: any store. Brand-wide roles: any store of their brand.
 * Everyone else (including terminal sessions): only their active store.
 */
export async function assertStoreInScope(prisma: PrismaService, user: any, storeId: number): Promise<void> {
  const role = await getRoleName(prisma, user);
  if (role === 'Super Admin') return;
  if (role && BRAND_WIDE_ROLES.includes(role)) {
    const store = Number.isInteger(storeId) && storeId > 0
      ? await prisma.store.findUnique({ where: { id: storeId }, select: { brand_id: true } })
      : null;
    if (!store || store.brand_id !== Number(user.active_brand_id)) {
      throw new ForbiddenException('You do not have access to this store.');
    }
    return;
  }
  await assertTenantStoreAccess(prisma, user, storeId);
}
