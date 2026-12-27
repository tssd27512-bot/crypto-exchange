/**
 * CoinGecko implementation of the generic MarketDataProvider.
 *
 * Reference data only: this class reads from CoinGecko and hands back values
 * tagged `kind: 'reference'` with their age. It has no client for, and no import
 * path to, the order book, matching engine, ledger or balances.
 *
 * Three states, each with a different honest outcome:
 *   unconfigured (no key)  -> every call returns `not_configured`, zero network calls
 *   configured             -> cached REST reads, rate limited, retries with backoff
 *   live subscription      -> `unsupported_live` (no stream is contracted; see liveFeed.ts)
 */
import { COINGECKO_ATTRIBUTION } from './attribution.ts';
import type { Clock, Sleeper } from './clock.ts';
import { systemClock } from './clock.ts';
import type { MarketDataConfig } from './config.ts';
import { TtlCache } from './cache.ts';
import type { LiveCapability } from './liveFeed.ts';
import { liveCapabilityFor } from './liveFeed.ts';
import { CoinGeckoRestClient } from './restClient.ts';
import type { RawHistoricalSeries, RawReferencePrice } from './restClient.ts';
import type { RateLimiter } from './rateLimit.ts';
import type { Transport } from './transport.ts';
import type {
  Asset,
  Attribution,
  HistoricalRange,
  HistoricalSeries,
  LiveSubscription,
  LiveTick,
  MarketDataProvider,
  ReferencePrice,
  Result,
} from './types.ts';
import { err, isHistoricalRange, isSupportedAsset, ok } from './types.ts';

export interface CoinGeckoProviderDeps {
  config: MarketDataConfig;
  transport: Transport;
  clock?: Clock;
  sleeper?: Sleeper;
  limiter?: RateLimiter;
}

export class CoinGeckoProvider implements MarketDataProvider {
  readonly name = 'coingecko' as const;
  private readonly config: MarketDataConfig;
  private readonly clock: Clock;
  private readonly rest: CoinGeckoRestClient;
  private readonly priceCache: TtlCache<RawReferencePrice>;
  private readonly historicalCache: TtlCache<RawHistoricalSeries>;

  constructor(deps: CoinGeckoProviderDeps) {
    this.config = deps.config;
    this.clock = deps.clock ?? systemClock;
    this.rest = new CoinGeckoRestClient({
      config: deps.config,
      transport: deps.transport,
      clock: this.clock,
      sleeper: deps.sleeper,
      limiter: deps.limiter,
    });
    this.priceCache = new TtlCache<RawReferencePrice>({
      ttlMs: deps.config.cacheTtlMs.price,
      staleGraceMs: deps.config.cacheTtlMs.staleGrace,
      clock: this.clock,
    });
    this.historicalCache = new TtlCache<RawHistoricalSeries>({
      ttlMs: deps.config.cacheTtlMs.historical,
      staleGraceMs: deps.config.cacheTtlMs.staleGrace,
      clock: this.clock,
    });
  }

  get isConfigured(): boolean {
    return this.config.enabled;
  }

  /** Attribution is shown only when data can be shown at all. */
  get attribution(): Attribution | null {
    return this.config.enabled ? COINGECKO_ATTRIBUTION : null;
  }

  /** Redacted settings summary — safe for an admin screen or a log line. */
  describe(): Record<string, unknown> {
    return {
      provider: this.name,
      configured: this.config.enabled,
      disabledReason: this.config.disabledReason,
      apiBase: this.config.apiBase,
      apiPlan: this.config.apiPlan,
      apiKeyPresent: this.config.apiKey !== null,
      cacheTtlMs: this.config.cacheTtlMs,
      rateLimit: this.config.rateLimit,
      timeoutMs: this.config.timeoutMs,
      maxRetries: this.config.maxRetries,
      attribution: this.attribution,
      live: liveCapabilityFor('BTC'),
    };
  }

