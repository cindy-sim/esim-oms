import { BadRequestException, Injectable } from '@nestjs/common';
import { Channel, Prisma } from '@prisma/client';
import Decimal from 'decimal.js';
import { PrismaService } from '../../common/prisma/prisma.service';
import { usdToMyr } from '../../common/utils/money.util';

type GroupBy = 'channel' | 'country' | 'channel,country';

interface ReportAccumulator {
  channel: Channel | null;
  country: string | null;
  orderIds: Set<string>;
  unitsSold: number;
  unitsRefunded: number;
  netRevenueMyr: Decimal;
  totalCostMyr: Decimal;
}

interface OrderGroupContribution {
  key: string;
  gross: Decimal;
  providerCostUsd: Decimal;
}

@Injectable()
export class ReportingService {
  constructor(private readonly prisma: PrismaService) {}

  async getSummaryReport(params: {
    from?: string;
    to?: string;
    groupBy?: string;
  }) {
    const groupBy = parseGroupBy(params.groupBy);
    const where = buildDateFilter(params.from, params.to);
    const orders = await this.prisma.order.findMany({
      where,
      include: {
        items: {
          include: {
            providerProduct: true,
            esimUnits: { include: { refundUnit: true } },
          },
        },
        refunds: {
          include: { units: { select: { esimUnitId: true } } },
        },
      },
      orderBy: { createdAt: 'asc' },
    });

    const rows = new Map<string, ReportAccumulator>();
    for (const order of orders) {
      const contributions = new Map<string, OrderGroupContribution>();
      const unitGroupKeys = new Map<string, string>();

      for (const item of order.items) {
        const dimensions = getDimensions(
          groupBy,
          order.channel,
          item.providerProduct.countryCode,
        );
        let contribution = contributions.get(dimensions.key);
        if (!contribution) {
          contribution = {
            key: dimensions.key,
            gross: new Decimal(0),
            providerCostUsd: new Decimal(0),
          };
          contributions.set(dimensions.key, contribution);
        }

        let itemRefundedUnits = 0;
        contribution.gross = contribution.gross.plus(
          new Decimal(item.unitPriceMyr).mul(item.quantity),
        );
        for (const unit of item.esimUnits) {
          unitGroupKeys.set(unit.id, dimensions.key);
          if (unit.refundUnit !== null) {
            itemRefundedUnits += 1;
          }
          if (isProviderCostEligible(unit.status, unit.providerOrderNo)) {
            contribution.providerCostUsd = contribution.providerCostUsd.plus(
              unit.costUsd,
            );
          }
        }

        const row = getOrCreateRow(rows, dimensions.key, dimensions);
        row.orderIds.add(order.id);
        row.unitsSold += item.quantity;
        row.unitsRefunded += itemRefundedUnits;
      }

      const totalGross = [...contributions.values()].reduce(
        (total, contribution) => total.plus(contribution.gross),
        new Decimal(0),
      );
      for (const contribution of contributions.values()) {
        const row = rows.get(contribution.key);
        if (!row) {
          continue;
        }
        const revenueShare = totalGross.gt(0)
          ? new Decimal(order.netChannelPayoutMyr)
              .mul(contribution.gross)
              .div(totalGross)
          : new Decimal(order.netChannelPayoutMyr).div(contributions.size);
        row.netRevenueMyr = row.netRevenueMyr.plus(revenueShare);
        row.totalCostMyr = row.totalCostMyr.plus(
          usdToMyr(contribution.providerCostUsd, order.fxRateSnapshot),
        );
      }

      for (const refund of order.refunds) {
        const refundedUnitsByGroup = new Map<string, number>();
        for (const refundUnit of refund.units) {
          const key = unitGroupKeys.get(refundUnit.esimUnitId);
          if (key) {
            refundedUnitsByGroup.set(
              key,
              (refundedUnitsByGroup.get(key) ?? 0) + 1,
            );
          }
        }
        const allocatedUnitCount = [...refundedUnitsByGroup.values()].reduce(
          (total, count) => total + count,
          0,
        );
        if (allocatedUnitCount === 0) {
          continue;
        }

        for (const [key, count] of refundedUnitsByGroup) {
          const row = rows.get(key);
          if (!row) {
            continue;
          }
          const fraction = new Decimal(count).div(allocatedUnitCount);
          row.netRevenueMyr = row.netRevenueMyr
            .minus(new Decimal(refund.buyerRefundMyr).mul(fraction))
            .plus(new Decimal(refund.providerCreditMyr).mul(fraction));
        }
      }
    }

    return [...rows.values()]
      .map((row) => {
        const netProfitMyr = row.netRevenueMyr.minus(row.totalCostMyr);
        const refundRatePct =
          row.unitsSold === 0
            ? new Decimal(0)
            : new Decimal(row.unitsRefunded).div(row.unitsSold).mul(100);
        const profitMarginPct = row.netRevenueMyr.isZero()
          ? new Decimal(0)
          : netProfitMyr.div(row.netRevenueMyr).mul(100);
        return {
          channel: row.channel,
          country: row.country,
          orderCount: row.orderIds.size,
          unitsSold: row.unitsSold,
          unitsRefunded: row.unitsRefunded,
          refundRatePct: refundRatePct
            .toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
            .toFixed(2),
          netRevenueMyr: row.netRevenueMyr.toFixed(2),
          totalCostMyr: row.totalCostMyr.toFixed(2),
          netProfitMyr: netProfitMyr.toFixed(2),
          profitMarginPct: profitMarginPct
            .toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
            .toFixed(2),
        };
      })
      .sort((left, right) => {
        const channelOrder = (left.channel ?? '').localeCompare(
          right.channel ?? '',
        );
        return (
          channelOrder ||
          (left.country ?? '').localeCompare(right.country ?? '')
        );
      });
  }
}

