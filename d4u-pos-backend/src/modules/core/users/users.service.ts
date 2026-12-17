import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import {
  resolveCallerScope,
  isRoleAssignableBy,
  assertRoleAssignableBy,
} from '../../../common/utils/caller-scope.util';
import { PrismaService } from '../../../database/prisma/prisma.service';
import * as bcrypt from 'bcryptjs';

@Injectable()
export class UsersService {
  constructor(private prisma: PrismaService) {}

  /** Never ship credential material to the browser (PIN hash, TOTP secret, recovery hashes). */
  private static readonly SECRET_FIELDS = ['hashedPin', 'totp_secret', 'totp_recovery_hashes', 'totp_last_step'] as const;
  private stripSecrets<T extends Record<string, any>>(u: T): Omit<T, 'hashedPin' | 'totp_secret' | 'totp_recovery_hashes' | 'totp_last_step'> {
    const copy: any = { ...u };
    for (const f of UsersService.SECRET_FIELDS) delete copy[f];
    return copy;
  }

  /**
   * Tenant-scoped listing. Super Admin may list everything (optionally filtered);
   * anyone else only ever sees users of their own brand, and a store/brand filter
   * naming another tenant is refused instead of silently honoured.
   */
  async listUsers(caller: any, filter: { store_id?: number; brand_id?: number }) {
    const scope = await resolveCallerScope(this.prisma, caller);
    const where: any = {};
    if (!scope.isSuperAdmin) {
      if (!scope.brandId) return [];
      if (filter.brand_id && filter.brand_id !== scope.brandId) {
        throw new ForbiddenException(`Access to brand #${filter.brand_id} denied.`);
      }
      if (filter.store_id) {
        const store = await this.prisma.store.findUnique({ where: { id: filter.store_id }, select: { brand_id: true } });
        if (!store || store.brand_id !== scope.brandId) {
          throw new ForbiddenException(`Access to store #${filter.store_id} denied.`);
        }
      }
      // Users may have a null brand_id; count them via their store's brand too.
      where.OR = [{ brand_id: scope.brandId }, { store: { brand_id: scope.brandId } }];
    } else if (filter.brand_id) {
      where.brand_id = filter.brand_id;
    }
    if (filter.store_id) where.store_id = filter.store_id;

    const users = await this.prisma.user.findMany({
      where,
      include: { role: true, store: true },
      orderBy: { id: 'asc' },
    });
    return users.map((u) => this.stripSecrets(u));
  }

  // Only roles the caller is allowed to hand out (privilege-escalation guard).
  async getRoles(caller: any) {
    const scope = await resolveCallerScope(this.prisma, caller);
    const roles = await this.prisma.role.findMany({ orderBy: { id: 'asc' } });
    return roles.filter((r) => isRoleAssignableBy(r.name, scope));
  }

  // Server-side enforcement: hiding roles in the UI is not enough, a crafted
  // POST/PATCH with role_id=3 (Super Admin) must be refused too.
  private async assertCallerMayAssignRole(caller: any, roleId: number) {
    const scope = await resolveCallerScope(this.prisma, caller);
    if (scope.isSuperAdmin) return;
    const role = await this.prisma.role.findUnique({ where: { id: roleId }, select: { name: true } });
    if (!role) throw new BadRequestException(`Role #${roleId} not found.`);
    assertRoleAssignableBy(role.name, scope);
  }

  async createUser(caller: any, data: {
    name: string;
    phone: string;
    pin: string;
    role_id: number;
    store_id?: number;
    brand_id?: number;
    image_url?: string;
    module_permissions?: Record<string, boolean>;
    rider_details?: any;
    emp_id?: string;
    email?: string;
    designation?: string;
    status?: string;
    joining_date?: Date;
    notes?: string;
  }) {
    if (data.role_id === 0) {
      let riderRole = await this.prisma.role.findFirst({
        where: { name: 'Rider' },
      });
      if (!riderRole) {
        riderRole = await this.prisma.role.create({
          data: { id: 11, name: 'Rider', permissions: {} },
        });
      }
      data.role_id = riderRole.id;
    }

    await this.assertCallerMayAssignRole(caller, data.role_id);

    const existing = await this.prisma.user.findUnique({
      where: { phone: data.phone },
    });
    if (existing)
      throw new BadRequestException(
        `Phone ${data.phone} is already registered`,
      );

    const hashedPin = data.pin ? await bcrypt.hash(data.pin, 10) : await bcrypt.hash('1234', 10);

    // Sprint 28.9: brand_id must never silently default to brand #1 — that
    // misassigns any new staff/rider whose form omitted brand_id straight
    // into another tenant. If a store_id is given, the store's own brand is
    // authoritative (also guards against a mismatched brand_id/store_id pair
    // ever being passed together); otherwise an explicit brand_id is required.
    let resolvedBrandId = data.brand_id;
    if (data.store_id) {
      const store = await this.prisma.store.findUnique({ where: { id: data.store_id }, select: { brand_id: true } });
      if (!store) throw new BadRequestException(`Store #${data.store_id} not found.`);
      resolvedBrandId = store.brand_id;
    }
    if (!resolvedBrandId) {
      throw new BadRequestException('brand_id or store_id is required to create a user.');
    }

    return this.prisma.user.create({
      data: {
        name: data.name,
        phone: data.phone,
        hashedPin: hashedPin,
        role_id: data.role_id,
        store_id: data.store_id || null,
        brand_id: resolvedBrandId,
        image_url: data.image_url || null,
        module_permissions: data.module_permissions || {},
        rider_details: data.rider_details || null,
        emp_id: data.emp_id || null,
        email: data.email || null,
        designation: data.designation || null,
        status: data.status || 'ACTIVE',
        joining_date: data.joining_date ? new Date(data.joining_date) : null,
        notes: data.notes || null,
      },
      include: { role: true, store: true },
    }).then((u) => this.stripSecrets(u));
  }

