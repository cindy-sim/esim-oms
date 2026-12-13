import { Injectable, NotFoundException } from '@nestjs/common';
import { EsimUnitStatus } from '@prisma/client';
import Decimal from 'decimal.js';
import { PrismaService } from '../../common/prisma/prisma.service';
import { usdToMyr } from '../../common/utils/money.util';

@Injectable()
export class ProfitService {
  constructor(private readonly prisma: PrismaService) {}

  async getOrderProfit(orderId: string) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: {
        items: { include: { esimUnits: true } },
        refunds: true,
      },
    });
    if (!order) {
      throw new NotFoundException(`Order "${orderId}" was not found`);
    }

    const totalProviderCostUsd = order.items
      .flatMap((item) => item.esimUnits)
      .filter(
        (unit) =>
          unit.providerOrderNo !== null ||
          unit.status === EsimUnitStatus.ORDERED ||
          unit.status === EsimUnitStatus.DELIVERED ||
          unit.status === EsimUnitStatus.REVOKED,
      )
      .reduce((total, unit) => total.plus(unit.costUsd), new Decimal(0));
    const totalProviderCostMyr = usdToMyr(
      totalProviderCostUsd,
      order.fxRateSnapshot,
    );
    const totalBuyerRefundMyr = order.refunds.reduce(
      (total, refund) => total.plus(refund.buyerRefundMyr),
      new Decimal(0),
    );
    const totalProviderCreditUsd = order.refunds.reduce(
      (total, refund) => total.plus(refund.providerCreditUsd),
      new Decimal(0),
    );
    const totalProviderCreditMyr = order.refunds.reduce(
      (total, refund) => total.plus(refund.providerCreditMyr),
      new Decimal(0),
    );
    const netProfitMyr = new Decimal(order.netChannelPayoutMyr)
      .minus(totalProviderCostMyr)
      .minus(totalBuyerRefundMyr)
      .plus(totalProviderCreditMyr);

    return {
      orderId: order.id,
      channel: order.channel,
      externalOrderId: order.externalOrderId,
      fxRateSnapshot: new Decimal(order.fxRateSnapshot).toFixed(4),
      netChannelPayoutMyr: new Decimal(order.netChannelPayoutMyr).toFixed(2),
      totalProviderCostUsd: totalProviderCostUsd.toFixed(4),
      totalProviderCostMyr: totalProviderCostMyr.toFixed(2),
      totalBuyerRefundMyr: totalBuyerRefundMyr.toFixed(2),
      totalProviderCreditUsd: totalProviderCreditUsd.toFixed(4),
      totalProviderCreditMyr: totalProviderCreditMyr.toFixed(2),
      netProfitMyr: netProfitMyr.toFixed(2),
    };
  }
}
