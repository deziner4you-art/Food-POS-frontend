import { ReportsService, REVENUE_ORDER_FILTER } from './reports.service';

describe('ReportsService revenue = paid, non-voided orders only', () => {
  const order = { findMany: jest.fn(), count: jest.fn(), aggregate: jest.fn() };
  const prisma: any = {
    order,
    onlineOrder: { count: jest.fn().mockResolvedValue(0) },
    orderItem: { groupBy: jest.fn().mockResolvedValue([]) },
    store: { findMany: jest.fn() },
    product: { findUnique: jest.fn() },
  };
  let service: ReportsService;

  beforeEach(() => {
    jest.clearAllMocks();
    order.findMany.mockResolvedValue([]);
    order.count.mockResolvedValue(0);
    order.aggregate.mockResolvedValue({ _sum: { total_amount: 0 } });
    service = new ReportsService(prisma);
  });

  it('exports the shared rule', () => {
    expect(REVENUE_ORDER_FILTER).toEqual({ status: { not: 'VOIDED' }, payment_status: 'PAID' });
  });

  it('daily report (Owner App) excludes UNPAID orders but still counts voids separately', async () => {
    await service.getDailyReport(1);
    const revenueCalls = order.findMany.mock.calls.map((c) => c[0].where);
    expect(revenueCalls.length).toBeGreaterThan(0);
    revenueCalls.forEach((w) => expect(w).toMatchObject({ payment_status: 'PAID', status: { not: 'VOIDED' } }));
    expect(order.count.mock.calls[0][0].where).toMatchObject({ status: 'VOIDED' });
    expect(order.count.mock.calls[0][0].where.payment_status).toBeUndefined();
  });

  it('branch analytics revenue filter is paid-only; voided count is not narrowed by payment status', async () => {
    await service.getBranchAnalytics(1);
    expect(order.findMany.mock.calls[0][0].where).toMatchObject({ payment_status: 'PAID' });
    const voidWhere = order.count.mock.calls[0][0].where;
    expect(voidWhere.status).toBe('VOIDED');
    expect(voidWhere.payment_status).toBeUndefined();
  });

  it('brand overview (Live Analytics) = same paid rule + real yesterday figure, so it matches Owner App', async () => {
    prisma.store.findMany.mockResolvedValue([{ id: 1, name: 'S1', location: 'x' }]);
    order.findMany.mockResolvedValue([{ total_amount: 500, items: [] }]);
    order.aggregate.mockResolvedValue({ _sum: { total_amount: 400 } });
    const res: any = await service.getBrandOverview(1);
    expect(order.findMany.mock.calls[0][0].where).toMatchObject({ payment_status: 'PAID' });
    expect(order.aggregate.mock.calls[0][0].where).toMatchObject({ payment_status: 'PAID' });
    expect(res.stores[0]).toMatchObject({ today_sales: 500, today_orders: 1, yesterday_sales: 400 });
  });

  it('weekly trend and top sellers use the same rule', async () => {
    await service.getWeeklyTrend(1);
    order.findMany.mock.calls.forEach((c) => expect(c[0].where).toMatchObject({ payment_status: 'PAID' }));
    await service.getTopProducts(1);
    expect(prisma.orderItem.groupBy.mock.calls[0][0].where.order).toMatchObject({ payment_status: 'PAID' });
  });
});
