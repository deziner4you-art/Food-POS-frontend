import {
  Injectable,
  UnauthorizedException,
  ForbiddenException,
  BadRequestException,
} from '@nestjs/common';
import { randomInt } from 'crypto';
import { MailService } from '../../../common/mail/mail.service';
import { PrismaService } from '../../../database/prisma/prisma.service';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcryptjs';
import { v4 as uuidv4 } from 'uuid';

import { resolveCallerScope } from '../../../common/utils/caller-scope.util';
import { TwoFactorService } from './two-factor.service';

@Injectable()
export class AuthService {
  constructor(
    private prisma: PrismaService,
    private jwtService: JwtService,
    private mail: MailService,
  ) {
    // Stateless (only needs Prisma); created here so existing AuthService
    // construction sites/specs keep working unchanged.
    this.twoFactor = new TwoFactorService(prisma);
  }

  private twoFactor: TwoFactorService;

  // ---------------------------------------------------------------
  // PRIVATE: Build JWT payload from user + active assignment
  // Authentication proves WHO. No permissions or roles in the token.
  // ---------------------------------------------------------------
  private async buildTokenPayload(user: any, activeAssignmentId?: number) {
    const assignments = await this.prisma.userAssignment.findMany({
      where: { user_id: user.id, status: 'ACTIVE' },
      select: { id: true, brand_id: true, store_id: true, role_id: true },
    });

    const assignmentIds = assignments.map((a) => a.id);

    // Resolve active assignment: param -> primary -> first
    let activeAssignment = assignments.find((a) => a.id === activeAssignmentId);
    if (!activeAssignment) {
      // Try to find a primary assignment (is_primary = true via direct query)
      const primaryAssignment = await this.prisma.userAssignment.findFirst({
        where: { user_id: user.id, status: 'ACTIVE', is_primary: true },
      });
      activeAssignment = primaryAssignment ?? assignments[0];
    }

    return {
      sub: user.id,
      name: user.name,
      assignment_ids: assignmentIds,
      active_assignment_id: activeAssignment?.id ?? null,
      active_brand_id: activeAssignment?.brand_id ?? user.brand_id,
      active_store_id: activeAssignment?.store_id ?? user.store_id,
      // Workspace selection required if multiple assignments and none is primary
      workspace_selection_required: assignmentIds.length > 1 && !activeAssignment?.id,
    };
  }

  // ---------------------------------------------------------------
  // PRIVATE: Issue access token + refresh token pair
  // ---------------------------------------------------------------
  private async issueTokenPair(
    payload: Record<string, any>,
    deviceId: string,
    userId: number,
  ): Promise<{ access_token: string; refresh_token: string }> {
    const sessionId = uuidv4();
    const fullPayload = { ...payload, session_id: sessionId, device_id: deviceId };

    const access_token = await this.jwtService.signAsync(fullPayload, {
      expiresIn: '1h',
    });
    const refresh_token = await this.jwtService.signAsync(
      { sub: userId, session_id: sessionId, device_id: deviceId },
      { expiresIn: '7d' },
    );

    const tokenHash = await bcrypt.hash(refresh_token, 10);
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

    // Upsert: one refresh token per device per user
    await this.prisma.refreshToken.upsert({
      where: {
        token_hash: tokenHash,
      },
      update: {},
      create: {
        user_id: userId,
        token_hash: tokenHash,
        device_id: deviceId,
        session_id: sessionId,
        is_revoked: false,
        expires_at: expiresAt,
      },
    });

    return { access_token, refresh_token };
  }

