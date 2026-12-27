/**
 * Pure decimal-precision and aggregation helpers shared across the dashboard,
 * market overview, balance valuation, and trade/order history views.
 *
 * Rules:
 *  - Never silently assume `quote_decimals = 6` or `base_decimals = 8`.
 *  - Validate integer decimal scales against PostgreSQL `numeric(38,0)` bounds
 *    (0..38) before scaling with BigInt.
 *  - Never sum raw integer units across mismatched quote symbols or decimals.
 *  - Keep this module free of React and Supabase imports so Vitest can test it
 *    directly in Node.
 */

export type UnitLike = string | number | bigint | null | undefined;

export interface AssetMeta {
  id?: string;
  symbol: string;
  base_decimals: number;
}

export interface MarketPrecisionMeta {
  market_id: string;
  market_symbol?: string;
  base_symbol: string;
  base_decimals: number;
  quote_symbol: string;
  quote_decimals: number;
  price_scale: number;
  notional_scale: number;
}

export interface BestPriceMeta {
  market_id: string;
  last_price_units: UnitLike;
  best_bid_units: UnitLike;
}

export interface MarketStatVolumeMeta {
  market_id: string;
  volume_quote_units: UnitLike;
}

export interface BalanceMeta {
  symbol: string;
  base_decimals: number;
  total_units: UnitLike;
}

export interface TradeVolumeMeta {
  market_id: string;
  quote_units: UnitLike;
  taker_fee_units: UnitLike;
  maker_fee_units: UnitLike;
}

export const MAX_DECIMAL_SCALE = 38;

/** Parse an integer base-unit value without floating point. */
export function parseBigIntUnits(value: UnitLike): bigint {
  if (value === null || value === undefined || value === '') return 0n;
  if (typeof value === 'bigint') return value;
  const raw = String(value).trim();
  const whole = raw.split('.')[0];
  if (!/^-?\d+$/.test(whole)) return 0n;
  return BigInt(whole);
}

/** True only when `decimals` is an integer within PostgreSQL numeric(38,0) scale bounds. */
export function isValidDecimals(decimals: unknown): decimals is number {
  return (
    typeof decimals === 'number' &&
    Number.isInteger(decimals) &&
    decimals >= 0 &&
    decimals <= MAX_DECIMAL_SCALE
  );
}

/**
 * Format integer base units using validated metadata decimals.
 * Returns `null` when decimals are missing or invalid instead of guessing.
 */
export function safeFormatUnits(
  value: UnitLike,
  decimals: unknown,
  maxFractionDigits = 8,
): string | null {
  if (!isValidDecimals(decimals)) return null;
  const n = parseBigIntUnits(value);
  const negative = n < 0n;
  const abs = negative ? -n : n;
  const base = 10n ** BigInt(decimals);
  const whole = abs / base;
  let fraction = (abs % base).toString().padStart(decimals, '0');
  const limit =
    typeof maxFractionDigits === 'number' && Number.isInteger(maxFractionDigits) && maxFractionDigits >= 0
      ? Math.min(maxFractionDigits, decimals)
      : decimals;
  fraction = fraction.slice(0, limit).replace(/0+$/, '');
  const sign = negative ? '-' : '';
  return fraction ? `${sign}${whole.toString()}.${fraction}` : `${sign}${whole.toString()}`;
}

/** Format integer base units or return an explicit placeholder when decimals are invalid. */
export function formatUnitsOrFallback(
  value: UnitLike,
  decimals: unknown,
  maxFractionDigits = 8,
  fallback = '—',
): string {
  return safeFormatUnits(value, decimals, maxFractionDigits) ?? fallback;
}

/**
 * Compute notional quote units using `trunc(qty * price / 10^notional_scale)`.
 * Returns `null` when `notionalScale` is invalid.
 */
export function safeNotionalUnits(
  qtyUnits: UnitLike,
  priceUnits: UnitLike,
  notionalScale: unknown,
): bigint | null {
  if (!isValidDecimals(notionalScale)) return null;
  const scale = 10n ** BigInt(notionalScale);
  return (parseBigIntUnits(qtyUnits) * parseBigIntUnits(priceUnits)) / scale;
}

export interface QuoteBucketTotal {
  quoteSymbol: string;
  quoteDecimals: number;
  totalUnits: bigint;
}

export interface QuoteAggregationResult {
  status: 'empty' | 'single' | 'mixed' | 'missing_metadata';
  totalsByQuote: QuoteBucketTotal[];
  missingCount: number;
  /** Convenience fields populated only when status === 'single'. */
  quoteSymbol: string | null;
  quoteDecimals: number | null;
  totalUnits: bigint | null;
}

/**
 * Sum `volume_quote_units` grouped strictly by `(quote_symbol, quote_decimals)`.
 * Never assumes 6 decimals and flags any stat row with missing/invalid market metadata.
 */
