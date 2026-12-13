import { Channel } from '@prisma/client';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  CatalogueProduct,
  RawProviderProduct,
  groupProductsForChannel,
  parseProviderProduct,
} from '../../src/modules/catalogue/grouping.engine';
import { validateChannelListings } from '../../src/modules/catalogue/grouping.validator';

const DEFAULT_FX_RATE = '4.0000';
const DEFAULT_MARKUP = '1.5000';

function loadProducts(): CatalogueProduct[] {
  const filePath = resolve(process.cwd(), 'data', 'provider-products.json');
  const payload = JSON.parse(readFileSync(filePath, 'utf8')) as {
    data?: { list?: unknown };
  };
  if (!Array.isArray(payload.data?.list)) {
    throw new Error('Expected data.list in provider-products.json');
  }
  return payload.data.list.map((raw) =>
    parseProviderProduct(raw as RawProviderProduct),
  );
}

const products = loadProducts();

describe('catalogue grouping engine', () => {
  it.each([
    [Channel.WEBSITE, 10],
    [Channel.LAZADA_MY, 11],
    [Channel.SHOPEE_MY, 41],
  ] as const)('creates %s listings for %i', (channel, count) => {
    const listings = groupProductsForChannel(
      products,
      channel,
      DEFAULT_FX_RATE,
      DEFAULT_MARKUP,
    );
    expect(listings).toHaveLength(count);
  });

  it.each([Channel.WEBSITE, Channel.LAZADA_MY, Channel.SHOPEE_MY])(
    'covers all 570 provider products on %s',
    (channel) => {
      const listings = groupProductsForChannel(
        products,
        channel,
        DEFAULT_FX_RATE,
        DEFAULT_MARKUP,
      );
      const codes = listings.flatMap((listing) =>
        listing.variations.map((variation) => variation.providerProductCode),
      );
      expect(codes).toHaveLength(570);
      expect(new Set(codes)).toHaveProperty('size', 570);
    },
  );

  it('keeps Lazada and Shopee listing limits and Shopee price ratios', () => {
    const lazadaListings = groupProductsForChannel(
      products,
      Channel.LAZADA_MY,
      DEFAULT_FX_RATE,
      DEFAULT_MARKUP,
    );
    expect(
      Math.max(...lazadaListings.map((listing) => listing.variations.length)),
    ).toBeLessThanOrEqual(60);

    const shopeeListings = groupProductsForChannel(
      products,
      Channel.SHOPEE_MY,
      DEFAULT_FX_RATE,
      DEFAULT_MARKUP,
    );
    expect(
      Math.max(...shopeeListings.map((listing) => listing.variations.length)),
    ).toBeLessThanOrEqual(50);
    for (const listing of shopeeListings) {
      expect(listing.priceRatio.toNumber()).toBeLessThanOrEqual(7);
      expect(listing.priceRatio.toNumber()).toBeLessThanOrEqual(5.87);
    }
  });

  it('classifies HK&MO 100GB daily products as unlimited', () => {
    const raw = (
      JSON.parse(
        readFileSync(
          resolve(process.cwd(), 'data', 'provider-products.json'),
          'utf8',
        ),
      ) as { data: { list: RawProviderProduct[] } }
    ).data.list;
    const hongKongUnlimited = raw.filter(
      (product) =>
        product.countryCodeList.join('&') === 'HK&MO' &&
        product.highSpeed === '100GB',
    );

    expect(hongKongUnlimited.length).toBeGreaterThan(0);
    for (const product of hongKongUnlimited) {
      expect(parseProviderProduct(product).isUnlimited).toBe(true);
    }
  });

  it('rejects listings with more than two variation tiers', () => {
    expect(() =>
      validateChannelListings(Channel.WEBSITE, [
        {
          title: 'invalid listing',
          tier1Name: 'Data',
          tier2Name: 'Days',
          tier3Name: 'Region',
          minPriceMyr: 1,
          maxPriceMyr: 2,
          variations: [{ tier1Value: '1GB', tier2Value: '1' }],
        },
      ]),
    ).toThrow('maximum is 2');
  });

  it('rejects duplicate variation values within a listing', () => {
    expect(() =>
      validateChannelListings(Channel.WEBSITE, [
        {
          title: 'duplicate listing',
          tier1Name: 'Data',
          tier2Name: 'Days',
          minPriceMyr: 1,
          maxPriceMyr: 2,
          variations: [
            { tier1Value: '1GB', tier2Value: '1' },
            { tier1Value: '1GB', tier2Value: '1' },
          ],
        },
      ]),
    ).toThrow('duplicate variation values');
  });
});
