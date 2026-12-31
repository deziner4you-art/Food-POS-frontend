import { consumeCoupon, releaseCoupon } from '../coupons/coupon.util';
import { priceFromCatalog } from '../../../common/utils/catalog-price.util';
import {
  Injectable,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
} from '@nestjs/common';
import * as bcrypt from 'bcryptjs';
import { PrismaService } from '../../../database/prisma/prisma.service';
import { AppGateway } from '../../../app.gateway';
import { InventoryService } from '../inventory/inventory.service';
import { CustomersService } from '../customers/customers.service';
import { PricingService } from './pricing.service';
import { TablesService } from '../tables/tables.service';
import { formatPosOrderForRider } from '../../../common/utils/rider-order.util';
import { normalizePhone } from '../../../common/utils/phone.util';

@Injectable()
export class PosOrdersService {
  constructor(
    private prisma: PrismaService,
    private gateway: AppGateway,
    private inventoryService: InventoryService,
    private customersService: CustomersService,
    private pricing: PricingService,
    private tablesService: TablesService,
  ) {}

  // تمام آرڈرز — آج کی Business Day کے
  async getOrders(store_id: number, business_day_id?: number, terminal_session_id?: number) {
    const where: any = { store_id };
    if (business_day_id) where.business_day_id = business_day_id;
    else {
      // اگر business_day_id نہ دیا تو آج کے open day کے آرڈرز
      const openDay = await this.prisma.businessDay.findFirst({
        where: { store_id, status: 'OPEN' },
        orderBy: { id: 'desc' },
      });
      if (openDay) where.business_day_id = openDay.id;
    }
    // Waiter's "My Orders" tab — only orders created from their own terminal session.
    if (terminal_session_id) where.terminal_session_id = terminal_session_id;

    const orders = await this.prisma.order.findMany({
      where,
      include: { items: { include: { product: true } }, customer: true, kot: true, rider: true },
      orderBy: { id: 'desc' },
    });
    return this.withSettledByNames(orders);
  }

