import { useState } from 'react';
import { ChevronDown, MessageCircle, LifeBuoy, Mail } from 'lucide-react';
import DashboardLayout, { PageHeader } from '@/components/dashboard/DashboardLayout';

const faqs = [
  {
    q: 'How do I deposit funds into my account?',
    a: 'Deposits are disabled while the platform is in development, so no deposit method is live and no deposit times are quoted. The Deposit page explains the current state.',
  },
  {
    q: 'What are the trading fees?',
    a: 'Trading fees have not been set yet. No fee schedule is published or advertised at this stage, and nothing is charged because live trading is disabled.',
  },
  {
    q: 'How long do withdrawals take?',
    a: 'Withdrawals are disabled while the platform is in development, so no withdrawal is processed and no processing times are quoted.',
  },
  {
    q: 'Is my account secure?',
    a: 'The platform is still in development. Multi-factor authentication is implemented, but no independent security audit has been completed and no customer funds are held. Nothing here is a guarantee until it is finished and verified.',
  },
  {
    q: 'What is KYC and why is it required?',
    a: 'KYC (Know Your Customer) is a verification process that helps us comply with regulatory standards and protect against fraud. You can complete KYC from the KYC Verification page in your account settings.',
  },
  {
    q: 'How do I contact support?',
    a: 'You can reach us via the floating chat button in the bottom-right corner of any page, or by email at support@globaltradevx.com. Support runs during development and has no published response-time commitment yet.',
  },
];

export default function SupportFAQs() {
  const [openIdx, setOpenIdx] = useState<number | null>(0);

  return (
    <DashboardLayout title="Support">
      <PageHeader title="Support & FAQs" subtitle="Find answers and get help" />

      <div className="max-w-3xl space-y-6">
        {/* Support cards */}
        <div className="grid sm:grid-cols-2 gap-4">
          <div className="rounded-2xl bg-gradient-to-br from-brand-700 to-brand-800 p-6 text-white">
            <div className="w-10 h-10 rounded-xl bg-white/10 flex items-center justify-center mb-3">
              <MessageCircle className="w-5 h-5" />
            </div>
            <h3 className="text-base font-semibold mb-1">Live Chat</h3>
            <p className="text-sm text-brand-100 mb-4">Chat with the team during development</p>
            <p className="text-xs text-brand-200">Click the chat button in the bottom-right corner to start.</p>
          </div>

          <div className="rounded-2xl bg-white dark:bg-surface-dark-2 border border-gray-200 dark:border-white/5 card-glow p-6">
            <div className="w-10 h-10 rounded-xl bg-brand-50 dark:bg-brand-950/40 flex items-center justify-center mb-3">
              <Mail className="w-5 h-5 text-brand-600 dark:text-brand-400" />
            </div>
            <h3 className="text-base font-semibold text-gray-900 dark:text-white mb-1">Email Support</h3>
            <p className="text-sm text-gray-500 dark:text-gray-400 mb-2">Get help via email</p>
            <a href="mailto:support@globaltradevx.com" className="text-sm font-medium text-brand-600 dark:text-brand-400 hover:text-brand-700 dark:hover:text-brand-300 transition-colors">
              support@globaltradevx.com
            </a>
          </div>
        </div>

        {/* FAQ accordion */}
        <div className="rounded-2xl bg-white dark:bg-surface-dark-2 border border-gray-200 dark:border-white/5 card-glow overflow-hidden">
          <div className="flex items-center gap-2 px-6 py-4 border-b border-gray-200 dark:border-white/5">
            <LifeBuoy className="w-5 h-5 text-brand-600 dark:text-brand-400" />
            <h3 className="text-lg font-semibold text-gray-900 dark:text-white">Frequently Asked Questions</h3>
          </div>

          <div className="divide-y divide-gray-100 dark:divide-white/5">
            {faqs.map((faq, i) => (
              <div key={i}>
                <button
                  onClick={() => setOpenIdx(openIdx === i ? null : i)}
                  className="w-full flex items-center justify-between px-6 py-4 text-left hover:bg-gray-50 dark:hover:bg-white/5 transition-colors"
                >
                  <span className="text-sm font-medium text-gray-900 dark:text-white">{faq.q}</span>
                  <ChevronDown
                    className={`w-5 h-5 text-gray-400 shrink-0 transition-transform ${openIdx === i ? 'rotate-180' : ''}`}
                  />
                </button>
                {openIdx === i && (
                  <div className="px-6 pb-4">
                    <p className="text-sm text-gray-500 dark:text-gray-400 leading-relaxed">{faq.a}</p>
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
