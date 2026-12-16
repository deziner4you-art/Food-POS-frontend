import { Global, Module } from '@nestjs/common';
import { PrismaModule } from '../../database/prisma/prisma.module';
import { MailService } from './mail.service';
import { BrandEmailSettingsController } from './brand-email-settings.controller';

@Global()
@Module({
  imports: [PrismaModule],
  providers: [MailService],
  controllers: [BrandEmailSettingsController],
  exports: [MailService],
})
export class MailModule {}
