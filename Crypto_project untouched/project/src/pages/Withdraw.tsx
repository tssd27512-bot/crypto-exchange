import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Building2, Bitcoin, ArrowRight, Wallet, ChevronDown,
  ArrowDownToLine, Loader2, AlertCircle, CheckCircle2, X,
} from 'lucide-react';
import DashboardLayout, { PageHeader } from '@/components/dashboard/DashboardLayout';
import {
  cancelMyWithdrawal,
  fetchAppMode,
  fetchAppSettings,
  fetchMyBalances,
  fetchMyWithdrawals,
  fetchWithdrawalNetworks,
  parseUnits,
  quoteWithdrawalFee,
  requestPaperWithdrawal,
  toApiFailure,
  units,
  useQuery,
  useRealtimeTable,
  type AppSettingsRow,
  type BalanceRow,
  type QueryResult,
  type WithdrawalNetworkRow,
  type WithdrawalRow,
} from '@/lib/api';
import { formatUnitsOrFallback, isValidDecimals } from '@/lib/precision';
import {
  canCancelWithdrawalRow,
  evaluatePaperWithdrawalEligibility,
  validatePaperWithdrawalInput,
} from '@/lib/withdrawalFlow';
import { EmptyState, ErrorBlock, InfoNote, LoadingBlock, UnavailableBlock } from '@/components/DataState';

type Method = 'bank' | 'crypto';

function createIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `paper-wd-${crypto.randomUUID()}`;
  }
  return `paper-wd-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export default function Withdraw() {
  const modeQuery = useQuery<string | null>('wd-mode', fetchAppMode);
  const settingsQuery = useQuery<AppSettingsRow | null>('wd-settings', fetchAppSettings);
  const balances = useQuery<BalanceRow[]>('wd-balances', fetchMyBalances);
  const networks = useQuery<WithdrawalNetworkRow[]>('wd-networks', fetchWithdrawalNetworks);
  const history = useQuery<WithdrawalRow[]>('wd-history', fetchMyWithdrawals);

  useRealtimeTable('withdrawal_requests', { onChange: history.reload });
  useRealtimeTable('balances', { onChange: balances.reload });

  const [method, setMethod] = useState<Method>('crypto');
  const [assetSymbol, setAssetSymbol] = useState<string | null>(null);
  const [networkName, setNetworkName] = useState<string | null>(null);
  const [coinDropdown, setCoinDropdown] = useState(false);
  const [amount, setAmount] = useState('');
  const [destinationAddress, setDestinationAddress] = useState('');
  const [fee, setFee] = useState<string | null>(null);
  const [feeError, setFeeError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitNotice, setSubmitNotice] = useState<string | null>(null);
  const idempotencyKeyRef = useRef<string | null>(null);

  const balanceRows = useMemo(
    () => (balances.state.status === 'ready' ? balances.state.data : []),
    [balances.state],
  );
  const networkRows = useMemo(
    () => (networks.state.status === 'ready' ? networks.state.data : []),
    [networks.state],
  );
  const appSettings = settingsQuery.state.status === 'ready' ? settingsQuery.state.data : null;
  const appMode = modeQuery.state.status === 'ready' ? modeQuery.state.data : null;

  const heldBalances = useMemo(
    () => balanceRows.filter((b) => units(b.total_units) > 0n || units(b.available_units) > 0n),
    [balanceRows],
  );
  const selected = useMemo(
    () => heldBalances.find((b) => b.symbol === assetSymbol) ?? heldBalances[0] ?? null,
    [heldBalances, assetSymbol],
  );

  const assetNetworks = useMemo(
    () => (selected ? networkRows.filter((n) => n.asset_id === selected.asset_id) : []),
    [networkRows, selected],
  );

  const selectedNetwork = useMemo(
    () =>
      assetNetworks.find((n) => n.network === networkName) ??
      assetNetworks.find((n) => n.withdrawal_enabled) ??
      assetNetworks[0] ??
      null,
    [assetNetworks, networkName],
  );

  const network = selectedNetwork?.network ?? null;
  const selectedDecimalsValid = selected ? isValidDecimals(selected.base_decimals) : false;
  const amountUnits =
    selected && selectedDecimalsValid ? parseUnits(amount || '0', selected.base_decimals) : null;

  // Reset idempotency key when the user intentionally edits form inputs.
  const clearDraftStatus = () => {
    idempotencyKeyRef.current = null;
    setSubmitError(null);
    setSubmitNotice(null);
  };

  useEffect(() => {
    setFee(null);
    setFeeError(null);
    if (!selected || !network || amountUnits === null || amountUnits === 0n) return;
    let cancelled = false;
    quoteWithdrawalFee(selected.symbol, network, amountUnits)
      .then((res) => {
        if (cancelled) return;
        setFee(res);
      })
      .catch((err) => {
        if (cancelled) return;
        setFeeError(toApiFailure(err).message);
      });
    return () => {
      cancelled = true;
    };
  }, [selected, network, amountUnits]);

  const eligibility = evaluatePaperWithdrawalEligibility({
    mode: appMode,
    settings: appSettings,
    network: selectedNetwork,
    assetDecimals: selected?.base_decimals,
  });

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitError(null);
    setSubmitNotice(null);

    if (!selected || !eligibility.enabled) {
      setSubmitError(eligibility.reason ?? 'Simulated paper withdrawals are currently disabled.');
      return;
    }

    const validation = validatePaperWithdrawalInput({
      amountText: amount,
      decimals: selected.base_decimals,
      network: selectedNetwork,
      destinationAddress,
      availableUnits: selected.available_units,
      feeUnits: fee,
    });
    if (!validation.ok) {
      setSubmitError(validation.error);
      return;
    }

    const idempotencyKey = idempotencyKeyRef.current ?? createIdempotencyKey();
    idempotencyKeyRef.current = idempotencyKey;

    setSubmitting(true);
    try {
      const result = await requestPaperWithdrawal({
        assetSymbol: selected.symbol,
        network: selectedNetwork!.network,
        amountUnits: validation.amountUnits,
        destinationAddress: validation.destinationAddress,
        idempotencyKey,
      });
      setSubmitNotice(
        result.existing
          ? `Returned existing simulated paper withdrawal request (${result.request_status}). No additional hold was placed.`
          : `Simulated paper withdrawal request created (${result.request_status}). Amount + fee are held in your paper ledger. No real funds were sent.`,
      );
      idempotencyKeyRef.current = null;
      setAmount('');
      setDestinationAddress('');
      setFee(null);
      history.reload();
      balances.reload();
    } catch (err) {
      setSubmitError(toApiFailure(err).message);
    } finally {
      setSubmitting(false);
    }
  };

  const hasFunds = heldBalances.length > 0;

  return (
    <DashboardLayout title="Withdraw">
      <PageHeader
        title="Simulated Withdrawals"
        subtitle="Paper-mode withdrawal requests — no real funds are sent or transferred"
      />

      <div className="max-w-2xl space-y-6">
        {/* Explicit simulation banner */}
        <div className="flex items-start gap-2.5 rounded-2xl bg-amber-50 dark:bg-amber-500/10 border border-amber-200/50 dark:border-amber-500/20 px-5 py-3.5">
          <AlertCircle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
          <div className="text-xs text-amber-800 dark:text-amber-200 leading-relaxed">
            <p className="font-semibold">Paper-Trading Simulation Only</p>
            <p className="mt-0.5">
              Real payouts and bank withdrawals are disabled (withdrawals_enabled = false). Submitting
              a request calls the paper-only <code className="font-mono">request_withdrawal</code> RPC
              to place a temporary hold in your simulated ledger. No real currency or crypto ever leaves.
              {appSettings
                ? ` Backend status: mode=${appSettings.mode}, withdrawals_enabled=${String(
                    appSettings.withdrawals_enabled ?? false,
                  )}, paper_withdrawals_enabled=${String(appSettings.paper_withdrawals_enabled ?? 'unknown')}.`
                : ''}
            </p>
          </div>
        </div>

        {/* Balance display */}
        <div className="rounded-2xl bg-gradient-to-br from-surface-light dark:from-surface-dark-2 to-surface-light-2 dark:to-surface-dark-3 border border-gray-200 dark:border-white/5 p-6 card-glow">
          <p className="text-sm text-gray-500 dark:text-gray-400 mb-1">Available Simulated Balance</p>
          {balances.state.status === 'loading' ? (
            <div className="flex items-center gap-2 text-gray-400">
              <Loader2 className="w-5 h-5 animate-spin" /> <span className="text-sm">Loading…</span>
            </div>
          ) : balances.state.status === 'unavailable' ? (
            <p className="text-sm text-gray-500 dark:text-gray-400">
              Not available yet — the exchange backend has not been deployed to this project.
            </p>
          ) : balances.state.status === 'error' ? (
            <p className="text-sm text-red-600 dark:text-red-400">Could not load your balances.</p>
          ) : selected ? (
            <div className="flex items-center gap-3 flex-wrap">
              <h3 className="text-3xl font-bold text-gray-900 dark:text-white">
                {formatUnitsOrFallback(selected.available_units, selected.base_decimals)}
              </h3>
              <span className="px-2.5 py-1 rounded-md text-xs font-medium bg-gray-100 dark:bg-white/5 text-gray-500 dark:text-gray-400">
                {selected.symbol}
              </span>
              {units(selected.locked_units) > 0n && (
                <span className="text-xs text-gray-500 dark:text-gray-400">
                  {formatUnitsOrFallback(selected.locked_units, selected.base_decimals)} locked
                </span>
              )}
            </div>
          ) : (
            <h3 className="text-3xl font-bold text-gray-900 dark:text-white">0</h3>
          )}
        </div>

        {!hasFunds ? (
          <div className="rounded-2xl bg-white dark:bg-surface-dark-2 border border-gray-200 dark:border-white/5 card-glow p-10 text-center">
            <div className="w-16 h-16 rounded-full bg-gray-100 dark:bg-white/5 flex items-center justify-center mx-auto mb-5">
              <Wallet className="w-8 h-8 text-gray-300 dark:text-gray-600" />
            </div>
            <h3 className="text-lg font-semibold text-gray-900 dark:text-white mb-2">
              No simulated balance available
            </h3>
            <p className="text-sm text-gray-500 dark:text-gray-400 mb-6">
              {balances.state.status === 'ready'
                ? 'Your paper account holds no balance yet, so there is nothing to submit a simulated withdrawal for.'
                : 'Your balances are not available yet — the exchange backend has not been deployed to this project.'}
            </p>
            <Link
              to="/deposit"
              className="inline-flex items-center gap-2 px-6 py-3 text-sm font-semibold text-white bg-gradient-to-r from-brand-600 to-brand-700 rounded-xl hover:from-brand-500 hover:to-brand-600 transition-all glow-purple"
            >
              <ArrowDownToLine className="w-4 h-4" />
              View Simulated Deposits
            </Link>
          </div>
        ) : (
          <div className="rounded-2xl bg-white dark:bg-surface-dark-2 border border-gray-200 dark:border-white/5 card-glow p-6">
            {/* Method tabs */}
            <div className="flex gap-1 p-1 rounded-xl bg-gray-100 dark:bg-white/5 mb-6">
              <button
                type="button"
                onClick={() => setMethod('bank')}
                className={`flex-1 flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium rounded-lg transition-all ${
                  method === 'bank'
                    ? 'bg-white dark:bg-surface-dark-3 text-brand-700 dark:text-brand-300 shadow-sm'
                    : 'text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200'
                }`}
              >
                <Building2 className="w-4 h-4" />
                Bank Transfer (Disabled)
              </button>
              <button
                type="button"
                onClick={() => setMethod('crypto')}
                className={`flex-1 flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium rounded-lg transition-all ${
                  method === 'crypto'
                    ? 'bg-white dark:bg-surface-dark-3 text-brand-700 dark:text-brand-300 shadow-sm'
                    : 'text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200'
                }`}
              >
                <Bitcoin className="w-4 h-4" />
                Simulated Crypto Request
              </button>
            </div>

            {method === 'bank' ? (
              <EmptyState
                icon={<Building2 className="w-6 h-6 text-gray-300 dark:text-gray-600" />}
                title="Bank withdrawals are disabled"
                description="No fiat payout provider is configured in this paper-trading demo."
              />
            ) : (
              <form onSubmit={handleSubmit} className="space-y-5">
                {submitNotice && (
                  <div className="flex items-start gap-2 rounded-xl bg-green-50 dark:bg-green-500/10 border border-green-200/40 dark:border-green-500/20 px-4 py-3">
                    <CheckCircle2 className="w-4 h-4 text-green-600 dark:text-green-400 shrink-0 mt-0.5" />
                    <span className="text-xs text-green-700 dark:text-green-300 leading-relaxed">
                      {submitNotice}
                    </span>
                  </div>
                )}

                {submitError && (
                  <div className="flex items-start gap-2 rounded-xl bg-red-50 dark:bg-red-500/10 border border-red-200/40 dark:border-red-500/20 px-4 py-3">
                    <AlertCircle className="w-4 h-4 text-red-600 dark:text-red-400 shrink-0 mt-0.5" />
                    <span className="text-xs text-red-700 dark:text-red-300 leading-relaxed">
                      {submitError}
                    </span>
                  </div>
                )}

                {/* Asset */}
                <div>
                  <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1.5">
                    Simulated Asset
                  </label>
                  <div className="relative">
                    <button
                      type="button"
                      onClick={() => setCoinDropdown(!coinDropdown)}
                      className="w-full flex items-center justify-between px-4 py-3 text-sm rounded-xl bg-gray-50 dark:bg-surface-dark-3 border border-gray-200 dark:border-white/10 text-gray-900 dark:text-white hover:border-brand-500 dark:hover:border-brand-600 transition-all"
                    >
                      <span className="flex items-center gap-2">
                        <span className="font-semibold">{selected?.symbol}</span>
                        <span className="text-gray-500 dark:text-gray-400">
                          {formatUnitsOrFallback(selected?.available_units, selected?.base_decimals)} available
                        </span>
                      </span>
                      <ChevronDown className="w-4 h-4 text-gray-400" />
                    </button>
                    {coinDropdown && (
                      <div className="absolute top-full left-0 right-0 mt-1 rounded-xl bg-white dark:bg-surface-dark-3 border border-gray-200 dark:border-white/10 shadow-xl overflow-hidden z-10">
                        {heldBalances.map((b) => (
                          <button
                            key={b.asset_id}
                            type="button"
                            onClick={() => {
                              setAssetSymbol(b.symbol);
                              setNetworkName(null);
                              clearDraftStatus();
                              setCoinDropdown(false);
                            }}
                            className="w-full flex items-center gap-3 px-4 py-2.5 text-sm text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-white/5 transition-colors text-left"
                          >
                            <span className="font-semibold w-12">{b.symbol}</span>
                            <span className="text-gray-500 dark:text-gray-400">
                              {formatUnitsOrFallback(b.available_units, b.base_decimals)} available
                            </span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </div>

                {/* Network selection */}
                {assetNetworks.length > 0 && (
                  <div>
                    <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1.5">
                      Simulated Network
                    </label>
                    <select
                      value={network ?? ''}
                      onChange={(e) => {
                        setNetworkName(e.target.value);
                        clearDraftStatus();
                      }}
                      className="w-full px-4 py-3 text-sm rounded-xl bg-gray-50 dark:bg-surface-dark-3 border border-gray-200 dark:border-white/10 text-gray-900 dark:text-white focus:outline-none focus:border-brand-500 dark:focus:border-brand-600 focus:ring-2 focus:ring-brand-500/20 transition-all"
                    >
                      {assetNetworks.map((n) => (
                        <option key={`${n.asset_id}-${n.network}`} value={n.network}>
                          {n.network}
                          {!n.withdrawal_enabled ? ' (disabled)' : ''}
                          {n.requires_memo ? ' (memo required — unsupported)' : ''}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                {/* Amount */}
                <div>
                  <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1.5">
                    Simulated Amount
                  </label>
                  <div className="relative">
                    <input
                      type="text"
                      inputMode="decimal"
                      value={amount}
                      onChange={(e) => {
                        setAmount(e.target.value);
                        clearDraftStatus();
                      }}
                      placeholder="0.00"
                      className="w-full pl-4 pr-20 py-3 text-sm rounded-xl bg-gray-50 dark:bg-surface-dark-3 border border-gray-200 dark:border-white/10 text-gray-900 dark:text-white placeholder-gray-400 dark:placeholder-gray-500 focus:outline-none focus:border-brand-500 dark:focus:border-brand-600 focus:ring-2 focus:ring-brand-500/20 transition-all"
                    />
                    <button
                      type="button"
                      disabled={!selectedDecimalsValid}
                      onClick={() => {
                        if (!selected || !selectedDecimalsValid) return;
                        setAmount(formatUnitsOrFallback(selected.available_units, selected.base_decimals, selected.base_decimals, ''));
                        clearDraftStatus();
                      }}
                      className="absolute right-3 top-1/2 -translate-y-1/2 px-2.5 py-1 text-xs font-semibold text-brand-600 dark:text-brand-400 bg-brand-50 dark:bg-brand-950/40 rounded-md hover:bg-brand-100 dark:hover:bg-brand-950/60 transition-colors disabled:opacity-40"
                    >
                      Max
                    </button>
                  </div>
                  {selected && selectedDecimalsValid && amount !== '' && amountUnits === null && (
                    <p className="text-[11px] text-amber-600 dark:text-amber-400 mt-1">
                      Enter a decimal amount with at most {selected.base_decimals} decimals.
                    </p>
                  )}
                </div>

                {/* Network + limits + fee */}
                <div className="rounded-xl bg-gray-50 dark:bg-surface-dark-3 px-4 py-3 text-xs text-gray-500 dark:text-gray-400 space-y-1">
                  <div className="flex justify-between">
                    <span>Network</span>
                    <span className="font-semibold text-gray-900 dark:text-white">
                      {network ?? (networks.state.status === 'ready' ? 'none configured' : '—')}
                    </span>
                  </div>
                  {selectedNetwork && selected && (
                    <div className="flex justify-between">
                      <span>Paper limits</span>
                      <span className="font-semibold text-gray-900 dark:text-white">
                        {formatUnitsOrFallback(selectedNetwork.min_withdrawal_units, selected.base_decimals)} –{' '}
                        {formatUnitsOrFallback(selectedNetwork.max_withdrawal_units, selected.base_decimals)}{' '}
                        {selected.symbol}
                      </span>
                    </div>
                  )}
                  <div className="flex justify-between">
                    <span>Simulated fee (engine quote)</span>
                    <span className="font-semibold text-gray-900 dark:text-white">
                      {feeError
                        ? 'unavailable'
                        : fee !== null && selected
                        ? `${formatUnitsOrFallback(fee, selected.base_decimals)} ${selected.symbol}`
                        : '—'}
                    </span>
                  </div>
                </div>

                <div>
                  <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1.5">
                    Simulated Destination Reference (not verified or sent)
                  </label>
                  <input
                    type="text"
                    value={destinationAddress}
                    onChange={(e) => {
                      setDestinationAddress(e.target.value);
                      clearDraftStatus();
                    }}
                    placeholder="e.g. paper-demo-wallet-01 (4-200 chars, no spaces)"
                    className="w-full px-4 py-3 text-sm rounded-xl bg-gray-50 dark:bg-surface-dark-3 border border-gray-200 dark:border-white/10 text-gray-900 dark:text-white placeholder-gray-400 dark:placeholder-gray-500 focus:outline-none focus:border-brand-500 dark:focus:border-brand-600 focus:ring-2 focus:ring-brand-500/20 transition-all font-mono"
                  />
                </div>

                <button
                  type="submit"
                  disabled={!eligibility.enabled || submitting}
                  className="w-full inline-flex items-center justify-center gap-2 px-6 py-3.5 text-sm font-semibold text-white bg-gradient-to-r from-brand-600 to-brand-700 rounded-xl hover:from-brand-500 hover:to-brand-600 transition-all glow-purple disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
                  {submitting ? 'Submitting Simulated Request…' : 'Submit Simulated Withdrawal Request'}
                  {!submitting && <ArrowRight className="w-4 h-4" />}
                </button>

                {!eligibility.enabled && (
                  <div className="flex items-start gap-2 rounded-xl bg-amber-50 dark:bg-amber-500/10 border border-amber-200/40 dark:border-amber-500/20 px-4 py-3">
                    <AlertCircle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                    <p className="text-xs text-amber-700 dark:text-amber-300 leading-relaxed">
                      {eligibility.reason}
                    </p>
                  </div>
                )}
              </form>
            )}
          </div>
        )}

        <WithdrawalHistory
          history={history}
          balances={balanceRows}
          onCancelled={() => {
            history.reload();
            balances.reload();
          }}
        />

        <InfoNote>
          A paper request via <code className="font-mono">request_withdrawal</code> immediately holds
          amount + fee inside your simulated ledger (<code className="font-mono">available → locked</code>)
          and enters <code className="font-mono">pending</code>. You can cancel a pending paper
          request below via <code className="font-mono">cancel_my_withdrawal</code> to release the hold.
          No real funds are ever sent.
        </InfoNote>
      </div>
    </DashboardLayout>
  );
}

function WithdrawalHistory({
  history,
  balances,
  onCancelled,
}: {
  history: QueryResult<WithdrawalRow[]>;
  balances: BalanceRow[];
  onCancelled: () => void;
}) {
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);

  const rows = history.state.status === 'ready' ? history.state.data : [];
  const assetFor = (assetId: string) => balances.find((b) => b.asset_id === assetId);

  const handleCancel = async (row: WithdrawalRow) => {
    setActionError(null);
    setActionNotice(null);
    setBusyId(row.id);
    try {
      const res = await cancelMyWithdrawal(row.id);
      const asset = assetFor(row.asset_id);
      const releasedDisplay = formatUnitsOrFallback(res.released_units, asset?.base_decimals);
      setActionNotice(
        `Cancelled simulated request (${res.request_status}). Released ${releasedDisplay}${
          asset ? ` ${asset.symbol}` : ''
        } back to available paper balance.`,
      );
      setConfirmId(null);
      onCancelled();
    } catch (err) {
      setActionError(toApiFailure(err).message);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="rounded-2xl bg-white dark:bg-surface-dark-2 border border-gray-200 dark:border-white/5 card-glow p-6">
      <h3 className="text-sm font-semibold text-gray-900 dark:text-white mb-4">
        Your Simulated Withdrawals
      </h3>

      {actionNotice && (
        <div className="mb-3 flex items-start gap-2 rounded-xl bg-green-50 dark:bg-green-500/10 border border-green-200/40 dark:border-green-500/20 px-3 py-2.5">
          <CheckCircle2 className="w-4 h-4 text-green-600 dark:text-green-400 shrink-0 mt-0.5" />
          <span className="text-xs text-green-700 dark:text-green-300">{actionNotice}</span>
        </div>
      )}
      {actionError && (
        <div className="mb-3 flex items-start gap-2 rounded-xl bg-red-50 dark:bg-red-500/10 border border-red-200/40 dark:border-red-500/20 px-3 py-2.5">
          <AlertCircle className="w-4 h-4 text-red-600 dark:text-red-400 shrink-0 mt-0.5" />
          <span className="text-xs text-red-700 dark:text-red-300">{actionError}</span>
        </div>
      )}

      {history.state.status === 'loading' ? (
        <LoadingBlock label="Loading withdrawals…" compact />
      ) : history.state.status === 'unavailable' ? (
        <UnavailableBlock failure={history.state.failure} onRetry={history.reload} compact />
      ) : history.state.status === 'error' ? (
        <ErrorBlock failure={history.state.failure} onRetry={history.reload} compact />
      ) : rows.length === 0 ? (
        <EmptyState
          title="No simulated withdrawals yet"
          description="Paper withdrawal requests recorded against your account will appear here with their status."
          compact
        />
      ) : (
        <div className="space-y-2">
          {rows.map((w) => {
            const asset = assetFor(w.asset_id);
            const canCancel = canCancelWithdrawalRow(w);
            const confirming = confirmId === w.id;
            return (
              <div
                key={w.id}
                className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl bg-gray-50 dark:bg-surface-dark-3 border border-gray-100 dark:border-white/5 px-3 py-2.5"
              >
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-gray-900 dark:text-white">
                    {formatUnitsOrFallback(w.amount_units, asset?.base_decimals)} {asset?.symbol ?? '—'} ·{' '}
                    {w.network} · <span className="text-amber-600 dark:text-amber-400">{w.environment}</span>
                  </p>
                  <p className="text-[11px] text-gray-500 dark:text-gray-400 truncate font-mono">
                    {w.destination_address}
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <div className="text-right">
                    <p className="text-[11px] font-medium text-gray-700 dark:text-gray-300">{w.status}</p>
                    <p className="text-[11px] text-gray-400 dark:text-gray-500">
                      {new Date(w.requested_at).toLocaleDateString()}
                    </p>
                  </div>
                  {canCancel && !confirming && (
                    <button
                      type="button"
                      onClick={() => setConfirmId(w.id)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-medium rounded-lg bg-white dark:bg-white/5 border border-gray-200 dark:border-white/10 text-gray-600 dark:text-gray-300 hover:border-red-300 dark:hover:border-red-500/40 hover:text-red-600 dark:hover:text-red-400 transition-colors"
                    >
                      <X className="w-3 h-3" />
                      Cancel
                    </button>
                  )}
                  {canCancel && confirming && (
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={busyId === w.id}
                        onClick={() => handleCancel(w)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-semibold rounded-lg bg-red-600 text-white hover:bg-red-700 transition-colors disabled:opacity-50"
                      >
                        {busyId === w.id ? <Loader2 className="w-3 h-3 animate-spin" /> : null}
                        Confirm
                      </button>
                      <button
                        type="button"
                        disabled={busyId === w.id}
                        onClick={() => setConfirmId(null)}
                        className="px-2 py-1.5 text-[11px] font-medium rounded-lg bg-white dark:bg-white/5 border border-gray-200 dark:border-white/10 text-gray-600 dark:text-gray-300"
                      >
                        Keep
                      </button>
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
