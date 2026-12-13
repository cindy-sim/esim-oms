import { Channel } from '@prisma/client';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  RawProviderProduct,
  groupProductsForChannel,
  parseProviderProduct,
} from '../src/modules/catalogue/grouping.engine';

const DEFAULT_FX_RATE = '4.0000';
const DEFAULT_MARKUP = '1.5000';
const CHANNELS = [
  Channel.WEBSITE,
  Channel.LAZADA_MY,
  Channel.SHOPEE_MY,
] as const;

function loadProducts() {
  const path = resolve(process.cwd(), 'data', 'provider-products.json');
  const payload = JSON.parse(readFileSync(path, 'utf8')) as {
    data?: { list?: unknown };
  };
  if (!Array.isArray(payload.data?.list)) {
    throw new Error(
      'data/provider-products.json must contain a data.list array',
    );
  }
  return payload.data.list.map((product) =>
    parseProviderProduct(product as RawProviderProduct),
  );
}

function main(): void {
  const products = loadProducts();
  if (products.length !== 570) {
    throw new Error(`Expected 570 provider products; found ${products.length}`);
  }

  for (const channel of CHANNELS) {
    const listings = groupProductsForChannel(
      products,
      channel,
      DEFAULT_FX_RATE,
      DEFAULT_MARKUP,
    );
    const productCodes = listings.flatMap((listing) =>
      listing.variations.map((variation) => variation.providerProductCode),
    );
    const covered = new Set(productCodes);
    if (
      productCodes.length !== products.length ||
      covered.size !== products.length
    ) {
      throw new Error(
        `${channel} coverage failed: ${covered.size}/${products.length} unique products`,
      );
    }

    console.log(`\n${channel} (${listings.length} listings)`);
    console.table(
      listings.map((listing) => ({
        title: listing.title,
        skus: listing.variations.length,
        minMyr: listing.minPriceMyr.toFixed(2),
        maxMyr: listing.maxPriceMyr.toFixed(2),
        priceRatio: listing.priceRatio.toFixed(4),
      })),
    );
    console.log(
      `${covered.size}/${products.length} products covered; 0 grouping violations`,
    );
  }
}

try {
  main();
} catch (error) {
  console.error('Grouping validation failed:', error);
  process.exitCode = 1;
}
