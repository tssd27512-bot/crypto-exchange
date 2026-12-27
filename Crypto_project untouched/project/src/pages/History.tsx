import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { History as HistoryIcon } from 'lucide-react';
import DashboardLayout, { PageHeader } from '@/components/dashboard/DashboardLayout';
import {
  fetchAssets,
  fetchMarkets,
  fetchMyDeposits,
  fetchMyLedger,
  fetchMyOrders,
  fetchMyTrades,
  fetchMyWithdrawals,
  units,
  useQuery,
  type AssetRow,
  type DepositRow,
  type LedgerTransactionRow,
  type MarketRow,
  type OrderRow,
  type QueryResult,
  type TradeRow,
  type WithdrawalRow,
} from '@/lib/api';
import { formatUnitsOrFallback } from '@/lib/precision';
import { EmptyState, ErrorBlock, InfoNote, LoadingBlock, UnavailableBlock } from '@/components/DataState';

type Tab = 'orders' | 'trades' | 'ledger' | 'deposits' | 'withdrawals';

const TABS: { key: Tab; label: string }[] = [
  { key: 'orders', label: 'Orders' },
  { key: 'trades', label: 'Trades' },
  { key: 'ledger', label: 'Ledger' },
  { key: 'deposits', label: 'Deposits' },
  { key: 'withdrawals', label: 'Withdrawals' },
];

