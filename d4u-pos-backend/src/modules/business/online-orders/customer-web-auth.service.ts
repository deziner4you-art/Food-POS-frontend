import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcryptjs';
import { createHmac, randomInt } from 'crypto';
import { PrismaService } from '../../../database/prisma/prisma.service';
import { getRoleName } from '../../../common/utils/store-role.util';
import { normalizePhone } from '../../../common/utils/phone.util';

const MAX_ATTEMPTS = 5;
const LOCK_MINUTES = 15;
const SESSION = '30d';
const PIN_FORMAT = /^\d{4,6}$/;

const WITH_ADDRESSES = { addresses: { orderBy: [{ is_default: 'desc' as const }, { id: 'asc' as const }] } };

export const PIN_NOT_SET_MESSAGE = 'Please ask the branch for your website PIN.';

/**
 * Website customers prove who they are with a PIN. Their session token is
 * signed with its own key, so it can never pass as a staff token, and it stops
 * working as soon as the PIN is reset.
 */
@Injectable()
export class CustomerWebAuthService {
  constructor(private readonly prisma: PrismaService) {}

  private readonly jwt = new JwtService();

  private secret(): string {
    if (!process.env.JWT_SECRET) throw new Error('JWT_SECRET must be set.');
    return createHmac('sha256', process.env.JWT_SECRET).update('web-customer').digest('hex');
  }

  private sign(customerId: number, version: number): string {
    return this.jwt.sign({ cid: customerId, v: version }, { secret: this.secret(), expiresIn: SESSION });
  }

  async login(phone: unknown, pin: unknown, brandId: number) {
    const customer = await this.prisma.customer.findFirst({
      where: { phone: normalizePhone(String(phone ?? '')), brand_id: brandId },
      include: WITH_ADDRESSES,
    });
    if (!customer) return { success: false, code: 'NOT_FOUND', message: 'Customer not found' };

    const record = await this.prisma.customerWebPin.findUnique({ where: { customer_id: customer.id } });
    if (!record) return { success: false, code: 'PIN_NOT_SET', message: PIN_NOT_SET_MESSAGE };

    const refused = await this.checkPin(customer.id, record, pin);
    if (refused) return refused;
    return { success: true, customer, token: this.sign(customer.id, record.version) };
  }

  /** Null when the PIN is right; wrong tries are counted and lock the account. */
  private async checkPin(customerId: number, record: { pinHash: string; lockedUntil: Date | null }, pin: unknown) {
    const locked = { success: false, code: 'LOCKED', message: `Too many wrong PINs. Try again in ${LOCK_MINUTES} minutes.` };
    if (record.lockedUntil && record.lockedUntil > new Date()) return locked;

    // Count the attempt before checking it, so parallel guesses cannot slip past the limit.
    const where = { customer_id: customerId };
    const { failedAttempts } = await this.prisma.customerWebPin.update({
      where,
      data: { failedAttempts: { increment: 1 } },
      select: { failedAttempts: true },
    });
    const lock = () =>
      this.prisma.customerWebPin.update({
        where,
        data: { failedAttempts: 0, lockedUntil: new Date(Date.now() + LOCK_MINUTES * 60_000) },
      });
    if (failedAttempts > MAX_ATTEMPTS) return locked;

    if (!(await bcrypt.compare(String(pin ?? ''), record.pinHash))) {
      if (failedAttempts === MAX_ATTEMPTS) {
        await lock();
        return locked;
      }
      return { success: false, code: 'WRONG_PIN', message: 'Wrong PIN.' };
    }

    await this.prisma.customerWebPin.update({ where, data: { failedAttempts: 0, lockedUntil: null } });
    return null;
  }

  /** The signed-in customer picks a new PIN; other devices are signed out. */
  async changePin(token: unknown, currentPin: unknown, newPin: unknown) {
    const customerId = await this.customerFromToken(token);
    if (!customerId) throw new UnauthorizedException('Please sign in again.');
    if (!PIN_FORMAT.test(String(newPin ?? ''))) {
      return { success: false, code: 'BAD_PIN', message: 'Choose a PIN of 4 to 6 digits.' };
    }
    const record = await this.prisma.customerWebPin.findUnique({ where: { customer_id: customerId } });
    if (!record) throw new UnauthorizedException('Please sign in again.');
    const refused = await this.checkPin(customerId, record, currentPin);
    if (refused) return refused;

    const version = record.version + 1;
    await this.prisma.customerWebPin.update({
      where: { customer_id: customerId },
      data: { pinHash: await bcrypt.hash(String(newPin), 10), version, setBy: null },
    });
    return { success: true, token: this.sign(customerId, version) };
  }

