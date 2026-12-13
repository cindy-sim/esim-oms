import { Channel, PackType, ProviderProduct } from '@prisma/client';
import Decimal from 'decimal.js';
import {
  calcDefaultPriceMyr,
  calcPriceRatio,
} from '../../common/utils/money.util';
import {
  ListingForValidation,
  validateChannelListings,
} from './grouping.validator';

export interface RawProviderProduct {
  productCode: string;
  productName: string;
  productType: PackType;
  countryCodeList: string[];
  netPrice: number | string;
  usagePeriod: number;
  highSpeed?: string;
  dataTotal?: number | string;
  dataUnit?: string;
  countryName?: string;
}

export type CatalogueProduct = Pick<
  ProviderProduct,
  | 'providerProductCode'
  | 'name'
  | 'countryCode'
  | 'countryName'
  | 'countryCodes'
  | 'packType'
  | 'dataAllowanceMb'
  | 'dataLabel'
  | 'isUnlimited'
  | 'validityDays'
  | 'netPriceUsd'
  | 'isActive'
  | 'dropReason'
>;

export interface GroupedVariation {
  providerProductCode: string;
  tier1Value: string;
  tier2Value: string;
  effectivePriceMyr: Decimal;
}

export interface GroupedListing extends ListingForValidation {
  id: string;
  channel: Channel;
  title: string;
  countryCode: string;
  packType: PackType;
  tier1Name: string;
  tier2Name: string | null;
  minPriceMyr: Decimal;
  maxPriceMyr: Decimal;
  priceRatio: Decimal;
  variations: GroupedVariation[];
}

const COUNTRY_NAMES: Record<string, string> = {
  CN: 'China',
  SG: 'Singapore',
  TH: 'Thailand',
  VN: 'Vietnam',
  'HK&MO': 'Hong Kong & Macau',
};

const COUNTRY_ORDER = ['CN', 'SG', 'TH', 'VN', 'HK&MO'];
const DATA_PACK_GROUPS = [
  { key: '1-5gb', title: '1-5GB', labels: ['1GB', '3GB', '5GB'] },
  {
    key: '10-50gb',
    title: '10-50GB',
    labels: ['10GB', '20GB', '30GB', '50GB'],
  },
] as const;

const DAILY_FINITE_GROUPS: Record<
  string,
  ReadonlyArray<{ key: string; title: string; min: number; max: number }>
> = {
  default: [
    { key: '1-3-days', title: '1-3 Days', min: 1, max: 3 },
    { key: '4-10-days', title: '4-10 Days', min: 4, max: 10 },
    { key: '12-30-days', title: '12-30 Days', min: 12, max: 30 },
  ],
  'HK&MO': [
    { key: '1-3-days', title: '1-3 Days', min: 1, max: 3 },
    { key: '4-10-days', title: '4-10 Days', min: 4, max: 10 },
    { key: '11-20-days', title: '11-20 Days', min: 11, max: 20 },
    { key: '21-30-days', title: '21-30 Days', min: 21, max: 30 },
  ],
};

const DAILY_UNLIMITED_GROUPS = [
  { key: '1-3-days', title: '1-3 Days', min: 1, max: 3 },
  { key: '4-15-days', title: '4-15 Days', min: 4, max: 15 },
  { key: '16-30-days', title: '16-30 Days', min: 16, max: 30 },
] as const;

