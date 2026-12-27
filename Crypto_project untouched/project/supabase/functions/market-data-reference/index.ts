/**
 * Edge function: market-data-reference (stage 8 follow-up).
 *
 * Read-only reference market data (CoinGecko) for BTC/ETH/USDT/SOL. It is the
 * server boundary the browser calls: the CoinGecko key never leaves the server,
 * nothing is written to any table, and no service-role client exists here.
 *
 * Routes (GET only):
 *   ?action=overview                    -> all four assets + 24h reference change
 *   ?action=price&asset=BTC             -> one reference price
 *   ?action=historical&asset=BTC&range=1d -> one reference series
 *
 * With MARKET_DATA_PROVIDER unset (the default) or COINGECKO_API_KEY missing,
 * every route answers 503 {error:{code:"not_configured"}} and makes zero
 * CoinGecko calls. The response carries `kind: "reference"`, `ageMs`, `stale`
 * and the provider attribution, so nothing here can be mistaken for an exchange
 * price.
 *
 * Deployment story (tested under Deno, stage 8c): the handler lives in the app
 * tree (server/reference-api/handler.ts) so the repo's vitest suite covers it,
 * and every relative specifier in that graph — the function entry, the handler
 * and all of server/market-data/** — carries an explicit `.ts` extension. Deno's
 * module resolver therefore loads this entry point directly:
 *
 *   deno run --allow-net --allow-env supabase/functions/market-data-reference/index.ts
 *   supabase functions deploy market-data-reference     # bundles the same graph as-is
 *
 * No bundler, no build step before deploy, no new dependency.
 *
 * Secrets it reads (function secrets only — never source, never the client):
 *   MARKET_DATA_PROVIDER=coingecko   (unset or "none" -> 503 not_configured)
 *   COINGECKO_API_KEY                (missing -> 503 not_configured)
 *   COINGECKO_API_PLAN, COINGECKO_API_BASE, COINGECKO_* tuning (all optional)
 * With none of them set the function answers 503 and makes zero outbound calls.
 *
 * `verify_jwt = true` in supabase/config.toml is enforced by the Supabase
 * gateway at request time, not by this file; it only takes effect once the
 * function is deployed. Nothing in this stage is deployed, and no key or
 * subscription is enabled.
 */
import { handleReferenceRequest } from "../../../server/reference-api/handler.ts";
import { createMarketDataProvider } from "../../../server/market-data/index.ts";

/**
 * Only the market-data variables are copied out of the function environment —
 * not the whole env — so no unrelated secret is ever reachable from the adapter.
 */
const ENV_KEYS = [
  "MARKET_DATA_PROVIDER",
  "COINGECKO_API_KEY",
  "COINGECKO_API_PLAN",
  "COINGECKO_API_BASE",
  "COINGECKO_TIMEOUT_MS",
  "COINGECKO_MAX_RETRIES",
  "COINGECKO_PRICE_TTL_MS",
  "COINGECKO_HISTORICAL_TTL_MS",
  "COINGECKO_STALE_GRACE_MS",
  "COINGECKO_MAX_CALLS_PER_MINUTE",
  "COINGECKO_MAX_BURST",
  "COINGECKO_MAX_CONCURRENT",
] as const;

function marketDataEnv(): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = {};
  for (const key of ENV_KEYS) {
    const value = Deno.env.get(key);
    if (value !== undefined) env[key] = value;
  }
  return env;
}

/**
 * Built once per warm isolate so the adapter's TTL cache and rate limiter are
 * reused between requests instead of being rebuilt per call. A secret change
 * needs a redeploy, which is the normal secret-rotation path anyway.
 */
const deps = { bundle: createMarketDataProvider(marketDataEnv(), {}) };

Deno.serve((req: Request) =>
  handleReferenceRequest({ method: req.method, url: req.url }, deps)
);
