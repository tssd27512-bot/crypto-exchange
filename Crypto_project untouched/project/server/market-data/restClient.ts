/**
 * Typed CoinGecko REST client — reference prices and historical series for
 * BTC/ETH/USDT/SOL only.
 *
 * Behaviour, all of it exercised by the unit tests with a stub transport:
 *  - Unconfigured (no key) -> `not_configured`, and the transport is never called.
 *  - Rate limited by our own bucket -> `rate_limited` with a retry hint.
 *  - 429 -> `rate_limited` (honouring Retry-After), 5xx / network -> retried with
 *    exponential backoff, then `unavailable`, timeout -> `timeout`,
 *    unparseable body -> `invalid_response`.
 *
 * No financial arithmetic happens here: CoinGecko values are reference data and
 * are passed through as decimal strings. Execution prices come only from the
 * exchange's own order book.
 */
import { COINGECKO_ASSET_IDS, RANGE_DAYS } from './assets.ts';
import type { Clock, Sleeper } from './clock.ts';
import { systemClock, systemSleeper } from './clock.ts';
import type { MarketDataConfig } from './config.ts';
import { RateLimiter } from './rateLimit.ts';
import type { Transport } from './transport.ts';
import { HttpTimeoutError } from './transport.ts';
import type {
  Asset,
  HistoricalPoint,
  HistoricalRange,
  MarketDataError,
  Result,
} from './types.ts';
import { err, ok } from './types.ts';

export interface RawReferencePrice {
  asset: Asset;
  priceUsd: string;
  /** Unix epoch milliseconds reported by the provider, when it says. */
  providerUpdatedAt: number | null;
  /** Unix epoch milliseconds of when this client received the value. */
  fetchedAt: number;
}

export interface RawHistoricalSeries {
  asset: Asset;
  range: HistoricalRange;
  points: HistoricalPoint[];
  fetchedAt: number;
}

export interface RestClientDeps {
  config: MarketDataConfig;
  transport: Transport;
  clock?: Clock;
  sleeper?: Sleeper;
  limiter?: RateLimiter;
}

const KEY_HEADER: Record<MarketDataConfig['apiPlan'], string> = {
  pro: 'x-cg-pro-api-key',
  demo: 'x-cg-demo-api-key',
};

function backoffMs(attempt: number): number {
  // 250ms, 500ms, 1s, ... capped at 4s. Deterministic: tests inject a sleeper.
  return Math.min(4_000, 250 * 2 ** (attempt - 1));
}

function decimalString(value: unknown): string | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return String(value);
  }
  if (typeof value === 'string' && /^\d+(\.\d+)?$/.test(value.trim())) {
    const trimmed = value.trim();
    return Number.parseFloat(trimmed) > 0 ? trimmed : null;
  }
  return null;
}

export class CoinGeckoRestClient {
  private readonly config: MarketDataConfig;
  private readonly transport: Transport;
  private readonly clock: Clock;
  private readonly sleeper: Sleeper;
  readonly limiter: RateLimiter;

  constructor(deps: RestClientDeps) {
    this.config = deps.config;
    this.transport = deps.transport;
    this.clock = deps.clock ?? systemClock;
    this.sleeper = deps.sleeper ?? systemSleeper;
    this.limiter =
      deps.limiter ??
      new RateLimiter({
        callsPerMinute: this.config.rateLimit.callsPerMinute,
        burst: this.config.rateLimit.burst,
        clock: this.clock,
      });
  }

  /** Headers for a request. The key never appears anywhere but here. */
  private headers(): Record<string, string> {
    const headers: Record<string, string> = { accept: 'application/json' };
    if (this.config.apiKey !== null) headers[KEY_HEADER[this.config.apiPlan]] = this.config.apiKey;
    return headers;
  }

  private buildUrl(path: string): string {
    return `${this.config.apiBase.replace(/\/+$/, '')}${path}`;
  }

  private notConfigured<T>(): Result<T> {
    return err<T>(
      'not_configured',
      this.config.disabledReason ?? 'The market-data provider is not configured on the server.',
    );
  }

  private mapStatus(response: { status: number; headers: Record<string, string> }): MarketDataError {
    if (response.status === 429) {
      const retryAfter = Number.parseInt(response.headers['retry-after'] ?? '', 10);
      const retryAfterMs = Number.isFinite(retryAfter) ? Math.max(0, retryAfter) * 1000 : undefined;
      return {
        code: 'rate_limited',
        message: 'CoinGecko rate limit reached; reference data is paused until the limit resets.',
        ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
      };
    }
    if (response.status >= 500) {
      return { code: 'unavailable', message: `CoinGecko returned HTTP ${response.status}.` };
    }
    if (response.status === 401 || response.status === 403) {
      return {
        code: 'unavailable',
        message: `CoinGecko rejected the configured API key (HTTP ${response.status}). Check COINGECKO_API_KEY and COINGECKO_API_PLAN.`,
      };
    }
    if (response.status === 404) {
      return { code: 'unavailable', message: 'CoinGecko did not recognise the requested resource.' };
    }
    return { code: 'invalid_response', message: `Unexpected HTTP ${response.status} from CoinGecko.` };
  }

