import { Module } from '@nestjs/common';
import { LazadaClient } from './lazada/lazada.client';
import { ProviderClient } from './provider/provider.client';
import { ShopeeClient } from './shopee/shopee.client';

@Module({
  providers: [ShopeeClient, LazadaClient, ProviderClient],
  exports: [ShopeeClient, LazadaClient, ProviderClient],
})
export class IntegrationsModule {}
