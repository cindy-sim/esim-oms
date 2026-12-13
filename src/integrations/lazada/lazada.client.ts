import { Injectable, Logger } from '@nestjs/common';
import {
  OrderPayout,
  PushVariationPriceParams,
} from '../shopee/shopee.client';

@Injectable()
export class LazadaClient {
  private readonly logger = new Logger(LazadaClient.name);

  async pushVariationPrice(
    params: PushVariationPriceParams,
  ): Promise<{ pushed: boolean; pushedAt: Date }> {
    const pushedAt = new Date();
    this.logger.log(
      JSON.stringify({
        event: 'lazada.variation_price.push',
        ...params,
        pushedAt: pushedAt.toISOString(),
      }),
    );
    return { pushed: true, pushedAt };
  }

  async getOrderPayout(externalOrderId: string): Promise<OrderPayout> {
    this.logger.log(
      JSON.stringify({
        event: 'lazada.order_payout.lookup',
        externalOrderId,
        mode: 'stub',
      }),
    );
    return {
      grossAmountMyr: '0.00',
      channelFeeMyr: '0.00',
      netChannelPayoutMyr: '0.00',
      payoutSource: 'LAZADA_FINANCE',
    };
  }
}
