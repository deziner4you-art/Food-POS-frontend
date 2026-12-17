import { Body, Controller, Get, Param, ParseIntPipe, Patch, Post, Query } from '@nestjs/common';
import { CurrentUser, RequireModule, RequirePermissions } from '../../../common/decorators';
import { CouponsService } from './coupons.service';
import type { CreateCouponInput } from './coupons.service';

@Controller('coupons')
export class CouponsController {
  constructor(private readonly service: CouponsService) {}

  // --- Admin (Marketing Hub) ---
  @RequireModule('MARKETING')
  @RequirePermissions('crm.create')
  @Post()
  create(@CurrentUser() user: any, @Body() body: CreateCouponInput) {
    return this.service.create(user, body);
  }

  @RequireModule('MARKETING')
  @RequirePermissions('crm.view')
  @Get()
  list(@CurrentUser() user: any, @Query('brand_id') brand_id?: string) {
    return this.service.list(user, brand_id ? Number(brand_id) : undefined);
  }

  @RequireModule('MARKETING')
  @RequirePermissions('crm.update')
  @Patch(':id/status')
  setStatus(@CurrentUser() user: any, @Param('id', ParseIntPipe) id: number, @Body() body: { status: string }) {
    return this.service.setStatus(user, id, body?.status);
  }

  // --- POS / cashier: validate + price a scanned or typed code ---
  @RequirePermissions('pos.orders.create')
  @Post('preview')
  preview(@CurrentUser() user: any, @Body() body: { store_id: number; code: string; items: any[]; order_source?: string; customer_id?: number; redeem_points?: number }) {
    return this.service.preview(user, body);
  }
}