  // delivery_info.settled_by holds a user id; screens need the person's name.
  private async withSettledByNames<T extends { delivery_info?: any }>(orders: T[]): Promise<T[]> {
    const ids = [...new Set((orders ?? []).map((o) => Number(o.delivery_info?.settled_by)).filter((id) => id > 0))];
    if (ids.length === 0) return orders;
    const users = await this.prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } });
    const names = new Map(users.map((u) => [u.id, u.name]));
    return orders.map((o) => {
      const name = names.get(Number(o.delivery_info?.settled_by));
      return name ? { ...o, delivery_info: { ...o.delivery_info, settled_by_name: name } } : o;
    });
  }

  // ایک آرڈر کی تفصیل
  async getOrder(id: number) {
    const order = await this.prisma.order.findUnique({
      where: { id },
      include: {
        items: { include: { product: true } },
        customer: true,
        kot: true,
      },
    });
    if (!order) throw new NotFoundException(`Order #${id} not found`);
    return order;
  }

  // نیا Walk-in آرڈر بنائیں
  async createOrder(body: {
    store_id: number;
    created_by: number;
    customer_id?: number;
    // How many points the cashier chose to redeem -- calculatePricing still
    // re-caps this against the real balance and the real eligible
    // (non-campaign-discounted subtotal + delivery fee) amount itself, so
    // this can never over-redeem past what's actually usable.
    redeem_points?: number;
    items: {
      product_id: number;
      variant_id?: number;
      quantity: number;
      price: number;
      special_inst?: string;
      modifier_ids?: number[];
      topping_ids?: number[];
    }[];
    discount?: number;
    payment_method?: string;
    payment_status?: string;
    order_source?: string;
    table_no?: string;
    terminal_session_id?: number;
    is_offline?: boolean;
    delivery_address?: string;
    notes?: string;
    couponCode?: string;
    client_request_id?: string;
    discount_approval_id?: string;
    // Cash part of a Split payment.
    cash_amount?: number;
    manager_override_by?: number;
    coupon_blocked?: boolean;
    loyalty_blocked?: boolean;
    rejected_promotions?: { type: string; reason: string }[];
  }) {
    // Idempotency: a retried or double-clicked submit carrying the same key gets the
    // order that was already created instead of a duplicate (and a second stock cut).
    const requestId = body.client_request_id?.trim() || undefined;
    const findExisting = () =>
      this.prisma.order.findFirst({
        where: { store_id: body.store_id, client_request_id: requestId },
        include: { items: { include: { product: true, variant: true } } },
      });
    if (requestId) {
      const existing = await findExisting();
      if (existing) return { success: true, order: existing, duplicate: true };
    }

    // A customer (and their loyalty balance) must belong to the same brand
    // as the store taking the order -- otherwise points of another tenant's
    // customer could be redeemed here.
    if (body.customer_id) {
      const [store, customer] = await Promise.all([
        this.prisma.store.findUnique({ where: { id: body.store_id }, select: { brand_id: true } }),
        this.prisma.customer.findUnique({ where: { id: body.customer_id }, select: { brand_id: true } }),
      ]);
      if (!store || !customer || store.brand_id !== customer.brand_id) {
        throw new ForbiddenException('Customer does not belong to this brand.');
      }
    }

    // Active Business Day تلاش کریں
    const openDay = await this.prisma.businessDay.findFirst({
      where: { store_id: body.store_id, status: 'OPEN' },
      orderBy: { id: 'desc' },
    });
    // A waiter tablet has no user account of its own (created_by 0).
    if (body.terminal_session_id && !body.created_by) {
      if (!openDay) throw new BadRequestException('The business day is not open. Ask the cashier to start the day.');
      body.created_by = openDay.started_by;
    }

    // A manual discount exists only if the server itself approved it.
    const approval = body.discount_approval_id
      ? await this.findUsableApproval(body.discount_approval_id, body.store_id, body.created_by)
      : null;

    const { items, pricingResult } = await this.priceCart(body, approval?.percent);
    body.items = items;

    const total_amount = pricingResult.total;
    const discount = pricingResult.discount;
    const tax_amount = pricingResult.tax;
    const delivery_fee = pricingResult.deliveryFee;
    const loyalty_discount = pricingResult.loyaltyDiscount;
    const points_redeemed = pricingResult.pointsRedeemed;

    const isDelivery = typeof body.order_source === 'string' && body.order_source.toUpperCase() === 'DELIVERY';
    const isWaiter = typeof body.order_source === 'string' && body.order_source.toUpperCase() === 'WAITER';

    // Order + Items + KOT ایک ہی transaction میں
    let result: any;
    try {
    result = await this.prisma.$transaction(async (tx) => {
      const order = await tx.order.create({
        data: {
          store_id: body.store_id,
          business_day_id: openDay?.id ?? null,
          customer_id: body.customer_id ?? null,
          created_by: body.created_by,
          business_date: new Date(),
          total_amount,
          discount: discount,
          tax_amount,
          delivery_fee,
          loyalty_discount,
          points_redeemed,
          manual_discount: pricingResult.manualDiscount ?? 0,
          discount_approved_by: approval?.approved_by ?? null,
          status: 'PENDING',
          order_source: isDelivery ? 'Delivery' : (body.order_source ?? 'WALKIN'),
          payment_method: isDelivery ? 'COD' : (body.payment_method ?? 'CASH'),
          payment_status: (isDelivery || isWaiter) ? 'UNPAID' : (body.payment_status ?? 'PAID'),
          table_no: body.table_no ?? null,
          terminal_session_id: body.terminal_session_id ?? null,
          client_request_id: requestId ?? null,
          is_offline: body.is_offline ?? false,
          delivery_address: body.delivery_address ?? null,
          // MARKETING-002: Promotion Execution Engine attribution
          promotion_id: pricingResult.promotionId ?? null,
          promotion_type: pricingResult.promotionType ?? null,
          promotion_name: pricingResult.promotionName ?? null,
          promotion_discount: pricingResult.promotionDiscount ?? 0,
          gift_items: pricingResult.giftItems.length > 0 ? pricingResult.giftItems : undefined,
          bogo_items: pricingResult.bogoItems.length > 0 ? pricingResult.bogoItems : undefined,
          bundle_id: pricingResult.bundleId ?? null,
          combo_id: pricingResult.comboId ?? null,
          // MARKETING-003 §9: full promotion-decision audit trail
          applied_rules: pricingResult.appliedRules?.length > 0 ? pricingResult.appliedRules : undefined,
          rejected_promotions: body.rejected_promotions && body.rejected_promotions.length > 0 ? body.rejected_promotions : undefined,
          manager_override_by: body.manager_override_by ?? null,
          coupon_blocked: body.coupon_blocked ?? false,
          loyalty_blocked: body.loyalty_blocked ?? false,
          items: {
            create: body.items.map((i) => ({
              product_id: i.product_id,
              variant_id: i.variant_id ?? null,
              quantity: i.quantity,
              price: i.price,
              special_inst: i.special_inst ?? null,
            })),
          },
        },
        include: { items: { include: { product: true, variant: true } } },
      });

      if (approval) await this.consumeApproval(tx, approval.id, order.id);

      // Counter cash goes into the day's cash account with the order's own total.
      if (order.payment_status === 'PAID' && openDay) {
        await this.recordCounterCash(tx, {
          store_id: body.store_id,
          business_day_id: openDay.id,
          user_id: body.created_by,
          order_id: order.id,
          method: order.payment_method,
          total: total_amount,
          splitCash: body.cash_amount,
        });
      }

      // Coupon redemption -- atomic with the order: a coupon that was used by
      // someone else a moment ago aborts (rolls back) this whole order.
      if (pricingResult.couponId) {
        await consumeCoupon(tx, {
          couponId: pricingResult.couponId,
          discount: pricingResult.couponDiscount,
          storeId: body.store_id,
          redeemedBy: body.created_by,
          orderId: order.id,
        });
      }

      // Dine-in table assignment — validates the table isn't already occupied
      // by a different active order; rolls back the whole order on conflict.
      if (body.table_no) {
        await this.tablesService.assignTable(
          body.store_id,
          body.table_no,
          order.id,
          tx,
        );
      }

      // KOT خودکار بنائیں
      // product_id/kitchen_station_id are additive fields (KDS Backend
      // Foundation) — older KOT rows simply won't have them, and every
      // existing consumer of `items` only reads name/qty/price/specialInst,
      // so this is purely additive, not a breaking shape change.
      const kotItems = order.items.map((i) => ({
        // Appends the chosen size so the chef sees "Mughlai Pizza (Medium)"
        // on the ticket, not just the base product name.
        name: i.variant ? `${i.product.name} (${i.variant.name})` : i.product.name,
        qty: i.quantity,
        price: i.price,
        specialInst: i.special_inst ?? '',
        product_id: i.product_id,
        kitchen_station_id: i.product.kitchen_station_id ?? null,
      }));

      await tx.kOT.create({
        data: {
          store_id: body.store_id,
          order_id: order.id,
          business_day_id: openDay?.id ?? null,
          items: kotItems,
          status: 'NEW',
        },
      });

      // Loyalty redemption — atomic with order creation: if the customer
      // doesn't actually have enough points (e.g. a race with another
      // redemption), this throws and the whole order rolls back instead of
      // the order succeeding while the points deduction silently fails.
      // Uses pricingResult.pointsRedeemed (the real, capped number computed
      // by calculatePricing), never a raw client-supplied points count —
      // previously this used body.redeem_points directly, so a customer
      // with more points than their eligible subtotal had their ENTIRE
      // balance deducted even though total_amount only ever reflected the
      // properly capped discount.
      if (body.customer_id && points_redeemed > 0) {
        await this.customersService.redeemPoints(
          body.customer_id,
          points_redeemed,
          tx,
          undefined,
          order.id,
        );
      }

      // Customer کا آرڈر count بڑھائیں
      if (body.customer_id) {
        await tx.customer.update({
          where: { id: body.customer_id },
          data: { total_orders: { increment: 1 } },
        });
      }

      return order;
    });
    } catch (e: any) {
      // Two identical submits raced past the pre-check: the unique key rejected the loser.
      if (requestId && e?.code === 'P2002') {
        const existing = await findExisting();
        if (existing) return { success: true, order: existing, duplicate: true };
      }
      throw e;
    }

    console.log(
      `[NEW POS ORDER] #${result.id} | Total: Rs.${total_amount} | Store: ${body.store_id}`,
    );

    // Socket event — KDS اسکرین کو بتائیں
    this.gateway.broadcast('new_kot', {
      order_id: result.id,
      store_id: body.store_id,
      items: result.items,
    }, `store_${body.store_id}`);

    this.gateway.broadcast('kds_update', {
      order_id: result.id,
      store_id: body.store_id,
      status: 'NEW',
      items: result.items,
    }, `store_${body.store_id}`);

    // Auto-deduct inventory
    this.inventoryService
      .deductForOrder(result.id)
      .catch((err) =>
        console.error(
          `[PosOrders] Failed to deduct inventory for #${result.id}:`,
          err,
        ),
      );

    // Auto-credit Loyalty Points — skipped when this same order also
    // redeemed points. Without this, a customer could redeem points for a
    // discount and simultaneously earn back a similar (sometimes larger)
    // amount from the same order's total, so their balance barely moved (or
    // even went up) instead of dropping by exactly what they redeemed.
    if (body.customer_id && points_redeemed === 0) {
      this.customersService
        .earnPoints(body.customer_id, result.id, total_amount, body.store_id)
        .catch((err) =>
          console.error(
            `[PosOrders] Failed to credit loyalty points for #${result.id}:`,
            err,
          ),
        );
    }

    return { success: true, order: result };
  }

  // Server price of a cart: what createOrder will charge, without writing.
  async quoteOrder(body: any) {
    const approval = body.discount_approval_id
      ? await this.findUsableApproval(body.discount_approval_id, body.store_id, body.created_by)
      : null;
    const { pricingResult } = await this.priceCart(body, approval?.percent);
    return pricingResult;
  }

  // Prices come from the catalog, whatever the till or waiter tablet sent.
  private async priceCart(body: any, manualDiscountPercent?: number) {
    const store = await this.prisma.store.findUnique({ where: { id: body.store_id }, select: { brand_id: true } });
    if (!store) throw new BadRequestException(`Store #${body.store_id} not found.`);
    const items = await priceFromCatalog(this.prisma, body.store_id, store.brand_id as number, body.items, {
      requireSellable: false,
      keepHigherClientPrice: 'always',
    });
    const pricingResult = await this.pricing.calculatePricing({
      store_id: body.store_id,
      items: items as any,
      channel: 'pos',
      couponCode: body.couponCode,
      orderType: String(body.order_source || '').toUpperCase() === 'DELIVERY' ? 'DELIVERY' : 'OTHER',
      customer_id: body.customer_id,
      pointsToRedeem: body.redeem_points,
      manualDiscountPercent,
    });
    return { items, pricingResult };
  }

  private static readonly APPROVAL_TTL_MS = 30 * 60 * 1000;

  private async findUsableApproval(id: string, store_id: number, cashier_id: number) {
    const row = await this.prisma.discountApproval.findUnique({ where: { id } });
    if (
      !row ||
      row.store_id !== store_id ||
      row.cashier_id !== cashier_id ||
      row.used_at ||
      Date.now() - row.createdAt.getTime() > PosOrdersService.APPROVAL_TTL_MS
    ) {
      throw new BadRequestException('Discount approval is invalid or expired. Apply the discount again.');
    }
    return row;
  }

  private async consumeApproval(tx: any, id: string, order_id: number) {
    const { count } = await tx.discountApproval.updateMany({
      where: { id, used_at: null },
      data: { used_at: new Date(), order_id },
    });
    if (count !== 1) throw new BadRequestException('This discount approval was already used.');
  }

  private async recordCounterCash(
    tx: any,
    p: { store_id: number; business_day_id: number; user_id: number; order_id: number; method: string; total: number; splitCash?: number },
  ) {
    const method = String(p.method || '').toUpperCase();
    const amount =
      method === 'CASH' ? p.total : method === 'SPLIT' ? Math.min(p.total, Math.max(0, Number(p.splitCash) || 0)) : 0;
    if (amount <= 0) return;
    await tx.cashFlow.create({
      data: {
        store_id: p.store_id,
        business_day_id: p.business_day_id,
        user_id: p.user_id,
        type: 'CASH_IN',
        amount,
        comment: `Order #${p.order_id} Cash Sale`,
      },
    });
  }

  // آرڈر VOID کریں (مینیجر PIN لازمی)
  async voidOrder(
    id: number,
    body: { void_reason: string; manager_pin: string; approved_by: number },
  ) {
    // مینیجر PIN چیک کریں
    const manager = await this.prisma.user.findUnique({
      where: { id: body.approved_by },
      include: { role: true },
    });

    if (!manager) {
      throw new ForbiddenException('Invalid manager');
    }

    let isMatch = false;
    if (manager.hashedPin.startsWith('$2')) {
      isMatch = await bcrypt.compare(body.manager_pin, manager.hashedPin);
    } else {
      isMatch = (manager.hashedPin === body.manager_pin);
    }

    if (!isMatch) {
      throw new ForbiddenException('Invalid manager PIN');
    }

    const { count } = await this.prisma.order.updateMany({
      where: { id, status: { not: 'VOIDED' } },
      data: {
        status: 'VOIDED',
        void_reason: body.void_reason,
        void_approved_by: body.approved_by,
      },
    });

    const order = await this.prisma.order.findUnique({ where: { id } });
    if (count === 0) {
      return { success: true, order };
    }

    // Stock goes back ONLY if the kitchen never started this order (KOT still NEW):
    // food already accepted/prepared is real waste and stays deducted.
    const kotBeforeVoid = await this.prisma.kOT.findFirst({ where: { order_id: id }, select: { status: true } });

    // KOT بھی CANCELLED کریں
    await this.prisma.kOT.updateMany({
      where: { order_id: id },
      data: { status: 'CANCELLED' },
    });

    if (!kotBeforeVoid || kotBeforeVoid.status === 'NEW') {
      await this.inventoryService.restoreForVoidedOrder(id, body.approved_by);
    }
    await releaseCoupon(this.prisma, { orderId: id });

    // Reverse the cash this counter sale put into the drawer.
    const sale = order?.business_day_id
      ? await this.prisma.cashFlow.findFirst({
          where: { store_id: order.store_id, type: 'CASH_IN', comment: `Order #${id} Cash Sale` },
        })
      : null;
    if (sale) {
      await this.prisma.cashFlow.create({
        data: {
          store_id: sale.store_id,
          business_day_id: sale.business_day_id,
          user_id: body.approved_by,
          type: 'CASH_OUT',
          amount: sale.amount,
          comment: `Order #${id} Void Refund`,
        },
      });
    }

    // Free the dine-in table (if any) this order was holding.
    await this.tablesService.releaseTableByOrderId(id);

    console.log(
      `[VOID] Order #${id} — Reason: ${body.void_reason} — By Manager: ${manager.name}`,
    );
    this.gateway.broadcast('order_voided', { order_id: id });

    return { success: true, order };
  }

  // آرڈر SETTLE کریں (پیمنٹ وصول)
  async settleOrder(
    id: number,
    body: { payment_method: string; amount_received?: number },
    user?: any,
  ) {
    const existing = await this.prisma.order.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException(`Order #${id} not found`);

    const isDelivery = typeof existing.order_source === 'string' && existing.order_source.toUpperCase() === 'DELIVERY';
    if (isDelivery && !['WAITING_CASH_SETTLEMENT', 'DELIVERED'].includes(existing.status)) {
      throw new BadRequestException(
        `Delivery Order #${id} cannot be settled while in state '${existing.status}'. ` +
        `It must complete the delivery lifecycle (DELIVERED / WAITING_CASH_SETTLEMENT) before cash settlement.`
      );
    }

    const now = new Date();
    const existingDeliveryInfo = (existing.delivery_info as any) || {};
    const delivery_info = {
      ...existingDeliveryInfo,
      settled_at: now.toISOString(),
      settled_by: user?.sub ? Number(user.sub) : existing.created_by,
      settlement_amount: body.amount_received ?? existing.total_amount,
      settlement_method: body.payment_method,
    };

    const { count } = await this.prisma.order.updateMany({
      where: { id, status: { not: 'SETTLED' } },
      data: {
        status: 'SETTLED',
        payment_method: body.payment_method,
        payment_status: 'PAID',
        delivery_info,
      },
    });

    const order = await this.prisma.order.findUnique({
      where: { id },
      include: { customer: true, items: { include: { product: true } }, rider: true },
    });
    
    if (count === 0) {
      return { success: true, order };
    }

    // Free the dine-in table (if any) this order was holding.
    await this.tablesService.releaseTableByOrderId(id);

    // If cash payment and active business day exists, record CashFlow
    if (body.payment_method === 'CASH' && existing.business_day_id && existing.payment_status !== 'PAID') {
      try {
        await this.prisma.cashFlow.create({
          data: {
            store_id: existing.store_id,
            business_day_id: existing.business_day_id,
            user_id: user?.sub ? Number(user.sub) : existing.created_by,
            type: 'CASH_IN',
            amount: body.amount_received ?? existing.total_amount,
            comment: `Order #${id} Cash Settlement (${existing.order_source || 'Dine In'})`,
          },
        });
      } catch (err) {
        console.error(`[CashFlow] Failed to record cash flow for settled Order #${id}:`, err);
      }
    }

    console.log(`[SETTLED] POS Order #${id} | Method: ${body.payment_method}`);
    this.gateway.broadcast('order_settled', {
      order_id: id,
      store_id: order?.store_id ?? existing.store_id,
      terminal_session_id: order?.terminal_session_id ?? existing.terminal_session_id,
      table_no: order?.table_no ?? existing.table_no,
      status: 'SETTLED',
      payment_status: 'PAID',
      payment_method: body.payment_method,
      settled_at: now.toISOString(),
      total_amount: order?.total_amount ?? existing.total_amount,
    }, `store_${existing.store_id}`);

    if (order) {
      this.gateway.broadcast('order_updated', formatPosOrderForRider(order), `store_${order.store_id}`);
    }

    return { success: true, order };
  }

  // آج کی Sales Summary
  async getSalesSummary(store_id: number, business_day_id?: number) {
    const openDay = business_day_id
      ? { id: business_day_id }
      : await this.prisma.businessDay.findFirst({
          where: { store_id, status: 'OPEN' },
          orderBy: { id: 'desc' },
        });

    if (!openDay) return { total: 0, orders: 0, voids: 0 };

    const orders = await this.prisma.order.findMany({
      where: {
        store_id,
        business_day_id: openDay.id,
        status: { not: 'VOIDED' },
      },
    });

    const voids = await this.prisma.order.count({
      where: { store_id, business_day_id: openDay.id, status: 'VOIDED' },
    });

    const total = orders.reduce((s, o) => s + o.total_amount, 0);
    return { total, orders: orders.length, voids, business_day_id: openDay.id };
  }

  // Line prices for a queued (KOT) order. The sale already happened at the
  // counter, so a line the catalog can no longer resolve is kept as it was
  // instead of blocking the sync; the order total is what was collected.
  private async priceOfflineLines(tx: any, store_id: number, items: any[], categories: Map<number, number>) {
    const store = await tx.store.findUnique({ where: { id: store_id }, select: { brand_id: true } });
    return Promise.all(
      items.map(async (i: any) => {
        const line = {
          product_id: i.id || 1, // Extract product_id from structured local cart
          quantity: i.qty || 1,
          price: i.price || 0,
        };
        if (!store) return line;
        const modifiers: any[] = Array.isArray(i.modifiers) ? i.modifiers : [];
        try {
          const [priced] = await priceFromCatalog(
            tx,
            store_id,
            store.brand_id,
            [
              {
                ...line,
                variant_id: i.variant_id,
                modifier_ids: modifiers.filter((m) => m.groupId !== 'extra-toppings').map((m) => m.modifierId),
                topping_ids: modifiers.filter((m) => m.groupId === 'extra-toppings').map((m) => m.modifierId),
              },
            ],
            { requireSellable: false, keepHigherClientPrice: 'always' },
          );
          if (priced.category_id != null) categories.set(line.product_id, priced.category_id);
          return { ...line, price: priced.price, ...(i.variant_id ? { variant_id: Number(i.variant_id) } : {}) };
        } catch (e) {
          if (!(e instanceof BadRequestException)) throw e;
          return line;
        }
      }),
    );
  }

  // Sync locally stored Dexie offline orders
  async syncOfflineOrders(orders: any[]) {
    // We will use a transaction to insert all orders safely
    const createdOrderIds: number[] = [];
    const syncResult = await this.prisma.$transaction(async (tx) => {
      let syncedCount = 0;
      for (const order of orders) {
        // Parse itemsData if available, otherwise fallback to empty array
        let items: any[] = [];
        try {
          if (order.itemsData) items = JSON.parse(order.itemsData);
        } catch (e) {
          console.error('Failed to parse offline itemsData', e);
        }

        if (!order.store_id) throw new Error('Missing store_id in offline sync order');

        // A queued order that was already synced (retry after a dropped response) is skipped.
        const syncKey: string | undefined =
          typeof order.client_request_id === 'string' && order.client_request_id.trim()
            ? order.client_request_id.trim()
            : undefined;
        if (syncKey) {
          const already = await tx.order.findFirst({
            where: { store_id: order.store_id, client_request_id: syncKey },
            select: { id: true },
          });
          if (already) continue;
        }

        // business_day_id used to be REQUIRED from the client, but neither
        // local-fallback KOT object anywhere in the POS ever actually set
        // it (it's not even declared on the OfflineKOT type) -- meaning
        // this line threw on literally every sync attempt, forever, for
        // every locally-queued order regardless of type. createOrder()
        // (the live path) never asked the client for this either -- it
        // resolves the currently open business day itself. Do the same
        // here instead of trusting a field that was never actually sent.
        const openDay = await tx.businessDay.findFirst({
          where: { store_id: order.store_id, status: 'OPEN' },
          orderBy: { id: 'desc' },
        });

        // This is the ONLY path that ever persists a KOT'd order to the real
        // Order table (the offline-sync engine flushes every local KOT here
        // every ~30s, online or not) -- it hardcoded customer_id: null
        // unconditionally, so no POS order that went through "KOT" (rather
        // than an immediate "Pay") ever linked to a Customer, no matter what
        // phone/customer was selected. Prefer the id the frontend already
        // resolved (cashier picked/confirmed a customer in Delivery
        // Details); fall back to a phone lookup for older queued KOTs that
        // predate this fix and never captured customer_id directly.
        let resolvedCustomerId: number | null = order.customer_id ?? null;
        if (!resolvedCustomerId && order.customerPhone) {
          const matched = await tx.customer.findUnique({ where: { phone: normalizePhone(order.customerPhone) } });
          resolvedCustomerId = matched?.id ?? null;
        }

        // A queued Delivery order (either KOT'd for later, or a "Pay Now"
        // attempt that fell back to the offline queue on a network blip)
        // used to always land here as a bare Order with NO linked KOT row
        // at all, order_source hardcoded to 'OFFLINE_SYNC', and status
        // jumped straight to a terminal DELIVERED/PAID -- silently skipping
        // the entire kitchen -> rider pipeline a live-created Delivery
        // order goes through (never shows on a real Kitchen Display, never
        // reaches Active Deliveries). Give it the exact same real lifecycle
        // instead: its real order_source, a genuine KOT, and its actual
        // current status rather than a forced terminal one. Non-Delivery
        // types (Dine In / Take Away) keep their existing behavior
        // unchanged -- this is scoped to the one thing that was reported
        // broken, not a rewrite of the whole sync path.
        const isDelivery = typeof order.type === 'string' && order.type.toUpperCase() === 'DELIVERY';
        const kotStatus: 'NEW' | 'PREPARING' | 'READY' =
          isDelivery && ['NEW', 'PREPARING', 'READY'].includes(order.status) ? order.status : 'NEW';
        const orderStatus = isDelivery
          ? (kotStatus === 'NEW' ? 'PENDING' : kotStatus) // matches createOrder's own PENDING->PREPARING->READY progression
          : (order.status === 'READY' ? 'DELIVERED' : 'PAID'); // unchanged for Dine In / Take Away

        const categories = new Map<number, number>();
        const lines = await this.priceOfflineLines(tx, order.store_id, items, categories);

        // The server prices queued sales too, so the recorded amount follows the
        // promotions and approved discount, not whatever the till computed.
        const soldAt = this.clampSoldAt(order.soldAt, openDay?.dayStart);
        let approval: any = null;
        if (order.discount_approval_id) {
          const row = await tx.discountApproval.findUnique({ where: { id: order.discount_approval_id } });
          if (row && row.store_id === order.store_id && !row.used_at) approval = row;
        }
        const priced = lines.length
          ? await this.pricing.calculatePricing({
              store_id: order.store_id,
              items: lines.map((l: any) => ({ ...l, category_id: categories.get(l.product_id) })),
              channel: 'pos',
              orderType: isDelivery ? 'DELIVERY' : 'OTHER',
              manualDiscountPercent: approval?.percent,
              at: soldAt,
            })
          : null;
        const total = priced ? priced.total : order.totalAmount || 0;

        const newOrder = await tx.order.create({
          data: {
            store_id: order.store_id,
            business_day_id: openDay?.id ?? null,
            business_date: new Date(),
            customer_id: resolvedCustomerId,
            order_source: isDelivery ? 'Delivery' : 'OFFLINE_SYNC',
            status: orderStatus,
            total_amount: total,
            discount: priced?.discount ?? 0,
            tax_amount: priced?.tax ?? 0,
            delivery_fee: priced?.deliveryFee ?? 0,
            promotion_discount: priced?.promotionDiscount ?? 0,
            manual_discount: priced?.manualDiscount ?? 0,
            discount_approved_by: approval?.approved_by ?? null,
            payment_status: isDelivery ? 'UNPAID' : 'PAID',
            payment_method: isDelivery ? 'COD' : (order.paymentMethod || 'CASH'),
            is_offline: true,
            client_request_id: syncKey ?? null,
            // created_by is a required (non-nullable) relation to User --
            // neither local-fallback KOT object anywhere in the POS ever
            // actually set this field, so it was always `undefined ||
            // null`, which Prisma rejects. Confusingly, Prisma's own error
            // message for this pointed at the unrelated `store` field
            // instead of the real cause, which is what made this so hard
            // to track down. `|| 1` is the same last-resort fallback
            // createOrder() itself already uses elsewhere in this file.
            created_by: order.created_by || 1,
            // Same gap as customer_id above -- the cashier-entered delivery
            // address was captured on the local KOT but never made it onto
            // the real Order.
            delivery_address: order.customerAddress || null,
            items: {
              create: lines,
            },
          },
          include: { items: { include: { product: true } }, customer: true },
        });

        if (approval) await this.consumeApproval(tx, approval.id, newOrder.id);
        if (!isDelivery && openDay) {
          await this.recordCounterCash(tx, {
            store_id: order.store_id,
            business_day_id: openDay.id,
            user_id: order.created_by || openDay.started_by,
            order_id: newOrder.id,
            // The KOT screen queues a split payment as "Split (Cash: x, Card: y)".
            method: /^split/i.test(newOrder.payment_method || '') ? 'SPLIT' : newOrder.payment_method,
            total,
            splitCash: Number(/cash:\s*([\d.]+)/i.exec(newOrder.payment_method || '')?.[1] ?? 0),
          });
        }

        if (isDelivery) {
          await tx.kOT.create({
            data: {
              store_id: order.store_id,
              order_id: newOrder.id,
              business_day_id: openDay?.id ?? null,
              items: items.map((i: any) => ({
                name: i.name || 'Item',
                qty: i.qty || 1,
                price: i.price || 0,
                specialInst: '',
                product_id: i.id || 1,
              })),
              status: kotStatus,
              ...(kotStatus !== 'NEW' ? { acceptedAt: new Date() } : {}),
              ...(kotStatus === 'READY' ? { readyAt: new Date() } : {}),
            },
          });

          // If this order was already marked READY locally (finished
          // cooking while genuinely offline) before it ever reached the
          // backend, fire the same Rider-facing broadcast a live
          // updateKotStatus(..., 'READY') call would have -- otherwise it
          // would sync in "ready" but never actually notify a rider.
          if (kotStatus === 'READY') {
            this.gateway.broadcast('order_updated', formatPosOrderForRider(newOrder), `store_${order.store_id}`);
          }
        }

        createdOrderIds.push(newOrder.id);
        syncedCount++;
      }
      return { success: true, syncedCount };
    });

    // Offline-synced orders must leave stock too (idempotent, so a replay can never cut twice).
    for (const orderId of createdOrderIds) {
      this.inventoryService
        .deductForOrder(orderId)
        .catch((err) => console.error(`[PosOrders] Failed to deduct inventory for synced #${orderId}:`, err));
    }
    return syncResult;
  }

  // The till's sale time, only trusted inside the open business day.
  private clampSoldAt(soldAt: unknown, dayStart?: Date): Date | undefined {
    const t = typeof soldAt === 'string' ? Date.parse(soldAt) : NaN;
    if (!Number.isFinite(t) || !dayStart) return undefined;
    return t >= new Date(dayStart).getTime() && t <= Date.now() ? new Date(t) : undefined;
  }

  // Delivery lifecycle progression for POS-native delivery orders
  // (order_source === 'Delivery') -- mirrors the slice of
  // OnlineOrdersService.updateOrderStatus's state machine the cashier's own
  // Active Deliveries panel actually drives (Rider Arrived / Print Bill /
  // Dispatch / Settle Cash). Those buttons used to always PATCH
  // /online-orders/:id regardless of order source, which is a different
  // table (OnlineOrder) — for a POS-native card that id is really this
  // Order's own id, so the call 404'd as "Order not found". Broadcasts via
  // the same formatPosOrderForRider shape the READY broadcast in
  // KotsService.updateKotStatus already uses, so the frontend's existing
  // order_updated handler needs no extra branching to pick it up.
  private static readonly DELIVERY_SEQUENCE = [
    'READY',
    'RIDER_ARRIVED',
    'PRINT_BILL',
    'DISPATCHED',
    'OUT_FOR_DELIVERY',
    'DELIVERED',
    'WAITING_CASH_SETTLEMENT',
    'SETTLED',
  ];

  private static readonly DELIVERY_STATUSES = [
    'RIDER_ARRIVED',
    'PRINT_BILL',
    'DISPATCHED',
    'OUT_FOR_DELIVERY',
    'DELIVERED',
    'WAITING_CASH_SETTLEMENT',
    'SETTLED',
  ];

  async updateDeliveryStatus(id: number, status: string, authenticatedUser?: any) {
    if (!PosOrdersService.DELIVERY_STATUSES.includes(status)) {
      throw new BadRequestException(`Invalid delivery status: ${status}`);
    }

    const existing = await this.prisma.order.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException(`Order #${id} not found`);

    // --- FINDING #2: POS DELIVERY SOURCE ISOLATION ---
    // Reject non-delivery sources (WALK_IN, PICKUP, ONLINE, etc.) from the POS delivery endpoint
    const normalizedSource = (existing.order_source || '').toUpperCase().trim();
    if (normalizedSource !== 'DELIVERY') {
      throw new BadRequestException(
        `Cannot update delivery status for Order #${id}: order_source is "${existing.order_source || 'UNKNOWN'}". Only DELIVERY orders can enter the delivery lifecycle.`,
      );
    }

    // --- STATE MACHINE ENFORCEMENT ---
    const currentIndex = PosOrdersService.DELIVERY_SEQUENCE.indexOf(existing.status);
    const targetIndex = PosOrdersService.DELIVERY_SEQUENCE.indexOf(status);

    if (currentIndex === -1) {
      throw new BadRequestException(
        `Cannot update delivery status for Order #${id} with status "${existing.status}". ` +
        `Order must reach READY before entering the delivery lifecycle.`,
      );
    }

    if (targetIndex === currentIndex) {
      return { success: true, order: existing };
    }

    if (targetIndex < currentIndex) {
      throw new BadRequestException(
        `Cannot transition Order #${id} delivery status backwards from "${existing.status}" to "${status}".`,
      );
    }

    if (targetIndex > currentIndex + 1) {
      // Allow direct settlement from DELIVERED -> SETTLED if WAITING_CASH_SETTLEMENT was omitted
      if (existing.status === 'DELIVERED' && status === 'SETTLED') {
        // Permitted direct settlement
      } else {
        throw new BadRequestException(
          `Invalid delivery status transition from "${existing.status}" to "${status}". Transitions must follow the delivery sequence.`,
        );
      }
    }

    // --- RIDER OWNERSHIP ENFORCEMENT (Task #2Q-B3) ---
    // Staff (Cashier/Manager/etc.) may still update any order, exactly as
    // before -- this only activates for a caller whose real, DB-resolved
    // role is Rider (the JWT itself carries no role for real logins -- see
    // AuthService.buildTokenPayload). Mirrors OnlineOrdersService's
    // equivalent check: a Rider may only progress a delivery they've
    // actually claimed (RiderService.claimOrder sets Order.rider_id for
    // POS-native orders) -- unassigned, or assigned to a different rider,
    // is rejected.
    const callerId = Number(authenticatedUser?.sub);
    if (Number.isFinite(callerId)) {
      const callerUser = await this.prisma.user.findUnique({
        where: { id: callerId },
        select: { role: { select: { name: true } } },
      });
      if (callerUser?.role?.name === 'Rider' && existing.rider_id !== callerId) {
        throw new ForbiddenException('This delivery is not assigned to you.');
      }
    }

    // Fix 6 — DISPATCHED pre-condition for POS-native delivery orders:
    // Mirrors the equivalent guard in OnlineOrdersService.updateOrderStatus
    // (Fix 5).  A POS-native delivery order uses Order.rider_id as its rider
    // identity (set by RiderService.claimOrder).  Dispatching before a rider
    // is assigned leaves the order in an orphaned DISPATCHED state with no
    // rider to progress it to OUT_FOR_DELIVERY or DELIVERED — identical to
    // the website-order problem that produced OnlineOrder #1152.
    if (status === 'DISPATCHED' && !existing.rider_id) {
      throw new BadRequestException(
        'Cannot dispatch order: no rider has accepted this delivery yet. ' +
        'The rider must first claim the order before it can be dispatched.',
      );
    }

    const updated = await this.prisma.order.update({
      where: { id },
      data: { status },
      include: { customer: true, items: { include: { product: true } }, rider: true },
    });

    this.gateway.broadcast('order_updated', formatPosOrderForRider(updated), `store_${updated.store_id}`);
    return { success: true, order: updated };
  }
}
