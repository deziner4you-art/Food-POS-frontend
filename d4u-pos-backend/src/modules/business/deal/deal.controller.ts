import { Controller, Post, Body, UseGuards } from '@nestjs/common';
import { CatalogBrandGuard } from '../catalog/catalog-brand.guard';
import { RequirePermissions } from '../../../common/decorators';
import { DealService } from './deal.service';
import { CalculateDealDto } from './dto';

@Controller('deal')
@UseGuards(CatalogBrandGuard)
export class DealController {
  constructor(private readonly dealService: DealService) {}

  @RequirePermissions('crm.create')
  @Post('calculate')
  async calculateDeal(@Body() body: CalculateDealDto) {
    return this.dealService.calculateDealDiscount(
      body.product_id,
      body.quantity,
      body.requested_discount_pct,
    );
  }
}
