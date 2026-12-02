/**
 * Stage 8 (prep) — configuration and feature gate.
 *
 * Everything here DEFAULTS OFF:
 *   MARKET_DATA_PROVIDER  default `none`  -> no provider, no network calls
 *   COINGECKO_API_KEY     unset          -> provider runs in `unconfigured` mode
 *
 * The API key is server-side only. This module reads `COINGECKO_API_KEY` and
 * never any `VITE_*` variable: a VITE_ variable is inlined into the client
 * bundle, so reading one here would publish the key to every visitor.
 */
import type { ProviderName } from './types.ts';

export type EnvLike = Record<string, string | undefined>;

export type ApiPlan = 'pro' | 'demo';

export interface MarketDataConfig {
  /** Gate value: `none` (default) or `coingecko`. */
  provider: ProviderName;
  /** True only when provider === 'coingecko' AND an API key is present. */
  enabled: boolean;
  /** Server-side key. Never logged, never returned in an error message. */
  apiKey: string | null;
  /** Base URL; overridable with COINGECKO_API_BASE. */
  apiBase: string;
  /** Which CoinGecko host/header pair the base URL belongs to. */
  apiPlan: ApiPlan;
  /** Per-request timeout. */
  timeoutMs: number;
  /** Extra attempts after the first one. */
  maxRetries: number;
  cacheTtlMs: {
    /** Reference price TTL. */
    price: number;
    /** Historical series TTL. */
    historical: number;
    /** How long past its TTL an entry may still be served, labelled stale. */
    staleGrace: number;
  };
  rateLimit: {
    /** Sustained request budget per minute (conservative default). */
    callsPerMinute: number;
    /** Burst size of the token bucket. */
    burst: number;
    /** Maximum in-flight requests. */
    maxConcurrent: number;
  };
  /** Why the provider is not enabled, or null when it is. */
  disabledReason: string | null;
}

export const DEFAULT_API_BASE_PRO = 'https://pro-api.coingecko.com/api/v3';
export const DEFAULT_API_BASE_DEMO = 'https://api.coingecko.com/api/v3';

/**
 * Conservative default request budget. The Analyst plan's published ceiling is
 * documented by CoinGecko on the operator's own plan page; this default is set
 * low so that a mis-set plan cannot hammer the API. The operator raises it with
 * COINGECKO_MAX_CALLS_PER_MINUTE after checking the plan's documented limit.
 */
export const DEFAULT_CALLS_PER_MINUTE = 30;
export const DEFAULT_BURST = 5;
export const DEFAULT_MAX_CONCURRENT = 2;
export const DEFAULT_TIMEOUT_MS = 8_000;
export const DEFAULT_MAX_RETRIES = 2;
export const DEFAULT_PRICE_TTL_MS = 30_000;
export const DEFAULT_HISTORICAL_TTL_MS = 300_000;
export const DEFAULT_STALE_GRACE_MS = 300_000;

function trimmed(value: string | undefined): string | null {
  if (typeof value !== 'string') return null;
  const t = value.trim();
  return t.length > 0 ? t : null;
}

function intFromEnv(env: EnvLike, name: string, fallback: number, min: number, max: number): number {
  const raw = trimmed(env[name]);
  if (raw === null) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) return fallback;
  return parsed;
}

/** Read the gate + CoinGecko settings from a server-side environment. */
export function readMarketDataConfig(env: EnvLike): MarketDataConfig {
  const rawProvider = (trimmed(env.MARKET_DATA_PROVIDER) ?? 'none').toLowerCase();
  const known = rawProvider === 'coingecko' || rawProvider === 'none';
  const provider: ProviderName = rawProvider === 'coingecko' ? 'coingecko' : 'none';

  const apiPlan: ApiPlan = (trimmed(env.COINGECKO_API_PLAN) ?? 'pro').toLowerCase() === 'demo'
    ? 'demo'
    : 'pro';
  const apiBase =
    trimmed(env.COINGECKO_API_BASE) ??
    (apiPlan === 'demo' ? DEFAULT_API_BASE_DEMO : DEFAULT_API_BASE_PRO);
  const apiKey = trimmed(env.COINGECKO_API_KEY);

  const enabled = provider === 'coingecko' && apiKey !== null;

  let disabledReason: string | null = null;
  if (!known) {
    disabledReason = `MARKET_DATA_PROVIDER is set to an unknown value; only "none" and "coingecko" are supported. Running with no provider.`;
  } else if (provider === 'none') {
    disabledReason = 'MARKET_DATA_PROVIDER is not set to "coingecko" (default: none).';
  } else if (apiKey === null) {
    disabledReason = 'COINGECKO_API_KEY is not configured on the server.';
  }

  const callsPerMinute = intFromEnv(env, 'COINGECKO_MAX_CALLS_PER_MINUTE', DEFAULT_CALLS_PER_MINUTE, 1, 6_000);
  const burst = Math.max(1, Math.min(callsPerMinute, intFromEnv(env, 'COINGECKO_MAX_BURST', DEFAULT_BURST, 1, 1_000)));

  return {
    provider,
    enabled,
    apiKey,
    apiBase,
    apiPlan,
    timeoutMs: intFromEnv(env, 'COINGECKO_TIMEOUT_MS', DEFAULT_TIMEOUT_MS, 500, 60_000),
    maxRetries: intFromEnv(env, 'COINGECKO_MAX_RETRIES', DEFAULT_MAX_RETRIES, 0, 5),
    cacheTtlMs: {
      price: intFromEnv(env, 'COINGECKO_PRICE_TTL_MS', DEFAULT_PRICE_TTL_MS, 1_000, 3_600_000),
      historical: intFromEnv(env, 'COINGECKO_HISTORICAL_TTL_MS', DEFAULT_HISTORICAL_TTL_MS, 1_000, 86_400_000),
      staleGrace: intFromEnv(env, 'COINGECKO_STALE_GRACE_MS', DEFAULT_STALE_GRACE_MS, 0, 86_400_000),
    },
    rateLimit: {
      callsPerMinute,
      burst,
      maxConcurrent: intFromEnv(env, 'COINGECKO_MAX_CONCURRENT', DEFAULT_MAX_CONCURRENT, 1, 32),
    },
    disabledReason,
  };
}

/** A copy of the config with the key replaced — safe to log or return. */
export function redactConfig(config: MarketDataConfig): Omit<MarketDataConfig, 'apiKey'> & {
  apiKey: '<redacted>' | null;
} {
  return { ...config, apiKey: config.apiKey === null ? null : '<redacted>' };
}
