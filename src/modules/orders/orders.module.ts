import { Module } from '@nestjs/common';
import { WebhookSignatureGuard } from '../../common/guards/webhook-signature.guard';
import { IntegrationsModule } from '../../integrations/integrations.module';
import { DeliveryService } from './delivery.service';
import { OrdersController } from './orders.controller';
import { OrdersService } from './orders.service';
import { ProviderWebhookService } from './provider-webhook.service';
import { WebhooksController } from './webhooks.controller';

@Module({
  imports: [IntegrationsModule],
  controllers: [OrdersController, WebhooksController],
  providers: [
    OrdersService,
    DeliveryService,
    ProviderWebhookService,
    WebhookSignatureGuard,
  ],
})
export class OrdersModule {}
