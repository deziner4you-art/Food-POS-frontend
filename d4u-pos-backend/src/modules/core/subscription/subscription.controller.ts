import { Controller, Get, Post, Put, Body, Param, Query, Patch, Req } from '@nestjs/common';
import { SubscriptionService } from './subscription.service';
import { CreatePackageDto, OnboardClientDto, SaveBulkPricingDto } from './dto';
import { CurrentUser, Public, RequirePermissions, SkipSubscription } from '../../../common/decorators';
import { EntitlementService } from './entitlement.service';

@Controller('subscription')
export class SubscriptionController {
  constructor(
    private readonly subscriptionService: SubscriptionService,
    private readonly entitlementService: EntitlementService,
  ) {}

  // PACKAGES
  @Public()
  @Get('package')
  getPackages() {
    return this.subscriptionService.getPackages();
  }

  @RequirePermissions('system.subscription.manage')
  @Post('package')
  createPackage(@Body() body: CreatePackageDto) {
    return this.subscriptionService.createPackage(body);
  }

  @RequirePermissions('system.subscription.manage')
  @Put('package/:id')
  updatePackage(@Param('id') id: string, @Body() body: CreatePackageDto) {
    return this.subscriptionService.updatePackage(+id, body);
  }

  @RequirePermissions('system.subscription.manage')
  @Patch('package/:id/archive')
  archivePackage(@Param('id') id: string) {
    return this.subscriptionService.archivePackage(+id);
  }

  // PRICING (A LA CARTE MODULES)
  @Public()
  @Get('pricing')
  getPricing(@Query('currency') currency: string) {
    return this.subscriptionService.getPricing(currency || 'USD');
  }

  @RequirePermissions('system.subscription.manage')
  @Put('pricing')
  saveBulkPricing(@Body() body: SaveBulkPricingDto) {
    return this.subscriptionService.saveBulkPricing(body.currency, body.items);
  }

  @RequirePermissions('system.subscription.manage')
  @Post('pricing/bulk')
  saveBulkPricingPost(@Body() body: SaveBulkPricingDto) {
    return this.subscriptionService.saveBulkPricing(body.currency, body.items);
  }

  @RequirePermissions('system.subscription.manage')
  @Put('pricing/:id')
  updatePricing(
    @Param('id') id: string,
    @Body() body: { price_monthly: number; currency?: string; module_key?: string },
  ) {
    return this.subscriptionService.updatePricing(id, body);
  }

  /** Authenticated, active-workspace capability snapshot. */
  @SkipSubscription()
  @Get('entitlements/current')
  getCurrentEntitlements(
    @CurrentUser() user: any,
    @Query('store_id') storeId?: string,
  ) {
    return this.entitlementService.resolveForAuthenticatedUser(user, storeId);
  }

  // ONBOARDING -- creates brands/stores/subscriptions/users, so it is a
  // platform operation: authenticated Super Admin only (was @Public, which let
  // anyone create a free ACTIVE tenant or add stores to an existing brand).
  @Post('onboarding')
  async onboardClient(@Body() body: OnboardClientDto, @CurrentUser() user: any) {
    await this.subscriptionService.assertSuperAdmin(user);
    return this.subscriptionService.onboardClient(body);
  }

  // SUBSCRIPTION INFO -- own brand only
  @Get(':brand_id')
  async getSubscription(@Param('brand_id') brand_id: string, @CurrentUser() user: any) {
    await this.subscriptionService.assertBrandAccess(user, +brand_id);
    return this.subscriptionService.getSubscription(+brand_id);
  }

  // Recording a payment / suspending a tenant is a platform billing action:
  // Super Admin only. (Previously any logged-in user, even a cashier, could
  // suspend or "renew" any brand's subscription.)
  @Post(':id/renew')
  async renewSubscription(@Param('id') id: string, @Body() body: any, @Req() req: any) {
    await this.subscriptionService.assertSuperAdmin(req.user);
    const { totp_code, ...payment } = body ?? {};
    await this.subscriptionService.assertStepUp(req.user?.sub, totp_code);
    return this.subscriptionService.renewSubscription(+id, {
      ...payment,
      recorded_by: req.user?.sub,
    });
  }

  @Patch(':id/suspend')
  async suspendSubscription(@Param('id') id: string, @Body() body: { reason: string; totp_code?: string }, @CurrentUser() user: any) {
    await this.subscriptionService.assertSuperAdmin(user);
    await this.subscriptionService.assertStepUp(user?.sub, body?.totp_code);
    return this.subscriptionService.suspendSubscription(+id, { reason: body.reason });
  }
}
