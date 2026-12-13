import {
  Injectable,
  InternalServerErrorException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Channel, Prisma } from '@prisma/client';
import Decimal from 'decimal.js';
import {
  calcDefaultPriceMyr,
  calcPriceRatio,
} from '../../common/utils/money.util';
import { PrismaService } from '../../common/prisma/prisma.service';
import { LazadaClient } from '../../integrations/lazada/lazada.client';
import { ShopeeClient } from '../../integrations/shopee/shopee.client';
import { UpdateConfigDto } from './dto/update-config.dto';
import { UpdateVariationPriceDto } from './dto/update-variation-price.dto';

interface PricePushTarget {
  variationId: string;
  channel: Channel;
  externalListingId: string | null;
  externalSkuId: string | null;
  priceMyr: string;
}

@Injectable()
export class PricingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly shopeeClient: ShopeeClient,
    private readonly lazadaClient: LazadaClient,
  ) {}

  async updateConfig(dto: UpdateConfigDto) {
    const result = await this.prisma.$transaction(
      async (transaction) => {
        const config = await transaction.systemConfig.update({
          where: { id: 'default' },
          data: {
            ...(dto.usdToMyrRate !== undefined
              ? { usdToMyrRate: dto.usdToMyrRate }
              : {}),
            ...(dto.defaultMarkup !== undefined
              ? { defaultMarkup: dto.defaultMarkup }
              : {}),
          },
        });
        const variations = await transaction.listingVariation.findMany({
          include: { listing: true, providerProduct: true },
        });
        const pricesByListing = new Map<string, Decimal[]>();
        const pushTargets: PricePushTarget[] = [];
        let recalculatedVariations = 0;

        for (const variation of variations) {
          let effectivePriceMyr = new Decimal(variation.effectivePriceMyr);
          if (variation.overridePriceMyr === null) {
            effectivePriceMyr = calcDefaultPriceMyr(
              variation.providerProduct.netPriceUsd,
              config.usdToMyrRate,
              config.defaultMarkup,
            );
            await transaction.listingVariation.update({
              where: { id: variation.id },
              data: { effectivePriceMyr },
            });
            recalculatedVariations += 1;

            if (variation.channel !== Channel.WEBSITE) {
              pushTargets.push({
                variationId: variation.id,
                channel: variation.channel,
                externalListingId: variation.listing.externalListingId,
                externalSkuId: variation.externalSkuId,
                priceMyr: effectivePriceMyr.toFixed(2),
              });
            }
          }

          const listingPrices =
            pricesByListing.get(variation.listingId) ?? [];
          listingPrices.push(effectivePriceMyr);
          pricesByListing.set(variation.listingId, listingPrices);
        }

        for (const [listingId, prices] of pricesByListing) {
          const minPriceMyr = Decimal.min(...prices);
          const maxPriceMyr = Decimal.max(...prices);
          await transaction.channelListing.update({
            where: { id: listingId },
            data: {
              minPriceMyr,
              maxPriceMyr,
              priceRatio: calcPriceRatio(minPriceMyr, maxPriceMyr),
            },
          });
        }

        return { config, recalculatedVariations, pushTargets };
      },
      { maxWait: 10_000, timeout: 60_000 },
    );

    let pushedVariations = 0;
    for (const target of result.pushTargets) {
      const pushed = await this.pushPrice(target);
      if (pushed.pushed) {
        pushedVariations += 1;
      }
    }

    return {
      config: result.config,
      recalculatedVariations: result.recalculatedVariations,
      pushedVariations,
    };
  }

  async updateVariationPrice(
    variationId: string,
    dto: UpdateVariationPriceDto,
  ): Promise<{
    variation: Prisma.ListingVariationGetPayload<false>;
    pushedToChannel: boolean;
  }> {
    const result = await this.prisma.$transaction(
      async (transaction) => {
        const [variation, config] = await Promise.all([
          transaction.listingVariation.findUnique({
            where: { id: variationId },
            include: {
              providerProduct: true,
              listing: { include: { variations: true } },
            },
          }),
          transaction.systemConfig.findUnique({
            where: { id: 'default' },
          }),
        ]);

        if (!variation) {
          throw new NotFoundException(
            `Listing variation "${variationId}" was not found`,
          );
        }
        if (!config) {
          throw new InternalServerErrorException(
            'SystemConfig "default" is missing; run the catalogue seed first',
          );
        }

        const overridePriceMyr =
          dto.overridePriceMyr === null
            ? null
            : new Decimal(dto.overridePriceMyr);
        const effectivePriceMyr =
          overridePriceMyr ??
          calcDefaultPriceMyr(
            variation.providerProduct.netPriceUsd,
            config.usdToMyrRate,
            config.defaultMarkup,
          );
        const siblingPrices = variation.listing.variations.map((sibling) =>
          sibling.id === variation.id
            ? effectivePriceMyr
            : new Decimal(sibling.effectivePriceMyr),
        );
        const minPriceMyr = Decimal.min(...siblingPrices);
        const maxPriceMyr = Decimal.max(...siblingPrices);
        const exactPriceRatio = maxPriceMyr.div(minPriceMyr);

        if (
          variation.channel === Channel.SHOPEE_MY &&
          exactPriceRatio.gt(7)
        ) {
          throw new UnprocessableEntityException({
            code: 'PRICE_RATIO_EXCEEDED',
            message: `Shopee listing price ratio ${exactPriceRatio.toFixed(4)} exceeds the maximum of 7.0`,
          });
        }

        const updatedVariation = await transaction.listingVariation.update({
          where: { id: variationId },
          data: { overridePriceMyr, effectivePriceMyr },
        });
        await transaction.channelListing.update({
          where: { id: variation.listingId },
          data: {
            minPriceMyr,
            maxPriceMyr,
            priceRatio: calcPriceRatio(minPriceMyr, maxPriceMyr),
          },
        });

        return {
          variation: updatedVariation,
          channel: variation.channel,
          externalListingId: variation.listing.externalListingId,
          externalSkuId: variation.externalSkuId,
          priceMyr: effectivePriceMyr.toFixed(2),
        };
      },
      { maxWait: 10_000, timeout: 60_000 },
    );

    let pushedToChannel = false;
    if (result.channel !== Channel.WEBSITE) {
      const pushResult = await this.pushPrice({
        variationId,
        channel: result.channel,
        externalListingId: result.externalListingId,
        externalSkuId: result.externalSkuId,
        priceMyr: result.priceMyr,
      });
      pushedToChannel = pushResult.pushed;
      if (pushResult.pushed && pushResult.pushedAt) {
        result.variation = {
          ...result.variation,
          lastPushedAt: pushResult.pushedAt,
        };
      }
    }

    return {
      variation: result.variation,
      pushedToChannel,
    };
  }

  private async pushPrice(
    target: PricePushTarget,
  ): Promise<{ pushed: boolean; pushedAt?: Date }> {
    const params = {
      externalListingId: target.externalListingId,
      externalSkuId: target.externalSkuId,
      priceMyr: target.priceMyr,
    };

    if (target.channel === Channel.SHOPEE_MY) {
      const result = await this.shopeeClient.pushVariationPrice(params);
      if (result.pushed) {
        await this.prisma.listingVariation.update({
          where: { id: target.variationId },
          data: { lastPushedAt: result.pushedAt },
        });
      }
      return result;
    }

    if (target.channel === Channel.LAZADA_MY) {
      const result = await this.lazadaClient.pushVariationPrice(params);
      if (result.pushed) {
        await this.prisma.listingVariation.update({
          where: { id: target.variationId },
          data: { lastPushedAt: result.pushedAt },
        });
      }
      return result;
    }

    return { pushed: false };
  }
}
