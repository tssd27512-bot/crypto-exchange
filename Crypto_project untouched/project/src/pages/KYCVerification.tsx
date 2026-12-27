import { Clock, Check, Info, ShieldCheck, Ban, Lock } from 'lucide-react';
import DashboardLayout, { PageHeader } from '@/components/dashboard/DashboardLayout';
import {
  fetchKycLevels,
  fetchMyKycStatus,
  useQuery,
  type KycLevelRow,
  type KycStatusRow,
} from '@/lib/api';
import { ErrorBlock, InfoNote, LoadingBlock, UnavailableBlock } from '@/components/DataState';

export default function KYCVerification() {
  const status = useQuery<KycStatusRow | null>('kyc-status', fetchMyKycStatus);
  const levels = useQuery<KycLevelRow[]>('kyc-levels', fetchKycLevels);

  const currentLevel = status.state.status === 'ready' ? status.state.data?.level ?? null : null;
  const levelRows = levels.state.status === 'ready' ? levels.state.data : [];
  const currentLevelName =
    currentLevel !== null
      ? levelRows.find((l) => l.level === currentLevel)?.name ?? `level ${currentLevel}`
      : null;

  return (
    <DashboardLayout title="KYC Verification">
      <PageHeader
        title="KYC Verification"
        subtitle="Inactive in this paper-trading demo — no identity documents are collected"
      />

      <div className="max-w-2xl space-y-6">
        {/* Paper-demo inactive notice */}
        <div className="rounded-2xl bg-white dark:bg-surface-dark-2 border border-gray-200 dark:border-white/5 card-glow p-6">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-xl bg-amber-50 dark:bg-amber-500/10 flex items-center justify-center shrink-0">
              <Ban className="w-5 h-5 text-amber-600 dark:text-amber-400" />
            </div>
            <div>
              <p className="text-sm font-semibold text-gray-900 dark:text-white mb-1">
                Identity verification is not active in this paper-trading demo
              </p>
              <p className="text-xs text-gray-500 dark:text-gray-400 leading-relaxed">
                This application runs exclusively as a paper-trading simulation with no real-money
                deposits, withdrawals, or custody. No government ID, proof of address, or sensitive
                personal information is required, accepted, or collected here. Submission is
                intentionally disabled.
              </p>
            </div>
          </div>
        </div>

        {/* Read-only backend status */}
        {status.state.status === 'loading' ? (
          <LoadingBlock label="Reading account verification tier…" compact />
        ) : status.state.status === 'unavailable' ? (
          <UnavailableBlock failure={status.state.failure} onRetry={status.reload} compact />
        ) : status.state.status === 'error' ? (
          <ErrorBlock failure={status.state.failure} onRetry={status.reload} compact />
        ) : (
          <div className="flex items-center gap-3 rounded-2xl bg-white dark:bg-surface-dark-2 border border-gray-200 dark:border-white/5 card-glow p-5">
            <div
              className={`w-10 h-10 rounded-xl flex items-center justify-center ${
                currentLevel && currentLevel > 0
                  ? 'bg-green-50 dark:bg-green-500/10'
                  : 'bg-yellow-50 dark:bg-yellow-500/10'
              }`}
            >
              {currentLevel && currentLevel > 0 ? (
                <Check className="w-5 h-5 text-green-500" />
              ) : (
                <Clock className="w-5 h-5 text-yellow-500" />
              )}
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="text-sm font-semibold text-gray-900 dark:text-white capitalize">
                  {currentLevelName ?? 'Unverified (demo default)'}
                </span>
                <span
                  className={`px-2 py-0.5 rounded-md text-xs font-medium border ${
                    currentLevel && currentLevel > 0
                      ? 'bg-green-50 dark:bg-green-500/10 text-green-600 dark:text-green-400 border-green-200/40 dark:border-green-500/20'
                      : 'bg-yellow-50 dark:bg-yellow-500/10 text-yellow-600 dark:text-yellow-400 border-yellow-200/40 dark:border-yellow-500/20'
                  }`}
                >
                  {currentLevel === null ? 'no status' : `level ${currentLevel}`}
                </span>
              </div>
              <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">
                {status.state.data?.provider
                  ? `Recorded source: ${status.state.data.provider}`
                  : 'No verification provider is connected in this demo.'}
                {status.state.data?.updated_at
                  ? ` · updated ${new Date(status.state.data.updated_at).toLocaleDateString()}`
                  : ''}
              </p>
            </div>
          </div>
        )}

        {/* Reference tier list */}
        <div className="rounded-2xl bg-white dark:bg-surface-dark-2 border border-gray-200 dark:border-white/5 card-glow p-6">
          <h3 className="text-sm font-semibold text-gray-900 dark:text-white mb-1">
            Schema reference tiers (read-only)
          </h3>
          <p className="text-xs text-gray-500 dark:text-gray-400 mb-4">
            Displayed from backend metadata only. Paper trading does not require completing any
            verification tier.
          </p>
          {levels.state.status === 'unavailable' ? (
            <UnavailableBlock failure={levels.state.failure} onRetry={levels.reload} compact />
          ) : levels.state.status === 'loading' ? (
            <LoadingBlock label="Loading tier definitions…" compact />
          ) : levels.state.status === 'error' ? (
            <ErrorBlock failure={levels.state.failure} onRetry={levels.reload} compact />
          ) : (
            <div className="space-y-2">
              {levelRows.map((l) => {
                const reached = currentLevel !== null && l.level <= currentLevel;
                return (
                  <div
                    key={l.level}
                    className="flex items-start gap-3 rounded-xl bg-gray-50 dark:bg-surface-dark-3 border border-gray-100 dark:border-white/5 px-4 py-3"
                  >
                    <div
                      className={`w-7 h-7 rounded-full flex items-center justify-center shrink-0 ${
                        reached ? 'bg-green-500 text-white' : 'bg-gray-200 dark:bg-white/10 text-gray-400'
                      }`}
                    >
                      {reached ? <Check className="w-4 h-4" /> : <Lock className="w-3.5 h-3.5" />}
                    </div>
                    <div>
                      <p className="text-sm font-medium text-gray-900 dark:text-white capitalize">
                        {l.name}
                      </p>
                      <p className="text-xs text-gray-500 dark:text-gray-400">{l.description}</p>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Data minimization note */}
        <div className="flex items-start gap-3 rounded-2xl bg-white dark:bg-surface-dark-2 border border-gray-200 dark:border-white/5 p-5">
          <ShieldCheck className="w-5 h-5 text-brand-600 dark:text-brand-400 shrink-0 mt-0.5" />
          <div>
            <p className="text-sm font-medium text-gray-900 dark:text-white mb-1">
              No personal identity documents stored
            </p>
            <p className="text-xs text-gray-500 dark:text-gray-400 leading-relaxed">
              The exchange schema stores no identity documents and enforces a denylist guard that
              rejects personal-data fields. Client KYC submission is intentionally kept inactive in
              this demonstration.
            </p>
          </div>
        </div>

        <InfoNote>
          <span className="inline-flex items-center gap-1.5">
            <Info className="w-3.5 h-3.5 shrink-0" />
            Read-only view: nothing on this page collects documents or calls submit_my_kyc.
          </span>
        </InfoNote>
      </div>
    </DashboardLayout>
  );
}
