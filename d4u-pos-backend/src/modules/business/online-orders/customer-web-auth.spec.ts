import { ForbiddenException, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { CustomerWebAuthService } from './customer-web-auth.service';

// A tiny in-memory stand-in for the two tables the service touches.
function fakePrisma() {
  const customers: any[] = [
    { id: 1, brand_id: 1, phone: '03001111111', name: 'Old Guest' },
    { id: 2, brand_id: 2, phone: '03002222222', name: 'Other Brand' },
  ];
  const pins = new Map<number, any>();
  const match = (where: any) => customers.find((c) => Object.entries(where).every(([k, v]) => c[k] === v)) ?? null;
  const withPin = (c: any) => c && { ...c, webPin: pins.get(c.id) ?? null };
  return {
    user: { findUnique: async () => ({ role: { name: 'Cashier' } }) },
    customer: {
      findFirst: async ({ where }: any) => withPin(match(where)),
      findUnique: async ({ where }: any) => match(where),
      create: async ({ data }: any) => {
        const { webPin, ...row } = data;
        const created = { id: customers.length + 1, ...row };
        customers.push(created);
        pins.set(created.id, { version: 1, failedAttempts: 0, lockedUntil: null, ...webPin.create });
        return created;
      },
    },
    customerWebPin: {
      findUnique: async ({ where }: any) => (pins.has(where.customer_id) ? { ...pins.get(where.customer_id) } : null),
      update: async ({ where, data }: any) => {
        const row = pins.get(where.customer_id);
        if (data.failedAttempts?.increment) row.failedAttempts += 1;
        else Object.assign(row, data);
        return { ...row };
      },
      upsert: async ({ where, create, update }: any) => {
        const row = pins.get(where.customer_id);
        if (!row) pins.set(where.customer_id, { version: 1, failedAttempts: 0, lockedUntil: null, ...create });
        else Object.assign(row, update, { version: row.version + 1 });
      },
    },
  } as any;
}

describe('website customer PIN', () => {
  const cashier = { sub: 9, active_brand_id: 1, active_store_id: 1 };
  let auth: CustomerWebAuthService;

  beforeAll(() => { process.env.JWT_SECRET ||= 'test-secret'; });
  beforeEach(() => { auth = new CustomerWebAuthService(fakePrisma()); });

  it('a new number registers with a PIN and can sign in with it only', async () => {
    const created: any = await auth.register('03003333333', 'New', '4321', 1);
    expect(created.success).toBe(true);
    expect(await auth.customerFromToken(created.token)).toBe(created.customer.id);
    expect(await auth.login('03003333333', '0000', 1)).toMatchObject({ success: false, code: 'WRONG_PIN' });
    expect(await auth.login('03003333333', '4321', 1)).toMatchObject({ success: true });
  });

  it('a number we already know cannot be claimed from the website', async () => {
    expect(await auth.register('03001111111', 'Attacker', '1234', 1)).toMatchObject({ code: 'PIN_NOT_SET' });
    expect(await auth.login('03001111111', '1234', 1)).toMatchObject({ code: 'PIN_NOT_SET' });
    expect(await auth.register('03002222222', 'x', '1234', 1)).toMatchObject({ code: 'NOT_FOUND' });
  });

  it('the branch gives the first PIN; a reset ends older sessions', async () => {
    const first = await auth.resetPin('0300-1111111', cashier);
    expect(first.pin).toMatch(/^\d{6}$/);
    const session: any = await auth.login('03001111111', first.pin, 1);
    expect(session.success).toBe(true);
    await auth.resetPin('03001111111', cashier);
    expect(await auth.customerFromToken(session.token)).toBeNull();
  });

  it('staff cannot set a PIN for another brand', async () => {
    await expect(auth.resetPin('03002222222', cashier)).rejects.toThrow(NotFoundException);
  });

  it('locks after five wrong PINs, even for the right one', async () => {
    const { pin } = await auth.resetPin('03001111111', cashier);
    for (let i = 0; i < 4; i++) expect(await auth.login('03001111111', 'x', 1)).toMatchObject({ code: 'WRONG_PIN' });
    expect(await auth.login('03001111111', 'x', 1)).toMatchObject({ code: 'LOCKED' });
    expect(await auth.login('03001111111', pin, 1)).toMatchObject({ code: 'LOCKED' });
  });

  it('only the customer (or staff of the brand) reaches the account', async () => {
    const mine: any = await auth.register('03003333333', 'New', '4321', 1);
    await expect(auth.assertAccess(mine.customer.id, mine.token)).resolves.toBeUndefined();
    await expect(auth.assertAccess(1, mine.token)).rejects.toThrow(UnauthorizedException);
    await expect(auth.assertAccess(1, undefined)).rejects.toThrow(UnauthorizedException);
    await expect(auth.assertAccess(1, undefined, cashier)).resolves.toBeUndefined();
    await expect(auth.assertAccess(2, undefined, cashier)).rejects.toThrow(ForbiddenException);
  });

  it('a customer changes their own PIN with the current one', async () => {
    const mine: any = await auth.register('03003333333', 'New', '4321', 1);
    expect(await auth.changePin(mine.token, '0000', '8765')).toMatchObject({ code: 'WRONG_PIN' });
    const changed: any = await auth.changePin(mine.token, '4321', '8765');
    expect(changed.success).toBe(true);
    expect(await auth.customerFromToken(mine.token)).toBeNull();
    expect(await auth.customerFromToken(changed.token)).toBe(mine.customer.id);
    expect(await auth.login('03003333333', '8765', 1)).toMatchObject({ success: true });
    await expect(auth.changePin(undefined, '8765', '1111')).rejects.toThrow(UnauthorizedException);
  });

  it('a staff token is not a customer session', async () => {
    const staffToken = new JwtService().sign({ cid: 1, v: 1 }, { secret: process.env.JWT_SECRET });
    expect(await auth.customerFromToken(staffToken)).toBeNull();
  });
});
