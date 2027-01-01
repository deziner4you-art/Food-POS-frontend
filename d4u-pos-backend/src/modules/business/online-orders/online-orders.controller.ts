import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Body,
  Param,
  Query,
  BadRequestException,
  UseGuards,
  Headers,
  UnauthorizedException,
} from '@nestjs/common';
import { CustomerWebAuthService } from './customer-web-auth.service';
import { ThrottlerGuard, Throttle } from '@nestjs/throttler';
import { RequirePermissions, Public, CurrentUser } from '../../../common/decorators';
import { OnlineOrdersService } from './online-orders.service';
import { CustomerAddressesService } from '../customer-addresses/customer-addresses.service';
import { CustomerFavoritesService } from '../customer-favorites/customer-favorites.service';
import {
  CreateOnlineOrderDto,
  UpdateOnlineOrderStatusDto,
  PostFeedbackDto,
} from './dto';
import { CreateCustomerAddressDto, UpdateCustomerAddressDto } from '../customer-addresses/dto';
import { ToggleFavoriteDto } from '../customer-favorites/dto';
import { normalizePhone } from '../../../common/utils/phone.util';

@Controller('online-orders')
export class OnlineOrdersController {
  constructor(
    private readonly service: OnlineOrdersService,
    private readonly addresses: CustomerAddressesService,
    private readonly favorites: CustomerFavoritesService,
    private readonly webAuth: CustomerWebAuthService,
  ) {}

  // activeOnly=true additionally returns orders past PENDING (accepted,
  // in kitchen, out for delivery, etc.) up to but excluding SETTLED —
  // opt-in, default omitted (false) preserves the exact prior response
  // for any caller not passing it. See getAllOnlineOrders.
  // Task #2R-B1: 'sales.view' kept alongside the real 'pos.orders.read' grant
  // (additive OR, same pattern as #2Q-B2) -- a straight swap would drop
  // bridge-based access for Business Admin/Business Owner/Branch Owner, none
  // of which hold pos.orders.read as a real grant (Cashier/Manager/Branch
  // Manager/Waiter already do, so they're unaffected either way).
  @RequirePermissions('sales.view', 'pos.orders.read')
  @Get()
  getOrders(
    @Query('phone') phone?: string,
    @Query('store_id') store_id?: string,
    @Query('activeOnly') activeOnly?: string,
    @Query('business_day_id') business_day_id?: string,
    @CurrentUser() authenticatedUser?: any,
  ) {
    if (phone) {
      return this.service.getOrdersByPhone(phone, authenticatedUser);
    }
    return this.service.getAllOnlineOrders(
      store_id ? Number(store_id) : undefined,
      activeOnly === 'true',
      business_day_id ? Number(business_day_id) : undefined,
    );
  }

  @RequirePermissions('sales.view', 'pos.orders.read')
  @Get(':id')
  getOrder(@Param('id') id: string) {
    return this.service.getOrder(Number(id));
  }

  @Public()
  @Get('track/:query')
  trackOrder(@Param('query') query: string) {
    return this.service.trackOrder(query);
  }

  @Public()
  @UseGuards(ThrottlerGuard)
  @Throttle({ default: { ttl: 60 * 1000, limit: 30 } })
  @Post('auth/login')
  async webLogin(@Body() body: { phone: string; pin?: string; store_id?: number }) {
    const { brandId } = await this.resolveStoreBrand(body.store_id);
    return this.webAuth.login(body.phone, body.pin, brandId);
  }

  @Public()
  @UseGuards(ThrottlerGuard)
  @Throttle({ default: { ttl: 60 * 1000, limit: 30 } })
  @Post('auth/register')
  async webRegister(@Body() body: { phone: string; name: string; pin?: string; store_id?: number }) {
    const { brandId } = await this.resolveStoreBrand(body.store_id);
    return this.webAuth.register(body.phone, body.name, body.pin, brandId);
  }