export function parseProviderProduct(
  raw: RawProviderProduct,
): CatalogueProduct {
  const countryCode = raw.countryCodeList.join('&');
  const isUnlimited =
    raw.productType === PackType.DAILY_PACK &&
    (/unlimited/i.test(raw.productCode) ||
      /unlimited/i.test(raw.productName) ||
      raw.highSpeed === '100GB');
  const dataLabel = isUnlimited
    ? 'Unlimited'
    : raw.productType === PackType.DAILY_PACK
      ? raw.highSpeed
      : `${raw.dataTotal}${raw.dataUnit}`;

  if (!dataLabel) {
    throw new Error(
      `Provider product "${raw.productCode}" is missing its data label`,
    );
  }

  const dataAllowanceMb = isUnlimited
    ? null
    : parseDataAllowanceMb(dataLabel, raw.productCode);

  return {
    providerProductCode: raw.productCode,
    name: raw.productName,
    countryCode,
    countryName: raw.countryName ?? COUNTRY_NAMES[countryCode] ?? countryCode,
    countryCodes: [...raw.countryCodeList],
    packType: raw.productType,
    dataAllowanceMb,
    dataLabel,
    isUnlimited,
    validityDays: raw.usagePeriod,
    netPriceUsd: new Decimal(raw.netPrice),
    isActive: true,
    dropReason: null,
  };
}