export function computeMarketVolumeByQuote(
  markets: MarketPrecisionMeta[],
  stats: MarketStatVolumeMeta[],
): QuoteAggregationResult {
  const marketById = new Map(markets.map((m) => [m.market_id, m]));
  const buckets = new Map<string, QuoteBucketTotal>();
  let missingCount = 0;

  for (const s of stats) {
    const vol = parseBigIntUnits(s.volume_quote_units);
    if (vol === 0n) continue;
    const market = marketById.get(s.market_id);
    if (!market || !market.quote_symbol || !isValidDecimals(market.quote_decimals)) {
      missingCount += 1;
      continue;
    }
    const key = `${market.quote_symbol}::${market.quote_decimals}`;
    const prev = buckets.get(key);
    if (prev) {
      prev.totalUnits += vol;
    } else {
      buckets.set(key, {
        quoteSymbol: market.quote_symbol,
        quoteDecimals: market.quote_decimals,
        totalUnits: vol,
      });
    }
  }

  const totalsByQuote = Array.from(buckets.values());
  if (missingCount > 0) {
    return { status: 'missing_metadata', totalsByQuote, missingCount, quoteSymbol: null, quoteDecimals: null, totalUnits: null };
  }
  if (totalsByQuote.length === 0) {
    return { status: 'empty', totalsByQuote, missingCount: 0, quoteSymbol: null, quoteDecimals: null, totalUnits: null };
  }
  if (totalsByQuote.length === 1) {
    const only = totalsByQuote[0];
    return {
      status: 'single',
      totalsByQuote,
      missingCount: 0,
      quoteSymbol: only.quoteSymbol,
      quoteDecimals: only.quoteDecimals,
      totalUnits: only.totalUnits,
    };
  }
  return { status: 'mixed', totalsByQuote, missingCount: 0, quoteSymbol: null, quoteDecimals: null, totalUnits: null };
}

export interface TradeQuoteSummary {
  volume: QuoteAggregationResult;
  fees: QuoteAggregationResult;
}

/**
 * Sum trade notional volume and maker+taker fees grouped strictly by
 * `(quote_symbol, quote_decimals)` from each trade's market metadata.
 */
export function summarizeTradeTotalsByQuote(
  trades: TradeVolumeMeta[],
  markets: MarketPrecisionMeta[],
): TradeQuoteSummary {
  const marketById = new Map(markets.map((m) => [m.market_id, m]));
  const volBuckets = new Map<string, QuoteBucketTotal>();
  const feeBuckets = new Map<string, QuoteBucketTotal>();
  let missingVol = 0;
  let missingFees = 0;

  for (const t of trades) {
    const vol = parseBigIntUnits(t.quote_units);
    const fee = parseBigIntUnits(t.taker_fee_units) + parseBigIntUnits(t.maker_fee_units);
    const market = marketById.get(t.market_id);
    const valid = Boolean(market && market.quote_symbol && isValidDecimals(market.quote_decimals));

    if (!valid || !market) {
      if (vol !== 0n) missingVol += 1;
      if (fee !== 0n) missingFees += 1;
      continue;
    }

    const key = `${market.quote_symbol}::${market.quote_decimals}`;
    if (vol !== 0n) {
      const prevVol = volBuckets.get(key);
      if (prevVol) prevVol.totalUnits += vol;
      else volBuckets.set(key, { quoteSymbol: market.quote_symbol, quoteDecimals: market.quote_decimals, totalUnits: vol });
    }
    if (fee !== 0n) {
      const prevFee = feeBuckets.get(key);
      if (prevFee) prevFee.totalUnits += fee;
      else feeBuckets.set(key, { quoteSymbol: market.quote_symbol, quoteDecimals: market.quote_decimals, totalUnits: fee });
    }
  }

  const finalize = (buckets: Map<string, QuoteBucketTotal>, missingCount: number): QuoteAggregationResult => {
    const totalsByQuote = Array.from(buckets.values());
    if (missingCount > 0) {
      return { status: 'missing_metadata', totalsByQuote, missingCount, quoteSymbol: null, quoteDecimals: null, totalUnits: null };
    }
    if (totalsByQuote.length === 0) {
      return { status: 'empty', totalsByQuote, missingCount: 0, quoteSymbol: null, quoteDecimals: null, totalUnits: null };
    }
    if (totalsByQuote.length === 1) {
      const only = totalsByQuote[0];
      return {
        status: 'single',
        totalsByQuote,
        missingCount: 0,
        quoteSymbol: only.quoteSymbol,
        quoteDecimals: only.quoteDecimals,
        totalUnits: only.totalUnits,
      };
    }
    return { status: 'mixed', totalsByQuote, missingCount: 0, quoteSymbol: null, quoteDecimals: null, totalUnits: null };
  };

  return {
    volume: finalize(volBuckets, missingVol),
    fees: finalize(feeBuckets, missingFees),
  };
}

export type UnpricedReason = 'no_market' | 'no_price' | 'missing_metadata' | 'different_quote';

export interface ValuedBalanceItem<T extends BalanceMeta> {
  row: T;
  valueUnits: bigint | null;
  quoteDecimals: number | null;
  priced: boolean;
  reason?: UnpricedReason;
}

