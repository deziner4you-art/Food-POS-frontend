import { Module } from '@nestjs/common';
import { PrismaModule } from '../../../database/prisma/prisma.module';
import { SubscriptionModule } from '../../core/subscription/subscription.module';
import { CampaignResolverModule } from '../pos-orders/campaign-resolver.module';
import { PricingService } from '../pos-orders/pricing.service';
import { CouponsController } from './coupons.controller';
import { CouponsService } from './coupons.service';

@Module({
  imports: [PrismaModule, SubscriptionModule, CampaignResolverModule],
  controllers: [CouponsController],
  providers: [CouponsService, PricingService],
})
export class CouponsModule {}
