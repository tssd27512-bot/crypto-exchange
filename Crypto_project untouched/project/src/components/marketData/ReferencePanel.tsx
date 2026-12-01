/**
 * Stage 8 follow-up — CoinGecko reference-price panel.
 *
 * Deliberately a separate, visually distinct block from the order-book section
 * on MarketOverview: these are third-party REFERENCE prices, never exchange
 * prices. Nothing here is used for execution, and the panel never renders a
 * number it was not given — an unavailable provider is shown as unavailable.
 *
 * The attribution is mounted exactly here, with the values, as CoinGecko's
 * terms require (src/components/marketData/CoinGeckoAttribution.tsx).
 */
import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import CoinGeckoAttribution from './CoinGeckoAttribution';
import { LoadingBlock, RetryButton } from '@/components/DataState';
import {
  fetchReferenceOverview,
  type ReferenceAssetRow,
  type ReferenceErrorCode,
  type ReferenceOverview,
} from '@/lib/referenceData';

type PanelState = { phase: 'loading' } | { phase: 'done'; data: ReferenceOverview };

/**
 * One honest headline per error code. The switch has no default on purpose: a
 * new code in the union fails the type check instead of silently falling back
 * to a generic message.
 */
function errorHeadline(code: ReferenceErrorCode): string {
  switch (code) {
    case 'not_configured':
      return 'Reference data not configured yet';
    case 'rate_limited':
      return 'Reference provider is rate limiting requests';
    case 'unavailable':
      return 'Reference provider is unavailable';
    case 'timeout':
      return 'Reference provider did not answer in time';
    case 'invalid_response':
      return 'Reference provider returned an unreadable response';
    case 'network':
      return 'Reference service could not be reached';
    case 'unsupported_asset':
    case 'unsupported_range':
    case 'unsupported_live':
    case 'unsupported_action':
    case 'method_not_allowed':
      return 'Reference data request was rejected';
  }
}

/** Display-only formatting of a reference price. Never used in money math. */
function formatPriceUsd(value: string): string {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return value;
  const fractionDigits = parsed >= 1 ? 2 : 6;
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: parsed >= 1 ? 2 : 0,
    maximumFractionDigits: fractionDigits,
  }).format(parsed);
}

