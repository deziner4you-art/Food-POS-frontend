import { Injectable, Logger } from '@nestjs/common';
import * as nodemailer from 'nodemailer';
import { PrismaService } from '../../database/prisma/prisma.service';
import { decryptSecret } from './secret-crypto.util';

export interface SmtpConfig {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
  fromName?: string | null;
}

/**
 * SMTP mailer. Each rented brand can use ITS OWN mailbox (e.g. their Gmail +
 * App Password, stored encrypted in BrandEmailSettings). If a brand has none,
 * the platform-wide SMTP_* env vars are used. If neither exists, outside
 * production the message is logged to the console (dev); in production it is
 * an error log and nothing is sent.
 */
@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);

  constructor(private prisma: PrismaService) {}

  private platformConfig(): SmtpConfig | null {
    if (!(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS)) return null;
    const port = Number(process.env.SMTP_PORT || 587);
    return {
      host: process.env.SMTP_HOST,
      port,
      secure: process.env.SMTP_SECURE ? process.env.SMTP_SECURE === 'true' : port === 465,
      user: process.env.SMTP_USER,
      pass: process.env.SMTP_PASS,
      fromName: process.env.SMTP_FROM || null,
    };
  }

  async resolveConfig(brandId?: number | null): Promise<SmtpConfig | null> {
    if (brandId) {
      const row = await this.prisma.brandEmailSettings.findUnique({ where: { brand_id: brandId } });
      if (row?.enabled) {
        try {
          return {
            host: row.smtp_host,
            port: row.smtp_port,
            secure: row.smtp_secure,
            user: row.smtp_user,
            pass: decryptSecret(row.smtp_pass_enc),
            fromName: row.from_name,
          };
        } catch (err: any) {
          this.logger.error(`Brand ${brandId} email password could not be decrypted: ${err?.message}`);
        }
      }
    }
    return this.platformConfig();
  }

  /** Sends using the given config; throws on SMTP failure (used by "test email"). */
  async sendWith(cfg: SmtpConfig, to: string, subject: string, text: string, html?: string) {
    const transporter = nodemailer.createTransport({
      host: cfg.host,
      port: cfg.port,
      secure: cfg.secure,
      auth: { user: cfg.user, pass: cfg.pass },
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 15000,
    });
    // Gmail/most providers only allow the authenticated address as sender.
    const from = cfg.fromName ? `"${cfg.fromName.replace(/"/g, '')}" <${cfg.user}>` : cfg.user;
    await transporter.sendMail({ from, to, subject, text, html });
  }

  async send(to: string, subject: string, text: string, html?: string, brandId?: number | null): Promise<boolean> {
    const cfg = await this.resolveConfig(brandId);
    if (!cfg) {
      if (process.env.NODE_ENV === 'production') {
        this.logger.error('No SMTP configured (brand or platform); email NOT sent.');
        return false;
      }
      this.logger.warn(`[DEV MAIL — SMTP not configured] to=${to} subject="${subject}"\n${text}`);
      return true;
    }
    try {
      await this.sendWith(cfg, to, subject, text, html);
      return true;
    } catch (err: any) {
      this.logger.error(`Email send failed: ${err?.message}`);
      return false;
    }
  }
}