export function groupProductsForChannel(
  products: readonly CatalogueProduct[],
  channel: Channel,
  fxRate: Decimal.Value,
  markup: Decimal.Value,
): GroupedListing[] {
  const listings: GroupedListing[] = [];
  const assignedCodes = new Set<string>();

  if (
    new Set(products.map((product) => product.providerProductCode)).size !==
    products.length
  ) {
    throw new Error(
      'Cannot group products with duplicate provider product codes',
    );
  }

  const addListing = (
    countryCode: string,
    packType: PackType,
    groupKey: string,
    title: string,
    tier1Name: string,
    tier2Name: string | null,
    groupProducts: readonly CatalogueProduct[],
    getTierValues: (product: CatalogueProduct) => {
      tier1Value: string;
      tier2Value: string;
    },
  ): void => {
    if (groupProducts.length === 0) {
      return;
    }

    const variations = [...groupProducts]
      .sort((a, b) =>
        a.providerProductCode.localeCompare(b.providerProductCode),
      )
      .map((product) => {
        if (assignedCodes.has(product.providerProductCode)) {
          throw new Error(
            `Provider product "${product.providerProductCode}" was assigned to multiple listings`,
          );
        }
        assignedCodes.add(product.providerProductCode);
        const tierValues = getTierValues(product);
        return {
          providerProductCode: product.providerProductCode,
          ...tierValues,
          effectivePriceMyr: calcDefaultPriceMyr(
            product.netPriceUsd,
            fxRate,
            markup,
          ),
        };
      });

    const prices = variations.map((variation) => variation.effectivePriceMyr);
    const minPriceMyr = Decimal.min(...prices);
    const maxPriceMyr = Decimal.max(...prices);
    const slug = `${countryCode}-${packType}-${groupKey}`
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, '-');

    listings.push({
      id: `catalogue-${channel.toLowerCase()}-${slug}`,
      channel,
      title,
      countryCode,
      packType,
      tier1Name,
      tier2Name,
      variations,
      minPriceMyr,
      maxPriceMyr,
      priceRatio: calcPriceRatio(minPriceMyr, maxPriceMyr),
    });
  };

  const byCountryAndType = (countryCode: string, packType: PackType) =>
    products.filter(
      (product) =>
        product.countryCode === countryCode && product.packType === packType,
    );
  const twoTierValues = (product: CatalogueProduct) => ({
    tier1Value: product.dataLabel,
    tier2Value: `${product.validityDays}`,
  });

  if (channel === Channel.WEBSITE) {
    for (const countryCode of COUNTRY_ORDER) {
      for (const packType of [PackType.DAILY_PACK, PackType.DATA_PACK]) {
        const countryProducts = byCountryAndType(countryCode, packType);
        addListing(
          countryCode,
          packType,
          'all',
          `${countryCode} ${packType === PackType.DAILY_PACK ? 'Daily Pack' : 'Data Pack'}`,
          'Data',
          'Days',
          countryProducts,
          twoTierValues,
        );
      }
    }
  } else if (channel === Channel.LAZADA_MY) {
    for (const countryCode of COUNTRY_ORDER) {
      addListing(
        countryCode,
        PackType.DATA_PACK,
        'all',
        `${countryCode} Data Pack`,
        'Data',
        'Days',
        byCountryAndType(countryCode, PackType.DATA_PACK),
        twoTierValues,
      );

      const dailyProducts = byCountryAndType(countryCode, PackType.DAILY_PACK);
      const dayGroups =
        countryCode === 'HK&MO'
          ? [
              { key: '1-15-days', title: '1-15 Days', min: 1, max: 15 },
              { key: '16-30-days', title: '16-30 Days', min: 16, max: 30 },
            ]
          : [{ key: 'all-days', title: 'All Days', min: 1, max: 30 }];
      for (const dayGroup of dayGroups) {
        addListing(
          countryCode,
          PackType.DAILY_PACK,
          dayGroup.key,
          `${countryCode} Daily Pack ${dayGroup.title}`,
          'Data',
          'Days',
          dailyProducts.filter(
            (product) =>
              product.validityDays >= dayGroup.min &&
              product.validityDays <= dayGroup.max,
          ),
          twoTierValues,
        );
      }
    }
  } else if (channel === Channel.SHOPEE_MY) {
    for (const countryCode of COUNTRY_ORDER) {
      const dataProducts = byCountryAndType(countryCode, PackType.DATA_PACK);
      for (const group of DATA_PACK_GROUPS) {
        const labels = new Set<string>(group.labels);
        addListing(
          countryCode,
          PackType.DATA_PACK,
          group.key,
          `${countryCode} Data Pack ${group.title}`,
          'Data',
          'Days',
          dataProducts.filter((product) => labels.has(product.dataLabel)),
          twoTierValues,
        );
      }

      const dailyProducts = byCountryAndType(countryCode, PackType.DAILY_PACK);
      const finiteGroups =
        DAILY_FINITE_GROUPS[countryCode] ?? DAILY_FINITE_GROUPS.default;
      for (const group of finiteGroups) {
        addListing(
          countryCode,
          PackType.DAILY_PACK,
          `finite-${group.key}`,
          `${countryCode} Daily Pack Finite ${group.title}`,
          'Data',
          'Days',
          dailyProducts.filter(
            (product) =>
              !product.isUnlimited &&
              product.validityDays >= group.min &&
              product.validityDays <= group.max,
          ),
          twoTierValues,
        );
      }

      for (const group of DAILY_UNLIMITED_GROUPS) {
        addListing(
          countryCode,
          PackType.DAILY_PACK,
          `unlimited-${group.key}`,
          `${countryCode} Daily Pack Unlimited ${group.title}`,
          'Days',
          null,
          dailyProducts.filter(
            (product) =>
              product.isUnlimited &&
              product.validityDays >= group.min &&
              product.validityDays <= group.max,
          ),
          (product) => ({
            tier1Value: `${product.validityDays} Days`,
            tier2Value: '',
          }),
        );
      }
    }
  } else {
    throw new Error(`Unsupported catalogue channel: ${String(channel)}`);
  }

  const missingCodes = products
    .filter((product) => !assignedCodes.has(product.providerProductCode))
    .map((product) => product.providerProductCode);
  if (missingCodes.length > 0) {
    throw new Error(
      `${String(channel)} grouping dropped ${missingCodes.length} products: ${missingCodes.slice(0, 5).join(', ')}`,
    );
  }

  validateChannelListings(channel, listings);
  return listings;
}

function parseDataAllowanceMb(dataLabel: string, productCode: string): number {
  const match = /^(\d+(?:\.\d+)?)\s*(GB|MB)$/i.exec(dataLabel);
  if (!match) {
    throw new Error(
      `Provider product "${productCode}" has unsupported data label "${dataLabel}"`,
    );
  }
  const amount = Number(match[1]);
  return Math.round(amount * (match[2].toUpperCase() === 'GB' ? 1024 : 1));
}