function formatAge(ageMs: number | null): string {
  if (ageMs === null) return '—';
  const seconds = Math.max(0, Math.round(ageMs / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  return `${Math.round(minutes / 60)}h ago`;
}

function Freshness({ row }: { row: ReferenceAssetRow }) {
  if (row.error) {
    return <span className="text-xs text-amber-600 dark:text-amber-400">Unavailable</span>;
  }
  if (row.stale) {
    return (
      <span className="inline-flex items-center gap-1 text-xs font-medium text-amber-600 dark:text-amber-400">
        <AlertTriangle className="w-3.5 h-3.5" />
        stale · {formatAge(row.ageMs)}
      </span>
    );
  }
  return <span className="text-xs text-gray-400 dark:text-gray-500">{formatAge(row.ageMs)}</span>;
}

export default function ReferencePanel() {
  const [state, setState] = useState<PanelState>({ phase: 'loading' });
  const [nonce, setNonce] = useState(0);
  const reload = useCallback(() => setNonce((n) => n + 1), []);

  useEffect(() => {
    const controller = new AbortController();
    setState({ phase: 'loading' });
    fetchReferenceOverview(controller.signal)
      .then((data) => setState({ phase: 'done', data }))
      .catch(() => {
        if (controller.signal.aborted) return;
        setState({
          phase: 'done',
          data: {
            status: 'error',
            code: 'network',
            message: 'The reference-data service could not be reached from this browser.',
          },
        });
      });
    return () => controller.abort();
  }, [nonce]);

  const data = state.phase === 'done' ? state.data : null;
  const ready = data?.status === 'ready' ? data : null;

  return (
    <section className="mt-6" aria-label="CoinGecko reference prices">
      <div className="rounded-2xl border border-dashed border-gray-300 dark:border-white/10 bg-gray-50/70 dark:bg-surface-dark-2/70 card-glow overflow-hidden">
        <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3 p-6 pb-4">
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="text-lg font-semibold text-gray-900 dark:text-white">Reference Prices</h3>
              <span className="text-[10px] uppercase tracking-wider font-semibold px-2 py-0.5 rounded-full bg-gray-200 dark:bg-white/10 text-gray-600 dark:text-gray-300">
                CoinGecko · reference only
              </span>
            </div>
            <p className="text-xs text-gray-500 dark:text-gray-400 mt-1 max-w-2xl">
              CoinGecko reference — not GlobalTradeVX prices. Shown for orientation only; every trade on
              this exchange executes against its own order book, never at these values.
            </p>
          </div>
          {ready && (
            <button
              onClick={reload}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg bg-white dark:bg-white/5 border border-gray-200 dark:border-white/10 text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-white/10 transition-colors shrink-0"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Refresh
            </button>
          )}
        </div>

        {state.phase === 'loading' ? (
          <div className="px-6 pb-6">
            <LoadingBlock label="Loading reference prices…" compact />
          </div>
        ) : data?.status === 'unconfigured' ? (
          <div className="px-6 pb-6">
            <div className="rounded-xl bg-white dark:bg-surface-dark-2 border border-gray-200 dark:border-white/5 p-5 flex flex-col items-center text-center gap-2">
              <div className="w-11 h-11 rounded-full bg-gray-100 dark:bg-white/5 flex items-center justify-center">
                <AlertTriangle className="w-5 h-5 text-gray-400 dark:text-gray-500" />
              </div>
              <p className="text-sm font-medium text-gray-900 dark:text-white">
                {errorHeadline('not_configured')}
              </p>
              <p className="text-xs text-gray-500 dark:text-gray-400 max-w-md">{data.message}</p>
              <p className="text-[11px] text-gray-400 dark:text-gray-500 max-w-md">
                Nothing is shown rather than an invented price. The order-book prices above are
                unaffected.
              </p>
            </div>
          </div>
        ) : data?.status === 'error' ? (
          <div className="px-6 pb-6">
            <div className="rounded-xl bg-white dark:bg-surface-dark-2 border border-gray-200 dark:border-white/5 p-5 flex flex-col items-center text-center gap-2">
              <div className="w-11 h-11 rounded-full bg-amber-50 dark:bg-amber-500/10 flex items-center justify-center">
                <AlertTriangle className="w-5 h-5 text-amber-500" />
              </div>
              <p className="text-sm font-medium text-gray-900 dark:text-white">{errorHeadline(data.code)}</p>
              <p className="text-xs text-gray-500 dark:text-gray-400 max-w-md">{data.message}</p>
              {data.retryAfterMs !== undefined && (
                <p className="text-[11px] text-gray-400 dark:text-gray-500">
                  Try again in about {Math.max(1, Math.ceil(data.retryAfterMs / 1000))}s.
                </p>
              )}
              <RetryButton onClick={reload} />
            </div>
          </div>
        ) : ready ? (
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead>
                <tr className="border-y border-gray-200 dark:border-white/5">
                  {['Asset', 'Reference price (USD)', '24h reference change', 'Freshness'].map((h, i) => (
                    <th
                      key={h}
                      className={`px-6 py-3 text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wider ${
                        i === 0 ? 'text-left' : 'text-right'
                      }`}
                    >
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {ready.assets.map((row) => (
                  <tr
                    key={row.asset}
                    className="border-b border-gray-100 dark:border-white/5 last:border-0 hover:bg-white/60 dark:hover:bg-white/5 transition-colors"
                  >
                    <td className="px-6 py-3.5">
                      <div className="flex items-center gap-3">
                        <span className="w-8 h-8 rounded-full bg-gray-200 dark:bg-white/10 flex items-center justify-center text-[10px] font-bold text-gray-600 dark:text-gray-300 shrink-0">
                          {row.asset[0]}
                        </span>
                        <div>
                          <div className="text-sm font-semibold text-gray-900 dark:text-white">{row.asset}</div>
                          <div className="text-[11px] text-gray-400 dark:text-gray-500">reference only</div>
                        </div>
                      </div>
                    </td>
                    <td className="px-6 py-3.5 text-right text-sm font-semibold text-gray-900 dark:text-white">
                      {row.priceUsd === null ? (
                        <span className="text-xs font-normal text-amber-600 dark:text-amber-400">
                          Unavailable{row.error ? ` · ${row.error.code}` : ''}
                        </span>
                      ) : (
                        formatPriceUsd(row.priceUsd)
                      )}
                    </td>
                    <td className="px-6 py-3.5 text-right">
                      {row.change24hPct === null ? (
                        <span className="text-sm text-gray-400 dark:text-gray-600">—</span>
                      ) : (
                        <span
                          className={`text-sm font-medium ${
                            row.change24hPct >= 0
                              ? 'text-green-600 dark:text-green-400'
                              : 'text-red-600 dark:text-red-400'
                          }`}
                        >
                          {row.change24hPct >= 0 ? '+' : ''}
                          {row.change24hPct.toFixed(2)}%
                        </span>
                      )}
                    </td>
                    <td className="px-6 py-3.5 text-right">
                      <Freshness row={row} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="px-6 py-4 border-t border-gray-200 dark:border-white/5">
              <CoinGeckoAttribution withNote />
            </div>
          </div>
        ) : null}
      </div>
    </section>
  );
}
