import { Injectable, NotFoundException, UnauthorizedException, ForbiddenException } from '@nestjs/common';
import { PrismaService } from '../../../database/prisma/prisma.service';
import { SystemRoles } from '../../../common/enums/roles.enum';
import * as bcrypt from 'bcryptjs';
import { TwoFactorService } from '../auth/two-factor.service';
import { assertMasterKey } from '../../../common/security/master-key.util';
import { resolveCallerScope } from '../../../common/utils/caller-scope.util';

@Injectable()
export class StoresService {
  constructor(private prisma: PrismaService) {}

  // `user` is the decoded JWT. The token has no role/brand_id, so scope is
  // resolved from the DB. An authenticated non-Super-Admin only ever sees
  // their own brand; if that cannot be resolved the result is empty
  // (fail closed). No token at all keeps the pre-existing public behaviour.
  /** Destructive platform actions need the Authenticator code when the actor has 2FA on. */
  assertStepUp(userId: number | undefined, code?: string) {
    return new TwoFactorService(this.prisma).assertStepUp(userId, code);
  }

  /**
   * Unauthenticated callers (website branch picker, online ordering) get a
   * whitelist only: no owner contacts, package/module entitlements, business-day
   * state, subscription or status internals.
   */
  async getPublicStores() {
    const stores = await this.prisma.store.findMany({
      where: { status: 'ACTIVE', brand: { status: 'ACTIVE' } },
      select: {
        id: true,
        brand_id: true,
        name: true,
        location: true,
        address: true,
        map_pin: true,
        landline: true,
        whatsapp: true,
        email: true,
        website: true,
        is_online: true,
        status: true,
        brand: { select: { id: true, name: true, currency: true } },
      },
      orderBy: { id: 'asc' },
    });
    return stores;
  }

  async getPublicBrands() {
    return this.prisma.brand.findMany({
      where: { status: 'ACTIVE' },
      select: { id: true, name: true, currency: true },
      orderBy: { id: 'asc' },
    });
  }

  async getAllBrands(user?: any) {
    if (!user) return this.getPublicBrands();
    const whereClause: any = { status: 'ACTIVE' };
    if (user) {
      const scope = await resolveCallerScope(this.prisma, user);
      if (!scope.isSuperAdmin) {
        if (!scope.brandId) return [];
        whereClause.id = scope.brandId;
      }
    }
    return this.prisma.brand.findMany({
      where: whereClause,
      include: { stores: { where: { status: { in: ['ACTIVE', 'SUSPENDED', 'MAINTENANCE'] } } }, subscription: { include: { package: true } } },
      orderBy: { id: 'asc' },
    });
  }

  async getAllStores(user?: any) {
    if (!user) return this.getPublicStores();
    const whereClause: any = { status: { in: ['ACTIVE', 'SUSPENDED', 'MAINTENANCE'] } };
    if (user) {
      const scope = await resolveCallerScope(this.prisma, user);
      if (!scope.isSuperAdmin) {
        if (!scope.brandId) return [];
        whereClause.brand_id = scope.brandId;
      }
    }
    if (user && user.store_id) {
      whereClause.id = user.store_id;
    }
    return this.prisma.store.findMany({
      where: whereClause,
      include: { 
        brand: true, 
        saas_package: { include: { modules: true } },
        businessDays: { where: { status: 'OPEN' }, select: { id: true, status: true } }
      },
      orderBy: { id: 'asc' },
    });
  }

  async getDeletedStores() {
    return this.prisma.store.findMany({
      where: { status: 'RECYCLED' },
      include: { brand: true },
      orderBy: { deleted_at: 'desc' },
    });
  }

  async getDeletedBrands() {
    return this.prisma.brand.findMany({
      where: { status: 'RECYCLED' },
      include: { stores: { where: { status: 'RECYCLED' } } },
      orderBy: { deleted_at: 'desc' },
    });
  }

