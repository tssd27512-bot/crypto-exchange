/**
 * Asset and range mapping for the CoinGecko adapter. BTC/ETH/USDT/SOL only —
 * anything else is rejected before a request is built.
 */
import type { Asset, HistoricalRange } from './types.ts';

export const COINGECKO_ASSET_IDS: Readonly<Record<Asset, string>> = {
  BTC: 'bitcoin',
  ETH: 'ethereum',
  USDT: 'tether',
  SOL: 'solana',
};

/** CoinGecko's `days` parameter for each supported historical range. */
export const RANGE_DAYS: Readonly<Record<HistoricalRange, number>> = {
  '1d': 1,
  '7d': 7,
  '30d': 30,
  '90d': 90,
  '1y': 365,
};