  /** New numbers only. A number we already know gets its PIN from the branch. */
  async register(phone: unknown, name: unknown, pin: unknown, brandId: number) {
    const normalized = normalizePhone(String(phone ?? ''));
    const cleanName = String(name ?? '').trim();
    if (!normalized || !cleanName) throw new BadRequestException('Name and phone number are required.');
    if (!PIN_FORMAT.test(String(pin ?? ''))) {
      return { success: false, code: 'BAD_PIN', message: 'Choose a PIN of 4 to 6 digits.' };
    }

    const existing = await this.prisma.customer.findFirst({
      where: { phone: normalized },
      select: { id: true, brand_id: true, webPin: { select: { customer_id: true } } },
    });
    if (existing) {
      // Phone is globally unique: never reveal another brand's customer.
      if (existing.brand_id !== brandId) return { success: false, code: 'NOT_FOUND', message: 'Customer not found' };
      return existing.webPin
        ? { success: false, code: 'ALREADY_REGISTERED', message: 'This number already has an account. Please sign in.' }
        : { success: false, code: 'PIN_NOT_SET', message: PIN_NOT_SET_MESSAGE };
    }

    const customer = await this.prisma.customer.create({
      data: {
        brand_id: brandId,
        phone: normalized,
        name: cleanName,
        webPin: { create: { pinHash: await bcrypt.hash(String(pin), 10) } },
      },
      include: WITH_ADDRESSES,
    });
    return { success: true, customer, token: this.sign(customer.id, 1) };
  }

  /** Branch staff: create or replace a PIN. It is shown once and never stored in clear. */
  async resetPin(phone: unknown, user: any) {
    const normalized = normalizePhone(String(phone ?? ''));
    if (!normalized) throw new BadRequestException('Enter the customer phone number.');
    const customer = await this.prisma.customer.findFirst({
      where: { phone: normalized },
      select: { id: true, brand_id: true, phone: true, name: true },
    });
    // Another brand's number answers exactly like an unknown one.
    const superAdmin = (await getRoleName(this.prisma, user)) === 'Super Admin';
    if (!customer || (!superAdmin && Number(user?.active_brand_id) !== customer.brand_id)) {
      throw new NotFoundException('No customer with this number.');
    }
    const customerId = customer.id;

    const pin = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const pinHash = await bcrypt.hash(pin, 10);
    const setBy = Number(user?.sub) || null;
    await this.prisma.customerWebPin.upsert({
      where: { customer_id: customerId },
      create: { customer_id: customerId, pinHash, setBy },
      update: { pinHash, setBy, failedAttempts: 0, lockedUntil: null, version: { increment: 1 } },
    });
    return { success: true, pin, phone: customer.phone, name: customer.name };
  }

  /** The customer id behind a session token, or null. */
  async customerFromToken(token: unknown): Promise<number | null> {
    if (typeof token !== 'string' || !token) return null;
    let payload: { cid?: number; v?: number };
    try {
      payload = await this.jwt.verifyAsync(token, { secret: this.secret() });
    } catch {
      return null;
    }
    if (!payload.cid) return null;
    const record = await this.prisma.customerWebPin.findUnique({
      where: { customer_id: payload.cid },
      select: { version: true },
    });
    return record && record.version === payload.v ? payload.cid : null;
  }

  private async assertStaffBrand(user: any, brandId: number) {
    if ((await getRoleName(this.prisma, user)) === 'Super Admin') return;
    if (Number(user?.active_brand_id) !== brandId) {
      throw new ForbiddenException('You do not have access to this customer.');
    }
  }

  /** The customer themself, or signed-in staff of the customer's brand. */
  async assertAccess(customerId: number, token: unknown, user?: any): Promise<void> {
    if (!Number.isInteger(customerId) || customerId <= 0) throw new BadRequestException('A valid customer is required.');
    if (user) {
      const customer = await this.prisma.customer.findUnique({ where: { id: customerId }, select: { brand_id: true } });
      if (!customer) throw new NotFoundException('Customer not found.');
      return this.assertStaffBrand(user, customer.brand_id);
    }
    if ((await this.customerFromToken(token)) !== customerId) {
      throw new UnauthorizedException('Please sign in again.');
    }
  }
}