  // What a branch prints on receipts and tickets. Set once per branch.
  async getReceiptInfo(id: number) {
    const store = await this.prisma.store.findUnique({
      where: { id },
      select: { id: true, name: true, address: true, landline: true, brand: { select: { name: true } } },
    });
    if (!store) throw new NotFoundException(`Store #${id} not found`);
    const cms = await this.prisma.cmsSettings.findUnique({
      where: { store_id: id },
      select: { address: true, contactPhone: true, receiptFooter: true },
    });
    return {
      store_id: store.id,
      brand_name: store.brand?.name ?? '',
      store_name: store.name,
      address: cms?.address || store.address || '',
      phone: cms?.contactPhone || store.landline || '',
      footer: cms?.receiptFooter || '',
    };
  }

  // Writes the store and its website settings together so both show the same.
  async updateReceiptInfo(id: number, data: { address?: string; phone?: string; footer?: string }) {
    const store = await this.prisma.store.findUnique({ where: { id }, select: { brand_id: true } });
    if (!store) throw new NotFoundException(`Store #${id} not found`);
    const address = data.address?.trim();
    const phone = data.phone?.trim();
    const footer = data.footer?.trim();
    const cms = { address, contactPhone: phone, receiptFooter: footer };
    await this.prisma.$transaction([
      this.prisma.store.update({ where: { id }, data: { address, landline: phone } }),
      this.prisma.cmsSettings.upsert({
        where: { store_id: id },
        create: { store_id: id, brand_id: store.brand_id, tax_percentage: 10, ...cms },
        update: cms,
      }),
    ]);
    return this.getReceiptInfo(id);
  }

  async getStore(id: number, user?: any) {
    const store = await this.prisma.store.findUnique({
      where: { id },
      include: { brand: true },
    });
    if (!store) throw new NotFoundException(`Store #${id} not found`);
    if (user) {
      const scope = await resolveCallerScope(this.prisma, user);
      if (!scope.isSuperAdmin && store.brand_id !== scope.brandId) {
        throw new ForbiddenException(`Access to Store #${id} denied.`);
      }
    }
    return store;
  }

  async createStore(data: {
    name: string;
    brand_id: number;
    location?: string;
    is_online?: boolean;
    saas_package_id?: number | null;
  }) {
    return this.prisma.store.create({
      data: {
        name: data.name,
        brand_id: data.brand_id,
        location: data.location,
        is_online: data.is_online ?? true,
        saas_package_id: data.saas_package_id || null,
      },
      include: { saas_package: true },
    });
  }

  async updateStore(
    id: number,
    data: {
      name?: string;
      location?: string;
      is_online?: boolean;
      status?: string;
      saas_package_id?: number | null;
    },
  ) {
    const pkgId = data.saas_package_id === 0 ? null : data.saas_package_id;
    const store = await this.prisma.store.update({
      where: { id },
      data: {
        ...data,
        saas_package_id: pkgId,
      },
      include: { saas_package: true },
    });

    if (pkgId && store.brand_id) {
      const pkg = await this.prisma.package.findUnique({ where: { id: pkgId } });
      if (pkg) {
        await this.prisma.subscription.upsert({
          where: { brand_id: store.brand_id },
          create: {
            brand_id: store.brand_id,
            package_id: pkg.id,
            rental_amount: pkg.monthly_rental,
            currency: pkg.currency || 'PKR',
            billing_cycle: pkg.billing_cycle || 'MONTHLY',
            start_date: new Date(),
            next_billing_date: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
            expiry_date: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000),
            grace_period_days: 14,
            status: 'ACTIVE',
          },
          update: {
            package_id: pkg.id,
            rental_amount: pkg.monthly_rental,
            status: 'ACTIVE',
          },
        });
      }
    }

