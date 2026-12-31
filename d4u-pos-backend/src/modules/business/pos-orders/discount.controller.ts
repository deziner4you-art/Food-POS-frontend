import { Body, Controller, Get, Param, ParseIntPipe, Post, Put, UseGuards } from '@nestjs/common';
import { ThrottlerGuard, Throttle } from '@nestjs/throttler';
import { CurrentUser, RequireModule, RequirePermissions } from '../../../common/decorators';
import { DiscountService } from './discount.service';
import { ApproveDiscountDto, SetDiscountKeyDto } from './dto/discount.dto';

@Controller('discounts')
export class DiscountController {
  constructor(private readonly service: DiscountService) {}

  // Rate limited: the key must not be guessable from a till.
  @UseGuards(ThrottlerGuard)
  @Throttle({ default: { ttl: 15 * 60 * 1000, limit: 20 } })
  @RequireModule('BASE_POS')
  @RequirePermissions('pos.orders.create')
  @Post('approve')
  approve(@CurrentUser() user: any, @Body() body: ApproveDiscountDto) {
    return this.service.approve(user, body);
  }

  // Owner checks happen in the service, against the database role.
  @Get('key/:storeId')
  keyStatus(@CurrentUser() user: any, @Param('storeId', ParseIntPipe) storeId: number) {
    return this.service.keyStatus(user, storeId);
  }

  @Put('key/:storeId')
  setKey(@CurrentUser() user: any, @Param('storeId', ParseIntPipe) storeId: number, @Body() body: SetDiscountKeyDto) {
    return this.service.setKey(user, storeId, body.key);
  }
}
