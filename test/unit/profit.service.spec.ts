import { Test, TestingModule } from '@nestjs/testing';
import { Channel, EsimUnitStatus } from '@prisma/client';
import Decimal from 'decimal.js';
import { PrismaService } from '../../src/common/prisma/prisma.service';
import { ProfitService } from '../../src/modules/finance/profit.service';

function createUnit(
  status: EsimUnitStatus,
  costUsd: string,
  providerOrderNo: string | null,
) {
  return {
    status,
    costUsd: new Decimal(costUsd),
    providerOrderNo,
  };
}

interface ProfitOrderFixture {
  id: string;
  channel: Channel;
  externalOrderId: string;
  fxRateSnapshot: Decimal;
  netChannelPayoutMyr: Decimal;
  items: Array<{
    esimUnits: ReturnType<typeof createUnit>[];
  }>;
  refunds: Array<{
    buyerRefundMyr: Decimal;
    providerCreditUsd: Decimal;
    providerCreditMyr: Decimal;
  }>;
}

function createOrder(channel: Channel): ProfitOrderFixture {
  return {
    id: 'order-1',
    channel,
    externalOrderId: `external-${channel}`,
    fxRateSnapshot: new Decimal('4.0000'),
    netChannelPayoutMyr: new Decimal('100.00'),
    items: [
      {
        esimUnits: [
          createUnit(EsimUnitStatus.DELIVERED, '3.1250', 'PROV-1'),
          createUnit(EsimUnitStatus.DELIVERED, '3.1250', 'PROV-2'),
          createUnit(EsimUnitStatus.FAILED, '99.0000', null),
        ],
      },
    ],
    refunds: [],
  };
}

describe('ProfitService', () => {
  let service: ProfitService;
  let prisma: {
    order: { findUnique: jest.Mock };
    systemConfig: { findUnique: jest.Mock };
  };

  beforeEach(async () => {
    prisma = {
      order: { findUnique: jest.fn() },
      systemConfig: {
        findUnique: jest.fn().mockResolvedValue({
          usdToMyrRate: new Decimal('4.0000'),
        }),
      },
    };
    const module: TestingModule = await Test.createTestingModule({
      providers: [ProfitService, { provide: PrismaService, useValue: prisma }],
    }).compile();
    service = module.get(ProfitService);
  });

  it.each([Channel.WEBSITE, Channel.SHOPEE_MY, Channel.LAZADA_MY])(
    'calculates standard fulfilled order profit for %s',
    async (channel) => {
      prisma.order.findUnique.mockResolvedValue(createOrder(channel));

      const result = await service.getOrderProfit('order-1');

      expect(result.totalProviderCostUsd).toBe('6.2500');
      expect(result.totalProviderCostMyr).toBe('25.00');
      expect(result.netProfitMyr).toBe('75.00');
      expect(result.fxRateSnapshot).toBe('4.0000');
    },
  );

  it('reflects buyer refunds before and after provider credit is recorded', async () => {
    const order = createOrder(Channel.WEBSITE);
    order.netChannelPayoutMyr = new Decimal('60.00');
    order.items[0].esimUnits = [
      createUnit(EsimUnitStatus.DELIVERED, '2.0000', 'PROV-1'),
      createUnit(EsimUnitStatus.DELIVERED, '2.0000', 'PROV-2'),
      createUnit(EsimUnitStatus.REVOKED, '2.0000', 'PROV-3'),
    ];
    order.refunds = [
      {
        buyerRefundMyr: new Decimal('20.00'),
        providerCreditUsd: new Decimal('0.0000'),
        providerCreditMyr: new Decimal('0.00'),
      },
    ];
    prisma.order.findUnique.mockResolvedValue(order);

    const beforeCredit = await service.getOrderProfit(order.id);
    expect(beforeCredit.totalProviderCostMyr).toBe('24.00');
    expect(beforeCredit.totalBuyerRefundMyr).toBe('20.00');
    expect(beforeCredit.totalProviderCreditMyr).toBe('0.00');
    expect(beforeCredit.netProfitMyr).toBe('16.00');

    order.refunds[0].providerCreditUsd = new Decimal('2.5000');
    order.refunds[0].providerCreditMyr = new Decimal('10.00');
    const afterCredit = await service.getOrderProfit(order.id);
    expect(afterCredit.totalProviderCreditUsd).toBe('2.5000');
    expect(afterCredit.totalProviderCreditMyr).toBe('10.00');
    expect(afterCredit.netProfitMyr).toBe('26.00');
  });

  it('uses the historical FX snapshot instead of the current global rate', async () => {
    const order = createOrder(Channel.SHOPEE_MY);
    prisma.order.findUnique.mockResolvedValue(order);

    const originalProfit = await service.getOrderProfit(order.id);
    prisma.systemConfig.findUnique.mockResolvedValue({
      usdToMyrRate: new Decimal('8.0000'),
    });
    const profitAfterGlobalRateChange = await service.getOrderProfit(order.id);

    expect(profitAfterGlobalRateChange).toEqual(originalProfit);
    expect(profitAfterGlobalRateChange.fxRateSnapshot).toBe('4.0000');
    expect(prisma.systemConfig.findUnique).not.toHaveBeenCalled();
  });
});
