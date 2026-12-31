import { Controller, Get, Post, Body, Query } from '@nestjs/common';
import { RequirePermissions, CurrentUser } from '../../../common/decorators';
import { PrismaService } from '../../../database/prisma/prisma.service';
import { assertStoreInScope } from '../../../common/utils/store-role.util';
import { CashFlowService } from './cash-flow.service';
import { CashInDto, CashOutDto } from './dto';

@Controller('cash-flow')
export class CashFlowController {
  constructor(
    private readonly service: CashFlowService,
    private readonly prisma: PrismaService,
  ) {}

  // The movement is recorded against the signed-in user, never a user_id
  // chosen by the client.
  private async forCaller<T extends { store_id: number; user_id: number }>(user: any, body: T): Promise<T> {
    await assertStoreInScope(this.prisma, user, Number(body.store_id));
    const callerId = Number(user?.sub);
    return Number.isInteger(callerId) && callerId > 0 ? { ...body, user_id: callerId } : body;
  }

  // GET /cash-flow?store_id=1 — آج کی cash movements
  // Task #2R-E4: migrated off the legacy 'finance.accounting.*' onto
  // 'pos.cash_drawer.record' (#2R-E2/#2R-E3) -- this is POS-operational
  // cash-drawer activity, not accounting/finance. Straight swap, not
  // additive -- #2R-D already removed finance.accounting.view/create from
  // PermissionsGuard's compatibility bridge, so nothing legitimate was
  // reachable through the old string to preserve.
  @RequirePermissions('pos.cash_drawer.record')
  @Get()
  async getCashFlow(
    @CurrentUser() user: any,
    @Query('store_id') store_id: string,
    @Query('business_day_id') business_day_id?: string,
  ) {
    await assertStoreInScope(this.prisma, user, Number(store_id));
    return this.service.getCashFlowByDay(
      Number(store_id),
      business_day_id ? Number(business_day_id) : undefined,
    );
  }

  // GET /cash-flow/summary?store_id=1
  @RequirePermissions('pos.cash_drawer.record')
  @Get('summary')
  async getSummary(@CurrentUser() user: any, @Query('store_id') store_id: string) {
    await assertStoreInScope(this.prisma, user, Number(store_id));
    return this.service.getCashSummary(Number(store_id));
  }

  // POST /cash-flow/in — Cash In
  @RequirePermissions('pos.cash_drawer.record')
  @Post('in')
  async cashIn(@CurrentUser() user: any, @Body() body: CashInDto) {
    const record = await this.forCaller(user, body);
    console.log(`[POST] Cash In — Rs.${body.amount} — Store: ${body.store_id}`);
    return this.service.cashIn(record);
  }

  // POST /cash-flow/out — Cash Out
  @RequirePermissions('pos.cash_drawer.record')
  @Post('out')
  async cashOut(@CurrentUser() user: any, @Body() body: CashOutDto) {
    const record = await this.forCaller(user, body);
    console.log(
      `[POST] Cash Out — Rs.${body.amount} — Store: ${body.store_id}`,
    );
    return this.service.cashOut(record);
  }
}
