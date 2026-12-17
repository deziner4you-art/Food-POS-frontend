import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Post,
  Headers,
  UseGuards,
} from '@nestjs/common';
import { ThrottlerGuard, Throttle } from '@nestjs/throttler';
import { Public, CurrentUser, RequirePermissions } from '../../../common/decorators';
import { assertOwnStore } from '../../../common/utils/tenant.util';
import { AuthService } from './auth.service';
import { LoginDto, RefreshTokenDto, SelectWorkspaceDto, ForgotPasswordDto, ResetPasswordDto } from './dto';

@Controller('auth')
export class AuthController {
  constructor(private authService: AuthService) {}

  // ---------------------------------------------------------------
  // LOGIN — Rate limited. Public endpoint.
  // ---------------------------------------------------------------
  @Public()
  @UseGuards(ThrottlerGuard)
  @Post('login')
  async login(
    @Body() body: LoginDto,
    @Headers('x-device-id') deviceId?: string,
  ) {
    return this.authService.login(body.phone, body.pin, deviceId);
  }

  // ---------------------------------------------------------------
  // FORGOT PASSWORD (email OTP) — Public, tightly rate limited
  // ---------------------------------------------------------------
  @Public()
  @UseGuards(ThrottlerGuard)
  @Throttle({ default: { ttl: 15 * 60 * 1000, limit: 5 } })
  @Post('forgot-password')
  async forgotPassword(@Body() body: ForgotPasswordDto) {
    return this.authService.requestPasswordReset(body.identifier);
  }

  @Public()
  @UseGuards(ThrottlerGuard)
  @Throttle({ default: { ttl: 15 * 60 * 1000, limit: 10 } })
  @Post('reset-password')
  async resetPassword(@Body() body: ResetPasswordDto) {
    return this.authService.resetPasswordWithOtp(body.identifier, body.otp, body.new_pin);
  }

  // ---------------------------------------------------------------
  // REFRESH TOKEN ROTATION — Public (carries refresh token in body)
  // ---------------------------------------------------------------
  @Public()
  @Post('refresh')
  async refresh(
    @Body() body: RefreshTokenDto,
  ) {
    return this.authService.refreshTokens(body.refresh_token, body.device_id);
  }

  // ---------------------------------------------------------------
  // SELECT WORKSPACE — Authenticated. Switch context without re-login.
  // ---------------------------------------------------------------
  @Post('select-workspace')
  async selectWorkspace(
    @CurrentUser() user: any,
    @Body() body: SelectWorkspaceDto,
    @Headers('x-device-id') deviceId: string,
  ) {
    return this.authService.selectWorkspace(
      user.sub,
      parseInt(body.assignment_id),
      deviceId,
    );
  }

  // ---------------------------------------------------------------
  // LOGOUT — Revoke tokens for this device
  // ---------------------------------------------------------------
  @Post('logout')
  async logout(
    @CurrentUser() user: any,
    @Headers('x-device-id') deviceId?: string,
  ) {
    return this.authService.logout(user.sub, deviceId);
  }

  // ---------------------------------------------------------------
  // REVOKE ALL SESSIONS — Admin force-logout a user
  // ---------------------------------------------------------------
  @RequirePermissions('auth.users.update')
  @Post('revoke-sessions/:userId')
  async revokeSessions(
    @Param('userId', ParseIntPipe) userId: number,
    @CurrentUser() user: any,
  ) {
    return this.authService.revokeSessionsAs(user, userId);
  }

  // ---------------------------------------------------------------
  // OFFLINE CREDENTIALS — Local POS sync (backward compatible)
  // NOTE: @RequirePermissions guard deferred to EWO-I002 (PermissionsGuard sprint)
  // ---------------------------------------------------------------
  // No longer public: it returned every store user's phone + PIN hash to
  // anyone (4-digit PINs fall to offline brute force in seconds). No frontend
  // calls it. Now requires a session for that same store.
  @RequirePermissions('auth.users.read')
  @Get('offline-credentials/:store_id')
  async getOfflineCredentials(
    @Param('store_id', ParseIntPipe) storeId: number,
    @CurrentUser() user: any,
  ) {
    assertOwnStore(user, storeId);
    return this.authService.getOfflineCredentials(storeId);
  }
}