function getDimensions(
  groupBy: GroupBy,
  channel: Channel,
  country: string,
): { key: string; channel: Channel | null; country: string | null } {
  if (groupBy === 'channel') {
    return { key: JSON.stringify([channel]), channel, country: null };
  }
  if (groupBy === 'country') {
    return { key: JSON.stringify([country]), channel: null, country };
  }
  return {
    key: JSON.stringify([channel, country]),
    channel,
    country,
  };
}

function getOrCreateRow(
  rows: Map<string, ReportAccumulator>,
  key: string,
  dimensions: { channel: Channel | null; country: string | null },
): ReportAccumulator {
  let row = rows.get(key);
  if (!row) {
    row = {
      ...dimensions,
      orderIds: new Set<string>(),
      unitsSold: 0,
      unitsRefunded: 0,
      netRevenueMyr: new Decimal(0),
      totalCostMyr: new Decimal(0),
    };
    rows.set(key, row);
  }
  return row;
}

function parseGroupBy(value?: string): GroupBy {
  const groupBy = value?.trim() || 'channel,country';
  if (
    groupBy === 'channel' ||
    groupBy === 'country' ||
    groupBy === 'channel,country'
  ) {
    return groupBy;
  }
  throw new BadRequestException(
    'groupBy must be channel, country, or channel,country',
  );
}

function buildDateFilter(from?: string, to?: string): Prisma.OrderWhereInput {
  const createdAt: Prisma.DateTimeFilter = {};
  if (from) {
    createdAt.gte = parseDate(from, false);
  }
  if (to) {
    createdAt.lte = parseDate(to, true);
  }
  if (createdAt.gte && createdAt.lte && createdAt.gte > createdAt.lte) {
    throw new BadRequestException('from must be earlier than or equal to to');
  }
  return Object.keys(createdAt).length > 0 ? { createdAt } : {};
}

function parseDate(value: string, endOfDate: boolean): Date {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new BadRequestException(`Invalid date value "${value}"`);
  }
  if (endOfDate && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    date.setUTCHours(23, 59, 59, 999);
  }
  return date;
}

function isProviderCostEligible(
  status: string,
  providerOrderNo: string | null,
): boolean {
  return (
    providerOrderNo !== null ||
    status === 'ORDERED' ||
    status === 'DELIVERED' ||
    status === 'REVOKED'
  );
}
