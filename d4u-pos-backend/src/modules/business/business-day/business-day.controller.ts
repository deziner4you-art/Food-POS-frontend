import { Controller, Get, Post, Body, Query } from '@nestjs/common';
import { RequirePermissions } from '../../../common/decorators';
import { BusinessDayService } from './business-day.service';
import { OpenBusinessDayDto, CloseBusinessDayDto } from './dto';

@Controller('business-day')
export class BusinessDayController {
  constructor(private readonly service: BusinessDayService) {}

  // GET /business-day/current?store_id=1 — آج کا Open Day
  // Either permission is enough: the Kitchen Display needs the open day to scope
  // its tickets, and Chef accounts only hold kitchen.tickets.read.
  @RequirePermissions('pos.business_day.read', 'kitchen.tickets.read')
  @Get('current')
  getCurrentDay(@Query('store_id') store_id: string) {
    if (!store_id) return { error: 'store_id is required' };
    console.log(`[GET] Current Business Day — Store: ${store_id}`);
    return this.service.getCurrentDay(Number(store_id));
  }

  // GET /business-day/history?store_id=1 — پچھلے دنوں کی تاریخ
  @RequirePermissions('pos.business_day.read')
  @Get('history')
  getDayHistory(
    @Query('store_id') store_id: string,
    @Query('limit') limit?: string,
  ) {
    return this.service.getDayHistory(
      Number(store_id),
      limit ? Number(limit) : 30,
    );
  }

  @RequirePermissions('pos.business_day.read')
  @Get('report')
  getDayReport(
    @Query('store_id') store_id: string,
    @Query('business_day_id') business_day_id?: string,
  ) {
    return this.service.getDayReport(
      Number(store_id),
      business_day_id ? Number(business_day_id) : undefined,
    );
  }

  // POST /business-day/start — Day Start بٹن
  @RequirePermissions('pos.business_day.start')
  @Post('start')
  startDay(@Body() body: OpenBusinessDayDto) {
    console.log(
      `[DAY START] Store: ${body.store_id} — Opening Float: Rs.${body.openingFloat}`,
    );
    return this.service.startDay(
      body.store_id,
      body.started_by,
      body.openingFloat,
    );
  }

  // POST /business-day/close — Day Close بٹن
  @RequirePermissions('pos.business_day.close')
  @Post('close')
  closeDay(@Body() body: CloseBusinessDayDto) {
    console.log(
      `[DAY CLOSE] Store: ${body.store_id} — Closing Cash: Rs.${body.closingCash}`,
    );
    return this.service.closeDay(
      body.store_id,
      body.closed_by,
      body.closingCash,
      body.notes,
    );
  }
}