  // ---------------------------------------------------------------
  // LOGIN
  // ---------------------------------------------------------------
  async login(phone: string, pin: string, deviceId?: string, totpCode?: string) {
    const user = await this.prisma.user.findUnique({
      where: { phone },
      include: { role: true, store: true, brand: true },
    });

    if (!user) throw new UnauthorizedException('Invalid credentials');

    const isMatch = await bcrypt.compare(pin, user.hashedPin);
    if (!isMatch) throw new UnauthorizedException('Invalid credentials');

    if (user.status !== 'ACTIVE') {
      throw new UnauthorizedException('Account is suspended or terminated.');
    }

    // Second factor (Google Authenticator) -- only after the password is
    // proven, so the response never reveals whether an unknown account has 2FA.
    if (user.totp_enabled) {
      await this.twoFactor.assertLoginCode(user.id, totpCode);
    }

    // Legacy workspace check (backward compatibility for non-SuperAdmin)
    if (
      user.role_id !== 3 &&
      (user.brand?.status === 'RECYCLED' || user.store?.status === 'RECYCLED')
    ) {
      throw new UnauthorizedException('Your workspace is currently inactive or recycled.');
    }

    if (user.must_change_password) {
      return {
        require_password_change: true,
        user_id: user.id,
        phone: user.phone,
        message: 'You must change your password before continuing.',
      };
    }

    const resolvedDeviceId = deviceId ?? uuidv4();
    const payload = await this.buildTokenPayload(user);
    const tokens = await this.issueTokenPair(payload, resolvedDeviceId, user.id);

    // Determine workspace_selection_required
    const assignmentCount = await this.prisma.userAssignment.count({
      where: { user_id: user.id, status: 'ACTIVE' },
    });
    const primaryExists = await this.prisma.userAssignment.count({
      where: { user_id: user.id, status: 'ACTIVE', is_primary: true },
    });

    // Sprint 28.9: the response never included the ACTIVE workspace's branch
    // name — only the raw brand_id/store_id numbers. Every consumer that
    // wants to display "which branch am I in" (Rider App included) had
    // nothing to read, so it either showed blank or fell back to a
    // hardcoded placeholder. Resolve by the same active_store_id/
    // active_brand_id the token itself carries (not user.store/user.brand,
    // which reflect the user's raw columns and can differ once a
    // multi-assignment user switches workspace).
    const [activeStore, activeBrand] = await Promise.all([
      payload.active_store_id
        ? this.prisma.store.findUnique({ where: { id: payload.active_store_id }, select: { id: true, name: true } })
        : null,
      payload.active_brand_id
        ? this.prisma.brand.findUnique({ where: { id: payload.active_brand_id }, select: { id: true, name: true } })
        : null,
    ]);

    return {
      ...tokens,
      device_id: resolvedDeviceId,
      workspace_selection_required: assignmentCount > 1 && primaryExists === 0,
      user: {
        id: user.id,
        name: user.name,
        phone: user.phone,
        // Legacy fields preserved for backward compatibility
        role: user.role.name,
        role_id: user.role_id,
        brand_id: payload.active_brand_id,
        store_id: payload.active_store_id,
        store: activeStore,
        brand: activeBrand,
        module_permissions: user.module_permissions,
      },
    };
  }

  // ---------------------------------------------------------------
  // SELECT WORKSPACE (Runtime workspace switch without re-login)
  // ---------------------------------------------------------------
  async selectWorkspace(userId: number, assignmentId: number, deviceId: string) {
    const assignment = await this.prisma.userAssignment.findFirst({
      where: { id: assignmentId, user_id: userId, status: 'ACTIVE' },
    });

    if (!assignment) {
      throw new ForbiddenException('Assignment not found or inactive.');
    }

    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    const payload = await this.buildTokenPayload(user, assignmentId);
    return this.issueTokenPair(payload, deviceId, userId);
  }

  // ---------------------------------------------------------------
  // REFRESH TOKEN ROTATION
  // ---------------------------------------------------------------
  async refreshTokens(refreshToken: string, deviceId: string) {
    // Decode without verify first to get sub
    let decoded: any;
    try {
      decoded = this.jwtService.decode(refreshToken);
    } catch {
      throw new ForbiddenException('Access Denied');
    }

    if (!decoded?.sub) throw new ForbiddenException('Access Denied');

    // Find all non-revoked tokens for this user+device
    const storedTokens = await this.prisma.refreshToken.findMany({
      where: { user_id: decoded.sub, device_id: deviceId, is_revoked: false },
      orderBy: { createdAt: 'desc' },
    });

    // Attempt to match against stored hashes
    let matchedToken: (typeof storedTokens)[0] | null = null;
    for (const stored of storedTokens) {
      const isMatch = await bcrypt.compare(refreshToken, stored.token_hash);
      if (isMatch) {
        matchedToken = stored;
        break;
      }
    }

    if (!matchedToken) {
      // Check if this token was already revoked — possible token theft
      const revokedTokens = await this.prisma.refreshToken.findMany({
        where: { user_id: decoded.sub, is_revoked: true },
      });
      let wasRevoked = false;
      for (const stored of revokedTokens) {
        const isMatch = await bcrypt.compare(refreshToken, stored.token_hash);
        if (isMatch) {
          wasRevoked = true;
          break;
        }
      }

      if (wasRevoked) {
        // Token theft detected — revoke ALL sessions for this user
        await this.prisma.refreshToken.updateMany({
          where: { user_id: decoded.sub },
          data: { is_revoked: true },
        });
        throw new ForbiddenException(
          'Security Alert: Refresh token reuse detected. All sessions revoked.',
        );
      }

      throw new ForbiddenException('Access Denied');
    }

    if (new Date() > matchedToken.expires_at) {
      await this.prisma.refreshToken.update({
        where: { id: matchedToken.id },
        data: { is_revoked: true },
      });
      throw new ForbiddenException('Refresh token expired. Please log in again.');
    }

    // Rotate: revoke the used token
    await this.prisma.refreshToken.update({
      where: { id: matchedToken.id },
      data: { is_revoked: true },
    });

    const user = await this.prisma.user.findUnique({
      where: { id: decoded.sub },
      include: { role: true, store: true, brand: true },
    });

    if (!user || user.status !== 'ACTIVE') {
      throw new UnauthorizedException('Account is inactive.');
    }

    const payload = await this.buildTokenPayload(user);
    return this.issueTokenPair(payload, deviceId, user.id);
  }