export interface PortfolioValuation<T extends BalanceMeta> {
  items: ValuedBalanceItem<T>[];
  quoteSymbol: string;
  quoteDecimals: number | null;
  totalQuoteUnits: bigint | null;
  pricedCount: number;
  heldCount: number;
  unpricedCount: number;
}

/**
 * Resolve the decimal scale of `quoteSymbol` strictly from backend metadata
 * (`assets`, `balances`, or `markets`). Returns `null` when unavailable/invalid.
 */
export function resolveQuoteDecimals(
  quoteSymbol: string,
  balances: BalanceMeta[],
  markets: MarketPrecisionMeta[],
  assets: AssetMeta[] = [],
): number | null {
  const fromAsset = assets.find((a) => a.symbol === quoteSymbol);
  if (fromAsset && isValidDecimals(fromAsset.base_decimals)) return fromAsset.base_decimals;

  const fromBalance = balances.find((b) => b.symbol === quoteSymbol);
  if (fromBalance && isValidDecimals(fromBalance.base_decimals)) return fromBalance.base_decimals;

  const fromMarket = markets.find((m) => m.quote_symbol === quoteSymbol);
  if (fromMarket && isValidDecimals(fromMarket.quote_decimals)) return fromMarket.quote_decimals;

  return null;
}

/**
 * Value user balances in `targetQuoteSymbol` without hardcoding `quote_decimals`.
 * Holdings whose quote asset, market, price, or decimal metadata cannot be verified
 * are explicitly excluded (`priced: false`) rather than mis-scaled.
 */
export function valueBalancesInQuote<T extends BalanceMeta>(
  balanceRows: T[],
  marketRows: MarketPrecisionMeta[],
  bestRows: BestPriceMeta[],
  assets: AssetMeta[] = [],
  targetQuoteSymbol = 'USDT',
): PortfolioValuation<T> {
  const quoteDecimals = resolveQuoteDecimals(targetQuoteSymbol, balanceRows, marketRows, assets);
  const bestByMarket = new Map(bestRows.map((b) => [b.market_id, b]));
  const marketByBase = new Map<string, MarketPrecisionMeta>();
  for (const m of marketRows) {
    const existing = marketByBase.get(m.base_symbol);
    if (!existing || (m.quote_symbol === targetQuoteSymbol && existing.quote_symbol !== targetQuoteSymbol)) {
      marketByBase.set(m.base_symbol, m);
    }
  }

  let totalQuoteUnits = 0n;
  let pricedCount = 0;
  let heldCount = 0;
  const items: ValuedBalanceItem<T>[] = [];

  for (const row of balanceRows) {
    const held = parseBigIntUnits(row.total_units);
    if (held !== 0n) heldCount += 1;

    if (row.symbol === targetQuoteSymbol) {
      const rowDecimals = isValidDecimals(row.base_decimals) ? row.base_decimals : quoteDecimals;
      if (rowDecimals === null || (quoteDecimals !== null && rowDecimals !== quoteDecimals)) {
        items.push({ row, valueUnits: null, quoteDecimals: null, priced: false, reason: 'missing_metadata' });
        continue;
      }
      totalQuoteUnits += held;
      if (held !== 0n) pricedCount += 1;
      items.push({ row, valueUnits: held, quoteDecimals: rowDecimals, priced: true });
      continue;
    }

    const market = marketByBase.get(row.symbol);
    if (!market) {
      items.push({ row, valueUnits: null, quoteDecimals: null, priced: false, reason: 'no_market' });
      continue;
    }
    if (market.quote_symbol !== targetQuoteSymbol) {
      items.push({ row, valueUnits: null, quoteDecimals: null, priced: false, reason: 'different_quote' });
      continue;
    }
    if (
      !isValidDecimals(market.quote_decimals) ||
      !isValidDecimals(market.notional_scale) ||
      (quoteDecimals !== null && market.quote_decimals !== quoteDecimals)
    ) {
      items.push({ row, valueUnits: null, quoteDecimals: null, priced: false, reason: 'missing_metadata' });
      continue;
    }

    const bestRow = bestByMarket.get(market.market_id);
    const price =
      parseBigIntUnits(bestRow?.last_price_units) > 0n
        ? bestRow?.last_price_units
        : bestRow?.best_bid_units;
    if (parseBigIntUnits(price) <= 0n) {
      items.push({ row, valueUnits: null, quoteDecimals: market.quote_decimals, priced: false, reason: 'no_price' });
      continue;
    }

    const valued = safeNotionalUnits(held, price, market.notional_scale);
    if (valued === null) {
      items.push({ row, valueUnits: null, quoteDecimals: null, priced: false, reason: 'missing_metadata' });
      continue;
    }

    totalQuoteUnits += valued;
    if (held !== 0n) pricedCount += 1;
    items.push({ row, valueUnits: valued, quoteDecimals: market.quote_decimals, priced: true });
  }

  return {
    items,
    quoteSymbol: targetQuoteSymbol,
    quoteDecimals,
    totalQuoteUnits: quoteDecimals === null && heldCount > 0 ? null : totalQuoteUnits,
    pricedCount,
    heldCount,
    unpricedCount: Math.max(0, heldCount - pricedCount),
  };
}
