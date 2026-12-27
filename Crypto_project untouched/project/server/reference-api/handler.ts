/**
 * Stage 8 follow-up — read-only HTTP boundary in front of the reference-data
 * adapter (server/market-data/).
 *
 * What this is: the server side of the browser -> function -> adapter ->
 * CoinGecko path. It reads the provider gate and the CoinGecko key from a
 * server-side environment, asks the adapter for a value, and hands back a
 * payload that is always tagged `kind: 'reference'` with its `ageMs`, `stale`
 * flag and the provider attribution.
 *
 * What this is NOT: it never reads or writes a database table, never uses a
 * service-role key (it has no Supabase client at all), never persists reference
 * data, and never turns a provider failure into a number. Every error keeps its
 * adapter error code and maps to a distinct, honest HTTP status.
 *
 * Reference prices are not exchange prices. Nothing here feeds the order book,
 * the matching engine, the ledger or balances; those remain the sole source of
 * execution prices, customer trades and liquidity.
 */
import type { Clock, Sleeper } from '../market-data/clock.ts';
import type { EnvLike } from '../market-data/config.ts';
import { createMarketDataProvider } from '../market-data/index.ts';
import type { ProviderBundle } from '../market-data/index.ts';
import type { RateLimiter } from '../market-data/rateLimit.ts';
import type { Transport } from '../market-data/transport.ts';
import {
  HISTORICAL_RANGES,
  SUPPORTED_ASSETS,
  isHistoricalRange,
  isSupportedAsset,
} from '../market-data/types.ts';
import type {
  Asset,
  Attribution,
  HistoricalRange,
  HistoricalSeries,
  MarketDataError,
  MarketDataErrorCode,
  ReferencePrice,
  Result,
} from '../market-data/types.ts';

/**
 * Honest status per adapter error code. Distinct on purpose: a caller (and a
 * proxy) can tell "not configured yet" from "we are being rate limited" from
 * "the provider is down".
 */
export const STATUS_FOR_ERROR_CODE: Record<MarketDataErrorCode, number> = {
  not_configured: 503,
  unsupported_asset: 400,
  unsupported_range: 400,
  unsupported_live: 501,
  rate_limited: 429,
  unavailable: 502,
  timeout: 504,
  invalid_response: 502,
};

/** HTTP-only codes this boundary can produce itself (never adapter codes). */
export type BoundaryErrorCode = 'unsupported_action' | 'method_not_allowed';

export const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Client-Info, Apikey',
};

export interface ReferenceHandlerDeps {
  /** Server-side environment. In the edge function this is the function env. */
  env?: EnvLike;
  /**
   * A provider already built for this environment. The edge function builds it
   * once per warm isolate and passes it in, so the adapter's TTL cache and rate
   * limiter survive between requests. Tests pass env + a stub transport instead.
   */
  bundle?: ProviderBundle;
  /** Injected in tests so no test can reach the network. */
  transport?: Transport;
  clock?: Clock;
  sleeper?: Sleeper;
  limiter?: RateLimiter;
  now?: () => number;
}

interface RequestLike {
  method: string;
  url: string;
}

/** Attribution shown with any payload that carries a CoinGecko value. */
type PayloadAttribution = Attribution | null;

function json(
  status: number,
  body: unknown,
  extraHeaders: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...CORS_HEADERS,
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...extraHeaders,
    },
  });
}

function errorResponse(error: MarketDataError, configured: boolean): Response {
  const status = STATUS_FOR_ERROR_CODE[error.code];
  const headers: Record<string, string> = {};
  if (error.retryAfterMs !== undefined) {
    headers['Retry-After'] = String(Math.max(1, Math.ceil(error.retryAfterMs / 1000)));
  }
  return json(
    status,
    {
      error: {
        code: error.code,
        message: error.message,
        ...(error.retryAfterMs !== undefined ? { retryAfterMs: error.retryAfterMs } : {}),
      },
      configured,
    },
    headers,
  );
}

