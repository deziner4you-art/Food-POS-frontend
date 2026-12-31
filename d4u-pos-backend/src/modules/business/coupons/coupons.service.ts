import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../../database/prisma/prisma.service';
import { resolveCallerScope } from '../../../common/utils/caller-scope.util';
import { assertTenantBrandAccess, assertOwnStore } from '../../../common/utils/tenant.util';
import { PricingService } from '../pos-orders/pricing.service';
import { generateCouponCode, normalizeCouponCode } from './coupon.util';

export interface CreateCouponInput {
  brand_id?: number;
  title: string;
  discount_type: 'PERCENT' | 'FIXED';
  discount_value: number;
  max_discount_amount?: number;
  min_order_amount?: number;
  max_uses?: number;
  valid_from?: string;
  valid_until?: string;
  quantity?: number;
  /** Optional hand-picked code (only with quantity = 1). */
  code?: string;
}

@Injectable()
export class CouponsService {
  constructor(
    private prisma: PrismaService,
    private pricing: PricingService,
  ) {}

  /** Brand the caller operates on: own brand, or (Super Admin only) an explicit one. */
  private async resolveBrand(user: any, requested?: number): Promise<number> {
    const scope = await resolveCallerScope(this.prisma, user);
    if (scope.isSuperAdmin) {
      const id = Number(requested ?? scope.brandId);
      if (!Number.isInteger(id) || id <= 0) throw new BadRequestException('brand_id is required.');
      await assertTenantBrandAccess(this.prisma, user, id);
      return id;
    }
    if (!scope.brandId) throw new ForbiddenException('Unable to resolve your brand.');
    if (requested && Number(requested) !== scope.brandId) {
      throw new ForbiddenException('You do not have access to this brand.');
    }
    return scope.brandId;
  }

  private validate(input: CreateCouponInput) {
    if (!input.title?.trim()) throw new BadRequestException('Title is required.');
    if (!['PERCENT', 'FIXED'].includes(input.discount_type)) throw new BadRequestException('discount_type must be PERCENT or FIXED.');
    const v = Number(input.discount_value);
    if (!(v > 0)) throw new BadRequestException('discount_value must be greater than 0.');
    if (input.discount_type === 'PERCENT' && v > 100) throw new BadRequestException('A percentage cannot exceed 100.');
    const maxUses = Number(input.max_uses ?? 1);
    if (!Number.isInteger(maxUses) || maxUses < 1 || maxUses > 100000) throw new BadRequestException('max_uses must be 1 to 100000.');
    const qty = Number(input.quantity ?? 1);
    if (!Number.isInteger(qty) || qty < 1 || qty > 500) throw new BadRequestException('quantity must be 1 to 500.');
    const from = input.valid_from ? new Date(input.valid_from) : null;
    const until = input.valid_until ? new Date(input.valid_until) : null;
    if ((from && isNaN(+from)) || (until && isNaN(+until))) throw new BadRequestException('Invalid date.');
    if (from && until && until <= from) throw new BadRequestException('valid_until must be after valid_from.');
    if (input.code && qty !== 1) throw new BadRequestException('A custom code can only be used with quantity 1.');
    return { v, maxUses, qty, from, until };
  }

  async create(user: any, input: CreateCouponInput) {
    const brand_id = await this.resolveBrand(user, input.brand_id);
    const { v, maxUses, qty, from, until } = this.validate(input);

    const base = {
      brand_id,
      title: input.title.trim(),
      discount_type: input.discount_type,
      discount_value: v,
      max_discount_amount: input.max_discount_amount ? Number(input.max_discount_amount) : null,
      min_order_amount: Number(input.min_order_amount ?? 0),
      max_uses: maxUses,
      valid_from: from,
      valid_until: until,
      created_by: Number(user?.sub) || null,
    };

    const created: any[] = [];
    for (let i = 0; i < qty; i++) {
      // Retry on the (astronomically unlikely) code collision.
      for (let attempt = 0; attempt < 5; attempt++) {
        const code = input.code ? normalizeCouponCode(input.code) : generateCouponCode();
        try {
          created.push(await this.prisma.coupon.create({ data: { ...base, code } }));
          break;
        } catch (e: any) {
          if (e?.code !== 'P2002') throw e;
          if (input.code) throw new ConflictException('That code already exists for this brand.');
          if (attempt === 4) throw new ConflictException('Could not generate a unique code, try again.');
        }
      }
    }
    return created;
  }

  async list(user: any, requestedBrandId?: number) {
    const brand_id = await this.resolveBrand(user, requestedBrandId);
    return this.prisma.coupon.findMany({
      where: { brand_id },
      orderBy: { id: 'desc' },
      take: 1000,
    });
  }

  async setStatus(user: any, id: number, status: string) {
    if (!['ACTIVE', 'DISABLED'].includes(status)) throw new BadRequestException('status must be ACTIVE or DISABLED.');
    const coupon = await this.prisma.coupon.findUnique({ where: { id }, select: { brand_id: true } });
    if (!coupon) throw new NotFoundException('Coupon not found.');
    await assertTenantBrandAccess(this.prisma, user, coupon.brand_id);
    return this.prisma.coupon.update({ where: { id }, data: { status } });
  }

  /**
   * POS/website "apply coupon" -- runs the real pricing engine, so what the
   * cashier is shown is exactly what createOrder will later charge.
   */
  async preview(user: any, body: { store_id: number; code: string; items: any[]; order_source?: string; customer_id?: number; redeem_points?: number }) {
    assertOwnStore(user, Number(body.store_id));
    if (!Array.isArray(body.items) || body.items.length === 0) throw new BadRequestException('Cart is empty.');
    const items = body.items.map((i) => ({
      product_id: Number(i.product_id ?? i.id),
      price: Math.max(0, Number(i.price) || 0),
      quantity: Math.max(1, Math.floor(Number(i.quantity ?? i.qty) || 1)),
    }));
    const r = await this.pricing.calculatePricing({
      store_id: Number(body.store_id),
      items,
      couponCode: body.code,
      channel: 'pos',
      orderType: String(body.order_source || '').toUpperCase() === 'DELIVERY' ? 'DELIVERY' : 'OTHER',
      customer_id: body.customer_id ? Number(body.customer_id) : undefined,
      pointsToRedeem: body.redeem_points ? Number(body.redeem_points) : undefined,
    });
    if (!r.couponId) throw new BadRequestException('Invalid coupon code.');
    return { valid: true, code: r.couponCode, coupon_discount: r.couponDiscount, total: r.total };
  }
}
