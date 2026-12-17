import 'reflect-metadata';
import { BadRequestException, ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { TwoFactorService, TOTP_INVALID, TOTP_REQUIRED } from './two-factor.service';
import { decryptSecret } from '../../../common/mail/secret-crypto.util';
import { hotp, currentStep } from '../../../common/security/totp.util';

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';

// Minimal stateful stand-in for the User table.
function fakePrisma() {
  const row: any = {
    id: 1, phone: '0300', email: 'o@x.com', name: 'Owner',
    totp_secret: null, totp_enabled: false, totp_enabled_at: null, totp_last_step: null, totp_recovery_hashes: null,
  };
  const pick = (sel: any) => (sel ? Object.fromEntries(Object.keys(sel).map((k) => [k, row[k]])) : { ...row });
  return {
    row,
    user: {
      findUnique: jest.fn(async ({ select }: any) => pick(select)),
      update: jest.fn(async ({ data }: any) => {
        for (const [k, v] of Object.entries(data)) row[k] = (v && (v as any).constructor?.name === 'NullTypes' ) ? null : v;
        // Prisma.DbNull is a sentinel object -> store as null
        if (row.totp_recovery_hashes && !Array.isArray(row.totp_recovery_hashes)) row.totp_recovery_hashes = null;
        return row;
      }),
      updateMany: jest.fn(async ({ where, data }: any) => {
        const ok = where.OR.some((c: any) => (c.totp_last_step === null ? row.totp_last_step === null : row.totp_last_step < c.totp_last_step.lt));
        if (ok) Object.assign(row, data);
        return { count: ok ? 1 : 0 };
      }),
    },
  } as any;
}

describe('TwoFactorService', () => {
  let db: any;
  let svc: TwoFactorService;
  const codeFor = (stepOffset = 0) => hotp(decryptSecret(db.row.totp_secret), currentStep() + stepOffset);

  beforeEach(() => {
    db = fakePrisma();
    svc = new TwoFactorService(db);
  });

  it('setup stores an ENCRYPTED secret and returns an otpauth uri; not enabled yet', async () => {
    const r = await svc.beginSetup(1);
    expect(r.otpauth_uri).toContain('otpauth://totp/');
    expect(db.row.totp_secret).not.toContain(r.secret); // encrypted at rest
    expect(decryptSecret(db.row.totp_secret)).toBe(r.secret);
    expect(db.row.totp_enabled).toBe(false);
  });

  it('enable rejects a wrong code, accepts a right one and returns 10 recovery codes', async () => {
    await svc.beginSetup(1);
    await expect(svc.enable(1, '000000')).rejects.toBeInstanceOf(BadRequestException);
    const out = await svc.enable(1, codeFor());
    expect(out.recovery_codes).toHaveLength(10);
    expect(db.row.totp_enabled).toBe(true);
    // only hashes are stored
    expect(JSON.stringify(db.row.totp_recovery_hashes)).not.toContain(out.recovery_codes[0]);
  });

  async function enabled() {
    await svc.beginSetup(1);
    return (await svc.enable(1, codeFor())).recovery_codes;
  }

  it('a time-step cannot be replayed', async () => {
    await enabled(); // consumed current step during enable
    await expect(svc.assertLoginCode(1, codeFor())).rejects.toBeInstanceOf(UnauthorizedException);
    // the next step is fresh and works exactly once
    await expect(svc.assertLoginCode(1, codeFor(1))).resolves.toBeUndefined();
    await expect(svc.assertLoginCode(1, codeFor(1))).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('login gate: missing code -> TOTP_REQUIRED, bad code -> TOTP_INVALID', async () => {
    await enabled();
    await expect(svc.assertLoginCode(1, undefined)).rejects.toMatchObject({ response: { code: TOTP_REQUIRED } });
    await expect(svc.assertLoginCode(1, '123456')).rejects.toMatchObject({ response: { code: TOTP_INVALID } });
  });

  it('a recovery code works once, case/dash-insensitively', async () => {
    const codes = await enabled();
    await expect(svc.assertLoginCode(1, codes[0].toLowerCase())).resolves.toBeUndefined();
    await expect(svc.assertLoginCode(1, codes[0])).rejects.toBeInstanceOf(UnauthorizedException);
    expect(db.row.totp_recovery_hashes).toHaveLength(9);
  });

  it('disable needs a valid code, then clears everything', async () => {
    const codes = await enabled();
    await expect(svc.disable(1, '111111')).rejects.toBeInstanceOf(ForbiddenException);
    await svc.disable(1, codes[1]);
    expect(db.row.totp_enabled).toBe(false);
    expect(db.row.totp_secret).toBeNull();
  });

  it('step-up: users without 2FA pass; users with 2FA must supply a valid code', async () => {
    await expect(svc.assertStepUp(1, undefined)).resolves.toBeUndefined();
    await enabled();
    await expect(svc.assertStepUp(1, undefined)).rejects.toMatchObject({ response: { code: TOTP_REQUIRED } });
    await expect(svc.assertStepUp(1, '222222')).rejects.toMatchObject({ response: { code: TOTP_INVALID } });
    await expect(svc.assertStepUp(1, codeFor(1))).resolves.toBeUndefined();
    await expect(svc.assertStepUp(undefined as any, 'x')).rejects.toBeInstanceOf(ForbiddenException);
  });
});
