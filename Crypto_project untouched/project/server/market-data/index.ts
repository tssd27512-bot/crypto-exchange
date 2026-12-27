/**
 * Factory: environment -> provider. Server-side entry point.
 *
 * The gate defaults to off. `createMarketDataProvider(process.env)` with an
 * untouched environment returns the NoneProvider and makes no calls. Opting in
 * takes both MARKET_DATA_PROVIDER=coingecko and a COINGECKO_API_KEY; without the
 * key the CoinGecko provider still makes zero calls and reports
 * `not_configured` for everything.
 */
import { readMarketDataConfig } from './config.ts';
import type { EnvLike, MarketDataConfig } from './config.ts';
import { CoinGeckoProvider } from './coingeckoProvider.ts';
import type { Clock, Sleeper } from './clock.ts';
import { NoneProvider } from './noneProvider.ts';
import type { RateLimiter } from './rateLimit.ts';
import { HttpTransport } from './transport.ts';
import type { Transport } from './transport.ts';
import type { MarketDataProvider } from './types.ts';

export interface ProviderFactoryDeps {
  transport?: Transport;
  clock?: Clock;
  sleeper?: Sleeper;
  limiter?: RateLimiter;
}

export interface ProviderBundle {
  provider: MarketDataProvider;
  config: MarketDataConfig;
}

/** Build the provider for this environment. Never opens a socket or a call. */
export function createMarketDataProvider(
  env: EnvLike,
  deps: ProviderFactoryDeps = {},
): ProviderBundle {
  const config = readMarketDataConfig(env);
  if (config.provider === 'none') {
    return {
      provider: new NoneProvider(
        config.disabledReason ?? 'Market data provider is disabled (MARKET_DATA_PROVIDER=none).',
      ),
      config,
    };
  }
  return {
    provider: new CoinGeckoProvider({
      config,
      transport: deps.transport ?? new HttpTransport(),
      clock: deps.clock,
      sleeper: deps.sleeper,
      limiter: deps.limiter,
    }),
    config,
  };
}

export * from './types.ts';
export * from './config.ts';
export { COINGECKO_ATTRIBUTION, COINGECKO_ATTRIBUTION_NOTE } from './attribution.ts';
export { SUPPORTED_ASSETS, HISTORICAL_RANGES, isSupportedAsset, isHistoricalRange } from './types.ts';
export { CoinGeckoProvider } from './coingeckoProvider.ts';
export { NoneProvider } from './noneProvider.ts';
export { CoinGeckoRestClient } from './restClient.ts';
export { TtlCache } from './cache.ts';
export { RateLimiter, TokenBucket, ConcurrencyLimiter } from './rateLimit.ts';
export { HttpTransport } from './transport.ts';
export type { Transport, HttpRequest, HttpResponse } from './transport.ts';
export { WebSocketLiveFeed, LIVE_CAPABILITIES, liveCapabilityFor } from './liveFeed.ts';
