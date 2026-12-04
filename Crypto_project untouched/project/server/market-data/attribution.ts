/**
 * CoinGecko attribution, required wherever its data is displayed.
 *
 * Per CoinGecko's attribution guidelines the pattern is the "Powered by
 * CoinGecko" text (or logo) linking to https://www.coingecko.com/. This exact
 * string and URL are what the frontend component
 * (src/components/marketData/CoinGeckoAttribution.tsx) renders, and
 * __tests__/attribution.test.ts asserts the two stay identical.
 */
import type { Attribution } from './types.ts';

export const COINGECKO_ATTRIBUTION: Attribution = {
  text: 'Powered by CoinGecko',
  url: 'https://www.coingecko.com/',
  required: true,
};

/** Long-form variant for footnotes near a data table. */
export const COINGECKO_ATTRIBUTION_NOTE =
  'Reference market data by CoinGecko. Reference prices only — trades execute against this exchange\u2019s own order book.';