  // ---------------------------------------------------------------
  // FORGOT PASSWORD — email OTP
  // Always answers with the same generic message so the endpoint cannot be
  // used to discover which phones/emails have accounts.
  // ---------------------------------------------------------------
  private static readonly OTP_TTL_MS = 10 * 60 * 1000;
  private static readonly OTP_RESEND_COOLDOWN_MS = 60 * 1000;
  private static readonly OTP_MAX_ATTEMPTS = 5;
  private static readonly RESET_GENERIC_MESSAGE =
    'If an account with an email on file exists, a 6-digit verification code has been sent to it. It is valid for 10 minutes.';

  private async findUserForReset(identifier: string) {
    const id = identifier.trim();
    if (!id) return null;
    if (id.includes('@')) {
      const matches = await this.prisma.user.findMany({
        where: { email: { equals: id, mode: 'insensitive' } },
        take: 2,
      });
      // Ambiguous email shared by several accounts: refuse (use phone instead).
      return matches.length === 1 ? matches[0] : null;
    }
    return this.prisma.user.findUnique({ where: { phone: id } });
  }

  private maskEmail(email: string) {
    const [name, domain] = email.split('@');
    return `${name.slice(0, 2)}${'*'.repeat(Math.max(1, name.length - 2))}@${domain}`;
  }

  async requestPasswordReset(identifier: string) {
    const generic = { success: true, message: AuthService.RESET_GENERIC_MESSAGE };
    const user = await this.findUserForReset(identifier);
    if (!user || user.status !== 'ACTIVE' || !user.email) return generic;

    const last = await this.prisma.passwordResetOtp.findFirst({
      where: { user_id: user.id },
      orderBy: { createdAt: 'desc' },
    });
    if (last && Date.now() - last.createdAt.getTime() < AuthService.OTP_RESEND_COOLDOWN_MS) {
      return generic; // silently honour cooldown (no enumeration, no spam)
    }

    const otp = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const otp_hash = await bcrypt.hash(otp, 10);

    // Older unexpired codes stay valid (a user who taps "resend" and then types
    // the code from the earlier email must not be rejected). Safe: requests are
    // throttled + 60s cooldown, and each code has its own 5-attempt limit.
    await this.prisma.passwordResetOtp.create({
      data: {
        user_id: user.id,
        otp_hash,
        expires_at: new Date(Date.now() + AuthService.OTP_TTL_MS),
      },
    });

    await this.mail.send(
      user.email,
      'D4U POS — password reset code',
      `Your D4U POS verification code is ${otp}.\nIt is valid for 10 minutes. If you did not request this, ignore this email — your password is unchanged.`,
      `<div style="font-family:Arial,sans-serif"><p>Your D4U POS verification code is:</p><p style="font-size:28px;font-weight:bold;letter-spacing:6px">${otp}</p><p>It is valid for 10 minutes. If you did not request this, ignore this email — your password is unchanged.</p></div>`,
      user.brand_id,
    );
    return generic;
  }

  /** Reset using the Google Authenticator code instead of an emailed OTP. */
  async resetPasswordWithTotp(identifier: string, totpCode: string, newPin: string) {
    const invalid = new BadRequestException('Invalid or expired verification code.');
    const user = await this.findUserForReset(identifier);
    if (!user || user.status !== 'ACTIVE' || !user.totp_enabled) throw invalid;
    if (!(await this.twoFactor.verifyForUser(user.id, totpCode))) throw invalid;
    return this.applyPasswordReset(user.id, newPin);
  }

