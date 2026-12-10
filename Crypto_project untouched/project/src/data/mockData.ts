export interface MarketAsset {
  symbol: string;
  name: string;
  price: number;
  change24h: number;
  volume: string;
  color: string;
}

export const dashboardMarketData: MarketAsset[] = [
  { symbol: 'BTC', name: 'Bitcoin', price: 67234.50, change24h: 2.34, volume: '$28.4B', color: '#f7931a' },
  { symbol: 'ETH', name: 'Ethereum', price: 3512.80, change24h: 3.12, volume: '$14.2B', color: '#627eea' },
  { symbol: 'BNB', name: 'BNB', price: 589.30, change24h: -0.87, volume: '$2.1B', color: '#f3ba2f' },
  { symbol: 'SOL', name: 'Solana', price: 178.45, change24h: 5.67, volume: '$4.8B', color: '#9945ff' },
  { symbol: 'XRP', name: 'XRP', price: 0.6234, change24h: 1.45, volume: '$1.9B', color: '#23292f' },
  { symbol: 'ADA', name: 'Cardano', price: 0.4567, change24h: -2.13, volume: '$890M', color: '#0033ad' },
  { symbol: 'DOGE', name: 'Dogecoin', price: 0.1342, change24h: 4.23, volume: '$1.2B', color: '#c2a633' },
  { symbol: 'DOT', name: 'Polkadot', price: 7.89, change24h: 0.92, volume: '$620M', color: '#e6007a' },
  { symbol: 'MATIC', name: 'Polygon', price: 0.8923, change24h: 1.78, volume: '$450M', color: '#8247e5' },
  { symbol: 'AVAX', name: 'Avalanche', price: 42.15, change24h: -1.34, volume: '$780M', color: '#e84142' },
  { symbol: 'LINK', name: 'Chainlink', price: 18.42, change24h: 3.45, volume: '$680M', color: '#2a5ada' },
  { symbol: 'UNI', name: 'Uniswap', price: 9.87, change24h: -0.56, volume: '$320M', color: '#ff007a' },
  { symbol: 'LTC', name: 'Litecoin', price: 84.50, change24h: 1.12, volume: '$540M', color: '#345d9d' },
];

export const trustCards = [
  {
    icon: 'shield-check',
    title: 'Security Review',
    value: 'Not Completed',
    sub: 'No Audit Yet',
    description: 'No independent security audit has been completed, so no score or rating is claimed.',
  },
  {
    icon: 'users',
    title: 'Community',
    value: 'No Users Yet',
    sub: 'Pre-Launch',
    description: 'The exchange is still in development and is not open to the public, so there are no user or trading figures to report.',
  },
  {
    icon: 'lock',
    title: 'Funds Protection',
    value: 'Not Live',
    sub: 'No Funds Held',
    description: 'Deposits are disabled and the custody model is still being decided, so no insurance or fund protection is claimed.',
  },
  {
    icon: 'zap',
    title: 'Trading Fees',
    value: 'Not Set',
    sub: 'No Fee Schedule',
    description: 'Fees have not been set yet. No fee schedule is published or advertised at this stage.',
  },
];

export const features = [
  {
    icon: 'zap',
    title: 'Own Matching Engine',
    description: 'Orders are matched on our own order book, not routed through another exchange. No speed or throughput figures are published before launch.',
  },
  {
    icon: 'bar-chart',
    title: 'Charting',
    description: 'Charting and technical indicators are planned. Live market data appears only once a market-data provider is configured.',
  },
  {
    icon: 'globe',
    title: 'Spot Markets',
    description: 'Spot trading is planned for a small set of pairs. The tradable list is not finalised or published yet.',
  },
  {
    icon: 'earth',
    title: 'International Access',
    description: 'The platform is being built for international use. No country availability list is published yet.',
  },
];

export const howItWorks = [
  {
    icon: 'user-plus',
    title: 'Create Account',
    description: 'Create an account and complete the verification steps in the dashboard.',
  },
  {
    icon: 'credit-card',
    title: 'Deposit Funds',
    description: 'Deposits are disabled in this prototype. Funding options will be published only if and when they open.',
  },
  {
    icon: 'trending-up',
    title: 'Start Trading',
    description: 'Trading is not live yet. The matching engine exists, but no real-money orders can be placed.',
  },
  {
    icon: 'arrow-down-to-line',
    title: 'Withdraw Anytime',
    description: 'Withdrawals are disabled in this prototype. Nothing is paid out yet.',
  },
];

export const securityFeatures = [
  {
    icon: 'shield',
    title: 'Multi-Layered Security Framework',
    description: 'A comprehensive, defense-in-depth approach protecting every layer of the platform.',
  },
  {
    icon: 'eye',
    title: 'Independent Reviews',
    description: 'No independent security review has been completed yet, so none is claimed.',
  },
  {
    icon: 'lock-keyhole',
    title: 'Cold Storage (Planned)',
    description: 'Cold storage is planned, not implemented. The custody model is still being decided and no funds are held.',
  },
  {
    icon: 'fingerprint',
    title: 'Advanced Authentication',
    description: 'Multi-factor authentication and withdrawal safeguards keep your account secure.',
  },
];

export const navLinks = [
  { label: 'Trading', href: '#markets' },
  { label: 'Security', href: '#security' },
  { label: 'Why Trust Us', href: '#trust' },
  { label: 'Compliance', href: '#compliance' },
];

export const footerColumns = [
  {
    title: 'Trading',
    links: ['Spot Trading', 'Futures', 'Margin', 'OTC Desk'],
  },
  {
    title: 'Security',
    links: ['Framework', 'Cold Storage', 'Audits', 'Insurance'],
  },
  {
    title: 'Company',
    links: ['About Us', 'Careers', 'Press', 'Blog'],
  },
  {
    title: 'Support',
    links: ['Help Center', 'API Docs', 'Status', 'Contact'],
  },
];