export default function History() {
  const [tab, setTab] = useState<Tab>('orders');
  const orders = useQuery<OrderRow[]>('hist-orders', fetchMyOrders);
  const trades = useQuery<TradeRow[]>('hist-trades', fetchMyTrades);
  const ledger = useQuery<LedgerTransactionRow[]>('hist-ledger', fetchMyLedger);
  const deposits = useQuery<DepositRow[]>('hist-deposits', fetchMyDeposits);
  const withdrawals = useQuery<WithdrawalRow[]>('hist-withdrawals', fetchMyWithdrawals);
  const markets = useQuery<MarketRow[]>('hist-markets', fetchMarkets);
  const assets = useQuery<AssetRow[]>('hist-assets', fetchAssets);

  const marketById = useMemo(
    () => new Map((markets.state.status === 'ready' ? markets.state.data : []).map((m) => [m.market_id, m])),
    [markets.state],
  );
  const assetById = useMemo(
    () => new Map((assets.state.status === 'ready' ? assets.state.data : []).map((a) => [a.id, a])),
    [assets.state],
  );

  return (
    <DashboardLayout title="History">
      <PageHeader
        title="History"
        subtitle="Simulated paper-trading records read from the exchange backend"
      />

      <div className="max-w-4xl space-y-6">
        <div className="flex flex-wrap gap-1 p-1 rounded-xl bg-gray-100 dark:bg-white/5 w-fit">
          {TABS.map((t) => (
            <button
              key={t.key}
              onClick={() => setTab(t.key)}
              className={`px-4 py-1.5 text-sm font-medium rounded-lg transition-all ${
                tab === t.key
                  ? 'bg-white dark:bg-surface-dark-3 text-brand-700 dark:text-brand-300 shadow-sm'
                  : 'text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div className="rounded-2xl bg-white dark:bg-surface-dark-2 border border-gray-200 dark:border-white/5 card-glow p-6">
          {tab === 'orders' && (
            <Rows
              query={orders}
              empty="No orders yet"
              emptyDesc="Simulated orders you place appear here with their final status."
              render={(rows: OrderRow[]) =>
                rows.map((o) => {
                  const m = marketById.get(o.market_id);
                  const qtyDisplay = formatUnitsOrFallback(o.qty_units, m?.base_decimals, 8);
                  const priceDisplay = o.price_units
                    ? formatUnitsOrFallback(o.price_units, m?.price_scale, 8)
                    : 'market';
                  const filledDisplay = formatUnitsOrFallback(o.filled_qty_units, m?.base_decimals, 8);
                  return (
                    <Row
                      key={o.id}
                      title={`${o.side.toUpperCase()} ${qtyDisplay}${m ? ` ${m.base_symbol}` : ''} @ ${priceDisplay}`}
                      subtitle={`${m ? `${m.market_symbol} · ` : 'missing market metadata · '}${o.type} · ${o.time_in_force} · ${
                        o.environment
                      } · filled ${filledDisplay}${
                        o.cancel_reason ? ` · ${o.cancel_reason}` : ''
                      }${o.reject_reason ? ` · ${o.reject_reason}` : ''}`}
                      right={o.status}
                      when={o.created_at}
                    />
                  );
                })
              }
            />
          )}

          {tab === 'trades' && (
            <Rows
              query={trades}
              empty="No trades yet"
              emptyDesc="Simulated fills against your orders are recorded here by the matching engine."
              render={(rows: TradeRow[]) =>
                rows.map((t) => {
                  const m = marketById.get(t.market_id);
                  const qtyDisplay = formatUnitsOrFallback(t.qty_units, m?.base_decimals, 8);
                  const priceDisplay = formatUnitsOrFallback(t.price_units, m?.price_scale, 8);
                  const quoteDisplay = formatUnitsOrFallback(t.quote_units, m?.quote_decimals, 2);
                  const feeDisplay = formatUnitsOrFallback(
                    units(t.taker_fee_units) + units(t.maker_fee_units),
                    m?.quote_decimals,
                    8,
                  );
                  return (
                    <Row
                      key={t.id}
                      title={`${qtyDisplay}${m ? ` ${m.base_symbol}` : ''} @ ${priceDisplay}`}
                      subtitle={`${m ? `${m.market_symbol} · ` : 'missing market metadata · '}quote ${quoteDisplay}${
                        m ? ` ${m.quote_symbol}` : ''
                      } · fees ${feeDisplay}`}
                      right="filled"
                      when={t.created_at}
                    />
                  );
                })
              }
            />
          )}

          {tab === 'ledger' && (
            <Rows
              query={ledger}
              empty="No ledger entries yet"
              emptyDesc="The append-only paper ledger records every simulated balance movement."
              render={(rows: LedgerTransactionRow[]) =>
                rows.map((l) => (
                  <Row
                    key={l.id}
                    title={l.type}
                    subtitle={`${l.environment} · ${l.description ?? 'no description'}`}
                    right={l.reference_type ?? ''}
                    when={l.created_at}
                  />
                ))
              }
            />
          )}

          {tab === 'deposits' && (
            <Rows
              query={deposits}
              empty="No simulated deposits yet"
              emptyDesc="Simulated deposit records appear here once recorded in the paper ledger."
              render={(rows: DepositRow[]) =>
                rows.map((d) => {
                  const asset = assetById.get(d.asset_id);
                  const amountDisplay = formatUnitsOrFallback(d.amount_units, asset?.base_decimals, 8);
                  return (
                    <Row
                      key={d.id}
                      title={`${amountDisplay}${asset ? ` ${asset.symbol}` : ''} · ${d.network}`}
                      subtitle={`${asset ? '' : 'missing asset metadata · '}confirmations ${d.confirmations}/${d.required_confirmations} · ${d.environment}`}
                      right={d.status}
                      when={d.detected_at}
                    />
                  );
                })
              }
            />
          )}

          {tab === 'withdrawals' && (
            <Rows
              query={withdrawals}
              empty="No simulated withdrawals yet"
              emptyDesc="Paper withdrawal requests appear here with their status."
              render={(rows: WithdrawalRow[]) =>
                rows.map((w) => {
                  const asset = assetById.get(w.asset_id);
                  const amountDisplay = formatUnitsOrFallback(w.amount_units, asset?.base_decimals, 8);
                  return (
                    <Row
                      key={w.id}
                      title={`${amountDisplay}${asset ? ` ${asset.symbol}` : ''} · ${w.network}`}
                      subtitle={`${asset ? '' : 'missing asset metadata · '}${w.destination_address}`}
                      right={w.status}
                      when={w.requested_at}
                    />
                  );
                })
              }
            />
          )}
        </div>

        <InfoNote>
          History is read-only and comes from the paper-trading backend. Amounts with missing
          decimal metadata display "—" instead of assuming a default precision.
        </InfoNote>

        <Link
          to="/dashboard"
          className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold text-gray-700 dark:text-gray-200 bg-white dark:bg-white/5 border border-gray-200 dark:border-white/10 rounded-xl hover:border-brand-300 dark:hover:border-brand-600/50 transition-all"
        >
          Back to Dashboard
        </Link>
      </div>
    </DashboardLayout>
  );
}

function Rows<T>({
  query,
  empty,
  emptyDesc,
  render,
}: {
  query: QueryResult<T[]>;
  empty: string;
  emptyDesc: string;
  render: (rows: T[]) => React.ReactNode;
}) {
  if (query.state.status === 'loading') return <LoadingBlock label="Loading…" compact />;
  if (query.state.status === 'unavailable')
    return <UnavailableBlock failure={query.state.failure} onRetry={query.reload} compact />;
  if (query.state.status === 'error')
    return <ErrorBlock failure={query.state.failure} onRetry={query.reload} compact />;
  const rows = query.state.data;
  if (rows.length === 0) return <EmptyState title={empty} description={emptyDesc} icon={<HistoryIcon className="w-6 h-6 text-gray-300 dark:text-gray-600" />} compact />;
  return <div className="space-y-2">{render(rows)}</div>;
}

function Row({
  title,
  subtitle,
  right,
  when,
}: {
  title: string;
  subtitle: string;
  right: string;
  when: string;
}) {
  return (
    <div className="flex items-center justify-between gap-3 rounded-xl bg-gray-50 dark:bg-surface-dark-3 border border-gray-100 dark:border-white/5 px-3 py-2.5">
      <div className="min-w-0">
        <p className="text-xs font-semibold text-gray-900 dark:text-white">{title}</p>
        <p className="text-[11px] text-gray-500 dark:text-gray-400 truncate">{subtitle}</p>
      </div>
      <div className="text-right shrink-0">
        <p className="text-[11px] font-medium text-gray-700 dark:text-gray-300">{right}</p>
        <p className="text-[11px] text-gray-400 dark:text-gray-500">{new Date(when).toLocaleString()}</p>
      </div>
    </div>
  );
}
