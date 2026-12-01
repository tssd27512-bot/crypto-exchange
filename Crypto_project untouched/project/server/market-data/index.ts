/**
 * Factory: environment -> provider. Server-side entry point.
 *
 * The gate defaults to off. `createMarketDataProvider(process.env)` with an
 * untouched environment returns the NoneProvider and makes no calls. Opting in
 * takes both MARKET_DATA_PROVIDER=coingecko and a COINGECKO_API_KEY; without the
 * key the CoinGecko provider still makes zero calls and reports
 * `not_configured` for everything.
 */
import { readMarketDataConfig } from './config';
import type { EnvLike, MarketDataConfig } from './config';
import { CoinGeckoProvider } from './coingeckoProvider';
import type { Clock, Sleeper } from './clock';
import { NoneProvider } from './noneProvider';
import type { RateLimiter } from './rateLimit';
import { HttpTransport } from './transport';
import type { Transport } from './transport';
import type { MarketDataProvider } from './types';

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

export * from './types';
export * from './config';
export { COINGECKO_ATTRIBUTION, COINGECKO_ATTRIBUTION_NOTE } from './attribution';
export { SUPPORTED_ASSETS, HISTORICAL_RANGES, isSupportedAsset, isHistoricalRange } from './types';
export { CoinGeckoProvider } from './coingeckoProvider';
export { NoneProvider } from './noneProvider';
export { CoinGeckoRestClient } from './restClient';
export { TtlCache } from './cache';
export { RateLimiter, TokenBucket, ConcurrencyLimiter } from './rateLimit';
export { HttpTransport } from './transport';
export type { Transport, HttpRequest, HttpResponse } from './transport';
export { WebSocketLiveFeed, LIVE_CAPABILITIES, liveCapabilityFor } from './liveFeed';