  private async request<T>(
    path: string,
    parse: (body: unknown) => T | null,
  ): Promise<Result<T>> {
    if (!this.config.enabled) return this.notConfigured<T>();

    const url = this.buildUrl(path);
    let lastError: MarketDataError = {
      code: 'unavailable',
      message: 'CoinGecko request failed without a response.',
    };

    for (let attempt = 0; attempt <= this.config.maxRetries; attempt += 1) {
      if (attempt > 0) await this.sleeper.sleep(backoffMs(attempt));

      if (!this.limiter.tryAcquire()) {
        return err<T>(
          'rate_limited',
          'The configured request budget for reference data is exhausted; try again shortly.',
          this.limiter.msUntilAvailable(),
        );
      }

      let response;
      try {
        response = await this.transport.send({
          url,
          method: 'GET',
          headers: this.headers(),
          timeoutMs: this.config.timeoutMs,
        });
      } catch (error) {
        if (error instanceof HttpTimeoutError) {
          lastError = {
            code: 'timeout',
            message: `CoinGecko did not answer within ${error.timeoutMs}ms.`,
          };
        } else {
          lastError = { code: 'unavailable', message: 'CoinGecko could not be reached.' };
        }
        continue;
      }

      if (response.status === 200) {
        let parsed: T | null = null;
        try {
          parsed = parse(response.body);
        } catch {
          parsed = null;
        }
        if (parsed === null) {
          return err<T>('invalid_response', 'CoinGecko returned a body this adapter cannot parse.');
        }
        return ok(parsed);
      }

      const mapped = this.mapStatus(response);
      if (mapped.code === 'rate_limited') return err<T>(mapped.code, mapped.message, mapped.retryAfterMs);
      if (mapped.code === 'unavailable') {
        lastError = mapped;
        continue;
      }
      return err<T>(mapped.code, mapped.message);
    }

    return err<T>(lastError.code, lastError.message, lastError.retryAfterMs);
  }

  async getReferencePrice(asset: Asset): Promise<Result<RawReferencePrice>> {
    const id = COINGECKO_ASSET_IDS[asset];
    if (id === undefined) {
      return err<RawReferencePrice>('unsupported_asset', `${asset} is not a supported reference asset.`);
    }
    const path = `/simple/price?ids=${encodeURIComponent(id)}&vs_currencies=usd&include_last_updated_at=true`;
    const result = await this.request<RawReferencePrice>(path, (body) => {
      if (typeof body !== 'object' || body === null) return null;
      const entry = (body as Record<string, unknown>)[id];
      if (typeof entry !== 'object' || entry === null) return null;
      const price = decimalString((entry as Record<string, unknown>).usd);
      if (price === null) return null;
      const updatedRaw = (entry as Record<string, unknown>).last_updated_at;
      const providerUpdatedAt =
        typeof updatedRaw === 'number' && Number.isFinite(updatedRaw) ? updatedRaw * 1000 : null;
      return { asset, priceUsd: price, providerUpdatedAt, fetchedAt: this.clock.now() };
    });
    return result;
  }

  async getHistorical(asset: Asset, range: HistoricalRange): Promise<Result<RawHistoricalSeries>> {
    const id = COINGECKO_ASSET_IDS[asset];
    if (id === undefined) {
      return err<RawHistoricalSeries>('unsupported_asset', `${asset} is not a supported reference asset.`);
    }
    const days = RANGE_DAYS[range];
    if (days === undefined) {
      return err<RawHistoricalSeries>('unsupported_range', `${range} is not a supported historical range.`);
    }
    const path = `/coins/${encodeURIComponent(id)}/market_chart?vs_currency=usd&days=${days}`;
    return this.request<RawHistoricalSeries>(path, (body) => {
      if (typeof body !== 'object' || body === null) return null;
      const prices = (body as Record<string, unknown>).prices;
      if (!Array.isArray(prices)) return null;
      const points: HistoricalPoint[] = [];
      for (const row of prices) {
        if (!Array.isArray(row) || row.length < 2) continue;
        const t = row[0];
        const price = decimalString(row[1]);
        if (typeof t !== 'number' || !Number.isFinite(t) || price === null) continue;
        points.push({ t, priceUsd: price });
      }
      if (points.length === 0) return null;
      return { asset, range, points, fetchedAt: this.clock.now() };
    });
  }
}
