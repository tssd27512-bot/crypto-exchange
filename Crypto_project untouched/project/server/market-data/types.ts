/**
 * Stage 8 (prep) — market-data provider contract.
 *
 * REFERENCE DATA ONLY. Nothing in this module — and nothing reachable from it —
 * may write to orders, trades, the ledger, balances or any execution path. The
 * exchange's own order book and matching engine remain the sole source of
 * execution prices, customer trades and liquidity. Every value that leaves this
 * module is tagged `kind: 'reference'` and carries its age, so a consumer can
 * never mistake it for a live execution price.
 *
 * The import-direction test (__tests__/importDirection.test.ts) enforces that
 * this directory imports nothing outside itself.
 */

/** The only assets this exchange lists. Nothing else may be requested. */
export const SUPPORTED_ASSETS = ['BTC', 'ETH', 'USDT', 'SOL'] as const;
export type Asset = (typeof SUPPORTED_ASSETS)[number];

export function isSupportedAsset(value: unknown): value is Asset {
  return typeof value === 'string' && (SUPPORTED_ASSETS as readonly string[]).includes(value);
}

/** Historical ranges the adapter is allowed to request. */
export const HISTORICAL_RANGES = ['1d', '7d', '30d', '90d', '1y'] as const;
export type HistoricalRange = (typeof HISTORICAL_RANGES)[number];

export function isHistoricalRange(value: unknown): value is HistoricalRange {
  return typeof value === 'string' && (HISTORICAL_RANGES as readonly string[]).includes(value);
}

/**
 * Distinct, honest failure states. Each one maps to a different thing the UI may
 * say; none of them is ever papered over with an invented number.
 */
export type MarketDataErrorCode =
  | 'not_configured' // no provider / no API key: zero calls were made
  | 'unsupported_asset' // not one of BTC/ETH/USDT/SOL
  | 'unsupported_range' // not one of 1d/7d/30d/90d/1y
  | 'unsupported_live' // no live stream exists for this asset/provider
  | 'rate_limited' // our limiter or the provider said slow down
  | 'unavailable' // provider down / 5xx / network failure after retries
  | 'timeout' // request exceeded the configured timeout
  | 'invalid_response'; // provider replied with something we cannot parse

export interface MarketDataError {
  code: MarketDataErrorCode;
  /** Safe to show an operator. Never contains the API key. */
  message: string;
  /** Present for `rate_limited`: how long until a retry could succeed. */
  retryAfterMs?: number;
}

export type Result<T> = { ok: true; data: T } | { ok: false; error: MarketDataError };

export function ok<T>(data: T): Result<T> {
  return { ok: true, data };
}

export function err<T>(
  code: MarketDataErrorCode,
  message: string,
  retryAfterMs?: number,
): Result<T> {
  const error: MarketDataError = { code, message };
  if (retryAfterMs !== undefined) error.retryAfterMs = retryAfterMs;
  return { ok: false, error };
}

/** Gate values understood by the factory. `none` is the default everywhere. */
export type ProviderName = 'none' | 'coingecko';

/**
 * A provider id as reported on values. `stub` exists only in tests, to prove the
 * interface is swappable; the factory can never be configured into it.
 */
export type ProviderId = ProviderName | 'stub';

export interface ReferencePrice {
  /** Always 'reference' — this is never an execution price. */
  kind: 'reference';
  asset: Asset;
  /** USD reference price as a decimal string (never used for money math). */
  priceUsd: string;
  /** Where the value came from, for the UI label and the audit trail. */
  source: ProviderId;
  /** ISO timestamp of when the provider produced the value. */
  fetchedAt: string;
  /** How old the value is now, so the UI can label the age. */
  ageMs: number;
  /** True when the value came from cache past its TTL. Must be labelled as such. */
  stale: boolean;
  /** Why the value is stale (only set when `stale` is true). */
  staleReason?: string;
}

export interface HistoricalPoint {
  /** Unix epoch milliseconds. */
  t: number;
  priceUsd: string;
}

export interface HistoricalSeries {
  kind: 'reference';
  asset: Asset;
  range: HistoricalRange;
  points: HistoricalPoint[];
  source: ProviderId;
  fetchedAt: string;
  ageMs: number;
  stale: boolean;
  staleReason?: string;
}

export interface LiveTick {
  kind: 'reference';
  asset: Asset;
  priceUsd: string;
  /** Unix epoch milliseconds. */
  at: number;
  source: ProviderId;
}

export interface LiveSubscription {
  close(): void;
  readonly closed: boolean;
}

/** CoinGecko's attribution requirement, carried by the provider itself. */
export interface Attribution {
  /** Exact text that must be rendered. */
  text: string;
  /** Exact link target that must be rendered with the text. */
  url: string;
  /** True: the provider's terms require this wherever its data appears. */
  required: true;
}

/**
 * The generic contract. A provider is swappable: CoinGecko implements it today,
 * the stub in ./testing/stubProvider.ts implements the same interface to prove
 * the swap, and any future vendor only has to implement these three methods.
 */
export interface MarketDataProvider {
  readonly name: ProviderId;
  /** False means every call returns `not_configured` and makes zero network calls. */
  readonly isConfigured: boolean;
  /** Null while unconfigured — nothing to attribute when no data is shown. */
  readonly attribution: Attribution | null;
  getReferencePrice(asset: Asset): Promise<Result<ReferencePrice>>;
  getHistorical(asset: Asset, range: HistoricalRange): Promise<Result<HistoricalSeries>>;
  subscribeLive(asset: Asset, onTick: (tick: LiveTick) => void): Result<LiveSubscription>;
}