function boundaryError(
  status: number,
  code: BoundaryErrorCode,
  message: string,
  headers: Record<string, string> = {},
): Response {
  return json(status, { error: { code, message } }, headers);
}

/** What this boundary actually answers, advertised on a 405 (RFC 9110 §15.5.6). */
export const ALLOWED_METHODS = 'GET, OPTIONS';

/**
 * 24h reference change, computed from the adapter's 1d series.
 *
 * The arithmetic is display-only (a percentage label next to a reference price).
 * It never touches a base-unit amount and is never used for execution.
 */
function change24hFromSeries(
  series: HistoricalSeries,
): { pct: number; from: string; to: string; ageMs: number; stale: boolean } | null {
  if (series.points.length < 2) return null;
  const first = Number(series.points[0].priceUsd);
  const last = Number(series.points[series.points.length - 1].priceUsd);
  if (!Number.isFinite(first) || !Number.isFinite(last) || first <= 0) return null;
  return {
    pct: ((last - first) / first) * 100,
    from: series.points[0].priceUsd,
    to: series.points[series.points.length - 1].priceUsd,
    ageMs: series.ageMs,
    stale: series.stale,
  };
}

function parseUrl(raw: string): URL {
  try {
    return new URL(raw);
  } catch {
    return new URL(raw, 'http://localhost');
  }
}

export async function handleReferenceRequest(
  request: RequestLike,
  deps: ReferenceHandlerDeps,
): Promise<Response> {
  const method = (request.method || 'GET').toUpperCase();
  if (method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }
  if (method !== 'GET') {
    return boundaryError(405, 'method_not_allowed', 'This endpoint is read-only: use GET.', {
      Allow: ALLOWED_METHODS,
    });
  }

  const url = parseUrl(request.url);
  const action = (url.searchParams.get('action') ?? 'overview').trim().toLowerCase();
  // Known actions this boundary implements, plus the one it knowingly does not
  // (live), so an unknown action and an unimplemented one stay distinguishable.
  const implementedActions: readonly string[] = ['overview', 'price', 'historical'];
  const knownActions: readonly string[] = [...implementedActions, 'live'];
  if (!knownActions.includes(action)) {
    return boundaryError(
      400,
      'unsupported_action',
      `Unknown action "${action}". Supported: overview, price, historical.`,
    );
  }

  const { provider, config } = deps.bundle ??
    createMarketDataProvider(deps.env ?? {}, {
      transport: deps.transport,
      clock: deps.clock,
      sleeper: deps.sleeper,
      limiter: deps.limiter,
    });
  const attribution: PayloadAttribution = provider.attribution;

  // A known action this boundary genuinely does not implement: no live stream is
  // contracted with the provider, so answer 501 Not Implemented rather than
  // inventing a stream or hiding behind "not configured".
  if (action === 'live') {
    return errorResponse(
      {
        code: 'unsupported_live',
        message:
          'Live streaming is not implemented. This endpoint serves snapshot reference data only (overview, price, historical).',
      },
      config.enabled,
    );
  }

  // Unconfigured: report it before any call is attempted. Zero network calls.
  if (!config.enabled) {
    return errorResponse(
      {
        code: 'not_configured',
        message:
          config.disabledReason ?? 'The market-data provider is not configured on the server.',
      },
      false,
    );
  }

  if (action === 'price') {
    const assetParam = url.searchParams.get('asset');
    if (!isSupportedAsset(assetParam)) {
      return errorResponse(
        {
          code: 'unsupported_asset',
          message: `"${assetParam ?? ''}" is not a supported reference asset (BTC/ETH/USDT/SOL only).`,
        },
        config.enabled,
      );
    }
    return priceResponse(provider.getReferencePrice(assetParam), attribution, config.enabled);
  }

  if (action === 'historical') {
    const assetParam = url.searchParams.get('asset');
    const rangeParam = url.searchParams.get('range');
    if (!isSupportedAsset(assetParam)) {
      return errorResponse(
        {
          code: 'unsupported_asset',
          message: `"${assetParam ?? ''}" is not a supported reference asset (BTC/ETH/USDT/SOL only).`,
        },
        config.enabled,
      );
    }
    if (!isHistoricalRange(rangeParam)) {
      return errorResponse(
        {
          code: 'unsupported_range',
          message: `"${rangeParam ?? ''}" is not a supported historical range (${HISTORICAL_RANGES.join('/')}).`,
        },
        config.enabled,
      );
    }
    return historicalResponse(
      provider.getHistorical(assetParam, rangeParam),
      attribution,
      config.enabled,
    );
  }

  return overviewResponse(
    SUPPORTED_ASSETS,
    {
      price: (asset) => provider.getReferencePrice(asset),
      historical: (asset, range) => provider.getHistorical(asset, range),
    },
    attribution,
    config.enabled,
    deps.now ?? (() => Date.now()),
  );
}

