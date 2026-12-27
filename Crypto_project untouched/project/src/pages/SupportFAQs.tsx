import { useState } from 'react';
import { ChevronDown, MessageCircle, LifeBuoy, Info } from 'lucide-react';
import DashboardLayout, { PageHeader } from '@/components/dashboard/DashboardLayout';
import { InfoNote } from '@/components/DataState';

const faqs = [
  {
    q: 'Is GlobalTradeVX a real exchange or a simulation?',
    a: 'GlobalTradeVX is exclusively a paper-trading simulation for demonstration purposes. All balances, orders, fills, deposits, and withdrawals represent simulated integer ledger units with no real-money value.',
  },
  {
    q: 'Can I deposit real money, cards, or cryptocurrency?',
    a: 'No. Real deposits are disabled (deposits_enabled = false), and no bank transfer, card processor, custody wallet, or blockchain watcher is connected. The Deposit page only shows configured paper-ledger metadata and deposit history.',
  },
  {
    q: 'How do simulated withdrawals work?',
    a: 'Real payouts and bank withdrawals are disabled (withdrawals_enabled = false). When paper withdrawals are enabled in the backend (mode = paper and paper_withdrawals_enabled = true) on a supported network, you can submit a simulated request that places a temporary hold in the paper ledger. No real funds ever leave the platform, and pending requests can be cancelled to release the hold.',
  },
  {
    q: 'How are simulated trading fees calculated?',
    a: 'Each configured market stores its own maker and taker fee rates (in basis points) in the exchange backend. Fees are computed in integer base units against simulated paper balances only — no real money is charged.',
  },
  {
    q: 'Do I need to complete KYC or submit identity documents?',
    a: 'No. Identity verification is inactive in this paper-trading demo, and no government IDs, proof of address, or sensitive personal documents are requested or collected.',
  },
  {
    q: 'Are referral bonuses or earnings active?',
    a: 'No. Referral codes, bonus payouts, and earnings programs are disabled in this simulation. Nothing on this site generates real financial returns.',
  },
  {
    q: 'How does support chat work?',
    a: 'When the Supabase backend is configured and you are signed in, the chat button in the bottom-right corner opens an authenticated support thread backed by row-level security and Realtime updates. There is no 24/7 live call center or guaranteed response SLA.',
  },
];

export default function SupportFAQs() {
  const [openIdx, setOpenIdx] = useState<number | null>(0);

  return (
    <DashboardLayout title="Support">
      <PageHeader
        title="Support & FAQs"
        subtitle="How this paper-trading simulation works and what is disabled"
      />

      <div className="max-w-3xl space-y-6">
        <InfoNote>
          <span className="inline-flex items-center gap-1.5">
            <Info className="w-3.5 h-3.5 shrink-0" />
            Paper-trading demo only: simulated balances and transactions carry no monetary value and
            cannot be redeemed for real currency or cryptocurrency.
          </span>
        </InfoNote>

        {/* Support card */}
        <div className="rounded-2xl bg-gradient-to-br from-brand-700 to-brand-800 p-6 text-white">
          <div className="w-10 h-10 rounded-xl bg-white/10 flex items-center justify-center mb-3">
            <MessageCircle className="w-5 h-5" />
          </div>
          <h3 className="text-base font-semibold mb-1">Authenticated Support Chat</h3>
          <p className="text-sm text-brand-100 mb-3">
            Use the chat button in the bottom-right corner to open a message thread when the
            exchange backend is configured.
          </p>
          <p className="text-xs text-brand-200">
            Demo environment — no 24/7 live support desk or external email SLA is active.
          </p>
        </div>

        {/* FAQ accordion */}
        <div className="rounded-2xl bg-white dark:bg-surface-dark-2 border border-gray-200 dark:border-white/5 card-glow overflow-hidden">
          <div className="flex items-center gap-2 px-6 py-4 border-b border-gray-200 dark:border-white/5">
            <LifeBuoy className="w-5 h-5 text-brand-600 dark:text-brand-400" />
            <h3 className="text-lg font-semibold text-gray-900 dark:text-white">
              Frequently Asked Questions
            </h3>
          </div>

          <div className="divide-y divide-gray-100 dark:divide-white/5">
            {faqs.map((faq, i) => (
              <div key={faq.q}>
                <button
                  onClick={() => setOpenIdx(openIdx === i ? null : i)}
                  className="w-full flex items-center justify-between px-6 py-4 text-left hover:bg-gray-50 dark:hover:bg-white/5 transition-colors"
                >
                  <span className="text-sm font-medium text-gray-900 dark:text-white">{faq.q}</span>
                  <ChevronDown
                    className={`w-5 h-5 text-gray-400 shrink-0 transition-transform ${
                      openIdx === i ? 'rotate-180' : ''
                    }`}
                  />
                </button>
                {openIdx === i && (
                  <div className="px-6 pb-4">
                    <p className="text-sm text-gray-500 dark:text-gray-400 leading-relaxed">
                      {faq.a}
                    </p>
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      </div>
    </DashboardLayout>
  );
}
