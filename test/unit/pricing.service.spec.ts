import { Test, TestingModule } from '@nestjs/testing';
import { Channel } from '@prisma/client';
import Decimal from 'decimal.js';
import { calcDefaultPriceMyr } from '../../src/common/utils/money.util';
import { PrismaService } from '../../src/common/prisma/prisma.service';
import { LazadaClient } from '../../src/integrations/lazada/lazada.client';
import { ShopeeClient } from '../../src/integrations/shopee/shopee.client';
import { PricingService } from '../../src/modules/pricing/pricing.service';

interface VariationFixture {
  id: string;
  effectivePriceMyr: Decimal;
  overridePriceMyr: Decimal | null;
}

function createVariation(
  channel: Channel,
  siblingPrices: string[] = [],
) {
  const variationSiblings: VariationFixture[] = [
    {
      id: 'variation-1',
      effectivePriceMyr: new Decimal('10'),
      overridePriceMyr: null,
    },
    ...siblingPrices.map((price, index) => ({
      id: `sibling-${index + 1}`,
      effectivePriceMyr: new Decimal(price),
      overridePriceMyr: null,
    })),
  ];

  return {
    id: 'variation-1',
    listingId: 'listing-1',
    channel,
    externalSkuId: 'external-sku-1',
    overridePriceMyr: null,
    effectivePriceMyr: new Decimal('10'),
    providerProduct: { netPriceUsd: new Decimal('2.345') },
    listing: {
      id: 'listing-1',
      channel,
      externalListingId: 'external-listing-1',
      variations: variationSiblings,
    },
  };
}

describe('PricingService', () => {
  let service: PricingService;
  let transaction: {
    systemConfig: { findUnique: jest.Mock };
    listingVariation: {
      findUnique: jest.Mock;
      findMany: jest.Mock;
      update: jest.Mock;
    };
    channelListing: { update: jest.Mock };
  };
  let prisma: {
    $transaction: jest.Mock;
    listingVariation: { update: jest.Mock };
  };
  let shopeeClient: { pushVariationPrice: jest.Mock };
  let lazadaClient: { pushVariationPrice: jest.Mock };

  async function createService(channel: Channel, siblingPrices: string[] = []) {
    const variation = createVariation(channel, siblingPrices);
    transaction = {
      systemConfig: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'default',
          usdToMyrRate: new Decimal('4'),
          defaultMarkup: new Decimal('1.5'),
        }),
      },
      listingVariation: {
        findUnique: jest.fn().mockResolvedValue(variation),
        findMany: jest.fn().mockResolvedValue([]),
        update: jest
          .fn()
          .mockImplementation(({ data }) => ({ ...variation, ...data })),
      },
      channelListing: {
        update: jest.fn().mockResolvedValue({}),
      },
    };
    prisma = {
      $transaction: jest
        .fn()
        .mockImplementation(
          (callback: (tx: typeof transaction) => Promise<unknown>) =>
            callback(transaction),
        ),
      listingVariation: {
        update: jest.fn().mockResolvedValue({}),
      },
    };
    shopeeClient = {
      pushVariationPrice: jest.fn().mockResolvedValue({
        pushed: true,
        pushedAt: new Date('2026-01-01T00:00:00.000Z'),
      }),
    };
    lazadaClient = {
      pushVariationPrice: jest.fn().mockResolvedValue({
        pushed: true,
        pushedAt: new Date('2026-01-01T00:00:00.000Z'),
      }),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PricingService,
        { provide: PrismaService, useValue: prisma },
        { provide: ShopeeClient, useValue: shopeeClient },
        { provide: LazadaClient, useValue: lazadaClient },
      ],
    }).compile();
    service = module.get(PricingService);
  }

  it('calculates the default price and rounds half-up to two decimals', () => {
    expect(calcDefaultPriceMyr('1.0025', '4.00', '1.5').toFixed(2)).toBe(
      '6.02',
    );
  });

  it('updates a Website override without pushing to channel clients', async () => {
    await createService(Channel.WEBSITE);

    const result = await service.updateVariationPrice('variation-1', {
      overridePriceMyr: 25,
    });

    expect(result.variation.effectivePriceMyr.toString()).toBe('25');
    expect(result.pushedToChannel).toBe(false);
    expect(shopeeClient.pushVariationPrice).not.toHaveBeenCalled();
    expect(lazadaClient.pushVariationPrice).not.toHaveBeenCalled();
  });

  it('persists and pushes a Shopee override within the 7x ratio', async () => {
    await createService(Channel.SHOPEE_MY, ['10']);

    const result = await service.updateVariationPrice('variation-1', {
      overridePriceMyr: 20,
    });

    expect(result.variation.effectivePriceMyr.toString()).toBe('20');
    expect(result.pushedToChannel).toBe(true);
    expect(shopeeClient.pushVariationPrice).toHaveBeenCalledWith({
      externalListingId: 'external-listing-1',
      externalSkuId: 'external-sku-1',
      priceMyr: '20.00',
    });
    expect(prisma.listingVariation.update).toHaveBeenCalledWith({
      where: { id: 'variation-1' },
      data: { lastPushedAt: new Date('2026-01-01T00:00:00.000Z') },
    });
  });

  it('rejects a Shopee override that exceeds a 7x ratio without saving', async () => {
    await createService(Channel.SHOPEE_MY, ['10']);

    await expect(
      service.updateVariationPrice('variation-1', { overridePriceMyr: 71 }),
    ).rejects.toMatchObject({
      status: 422,
      response: { code: 'PRICE_RATIO_EXCEEDED' },
    });
    expect(transaction.listingVariation.update).not.toHaveBeenCalled();
    expect(transaction.channelListing.update).not.toHaveBeenCalled();
    expect(shopeeClient.pushVariationPrice).not.toHaveBeenCalled();
  });

  it('clears an override and reverts to the calculated default price', async () => {
    await createService(Channel.WEBSITE);

    const result = await service.updateVariationPrice('variation-1', {
      overridePriceMyr: null,
    });

    expect(result.variation.overridePriceMyr).toBeNull();
    expect(result.variation.effectivePriceMyr.toString()).toBe('14.07');
  });
});
