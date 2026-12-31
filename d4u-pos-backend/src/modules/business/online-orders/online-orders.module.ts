import { Module } from '@nestjs/common';
import { OnlineOrdersService } from './online-orders.service';
import { OnlineOrdersController } from './online-orders.controller';
import { PrismaModule } from '../../../database/prisma/prisma.module';
import { AppGateway } from '../../../app.gateway';
import { PricingService } from '../pos-orders/pricing.service';
import { CustomersModule } from '../customers/customers.module';
import { InventoryModule } from '../inventory/inventory.module';
import { CustomerAddressesModule } from '../customer-addresses/customer-addresses.module';
import { CustomerFavoritesModule } from '../customer-favorites/customer-favorites.module';
import { CustomerWebAuthService } from './customer-web-auth.service';

@Module({
  imports: [PrismaModule, InventoryModule, CustomersModule, CustomerAddressesModule, CustomerFavoritesModule],
  controllers: [OnlineOrdersController],
  providers: [OnlineOrdersService, AppGateway, PricingService, CustomerWebAuthService],
})
export class OnlineOrdersModule {}
