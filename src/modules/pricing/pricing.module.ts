import { Module } from '@nestjs/common';
import { AdminApiKeyGuard } from '../../common/guards/admin-api-key.guard';
import { IntegrationsModule } from '../../integrations/integrations.module';
import { PricingController } from './pricing.controller';
import { PricingService } from './pricing.service';

@Module({
  imports: [IntegrationsModule],
  controllers: [PricingController],
  providers: [PricingService, AdminApiKeyGuard],
})
export class PricingModule {}
