import { Gift, Info, Ban } from 'lucide-react';
import DashboardLayout, { PageHeader } from '@/components/dashboard/DashboardLayout';
import { InfoNote } from '@/components/DataState';

export default function InviteEarn() {
  return (
    <DashboardLayout title="Invite & Earn">
      <PageHeader
        title="Invite & Earn"
        subtitle="Referral program status for this paper-trading demonstration"
      />

      <div className="max-w-2xl space-y-6">
        <div className="rounded-2xl bg-white dark:bg-surface-dark-2 border border-gray-200 dark:border-white/5 card-glow p-6">
          <div className="flex items-start gap-4">
            <div className="w-12 h-12 rounded-xl bg-brand-50 dark:bg-brand-950/40 flex items-center justify-center shrink-0">
              <Gift className="w-6 h-6 text-brand-600 dark:text-brand-400" />
            </div>
            <div>
              <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-gray-100 dark:bg-white/5 border border-gray-200 dark:border-white/10 text-xs font-medium text-gray-600 dark:text-gray-300 mb-3">
                <Ban className="w-3.5 h-3.5" />
                Not active in paper-trading demo
              </div>
              <h3 className="text-lg font-semibold text-gray-900 dark:text-white mb-2">
                Referral rewards are disabled
              </h3>
              <p className="text-sm text-gray-500 dark:text-gray-400 leading-relaxed">
                This application is a paper-trading simulation. No referral codes, invite links,
                cash bonuses, or commission payouts are issued or tracked here, and no real-money
                rewards can be earned.
              </p>
            </div>
          </div>
        </div>

        <InfoNote>
          <span className="inline-flex items-center gap-1.5">
            <Info className="w-3.5 h-3.5 shrink-0" />
            Placeholder referral codes and reward claims from the original template have been
            removed so this page accurately reflects the paper-only backend.
          </span>
        </InfoNote>
      </div>
    </DashboardLayout>
  );
}
