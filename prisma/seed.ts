import { Channel, PrismaClient } from '@prisma/client';
import type { Prisma } from '@prisma/client';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  CatalogueProduct,
  GroupedListing,
  RawProviderProduct,
  groupProductsForChannel,
  parseProviderProduct,
} from '../src/modules/catalogue/grouping.engine';

const prisma = new PrismaClient();
const CHANNELS = [
  Channel.WEBSITE,
  Channel.LAZADA_MY,
  Channel.SHOPEE_MY,
] as const;
const DEFAULT_FX_RATE = '4.0000';
const DEFAULT_MARKUP = '1.5000';

function loadProducts(): CatalogueProduct[] {
  const filePath = resolve(process.cwd(), 'data', 'provider-products.json');
  const payload: unknown = JSON.parse(readFileSync(filePath, 'utf8'));
  if (
    typeof payload !== 'object' ||
    payload === null ||
    !('data' in payload) ||
    typeof payload.data !== 'object' ||
    payload.data === null ||
    !('list' in payload.data) ||
    !Array.isArray(payload.data.list)
  ) {
    throw new Error(
      'data/provider-products.json must contain a data.list array',
    );
  }

  if (payload.data.list.length !== 570) {
    throw new Error(
      `Expected 570 provider products; found ${payload.data.list.length}`,
    );
  }

  return payload.data.list.map((product) =>
    parseProviderProduct(product as RawProviderProduct),
  );
}

async function persistListings(
  transaction: Prisma.TransactionClient,
  channel: Channel,
  listings: readonly GroupedListing[],
  products: readonly CatalogueProduct[],
): Promise<void> {
  const providerProducts = await transaction.providerProduct.findMany({
    where: {
      providerProductCode: {
        in: products.map((product) => product.providerProductCode),
      },
    },
    select: { id: true, providerProductCode: true },
  });
  const productIds = new Map(
    providerProducts.map((product) => [
      product.providerProductCode,
      product.id,
    ]),
  );

  for (const listing of listings) {
    await transaction.channelListing.upsert({
      where: { id: listing.id },
      create: {
        id: listing.id,
        channel,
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

    for (const variation of listing.variations) {
      const providerProductId = productIds.get(variation.providerProductCode);
      if (!providerProductId) {
        throw new Error(
          `Provider product "${variation.providerProductCode}" was not persisted`,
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

  await transaction.channelListing.deleteMany({
    where: {
      channel,
      id: {
        startsWith: `catalogue-${channel.toLowerCase()}-`,
        notIn: listings.map((listing) => listing.id),
      },
    },
  });
}

async function main(): Promise<void> {
  const products = loadProducts();

  await prisma.$transaction(
    async (transaction) => {
      await transaction.systemConfig.upsert({
        where: { id: 'default' },
        create: {
          id: 'default',
          usdToMyrRate: DEFAULT_FX_RATE,
          defaultMarkup: DEFAULT_MARKUP,
        },
        update: {
          usdToMyrRate: DEFAULT_FX_RATE,
          defaultMarkup: DEFAULT_MARKUP,
        },
      });

      for (const product of products) {
        await transaction.providerProduct.upsert({
          where: { providerProductCode: product.providerProductCode },
          create: product,
          update: product,
        });
      }

      for (const channel of CHANNELS) {
        const listings = groupProductsForChannel(
          products,
          channel,
          DEFAULT_FX_RATE,
          DEFAULT_MARKUP,
        );
        await persistListings(transaction, channel, listings, products);
        console.log(
          `${channel}: persisted ${listings.length} listings and ${listings.reduce((count, listing) => count + listing.variations.length, 0)} variations`,
        );
      }
    },
    { maxWait: 10_000, timeout: 60_000 },
  );
}

main()
  .catch((error: unknown) => {
    console.error('Catalogue seed failed:', error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
