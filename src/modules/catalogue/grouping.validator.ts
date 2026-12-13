import { Channel } from '@prisma/client';
import Decimal from 'decimal.js';

export interface ListingForValidation {
  title: string;
  tier1Name: string;
  tier2Name: string | null;
  minPriceMyr: Decimal.Value;
  maxPriceMyr: Decimal.Value;
  variations: ReadonlyArray<{
    tier1Value: string;
    tier2Value: string;
  }>;
  [tierName: string]: unknown;
}

export function validateChannelListings(
  channel: Channel,
  listings: readonly ListingForValidation[],
): void {
  for (const listing of listings) {
    const namedTierCount = Object.entries(listing).filter(
      ([key, value]) =>
        /^tier\d+Name$/.test(key) &&
        typeof value === 'string' &&
        value.trim().length > 0,
    ).length;
    const valueTierCount = Math.max(
      0,
      ...listing.variations.map(
        (variation) =>
          Object.keys(variation).filter((key) => /^tier\d+Value$/.test(key))
            .length,
      ),
    );
    const tierCount = Math.max(namedTierCount, valueTierCount);

    if (tierCount > 2) {
      throw new Error(
        `${channel} listing "${listing.title}" has ${tierCount} variation tiers; maximum is 2`,
      );
    }

    const variationLimit =
      channel === Channel.LAZADA_MY
        ? 60
        : channel === Channel.SHOPEE_MY
          ? 50
          : Infinity;
    if (listing.variations.length > variationLimit) {
      throw new Error(
        `${channel} listing "${listing.title}" has ${listing.variations.length} variations; maximum is ${variationLimit}`,
      );
    }

    const seenValues = new Set<string>();
    for (const variation of listing.variations) {
      const key = JSON.stringify([variation.tier1Value, variation.tier2Value]);
      if (seenValues.has(key)) {
        throw new Error(
          `${channel} listing "${listing.title}" has duplicate variation values (${variation.tier1Value}, ${variation.tier2Value})`,
        );
      }
      seenValues.add(key);
    }

    if (channel === Channel.SHOPEE_MY) {
      const minimum = new Decimal(listing.minPriceMyr);
      if (minimum.lte(0)) {
        throw new Error(
          `${channel} listing "${listing.title}" has a minimum price that must be greater than zero`,
        );
      }
      const priceRatio = new Decimal(listing.maxPriceMyr).div(minimum);
      if (priceRatio.gt(7)) {
        throw new Error(
          `${channel} listing "${listing.title}" has a price ratio of ${priceRatio.toFixed(4)}; maximum is 7.0`,
        );
      }
    }
  }
}