    return store;
  }

  async updateStoreLifecycle(
    id: number,
    data: {
      status: 'ACTIVE' | 'SUSPENDED' | 'MAINTENANCE' | 'RECYCLED';
      reason?: string;
      resume_at?: Date;
      changed_by?: string;
    },
  ) {
    const isOnline = data.status === 'ACTIVE';
    return this.prisma.store.update({
      where: { id },
      data: {
        status: data.status,
        is_online: isOnline,
        status_reason: data.reason ?? null,
        status_changed_by: data.changed_by ?? 'Super Admin',
        status_changed_at: new Date(),
        resume_at: data.resume_at ?? null,
      },
      include: { brand: true, saas_package: true },
    });
  }

  async bulkDeleteStoresWithPassword(storeIds: number[], userId: number, passwordInput: string, reason: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new NotFoundException('User not found');
    
    let isMatch = false;
    if (user.hashedPin.startsWith('$2')) {
      isMatch = await bcrypt.compare(passwordInput, user.hashedPin);
    } else {
      isMatch = user.hashedPin === passwordInput;
    }

    if (!isMatch) throw new UnauthorizedException('Incorrect password');

    return this.prisma.$transaction(async (tx) => {
      await tx.store.updateMany({
        where: { id: { in: storeIds } },
        data: {
          status: 'RECYCLED',
          deleted_at: new Date(),
          deleted_by: user.name || 'Admin',
          deleted_reason: reason,
        },
      });
      return { success: true };
    });
  }

  /** Lets the admin UI check the key server-side before opening the recycle bin. */
  verifyMasterKey(masterKey: string) {
    assertMasterKey(masterKey);
    return { ok: true };
  }

  async restoreStores(storeIds: number[], masterKey: string) {
    assertMasterKey(masterKey);
    return this.prisma.$transaction(async (tx) => {
      await tx.store.updateMany({
        where: { id: { in: storeIds } },
        data: { 
          status: 'ACTIVE',
          restored_at: new Date(),
          restored_by: 'Master'
        },
      });
      return { success: true };
    });
  }

  async bulkDeleteBrandsWithPassword(brandIds: number[], userId: number, password: string, reason: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
    });

    if (!user || user.role_id !== 3) {
      throw new ForbiddenException('Only Super Admin can delete brands');
    }

    let isMatch = false;
    if (user.hashedPin.startsWith('$2')) {
      isMatch = await bcrypt.compare(password, user.hashedPin);
    } else {
      isMatch = user.hashedPin === password;
    }

    if (!isMatch) {
      throw new UnauthorizedException('Incorrect password');
    }

    return this.prisma.$transaction(async (tx) => {
      await tx.brand.updateMany({
        where: { id: { in: brandIds } },
        data: { 
          status: 'RECYCLED',
          deleted_at: new Date(),
          deleted_by: user.name || 'Super Admin',
          deleted_reason: reason,
        },
      });

      // Soft delete ONLY the active stores to prevent overwriting originally deleted stores
      await tx.store.updateMany({
        where: { brand_id: { in: brandIds }, status: 'ACTIVE' },
        data: { 
          status: 'RECYCLED',
          deleted_at: new Date(),
          deleted_by: user.name || 'Super Admin',
          deleted_reason: 'CASCADE_DELETE',
        },
      });

      return { success: true, count: brandIds.length };
    });
  }

  async restoreBrands(brandIds: number[], masterKey: string) {
    assertMasterKey(masterKey);

    return this.prisma.$transaction(async (tx) => {
      await tx.brand.updateMany({
        where: { id: { in: brandIds } },
        data: { 
          status: 'ACTIVE',
          restored_at: new Date(),
          restored_by: 'Master'
        },
      });

      // Restore ONLY the stores that were soft-deleted by the brand cascade
      await tx.store.updateMany({
        where: { brand_id: { in: brandIds }, status: 'RECYCLED', deleted_reason: 'CASCADE_DELETE' },
        data: { 
          status: 'ACTIVE',
          restored_at: new Date(),
          restored_by: 'Master',
          deleted_reason: null
        },
      });

      return { success: true, count: brandIds.length };
    });
  }

  async deleteStore(id: number) {
    return this.prisma.store.update({
      where: { id },
      data: { status: 'RECYCLED', deleted_at: new Date() },
    });
  }
}