  async updateUser(
    caller: any,
    id: number,
    data: {
      name?: string;
      phone?: string;
      pin?: string;
      role_id?: number;
      store_id?: number;
      image_url?: string;
      module_permissions?: Record<string, boolean>;
      rider_details?: any;
      emp_id?: string;
      email?: string;
      designation?: string;
      status?: string;
      joining_date?: Date;
      notes?: string;
    },
  ) {
    const user = await this.prisma.user.findUnique({ where: { id } });
    if (!user) throw new NotFoundException(`User #${id} not found`);

    if (data.role_id === 0) {
      let riderRole = await this.prisma.role.findFirst({
        where: { name: 'Rider' },
      });
      if (!riderRole) {
        riderRole = await this.prisma.role.create({
          data: { id: 11, name: 'Rider', permissions: {} },
        });
      }
      data.role_id = riderRole.id;
    }

    // Neither promote someone into a privileged role, nor let a lower-tier
    // caller modify an account that already holds one.
    const callerScope = await resolveCallerScope(this.prisma, caller);
    const isSelfNoRoleChange =
      Number(caller?.sub) === id &&
      (data.role_id === undefined || data.role_id === user.role_id);
    if (!callerScope.isSuperAdmin && !isSelfNoRoleChange) {
      const current = await this.prisma.role.findUnique({ where: { id: user.role_id }, select: { name: true } });
      if (current) assertRoleAssignableBy(current.name, callerScope);
      if (data.role_id !== undefined) await this.assertCallerMayAssignRole(caller, data.role_id);
    }

    const updateData: any = {};
    if (data.name !== undefined) updateData.name = data.name;
    if (data.phone !== undefined) updateData.phone = data.phone;
    if (data.pin !== undefined) updateData.hashedPin = await bcrypt.hash(data.pin, 10);
    if (data.role_id !== undefined) updateData.role_id = data.role_id;
    if (data.store_id !== undefined)
      updateData.store_id = data.store_id || null;
    if (data.image_url !== undefined) updateData.image_url = data.image_url;
    if (data.module_permissions !== undefined)
      updateData.module_permissions = data.module_permissions;
    if (data.rider_details !== undefined)
      updateData.rider_details = data.rider_details;
    if (data.emp_id !== undefined) updateData.emp_id = data.emp_id;
    if (data.email !== undefined) updateData.email = data.email;
    if (data.designation !== undefined) updateData.designation = data.designation;
    if (data.status !== undefined) updateData.status = data.status;
    if (data.joining_date !== undefined) updateData.joining_date = data.joining_date ? new Date(data.joining_date) : null;
    if (data.notes !== undefined) updateData.notes = data.notes;

    return this.prisma.user.update({
      where: { id },
      data: updateData,
      include: { role: true, store: true },
    }).then((u) => this.stripSecrets(u));
  }

  async deleteUser(id: number) {
    const user = await this.prisma.user.findUnique({ where: { id } });
    if (!user) throw new NotFoundException(`User #${id} not found`);

    try {
      return await this.prisma.user.delete({ where: { id } });
    } catch (err: any) {
      // Prisma error code P2003: Foreign key constraint failed
      if (
        err.code === 'P2003' ||
        (typeof err.message === 'string' &&
          (err.message.includes('foreign key constraint') ||
            err.message.includes('Foreign key constraint') ||
            err.message.includes('P2003')))
      ) {
        throw new ConflictException(
          `Cannot delete User #${id} (${user.name}) because they have associated business history (such as orders, deliveries, or financial records). Deactivate or suspend the user instead to preserve historical records.`,
        );
      }
      throw err;
    }
  }

  // Safe Rider Deactivation:
  // Hard-deleting a rider who has FK-dependent order history will always
  // fail at the database level (FK constraint on Order.rider_id / delivered
  // records). This method suspends the user instead — the rider can no
  // longer log in, but all historical order data is preserved intact.
  // Reverts cleanly with reactivateUser below.
  async deactivateUser(id: number) {
    const user = await this.prisma.user.findUnique({
      where: { id },
      include: { role: true },
    });
    if (!user) throw new NotFoundException(`User #${id} not found`);

    return this.prisma.user.update({
      where: { id },
      data: { status: 'SUSPENDED' },
      include: { role: true, store: true },
    }).then((u) => this.stripSecrets(u));
  }

  async reactivateUser(id: number) {
    const user = await this.prisma.user.findUnique({ where: { id } });
    if (!user) throw new NotFoundException(`User #${id} not found`);

    return this.prisma.user.update({
      where: { id },
      data: { status: 'ACTIVE' },
      include: { role: true, store: true },
    }).then((u) => this.stripSecrets(u));
  }
}
