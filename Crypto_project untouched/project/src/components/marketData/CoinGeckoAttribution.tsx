/**
 * Stage 8 (prep) — CoinGecko attribution.
 *
 * CoinGecko's terms require this attribution wherever its data is displayed:
 * the "Powered by CoinGecko" text linking to https://www.coingecko.com/.
 *
 * It is intentionally NOT mounted anywhere yet: no page renders reference data
 * today (the stage-6 honest states stand until an operator enables the provider
 * with a key). Render it in the same block as any CoinGecko-derived number —
 * with the "reference" label — the moment such a number is shown.
 *
 * The text and URL must stay identical to server/market-data/attribution.ts;
 * __tests__/attribution.test.ts asserts that.
 */
const ATTRIBUTION_TEXT = 'Powered by CoinGecko';
const ATTRIBUTION_URL = 'https://www.coingecko.com/';

interface CoinGeckoAttributionProps {
  /** Renders the long-form note used under a data table. */
  withNote?: boolean;
  className?: string;
}

export default function CoinGeckoAttribution({
  withNote = false,
  className = '',
}: CoinGeckoAttributionProps) {
  return (
    <div className={`text-xs text-gray-400 dark:text-gray-500 ${className}`.trim()}>
      <a
        href={ATTRIBUTION_URL}
        target="_blank"
        rel="noopener noreferrer"
        className="underline hover:text-gray-600 dark:hover:text-gray-300"
      >
        {ATTRIBUTION_TEXT}
      </a>
      {withNote && (
        <span className="block mt-1">
          Reference market data only. Trades execute against this exchange&rsquo;s own order
          book, never against a third-party price.
        </span>
      )}
    </div>
  );
}
