/**
 * Client for the read-only `market-data-reference` edge function (stage 8
 * follow-up).
 *
 * These are CoinGecko REFERENCE prices, not GlobalTradeVX prices. They are
 * display-only: no order, trade, balance or ledger value on this exchange is
 * derived from them, and the order book stays the sole source of execution
 * prices. The panel that renders this data is visually separate from the
 * order-book section for exactly that reason.
 *
 * The CoinGecko key never appears here: the browser calls our function, the
 * function holds the key. A missing provider (MARKET_DATA_PROVIDER=none) comes
 * back as `status: 'unconfigured'` — never as a number.
 */
import { SUPABASE_ANON_KEY, SUPABASE_URL, missingSupabaseEnvVars } from './supabaseEnv';

export const REFERENCE_ASSETS = ['BTC', 'ETH', 'USDT', 'SOL'] as const;
export type ReferenceAsset = (typeof REFERENCE_ASSETS)[number];

/** Adapter error codes plus the codes this boundary/client can produce itself. */
export type ReferenceErrorCode =
  | 'not_configured'
  | 'unsupported_asset'
  | 'unsupported_range'
  | 'unsupported_live'
  | 'rate_limited'
  | 'unavailable'
  | 'timeout'
  | 'invalid_response'
  | 'unsupported_action'
  | 'method_not_allowed'
  | 'network';

export interface ReferenceAssetRow {
  asset: string;
  /** Decimal string from the provider, or null when this asset failed. */
  priceUsd: string | null;
  fetchedAt: string | null;
  ageMs: number | null;
  stale: boolean;
  staleReason?: string;
  /** 24h reference change in percent, or null when it is not available. */
  change24hPct: number | null;
  error: { code: ReferenceErrorCode; message: string } | null;
}

export type ReferenceOverview =
  | { status: 'ready'; assets: ReferenceAssetRow[]; stale: boolean; ageMs: number | null }
  | { status: 'unconfigured'; message: string }
  | { status: 'error'; code: ReferenceErrorCode; message: string; retryAfterMs?: number };

const REFERENCE_FUNCTION_PATH = '/functions/v1/market-data-reference';

export function referenceFunctionUrl(): string {
  return `${SUPABASE_URL}${REFERENCE_FUNCTION_PATH}?action=overview`;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null;
}

function mapRow(raw: unknown): ReferenceAssetRow | null {
  const row = asRecord(raw);
  if (!row || typeof row.asset !== 'string') return null;
  const error = asRecord(row.error);
  const change = asRecord(row.change24h);
  return {
    asset: row.asset,
    priceUsd: typeof row.priceUsd === 'string' ? row.priceUsd : null,
    fetchedAt: typeof row.fetchedAt === 'string' ? row.fetchedAt : null,
    ageMs: typeof row.ageMs === 'number' ? row.ageMs : null,
    stale: row.stale === true,
    ...(typeof row.staleReason === 'string' ? { staleReason: row.staleReason } : {}),
    change24hPct: change && typeof change.pct === 'number' ? change.pct : null,
    error:
      error && typeof error.code === 'string'
        ? { code: error.code as ReferenceErrorCode, message: String(error.message ?? '') }
        : null,
  };
}

/** Fetch the reference overview. Never throws for an honest backend failure. */
export async function fetchReferenceOverview(signal?: AbortSignal): Promise<ReferenceOverview> {
  const missing = missingSupabaseEnvVars();
  if (missing.length > 0) {
    return {
      status: 'unconfigured',
      message: `Reference data needs the backend URL and anon key (${missing.join(', ')} are missing from this build).`,
    };
  }

  let response: Response;
  try {
    response = await fetch(referenceFunctionUrl(), {
      method: 'GET',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
        apikey: SUPABASE_ANON_KEY,
      },
      signal,
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    return {
      status: 'error',
      code: 'network',
      message: 'The reference-data service could not be reached from this browser.',
    };
  }

  let payload: Record<string, unknown> | null = null;
  try {
    payload = asRecord(await response.json());
  } catch {
    payload = null;
  }

  if (!response.ok) {
    const error = payload ? asRecord(payload.error) : null;
    const code = (typeof error?.code === 'string' ? error.code : 'unavailable') as ReferenceErrorCode;
    const message =
      typeof error?.message === 'string'
        ? error.message
        : `The reference-data service answered HTTP ${response.status}.`;
    if (code === 'not_configured') return { status: 'unconfigured', message };
    const retryAfterMs = typeof error?.retryAfterMs === 'number' ? error.retryAfterMs : undefined;
    return { status: 'error', code, message, ...(retryAfterMs !== undefined ? { retryAfterMs } : {}) };
  }

  const rows = Array.isArray(payload?.assets)
    ? (payload.assets as unknown[]).map(mapRow).filter((row): row is ReferenceAssetRow => row !== null)
    : [];
  if (rows.length === 0) {
    return {
      status: 'error',
      code: 'invalid_response',
      message: 'The reference-data service returned no usable reference values.',
    };
  }

  return {
    status: 'ready',
    assets: rows,
    stale: payload?.stale === true || rows.some((row) => row.stale),
    ageMs: typeof payload?.ageMs === 'number' ? payload.ageMs : null,
  };
}
