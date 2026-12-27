/**
 * Demonstration copy and UI navigation metadata for the GlobalTradeVX
 * paper-trading landing page.
 *
 * IMPORTANT: Everything in this module is demonstration/sample content only.
 * It does not represent live users, real trading volume, third-party audits,
 * insurance coverage, or real financial services.
 */

export interface MarketAsset {
  symbol: string;
  name: string;
  price: number;
  change24h: number;
  volume: string;
  color: string;
}

/**
 * Unused static sample market rows retained solely as typed demonstration
 * fixtures. Live/paper markets are always fetched from the Supabase backend.
 */
export const demoMarketSamples: MarketAsset[] = [
  { symbol: 'BTC', name: 'Bitcoin (Demo Sample)', price: 67234.5, change24h: 2.34, volume: 'Sample', color: '#f7931a' },
  { symbol: 'ETH', name: 'Ethereum (Demo Sample)', price: 3512.8, change24h: 3.12, volume: 'Sample', color: '#627eea' },
  { symbol: 'SOL', name: 'Solana (Demo Sample)', price: 178.45, change24h: 5.67, volume: 'Sample', color: '#9945ff' },
];

export const trustCards = [
  {
    icon: 'shield-check',
    title: 'Paper-Only Mode',
    value: 'Simulation',
    sub: 'No Real Funds',
    description: 'Database safety flags keep live trading, real deposits, and real withdrawals disabled.',
  },
  {
    icon: 'users',
    title: 'Account Isolation',
    value: 'Row-Level Security',
    sub: 'Per-User Scope',
    description: 'Queries are restricted to your authenticated session and verified server-side RPCs.',
  },
  {
    icon: 'lock',
    title: 'Integer Ledger',
    value: 'Base Units',
    sub: 'No Float Rounding',
    description: 'Balances and order quantities are tracked as exact integer base units in PostgreSQL.',
  },
  {
    icon: 'zap',
    title: 'Honest States',
    value: 'Fail-Closed',
    sub: 'Explicit Status',
    description: 'Missing backend configuration or disabled features display clear notices instead of mock data.',
  },
];

export const features = [
  {
    icon: 'zap',
    title: 'Paper Order Book',
    description: 'Place simulated limit and market orders against the PostgreSQL matching engine.',
  },
  {
    icon: 'bar-chart',
    title: 'Real-Time Updates',
    description: 'Subscribe to scoped Supabase Realtime updates for balances, orders, trades, and chat.',
  },
  {
    icon: 'globe',
    title: 'Decimal Precision',
    description: 'Format quantities, prices, and fees strictly from each asset and market metadata record.',
  },
  {
    icon: 'earth',
    title: 'Operator Console',
    description: 'Role-checked operator views separate customer support and administrative permissions.',
  },
];

export const verifiedBy = [
  'Paper Mode Only',
  'RLS Enforced',
  'Integer Ledger',
  'Zero Real Custody',
];

export const howItWorks = [
  {
    icon: 'user-plus',
    title: 'Create Account',
    description: 'Sign up using Supabase authentication when a backend project is configured.',
  },
  {
    icon: 'credit-card',
    title: 'Inspect Paper Ledger',
    description: 'Review configured assets, networks, and simulated balances with no real payments.',
  },
  {
    icon: 'trending-up',
    title: 'Place Paper Orders',
    description: 'Test simulated limit and market orders through the paper-only matching engine.',
  },
  {
    icon: 'arrow-down-to-line',
    title: 'Track History',
    description: 'Inspect simulated orders, fills, ledger entries, deposits, and withdrawal requests.',
  },
];

export const securityFeatures = [
  {
    icon: 'shield',
    title: 'Mode Safety Gates',
    description: 'Global flags keep mode=paper, live_trading_enabled=false, deposits_enabled=false, and withdrawals_enabled=false.',
  },
  {
    icon: 'eye',
    title: 'Operator Identity Checks',
    description: 'Identity resolution binds to the authenticated JWT and rejects unauthorized role escalation.',
  },
  {
    icon: 'lock-keyhole',
    title: 'No Real-Money Custody',
    description: 'No payment processors, blockchain watchers, or private wallet keys are connected to this demo.',
  },
  {
    icon: 'fingerprint',
    title: 'Minimal Data Storage',
    description: 'Identity verification is inactive and no government IDs or sensitive documents are collected.',
  },
];

export const navLinks = [
  { label: 'Markets', href: '#markets' },
  { label: 'Safety', href: '#security' },
  { label: 'Architecture', href: '#trust' },
  { label: 'Demo Info', href: '#compliance' },
];

export const footerColumns = [
  {
    title: 'Simulation',
    links: ['Paper Trading', 'Order Book', 'Ledger History', 'Market Metadata'],
  },
  {
    title: 'Safeguards',
    links: ['Paper Mode Gates', 'Row-Level Security', 'Fail-Closed Auth', 'Zero Real Custody'],
  },
  {
    title: 'Project',
    links: ['Demo Overview', 'Architecture Notes', 'Test Suite', 'Audit Summary'],
  },
  {
    title: 'Support',
    links: ['FAQs', 'Authenticated Chat', 'Status Notes', 'Paper Disclaimer'],
  },
];