async function priceResponse(
  pending: Promise<Result<ReferencePrice>>,
  attribution: PayloadAttribution,
  configured: boolean,
): Promise<Response> {
  const result = await pending;
  if (!result.ok) return errorResponse(result.error, configured);
  return json(200, {
    ...result.data,
    kind: 'reference',
    attribution,
  });
}

async function historicalResponse(
  pending: Promise<Result<HistoricalSeries>>,
  attribution: PayloadAttribution,
  configured: boolean,
): Promise<Response> {
  const result = await pending;
  if (!result.ok) return errorResponse(result.error, configured);
  return json(200, {
    ...result.data,
    kind: 'reference',
    attribution,
  });
}

interface OverviewRow {
  asset: Asset;
  priceUsd: string | null;
  fetchedAt: string | null;
  ageMs: number | null;
  stale: boolean;
  staleReason?: string;
  change24h: { pct: number; from: string; to: string; ageMs: number; stale: boolean } | null;
  error: { code: MarketDataErrorCode; message: string } | null;
}

/**
 * The panel payload: every supported asset, each with its own honest outcome.
 * One asset failing never hides another asset's value, and a failure is never
 * rendered as a price.
 */
async function overviewResponse(
  assets: readonly Asset[],
  reader: {
    price: (asset: Asset) => Promise<Result<ReferencePrice>>;
    historical: (asset: Asset, range: HistoricalRange) => Promise<Result<HistoricalSeries>>;
  },
  attribution: PayloadAttribution,
  configured: boolean,
  now: () => number,
): Promise<Response> {
  const rows: OverviewRow[] = [];
  for (const asset of assets) {
    const price = await reader.price(asset);
    if (!price.ok) {
      rows.push({
        asset,
        priceUsd: null,
        fetchedAt: null,
        ageMs: null,
        stale: false,
        change24h: null,
        error: { code: price.error.code, message: price.error.message },
      });
      continue;
    }
    const data = price.data;
    const history = await reader.historical(asset, '1d');
    const row: OverviewRow = {
      asset,
      priceUsd: data.priceUsd,
      fetchedAt: data.fetchedAt,
      ageMs: data.ageMs,
      stale: data.stale,
      change24h: history.ok ? change24hFromSeries(history.data) : null,
      error: null,
    };
    if (data.staleReason !== undefined) row.staleReason = data.staleReason;
    rows.push(row);
  }

  const okRows = rows.filter((row) => row.error === null);
  if (okRows.length === 0) {
    const first = rows[0]?.error;
    return errorResponse(
      {
        code: first?.code ?? 'unavailable',
        message: first?.message ?? 'No reference asset could be read.',
      },
      configured,
    );
  }

  const ages = okRows
    .map((row) => row.ageMs)
    .filter((age): age is number => typeof age === 'number');
  return json(200, {
    kind: 'reference',
    generatedAt: new Date(now()).toISOString(),
    attribution,
    ageMs: ages.length > 0 ? Math.max(...ages) : null,
    stale: rows.some((row) => row.stale),
    assets: rows,
  });
}