  async getReferencePrice(asset: Asset): Promise<Result<ReferencePrice>> {
    if (!isSupportedAsset(asset)) {
      return err<ReferencePrice>(
        'unsupported_asset',
        `${String(asset)} is not a supported reference asset (BTC/ETH/USDT/SOL only).`,
      );
    }
    if (!this.config.enabled) {
      return err<ReferencePrice>(
        'not_configured',
        this.config.disabledReason ?? 'The market-data provider is not configured on the server.',
      );
    }

    const key = `price:${asset}`;
    const cached = this.priceCache.get(key);
    if (cached !== undefined && cached.fresh) {
      return ok(this.toReferencePrice(cached.value, cached.ageMs, false));
    }

    const result = await this.rest.getReferencePrice(asset);
    if (result.ok) {
      this.priceCache.set(key, result.data);
      return ok(this.toReferencePrice(result.data, 0, false));
    }
    if (cached !== undefined && cached.stale) {
      return ok(
        this.toReferencePrice(cached.value, cached.ageMs, true, result.error.message),
      );
    }
    return err<ReferencePrice>(result.error.code, result.error.message, result.error.retryAfterMs);
  }

  async getHistorical(asset: Asset, range: HistoricalRange): Promise<Result<HistoricalSeries>> {
    if (!isSupportedAsset(asset)) {
      return err<HistoricalSeries>(
        'unsupported_asset',
        `${String(asset)} is not a supported reference asset (BTC/ETH/USDT/SOL only).`,
      );
    }
    if (!isHistoricalRange(range)) {
      return err<HistoricalSeries>(
        'unsupported_range',
        `${String(range)} is not a supported historical range (1d/7d/30d/90d/1y only).`,
      );
    }
    if (!this.config.enabled) {
      return err<HistoricalSeries>(
        'not_configured',
        this.config.disabledReason ?? 'The market-data provider is not configured on the server.',
      );
    }

    const key = `hist:${asset}:${range}`;
    const cached = this.historicalCache.get(key);
    if (cached !== undefined && cached.fresh) {
      return ok(this.toSeries(cached.value, cached.ageMs, false));
    }

    const result = await this.rest.getHistorical(asset, range);
    if (result.ok) {
      this.historicalCache.set(key, result.data);
      return ok(this.toSeries(result.data, 0, false));
    }
    if (cached !== undefined && cached.stale) {
      return ok(this.toSeries(cached.value, cached.ageMs, true, result.error.message));
    }
    return err<HistoricalSeries>(result.error.code, result.error.message, result.error.retryAfterMs);
  }

  /**
   * Live reference updates. No CoinGecko WebSocket stream is contracted for
   * these assets, so this reports `unsupported_live` with the reason instead of
   * fabricating a stream. The skeleton in ./liveFeed.ts is ready for a real one.
   */
  subscribeLive(asset: Asset, _onTick: (tick: LiveTick) => void): Result<LiveSubscription> {
    void _onTick; // the live sink is unused: no stream is offered
    if (!isSupportedAsset(asset)) {
      return err<LiveSubscription>('unsupported_asset', `${String(asset)} is not a supported asset.`);
    }
    if (!this.config.enabled) {
      return err<LiveSubscription>(
        'not_configured',
        this.config.disabledReason ?? 'The market-data provider is not configured on the server.',
      );
    }
    const capability: LiveCapability = liveCapabilityFor(asset);
    return err<LiveSubscription>(
      'unsupported_live',
      capability.reason ??
        'Live reference streaming is not available from the configured CoinGecko plan or endpoint.',
    );
  }

  private toReferencePrice(
    raw: RawReferencePrice,
    ageMs: number,
    stale: boolean,
    staleReason?: string,
  ): ReferencePrice {
    const value: ReferencePrice = {
      kind: 'reference',
      asset: raw.asset,
      priceUsd: raw.priceUsd,
      source: this.name,
      fetchedAt: new Date(raw.fetchedAt).toISOString(),
      ageMs,
      stale,
    };
    if (staleReason !== undefined) value.staleReason = staleReason;
    return value;
  }

  private toSeries(
    raw: RawHistoricalSeries,
    ageMs: number,
    stale: boolean,
    staleReason?: string,
  ): HistoricalSeries {
    const value: HistoricalSeries = {
      kind: 'reference',
      asset: raw.asset,
      range: raw.range,
      points: raw.points,
      source: this.name,
      fetchedAt: new Date(raw.fetchedAt).toISOString(),
      ageMs,
      stale,
    };
    if (staleReason !== undefined) value.staleReason = staleReason;
    return value;
  }
}
