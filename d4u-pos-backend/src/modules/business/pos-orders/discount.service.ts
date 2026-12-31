import { BadRequestException, ForbiddenException, Injectable } from '@nestjs/common';
import * as bcrypt from 'bcryptjs';
import { PrismaService } from '../../../database/prisma/prisma.service';
import { assertOwnStore } from '../../../common/utils/tenant.util';
import { assertStoreOwner, getRoleName, MANAGER_ROLES } from '../../../common/utils/store-role.util';
import { normalizePhone } from '../../../common/utils/phone.util';

@Injectable()
export class DiscountService {
  constructor(private prisma: PrismaService) {}

  async keyStatus(user: any, storeId: number) {
    const role = await getRoleName(this.prisma, user);
    if (role !== 'Super Admin') assertOwnStoreOrBrandOwner(role, user, storeId);
    const row = await this.prisma.cmsSettings.findUnique({ where: { store_id: storeId }, select: { discountKeyHash: true } });
    return { is_set: !!row?.discountKeyHash };
  }

  /** The owner sets or replaces the key for one branch. Blank removes it (no discounts possible). */
  async setKey(user: any, storeId: number, key: string) {
    await assertStoreOwner(this.prisma, user, storeId);
    const value = (key ?? '').trim();
    if (value && (value.length < 6 || value.length > 64)) {
      throw new BadRequestException('Discount key must be 6 to 64 characters.');
    }
    const store = await this.prisma.store.findUnique({ where: { id: storeId }, select: { brand_id: true } });
    if (!store) throw new BadRequestException('Store not found.');
    const discountKeyHash = value ? await bcrypt.hash(value, 10) : null;
    await this.prisma.cmsSettings.upsert({
      where: { store_id: storeId },
      create: { store_id: storeId, brand_id: store.brand_id, tax_percentage: 10, discountKeyHash },
      update: { discountKeyHash },
    });
    return { success: true, is_set: !!value };
  }

  /**
   * A manager (logged in, or confirming with phone + PIN at the cashier's till)
   * plus the owner's key yields a one-time approval for the next order.
   */
  async approve(
    user: any,
    body: { store_id: number; percent: number; discount_key: string; manager_phone?: string; manager_pin?: string },
  ) {
    assertOwnStore(user, body.store_id);
    const cashierId = Number(user?.sub);
    if (!Number.isInteger(cashierId) || cashierId <= 0) {
      throw new ForbiddenException('This terminal cannot give discounts.');
    }
    const percent = Number(body.percent);
    if (!(percent > 0 && percent <= 100)) throw new BadRequestException('Discount must be between 1 and 100 percent.');

    const manager = await this.resolveManager(user, body);

    const row = await this.prisma.cmsSettings.findUnique({
      where: { store_id: body.store_id },
      select: { discountKeyHash: true },
    });
    if (!row?.discountKeyHash) {
      throw new BadRequestException('The owner has not set a discount key for this branch yet.');
    }
    if (!(await bcrypt.compare(String(body.discount_key ?? '').trim(), row.discountKeyHash))) {
      throw new ForbiddenException('Wrong discount key.');
    }

    const approval = await this.prisma.discountApproval.create({
      data: { store_id: body.store_id, percent, approved_by: manager.id, cashier_id: cashierId },
    });
    return { success: true, approval_id: approval.id, percent, approved_by_name: manager.name };
  }

  private async resolveManager(user: any, body: { store_id: number; manager_phone?: string; manager_pin?: string }) {
    const denied = new ForbiddenException('Only a manager can give a discount.');
    const select = { id: true, name: true, store_id: true, brand_id: true, status: true, hashedPin: true, role: { select: { name: true } } };

    const caller = await this.prisma.user.findUnique({ where: { id: Number(user.sub) }, select });
    if (caller?.role && MANAGER_ROLES.includes(caller.role.name)) return caller;

    const phone = String(body.manager_phone ?? '').trim();
    const pin = String(body.manager_pin ?? '');
    if (!phone || !pin) throw denied;
    const manager =
      (await this.prisma.user.findUnique({ where: { phone }, select })) ??
      (await this.prisma.user.findUnique({ where: { phone: normalizePhone(phone) }, select }));
    const sameBranch = manager?.store_id === body.store_id;
    if (!manager || manager.status !== 'ACTIVE' || !sameBranch || !MANAGER_ROLES.includes(manager.role?.name ?? '')) {
      throw denied;
    }
    const match = manager.hashedPin.startsWith('$2') ? await bcrypt.compare(pin, manager.hashedPin) : manager.hashedPin === pin;
    if (!match) throw denied;
    return manager;
  }
}

function assertOwnStoreOrBrandOwner(role: string | null, user: any, storeId: number) {
  // Owners manage several branches; everyone else only sees their own.
  if (role === 'Brand Owner' || role === 'Business Owner' || role === 'Owner') return;
  assertOwnStore(user, storeId);
}
