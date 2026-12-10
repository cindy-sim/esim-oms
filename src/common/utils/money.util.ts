import Decimal from 'decimal.js';

export function calcDefaultPriceMyr(
  netPriceUsd: Decimal.Value,
  fxRate: Decimal.Value,
  markup: Decimal.Value,
): Decimal {
  return new Decimal(netPriceUsd)
    .mul(fxRate)
    .mul(markup)
    .toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
}

export function usdToMyr(
  usd: Decimal.Value,
  fxRate: Decimal.Value,
): Decimal {
  return new Decimal(usd)
    .mul(fxRate)
    .toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
}

export function calcPriceRatio(
  minMyr: Decimal.Value,
  maxMyr: Decimal.Value,
): Decimal {
  const minimum = new Decimal(minMyr);
  if (minimum.lte(0)) {
    throw new RangeError('minMyr must be greater than zero');
  }

  return new Decimal(maxMyr)
    .div(minimum)
    .toDecimalPlaces(4, Decimal.ROUND_HALF_UP);
}