  private async applyPasswordReset(userId: number, newPin: string) {
    const hashedPin = await bcrypt.hash(newPin, 10);
    const now = new Date();
    await this.prisma.$transaction([
      this.prisma.passwordResetOtp.updateMany({ where: { user_id: userId, used_at: null }, data: { used_at: now } }),
      this.prisma.user.update({
        where: { id: userId },
        data: { hashedPin, must_change_password: false, password_changed_at: now, password_reset_at: now },
      }),
      this.prisma.refreshToken.updateMany({ where: { user_id: userId }, data: { is_revoked: true } }),
    ]);
    return { success: true, message: 'Password reset successfully. You can now log in with the new password.' };
  }

  async resetPasswordWithOtp(identifier: string, otp: string, newPin: string) {
    const invalid = new BadRequestException('Invalid or expired verification code.');
    const user = await this.findUserForReset(identifier);
    if (!user || user.status !== 'ACTIVE') throw invalid;

    const live = await this.prisma.passwordResetOtp.findMany({
      where: {
        user_id: user.id,
        used_at: null,
        expires_at: { gt: new Date() },
        attempts: { lt: AuthService.OTP_MAX_ATTEMPTS },
      },
      orderBy: { createdAt: 'desc' },
      take: 5,
    });
    if (live.length === 0) throw invalid;

    let record: (typeof live)[0] | null = null;
    for (const r of live) {
      if (await bcrypt.compare(otp, r.otp_hash)) {
        record = r;
        break;
      }
    }
    if (!record) {
      await this.prisma.passwordResetOtp.updateMany({
        where: { id: { in: live.map((r) => r.id) } },
        data: { attempts: { increment: 1 } },
      });
      throw invalid;
    }

    const hashedPin = await bcrypt.hash(newPin, 10);
    const now = new Date();
    await this.prisma.$transaction([
      this.prisma.passwordResetOtp.updateMany({ where: { user_id: user.id, used_at: null }, data: { used_at: now } }),
      this.prisma.user.update({
        where: { id: user.id },
        data: {
          hashedPin,
          must_change_password: false,
          password_changed_at: now,
          password_reset_at: now,
        },
      }),
      // Kick out every existing session (anyone holding the old password).
      this.prisma.refreshToken.updateMany({ where: { user_id: user.id }, data: { is_revoked: true } }),
    ]);

    return { success: true, message: 'Password reset successfully. You can now log in with the new password.' };
  }

  // ---------------------------------------------------------------
  // LOGOUT (Revoke tokens for this device)
  // ---------------------------------------------------------------
  async logout(userId: number, deviceId?: string) {
    const where: any = { user_id: userId };
    if (deviceId) where.device_id = deviceId;

    await this.prisma.refreshToken.updateMany({
      where,
      data: { is_revoked: true },
    });

    return { success: true };
  }

  // ---------------------------------------------------------------
  // REVOKE ALL SESSIONS (Admin forced logout)
  // ---------------------------------------------------------------
  /** Force-logout: allowed for yourself, a Super Admin, or an owner/admin of the target's brand. */
  async revokeSessionsAs(caller: any, userId: number) {
    if (Number(caller?.sub) !== userId) {
      const scope = await resolveCallerScope(this.prisma, caller);
      if (!scope.isSuperAdmin) {
        const target = await this.prisma.user.findUnique({ where: { id: userId }, select: { brand_id: true } });
        if (!target || !scope.brandId || target.brand_id !== scope.brandId) {
          throw new ForbiddenException('You cannot revoke sessions for this user.');
        }
      }
    }
    return this.revokeAllSessions(userId);
  }

  async revokeAllSessions(userId: number) {
    await this.prisma.refreshToken.updateMany({
      where: { user_id: userId },
      data: { is_revoked: true },
    });
    return { success: true };
  }

  // ---------------------------------------------------------------
  // OFFLINE CREDENTIALS (Local POS PIN Sync)
  // No auth changes — endpoint remains for POS backward compatibility
  // ---------------------------------------------------------------
  async getOfflineCredentials(store_id: number) {
    const users = await this.prisma.user.findMany({
      where: { store_id },
      select: {
        id: true,
        phone: true,
        hashedPin: true,
        role: {
          select: { name: true, permissions: true },
        },
      },
    });
    return users;
  }
}
