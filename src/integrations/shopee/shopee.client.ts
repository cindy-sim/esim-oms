import { Injectable, Logger } from '@nestjs/common';

export interface PushVariationPriceParams {
  externalListingId: string | null;
  externalSkuId: string | null;
  priceMyr: string;
}

export interface OrderPayout {
  grossAmountMyr: string;
  channelFeeMyr: string;
  netChannelPayoutMyr: string;
  payoutSource: string;
}

@Injectable()
export class ShopeeClient {
  private readonly logger = new Logger(ShopeeClient.name);

  async pushVariationPrice(
    params: PushVariationPriceParams,
  ): Promise<{ pushed: boolean; pushedAt: Date }> {
    const pushedAt = new Date();
    this.logger.log(
      JSON.stringify({
        event: 'shopee.variation_price.push',
        ...params,
        pushedAt: pushedAt.toISOString(),
      }),
    );
    return { pushed: true, pushedAt };
  }

  async getOrderPayout(externalOrderId: string): Promise<OrderPayout> {
    this.logger.log(
      JSON.stringify({
        event: 'shopee.order_payout.lookup',
        externalOrderId,
        mode: 'stub',
      }),
    );
    return {
      grossAmountMyr: '0.00',
      channelFeeMyr: '0.00',
      netChannelPayoutMyr: '0.00',
      payoutSource: 'SHOPEE_ESCROW',
    };
  }
}
