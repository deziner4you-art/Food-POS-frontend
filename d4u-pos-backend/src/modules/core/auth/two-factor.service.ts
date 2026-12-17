import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../database/prisma/prisma.service';
import { decryptSecret, encryptSecret } from '../../../common/mail/secret-crypto.util';
import {
  currentStep,
  generateRecoveryCodes,
  generateTotpSecret,
  hashRecoveryCode,
  otpauthUri,
  verifyTotp,
} from '../../../common/security/totp.util';

export const TOTP_REQUIRED = 'TOTP_REQUIRED';
export const TOTP_INVALID = 'TOTP_INVALID';
const ISSUER = 'D4U POS';

/** Google Authenticator (TOTP) second factor. Stateless apart from the User row. */
@Injectable()
export class TwoFactorService {
  constructor(private prisma: PrismaService) {}

  async status(userId: number) {
    const u = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { totp_enabled: true, totp_enabled_at: true, totp_recovery_hashes: true },
    });
    if (!u) throw new BadRequestException('User not found.');
    const left = Array.isArray(u.totp_recovery_hashes) ? u.totp_recovery_hashes.length : 0;
    return { enabled: u.totp_enabled, enabled_at: u.totp_enabled_at, recovery_codes_remaining: left };
  }

  /** Step 1: create a pending secret. Not active until confirmed with a valid code. */
  async beginSetup(userId: number) {
    const u = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, phone: true, email: true, name: true, totp_enabled: true },
    });
    if (!u) throw new BadRequestException('User not found.');
    if (u.totp_enabled) throw new ConflictException('Authenticator is already enabled. Disable it first to set up a new device.');
    const secret = generateTotpSecret();
    await this.prisma.user.update({
      where: { id: userId },
      data: { totp_secret: encryptSecret(secret), totp_last_step: null },
    });
    const account = u.email || u.phone || `user-${u.id}`;
    return { secret, otpauth_uri: otpauthUri(ISSUER, account, secret) };
  }

  /** Step 2: confirm a code from the app -> activates 2FA and returns one-time recovery codes. */
  async enable(userId: number, code: string) {
    const u = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { totp_secret: true, totp_enabled: true },
    });
    if (!u?.totp_secret) throw new BadRequestException('Start the authenticator setup first.');
    if (u.totp_enabled) throw new ConflictException('Authenticator is already enabled.');
    const step = verifyTotp(decryptSecret(u.totp_secret), code);
    if (step === null) throw new BadRequestException('That code is not valid. Check the time on your phone and try again.');

    const recovery = generateRecoveryCodes(10);
    await this.prisma.user.update({
      where: { id: userId },
      data: {
        totp_enabled: true,
        totp_enabled_at: new Date(),
        totp_last_step: step,
        totp_recovery_hashes: recovery.map(hashRecoveryCode),
      },
    });
    return { enabled: true, recovery_codes: recovery };
  }

  /** Turning 2FA off needs a valid code (or recovery code) so a stolen session can't strip it. */
  async disable(userId: number, code: string) {
    const ok = await this.verifyForUser(userId, code);
    if (!ok) throw new ForbiddenException({ message: 'Invalid authentication code.', code: TOTP_INVALID });
    await this.prisma.user.update({
      where: { id: userId },
      data: {
        totp_enabled: false,
        totp_secret: null,
        totp_enabled_at: null,
        totp_last_step: null,
        totp_recovery_hashes: Prisma.DbNull,
      },
    });
    return { enabled: false };
  }

  async isEnabled(userId: number): Promise<boolean> {
    const u = await this.prisma.user.findUnique({ where: { id: userId }, select: { totp_enabled: true } });
    return !!u?.totp_enabled;
  }

  /**
   * True if `code` is a valid current TOTP (each time-step usable once) or an
   * unused recovery code (consumed on success).
   */
  async verifyForUser(userId: number, code?: string): Promise<boolean> {
    if (!code) return false;
    const u = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { totp_secret: true, totp_enabled: true, totp_last_step: true, totp_recovery_hashes: true },
    });
    if (!u?.totp_enabled || !u.totp_secret) return false;

    const step = verifyTotp(decryptSecret(u.totp_secret), code);
    if (step !== null) {
      // Atomic replay guard: only the first request to use a step wins.
      const { count } = await this.prisma.user.updateMany({
        where: { id: userId, OR: [{ totp_last_step: null }, { totp_last_step: { lt: step } }] },
        data: { totp_last_step: step },
      });
      return count === 1;
    }

    const hashes = Array.isArray(u.totp_recovery_hashes) ? (u.totp_recovery_hashes as string[]) : [];
    const h = hashRecoveryCode(code);
    if (hashes.includes(h)) {
      await this.prisma.user.update({
        where: { id: userId },
        data: { totp_recovery_hashes: hashes.filter((x) => x !== h) },
      });
      return true;
    }
    return false;
  }

  /** Login gate: throws the structured errors the clients key off. */
  async assertLoginCode(userId: number, code?: string) {
    if (!code) {
      throw new UnauthorizedException({ message: 'Authentication code required.', code: TOTP_REQUIRED });
    }
    if (!(await this.verifyForUser(userId, code))) {
      throw new UnauthorizedException({ message: 'Invalid authentication code.', code: TOTP_INVALID });
    }
  }

  /**
   * Step-up for sensitive actions (delete brand, renew/suspend subscription...).
   * Users who have NOT enabled 2FA pass unchanged; users who have must supply a code.
   */
  async assertStepUp(userId: number | undefined, code?: string) {
    const id = Number(userId);
    if (!Number.isInteger(id) || id <= 0) throw new ForbiddenException('Unable to resolve the authenticated user.');
    if (!(await this.isEnabled(id))) return;
    if (!code) {
      throw new ForbiddenException({ message: 'Authenticator code required for this action.', code: TOTP_REQUIRED });
    }
    if (!(await this.verifyForUser(id, code))) {
      throw new ForbiddenException({ message: 'Invalid authentication code.', code: TOTP_INVALID });
    }
  }

  /** Exposed for tests / callers needing the time step. */
  static step = currentStep;
}
