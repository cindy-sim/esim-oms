import { Module } from '@nestjs/common';
import { LazadaClient } from './lazada/lazada.client';
import { ShopeeClient } from './shopee/shopee.client';

@Module({
  providers: [ShopeeClient, LazadaClient],
  exports: [ShopeeClient, LazadaClient],
})
export class IntegrationsModule {}