  @Public()
  @UseGuards(ThrottlerGuard)
  @Throttle({ default: { ttl: 60 * 1000, limit: 30 } })
  @Post('auth/change-pin')
  changeWebPin(
    @Body() body: { current_pin?: string; new_pin?: string },
    @Headers('x-customer-token') token?: string,
  ) {
    return this.webAuth.changePin(token, body?.current_pin, body?.new_pin);
  }

  // Branch staff give a customer their first PIN, or a new one if forgotten.
  @RequirePermissions('crm.customers.create')
  @Post('web-pin')
  resetWebPin(@Body() body: { phone?: string }, @CurrentUser() user: any) {
    return this.webAuth.resetPin(body?.phone, user);
  }

  @Public()
  @Get('auth/history/:phone')
  async webHistory(
    @Param('phone') phone: string,
    @Query('store_id') store_id?: string,
    @Headers('x-customer-token') token?: string,
  ) {
    const { storeId, brandId } = await this.resolveStoreBrand(store_id);
    const normalizedPhone = normalizePhone(phone);
    const signedIn = await this.webAuth.customerFromToken(token);
    if (!signedIn) throw new UnauthorizedException('Please sign in again.');
    const customer = await this.service['prisma'].customer.findFirst({
      where: { id: signedIn, phone: normalizedPhone, brand_id: brandId },
      include: {
        orders: {
          where: { store_id: storeId },
          include: { items: { include: { product: true } } },
          orderBy: { id: 'desc' },
          take: 50,
        },
        addresses: { orderBy: [{ is_default: 'desc' }, { id: 'asc' }] },
        // Points earn/redeem ledger -- same phone-verified trust boundary as
        // everything else this endpoint already returns, so the website's
        // own Loyalty tab can show it without needing staff-only
        // GET /customers/:id/wallet (which requires crm.customers.read).
        loyaltyTransactions: { orderBy: { id: 'desc' }, take: 20 },
      },
    });
    if (!customer) {
      return { success: false, message: 'Not found' };
    }
    const onlineOrders = await this.service['prisma'].onlineOrder.findMany({
      where: { customerPhone: normalizedPhone, store_id: storeId },
      orderBy: { id: 'desc' },
      take: 50,
    });
    return { success: true, ...customer, onlineOrders };
  }

  private async resolveStoreBrand(rawStoreId: unknown): Promise<{ storeId: number; brandId: number }> {
    const storeId = Number(rawStoreId);
    if (!Number.isInteger(storeId) || storeId <= 0) {
      throw new BadRequestException('A valid store_id is required');
    }
    const store = await this.service['prisma'].store.findUnique({
      where: { id: storeId },
      select: { brand_id: true },
    });
    if (!store?.brand_id) {
      throw new BadRequestException('The selected store is invalid');
    }
    return { storeId, brandId: store.brand_id };
  }

  // Saved delivery addresses and wishlist. Each call must come from the
  // signed-in customer (x-customer-token) or from staff of their brand.
  @Public()
  @Post('addresses')
  async createAddress(
    @Body() body: CreateCustomerAddressDto,
    @Headers('x-customer-token') token?: string,
    @CurrentUser() user?: any,
  ) {
    await this.webAuth.assertAccess(Number(body.customer_id), token, user);
    return this.addresses.create(body);
  }

  @Public()
  @Patch('addresses/:id')
  async updateAddress(
    @Param('id') id: string,
    @Body() body: UpdateCustomerAddressDto,
    @Headers('x-customer-token') token?: string,
    @CurrentUser() user?: any,
  ) {
    await this.webAuth.assertAccess(Number(body.customer_id), token, user);
    return this.addresses.update(Number(id), body);
  }

  @Public()
  @Delete('addresses/:id')
  async deleteAddress(
    @Param('id') id: string,
    @Query('customer_id') customer_id: string,
    @Headers('x-customer-token') token?: string,
    @CurrentUser() user?: any,
  ) {
    await this.webAuth.assertAccess(Number(customer_id), token, user);
    return this.addresses.remove(Number(id), Number(customer_id));
  }

  @Public()
  @Get('favorites/:customerId')
  async listFavorites(
    @Param('customerId') customerId: string,
    @Headers('x-customer-token') token?: string,
    @CurrentUser() user?: any,
  ) {
    await this.webAuth.assertAccess(Number(customerId), token, user);
    return this.favorites.listForCustomer(Number(customerId));
  }

