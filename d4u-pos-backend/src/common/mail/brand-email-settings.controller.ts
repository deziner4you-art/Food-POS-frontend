import { BadRequestException, Body, Controller, Delete, Get, Post, Put, Query, Req } from '@nestjs/common';
import { IsBoolean, IsEmail, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import { RequirePermissions } from '../decorators';
import { PrismaService } from '../../database/prisma/prisma.service';
import { assertTenantBrandAccess } from '../utils/tenant.util';
import { MailService } from './mail.service';
import { encryptSecret, decryptSecret } from './secret-crypto.util';

class SaveEmailSettingsDto {
  @IsString() @MaxLength(200) smtp_user: string;
  /** Gmail App Password. Omit/blank on update to keep the stored one. */
  @IsOptional() @IsString() @MaxLength(200) smtp_pass?: string;
  @IsOptional() @IsString() @MaxLength(200) smtp_host?: string;
  @IsOptional() @IsInt() @Min(1) @Max(65535) smtp_port?: number;
  @IsOptional() @IsBoolean() smtp_secure?: boolean;
  @IsOptional() @IsString() @MaxLength(100) from_name?: string;
  @IsOptional() @IsBoolean() enabled?: boolean;
}

class TestEmailDto {
  @IsEmail() to: string;
}

/**
 * Brand-level email (SMTP) settings for rented portals. The owner of a brand
 * connects their own Gmail (or any SMTP). The password is encrypted at rest and
 * NEVER returned by any endpoint.
 */
@Controller('brand-settings/email')
export class BrandEmailSettingsController {
  constructor(private prisma: PrismaService, private mail: MailService) {}

  private async brandId(req: any, q?: string) {
    const id = Number(q || req.user?.active_brand_id);
    await assertTenantBrandAccess(this.prisma, req.user, id);
    return id;
  }

  @RequirePermissions('workspace.brands.update')
  @Get()
  async get(@Req() req: any, @Query('brand_id') q?: string) {
    const brand_id = await this.brandId(req, q);
    const r = await this.prisma.brandEmailSettings.findUnique({ where: { brand_id } });
    if (!r) return { configured: false, brand_id, smtp_host: 'smtp.gmail.com', smtp_port: 587, smtp_secure: false, enabled: true };
    return {
      configured: true, brand_id, enabled: r.enabled, smtp_host: r.smtp_host, smtp_port: r.smtp_port,
      smtp_secure: r.smtp_secure, smtp_user: r.smtp_user, from_name: r.from_name, has_password: true,
    };
  }

  @RequirePermissions('workspace.brands.update')
  @Put()
  async save(@Req() req: any, @Body() b: SaveEmailSettingsDto, @Query('brand_id') q?: string) {
    const brand_id = await this.brandId(req, q);
    const existing = await this.prisma.brandEmailSettings.findUnique({ where: { brand_id } });
    // Google shows App Passwords in groups with spaces; strip them.
    const pass = b.smtp_pass?.replace(/\s+/g, '');
    if (!existing && !pass) throw new BadRequestException('App password is required.');
    const data = {
      smtp_user: b.smtp_user.trim(),
      smtp_host: (b.smtp_host || 'smtp.gmail.com').trim(),
      smtp_port: b.smtp_port ?? 587,
      smtp_secure: b.smtp_secure ?? false,
      from_name: b.from_name?.trim() || null,
      enabled: b.enabled ?? true,
      ...(pass ? { smtp_pass_enc: encryptSecret(pass) } : {}),
    };
    await this.prisma.brandEmailSettings.upsert({
      where: { brand_id },
      update: data,
      create: { brand_id, ...data, smtp_pass_enc: encryptSecret(pass as string) },
    });
    return { success: true };
  }

  @RequirePermissions('workspace.brands.update')
  @Delete()
  async remove(@Req() req: any, @Query('brand_id') q?: string) {
    const brand_id = await this.brandId(req, q);
    await this.prisma.brandEmailSettings.deleteMany({ where: { brand_id } });
    return { success: true };
  }

  @RequirePermissions('workspace.brands.update')
  @Post('test')
  async test(@Req() req: any, @Body() b: TestEmailDto, @Query('brand_id') q?: string) {
    const brand_id = await this.brandId(req, q);
    const r = await this.prisma.brandEmailSettings.findUnique({ where: { brand_id } });
    if (!r) throw new BadRequestException('Save the email settings first.');
    try {
      await this.mail.sendWith(
        { host: r.smtp_host, port: r.smtp_port, secure: r.smtp_secure, user: r.smtp_user, pass: decryptSecret(r.smtp_pass_enc), fromName: r.from_name },
        b.to, 'D4U POS — test email', 'Your email settings work. Password-reset codes will be sent from this address.',
      );
      return { success: true, message: `Test email sent to ${b.to}.` };
    } catch (err: any) {
      throw new BadRequestException(`Could not send: ${err?.message || 'SMTP error'}. Check the Gmail address and App Password.`);
    }
  }
}
