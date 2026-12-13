import { Injectable, InternalServerErrorException } from '@nestjs/common';
import { Channel, PackType, Prisma } from '@prisma/client';
import { PrismaService } from '../../common/prisma/prisma.service';
import { GroupedListing, groupProductsForChannel } from './grouping.engine';

export interface ListingsFilter {
  channel?: Channel;
  country?: string;
  packType?: PackType;
}

const CHANNELS = [
  Channel.WEBSITE,
  Channel.LAZADA_MY,
  Channel.SHOPEE_MY,
] as const;

@Injectable()
export class CatalogueService {
  constructor(private readonly prisma: PrismaService) {}

  getListings(filter: ListingsFilter) {
    return this.prisma.channelListing.findMany({
      where: {
        ...(filter.channel ? { channel: filter.channel } : {}),
        ...(filter.country ? { countryCode: filter.country } : {}),
        ...(filter.packType ? { packType: filter.packType } : {}),
      },
      include: {
        variations: {
          include: { providerProduct: true },
          orderBy: [{ tier1Value: 'asc' }, { tier2Value: 'asc' }],
        },
      },
      orderBy: [{ channel: 'asc' }, { countryCode: 'asc' }, { title: 'asc' }],
    });
  }

  async regroup(): Promise<
    Record<Channel, { listings: number; variations: number }>
  > {
    return this.prisma.$transaction(
      async (transaction) => {
        const [products, config] = await Promise.all([
          transaction.providerProduct.findMany({
            where: { isActive: true, dropReason: null },
            orderBy: { providerProductCode: 'asc' },
          }),
          transaction.systemConfig.findUnique({ where: { id: 'default' } }),
        ]);

        if (!config) {
          throw new InternalServerErrorException(
            'SystemConfig "default" is missing; run the catalogue seed first',
          );
        }

        const counts = {} as Record<
          Channel,
          { listings: number; variations: number }
        >;
        for (const channel of CHANNELS) {
          const listings = groupProductsForChannel(
            products,
            channel,
            config.usdToMyrRate,
            config.defaultMarkup,
          );
          await this.persistListings(transaction, listings);
          counts[channel] = {
            listings: listings.length,
            variations: listings.reduce(
              (count, listing) => count + listing.variations.length,
              0,
            ),
          };
        }

        return counts;
      },
      { maxWait: 10_000, timeout: 60_000 },
    );
  }

  private async persistListings(
    transaction: Prisma.TransactionClient,
    listings: readonly GroupedListing[],
  ): Promise<void> {
    const channel = listings[0]?.channel;
    if (!channel) {
      return;
    }

    for (const listing of listings) {
      await transaction.channelListing.upsert({
        where: { id: listing.id },
        create: {
          id: listing.id,
          channel: listing.channel,
          title: listing.title,
          countryCode: listing.countryCode,
          packType: listing.packType,
          tier1Name: listing.tier1Name,
          tier2Name: listing.tier2Name,
          minPriceMyr: listing.minPriceMyr,
          maxPriceMyr: listing.maxPriceMyr,
          priceRatio: listing.priceRatio,
        },
        update: {
          title: listing.title,
          countryCode: listing.countryCode,
          packType: listing.packType,
          tier1Name: listing.tier1Name,
          tier2Name: listing.tier2Name,
          minPriceMyr: listing.minPriceMyr,
          maxPriceMyr: listing.maxPriceMyr,
          priceRatio: listing.priceRatio,
        },
      });
    }

    const providerProducts = await transaction.providerProduct.findMany({
      select: { id: true, providerProductCode: true },
    });
    const productIds = new Map(
      providerProducts.map((product) => [
        product.providerProductCode,
        product.id,
      ]),
    );

    for (const listing of listings) {
      for (const variation of listing.variations) {
        const providerProductId = productIds.get(variation.providerProductCode);
        if (!providerProductId) {
          throw new Error(
            `Provider product "${variation.providerProductCode}" is missing from the database`,
          );
        }

        await transaction.listingVariation.upsert({
          where: {
            channel_providerProductId: {
              channel,
              providerProductId,
            },
          },
          create: {
            listingId: listing.id,
            providerProductId,
            channel,
            tier1Value: variation.tier1Value,
            tier2Value: variation.tier2Value,
            effectivePriceMyr: variation.effectivePriceMyr,
          },
          update: {
            listingId: listing.id,
            tier1Value: variation.tier1Value,
            tier2Value: variation.tier2Value,
            overridePriceMyr: null,
            effectivePriceMyr: variation.effectivePriceMyr,
          },
        });
      }
    }

    const retainedIds = listings.map((listing) => listing.id);
    await transaction.channelListing.deleteMany({
      where: {
        channel,
        id: {
          startsWith: `catalogue-${channel.toLowerCase()}-`,
          notIn: retainedIds,
        },
      },
    });
  }
}