  @Public()
  @Post('favorites/toggle')
  async toggleFavorite(
    @Body() body: ToggleFavoriteDto,
    @Headers('x-customer-token') token?: string,
    @CurrentUser() user?: any,
  ) {
    await this.webAuth.assertAccess(Number(body.customer_id), token, user);
    return this.favorites.toggle(body.customer_id, body.product_id);
  }

  // Loyalty points belong to an account: without its session, drop the claim
  // and treat the request as a guest.
  private async ownCustomerOnly<T extends Record<string, any>>(body: T, token?: string): Promise<T> {
    if (!body?.customer_id && !body?.redeem_points) return body;
    const signedIn = await this.webAuth.customerFromToken(token);
    if (signedIn && signedIn === Number(body.customer_id)) return body;
    const { customer_id, redeem_points, ...guest } = body;
    return guest as T;
  }

  // Throttled because it answers "is this code real?" to anonymous visitors.
  @Public()
  @UseGuards(ThrottlerGuard)
  @Throttle({ default: { ttl: 60 * 1000, limit: 30 } })
  @Post('coupon-preview')
  async previewCoupon(@Body() body: Record<string, any>, @Headers('x-customer-token') token?: string) {
    return this.service.previewCoupon(await this.ownCustomerOnly(body, token));
  }

  @Public()
  @Post()
  async createOrder(@Body() body: CreateOnlineOrderDto, @Headers('x-customer-token') token?: string) {
    return this.service.createOrder(await this.ownCustomerOnly(body, token));
  }

  // Task #2Q-B2: delivery.dispatch.update_status added as an additional
  // accepted permission (OR semantics -- PermissionsGuard passes if the
  // caller holds ANY listed permission) so a Rider progressing their own
  // claimed delivery (RIDER_ARRIVED/OUT_FOR_DELIVERY/DELIVERED/etc., see
  // d4u-rider's updateBridgeStatus) can reach this route without touching
  // staff's existing sales.update-based access at all. Per-order rider
  // ownership enforcement (claimedByRiderId match) is Task #2Q-B3, lives in
  // OnlineOrdersService.updateOrderStatus -- untouched by #2R-B2.
  //
  // Task #2R-B2: pos.orders.update added alongside sales.update (still
  // additive OR, not a swap). #2R-A found sales.update is only reachable via
  // the posPermissions bridge; pos.orders.update is a real grant already
  // held by Cashier/Manager/Branch Manager. sales.update is kept, not
  // removed, because Business Admin/Business Owner/Branch Owner reach this
  // route via the bridge today and hold no real pos.orders.update grant -- a
  // straight swap would have silently dropped their access.
  @RequirePermissions('sales.update', 'pos.orders.update', 'delivery.dispatch.update_status')
  @Patch(':id')
  updateOrderStatus(
    @Param('id') id: string,
    @Body() body: UpdateOnlineOrderStatusDto,
    @CurrentUser() user?: any,
  ) {
    return this.service.updateOrderStatus(Number(id), body, user);
  }

  // Task #2Q-E1: matches its 11 sibling customer-self-service routes in
  // this controller (trackOrder, webLogin, webRegister, webHistory,
  // addresses/*, favorites/*, createOrder) -- see #2Q-E's audit for why
  // staff-only sales.create was almost certainly an unintentional omission
  // from that pattern (the original frontend caller never attached an auth
  // token, and the project's own migration handover doc describes this as
  // a customer-facing "working post-delivery star-rating + comment flow").
  @Public()
  @UseGuards(ThrottlerGuard)
  @Throttle({ default: { ttl: 60 * 1000, limit: 10 } })
  @Post(':id/feedback')
  async postFeedback(@Param('id') id: string, @Body() body: PostFeedbackDto, @Headers('x-customer-token') token?: string) {
    const customerId = await this.webAuth.customerFromToken(token);
    return this.service.postFeedback(Number(id), body.rating, body.comment, { token: body.feedback_token, customerId });
  }
}
