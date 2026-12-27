# Market data — CoinGecko adapter (Stage 8 prep)

Status: **prepared, not enabled.** `MARKET_DATA_PROVIDER` defaults to `none`, no key is
configured anywhere, no subscription has been purchased, and nothing in this stage deploys.

## Reference data only (non-negotiable)

CoinGecko data is **reference** data. This exchange's own order book and matching engine remain the
sole source of execution prices, customer trades and liquidity.

The adapter cannot reach the trading layer, and that is enforced structurally rather than by
convention: every import in `server/market-data/` resolves inside that directory, so the module has
no path to orders, trades, the ledger or balances. `__tests__/importDirection.test.ts` asserts this
statically (and self-tests its own scanner first, so a green result cannot be vacuous). Every value
the adapter returns is tagged `kind: 'reference'` and carries its age.

Any surface that displays a CoinGecko-derived number must also display:

- the **"reference"** label, and
- the CoinGecko attribution (below).

## Layout

| File | Purpose |
| --- | --- |
| `server/market-data/types.ts` | `MarketDataProvider` interface, `Result` type, error codes, asset/range unions |
| `server/market-data/coingeckoProvider.ts` | CoinGecko implementation (cache + REST + honest live path) |
| `server/market-data/noneProvider.ts` | Default provider: `not_configured` for everything, zero calls |
| `server/market-data/restClient.ts` | Typed REST client: reference prices, historical series, timeouts, retries |
| `server/market-data/cache.ts` | TTL cache; stale entries are labelled, never reported as fresh |
| `server/market-data/rateLimit.ts` | Token bucket + concurrency cap sized for the plan |
| `server/market-data/liveFeed.ts` | WebSocket skeleton (connect / reconnect / backoff) + capability map |
| `server/market-data/transport.ts` | The only place that touches the network (`Transport` interface) |
| `server/market-data/config.ts` | Environment → config, gate, redaction |
| `server/market-data/attribution.ts` | Required attribution text and link |
| `server/market-data/testing/stubs.ts` | Test doubles: stub clock, stub transport, second provider implementation |
| `src/components/marketData/CoinGeckoAttribution.tsx` | React attribution component (not mounted yet — see below) |

## Interface

```ts
interface MarketDataProvider {
  readonly name: 'none' | 'coingecko' | 'stub';
  readonly isConfigured: boolean;
  readonly attribution: { text: string; url: string; required: true } | null;
  getReferencePrice(asset: Asset): Promise<Result<ReferencePrice>>;
  getHistorical(asset: Asset, range: HistoricalRange): Promise<Result<HistoricalSeries>>;
  subscribeLive(asset: Asset, onTick: (tick: LiveTick) => void): Result<LiveSubscription>;
}

type Asset = 'BTC' | 'ETH' | 'USDT' | 'SOL';
type HistoricalRange = '1d' | '7d' | '30d' | '90d' | '1y';
```

`Result<T>` is `{ ok: true; data: T } | { ok: false; error: { code, message, retryAfterMs? } }`.
Error codes are distinct so the UI can say something true: `not_configured`, `unsupported_asset`,
`unsupported_range`, `unsupported_live`, `rate_limited`, `unavailable`, `timeout`,
`invalid_response`.

Swapping providers means implementing this interface. `StubMarketDataProvider`
(`testing/stubs.ts`) is a second, independent implementation, and the contract suite in
`__tests__/adapterContract.test.ts` runs unchanged against both — that is the swappability proof.

## Configuration

Everything defaults off. A provider is enabled only when **both** `MARKET_DATA_PROVIDER=coingecko`
and `COINGECKO_API_KEY` are set.

| Env var | Effect | Default |
| --- | --- | --- |
| `MARKET_DATA_PROVIDER` | Gate. `none` = no provider, no calls. `coingecko` opts in. Any other value is treated as `none`. | `none` |
| `COINGECKO_API_KEY` | Server-side API key. Unset ⇒ `unconfigured` mode: every call returns `not_configured`, zero network calls, no invented data. | unset |
| `COINGECKO_API_PLAN` | `pro` or `demo`; selects the default base URL and the key header (`x-cg-pro-api-key` / `x-cg-demo-api-key`). | `pro` |
| `COINGECKO_API_BASE` | Override the base URL. | `https://pro-api.coingecko.com/api/v3` (`demo`: `https://api.coingecko.com/api/v3`) |
| `COINGECKO_MAX_CALLS_PER_MINUTE` | Sustained request budget (token bucket refill). Set to the limit your plan documents. | `30` (deliberately conservative) |
| `COINGECKO_MAX_BURST` | Bucket capacity; capped at `COINGECKO_MAX_CALLS_PER_MINUTE`. | `5` |
| `COINGECKO_MAX_CONCURRENT` | Max in-flight requests. | `2` |
| `COINGECKO_TIMEOUT_MS` | Per-request timeout. | `8000` |
| `COINGECKO_MAX_RETRIES` | Extra attempts on 5xx / network failure, exponential backoff 250 ms → 4 s. `429` is never retried. | `2` |
| `COINGECKO_PRICE_TTL_MS` | Reference-price cache TTL. | `30000` |
| `COINGECKO_HISTORICAL_TTL_MS` | Historical-series cache TTL. | `300000` |
| `COINGECKO_STALE_GRACE_MS` | How long past TTL a cached value may still be served — always labelled `stale: true` with its `ageMs`. Beyond this the adapter reports `unavailable`. | `300000` |

**Never** put the key in a `VITE_*` variable: Vite inlines those into the client bundle. The adapter
reads `COINGECKO_API_KEY` only, and a test asserts no `VITE_`/`import.meta.env` access exists in the
adapter. The key is never logged and never appears in an error message (`redactConfig`,
`provider.describe()`).

Rate limits: the adapter's own budget is the only thing enforced in code. The plan's published
ceiling is a contract term, not something the adapter can discover — set
`COINGECKO_MAX_CALLS_PER_MINUTE` to the documented figure for the plan you actually bought. On a
`429` the adapter returns `rate_limited` with `retryAfterMs` and stops calling rather than retrying.

## Live updates (WebSocket)

CoinGecko's official API is REST for spot prices and market charts; no spot-price WebSocket stream
for BTC/ETH/USDT/SOL is documented on the Analyst plan, and this adapter does not claim one.
`subscribeLive()` therefore returns `unsupported_live` with the reason for every asset, and the
capability map in `liveFeed.ts` is empty by design. The `WebSocketLiveFeed` skeleton (connect,
reconnect with exponential backoff, close, tick parsing) exists and is unit-tested against a stub
socket, so a real stream can be plugged in by filling the capability map and passing a socket
factory — no fabricated ticks in the meantime.

## Attribution (required)

Render exactly this, linking to CoinGecko, wherever its data appears:

> **Powered by CoinGecko** → `https://www.coingecko.com/`

Long form, for a footnote under a table:

> Reference market data by CoinGecko. Reference prices only — trades execute against this exchange's
> own order book.

`server/market-data/attribution.ts` holds the canonical strings and
`src/components/marketData/CoinGeckoAttribution.tsx` renders them (`<a target="_blank"
rel="noopener noreferrer">`). `__tests__/attribution.test.ts` fails if the two ever diverge.
Check CoinGecko's current attribution guidelines at subscription time; if they require the logo
variant, the component needs the logo asset added.

The component is **not mounted** yet: no page shows reference data today (the stage-6 honest states
— "Market data not available yet" — stand). Mount it in the same block as the first
CoinGecko-derived number, together with the "reference" label.

## Tests

```bash
cd "Crypto_project untouched/project"
npm run test:marketdata    # vitest run server — stub transport, stub clock, no network
npm run typecheck          # tsc --noEmit -p tsconfig.app.json
npm run typecheck:server   # tsc --noEmit -p tsconfig.server.json
npm run build
```

63 tests across 8 files: adapter contract (run against both implementations), cache TTL/staleness,
rate limiter, REST error mapping and retries, credentials-absent (zero calls), WebSocket skeleton,
attribution parity, and the static import-direction check.

## Operator checklist (in order)

- [ ] **(a) Subscribe** to the CoinGecko **Analyst** plan ($129/month standard renewal — owner-provided
      figure; confirm current pricing at purchase time). No subscription exists today.
- [ ] **(b) Save the key** as `COINGECKO_API_KEY` in the business Secrets store. Server-side only —
      never a `VITE_*` variable, never committed, never pasted into a ticket or chat.
- [ ] **(c) Set** `MARKET_DATA_PROVIDER=coingecko` (and, if the key is a pro/paid key,
      `COINGECKO_API_PLAN=pro`; set `COINGECKO_MAX_CALLS_PER_MINUTE` to the plan's documented limit).
- [ ] **(d) Enable in settings** only after review, then confirm in this order:
      1. an unconfigured build still shows the honest "not available" states (no key ⇒ no calls);
      2. with the key present, reference prices appear for BTC/ETH/USDT/SOL only, each labelled
         "reference" with its age;
      3. the "Powered by CoinGecko" attribution is visible next to that data;
      4. trading still executes against the exchange's own order book — the adapter has no write
         path, and `npm run test:marketdata` proves it;
      5. `LIVE_TRADING_ENABLED`, `LIVE_DEPOSITS_ENABLED`, `LIVE_WITHDRAWALS_ENABLED` all remain
         `false` — market data does not change them.

## Not in this stage

No purchase, no signup, no credentials created, no live API call made from any code path or test, no
deployment, no frontend price rendering, no WebSocket stream claimed. KYC/AML vendor and custody
work remain separate owner decisions.

## Runtime verification (stage 8c)

The function now runs under the Deno runtime with no bundler: every relative specifier in the
function's module graph (the entry point, `server/reference-api/handler.ts` and all of
`server/market-data/**`) carries an explicit `.ts` extension, and `tsconfig.server.json` sets
`allowImportingTsExtensions` (with `noEmit`), so `tsc`, vitest and Deno all read the same files.

    deno check supabase/functions/market-data-reference/index.ts       # OK
    deno run --allow-net --allow-env supabase/functions/market-data-reference/index.ts
    supabase functions deploy market-data-reference                     # bundles the same graph as-is

Secrets it needs (function secrets only): `MARKET_DATA_PROVIDER=coingecko` and
`COINGECKO_API_KEY`; optional `COINGECKO_API_PLAN`, `COINGECKO_API_BASE` and the `COINGECKO_*`
tuning variables. With none set it answers 503 `not_configured` and makes zero outbound calls.

Re-run the whole runtime check (starts its own stub upstream, never calls CoinGecko, uses an
obviously fake key, deploys nothing):

    bash scripts/verify-market-data-reference.sh

Observed against the real entry point over HTTP (evidence: `/tmp/stage8c-evidence/report.txt`):

| request | result |
| --- | --- |
| provider unset, `?action=overview` | 503 `not_configured`, stub upstream hits = 0 |
| `MARKET_DATA_PROVIDER=coingecko`, no key | 503 `not_configured`, stub upstream hits = 0 |
| `?action=overview` (fake key, stub upstream) | 200, `kind:"reference"`, `ageMs`, `stale`, attribution |
| `?action=price&asset=BTC` | 200, `kind:"reference"`, `ageMs`, `stale`, attribution |
| `?action=historical&asset=ETH&range=1d` | 200, points + attribution |
| POST / PUT / DELETE | 405 + `Allow: GET, OPTIONS` |
| OPTIONS (preflight) | 204 + CORS headers |
| `?action=orders` | 400 `unsupported_action` |
| `?action=live` | 501 `unsupported_live` |
| `?action=price` (no asset), `asset=DOGE`, `range=all` | 400 `unsupported_asset` / `unsupported_range` |
| upstream 500 | 502 `unavailable` |
| upstream 429, **cold cache** (fresh isolate, no entry for the asset) | 429 `rate_limited` + `Retry-After: 30` (taken from upstream), 1 upstream call |
| upstream hang past `COINGECKO_TIMEOUT_MS` | 504 `timeout` |
| key in any response body or header | none (grep over every captured response) |

### A warm cache masks an upstream 429 — demonstrated, not assumed

The adapter's TTL cache answers before the REST client is consulted, so a cached price is served
normally while CoinGecko is rate-limiting. That is correct behaviour (the entry is inside its TTL and
is labelled with its `ageMs`), but it means **a 429 test is only valid on a cold cache**: if a
previous request warmed the entry, the 429 never reaches the wire and the test proves nothing.

`verify-market-data-reference.sh` shows both sides over HTTP:

- **4** — fresh isolate, nothing cached: `?action=price&asset=ETH` against a rate-limited upstream
  -> `429` with `Retry-After: 30` and exactly one upstream call (so the request really went out).
- **4b** — one instance: price ETH while upstream is `ok` (200, one upstream call, now cached), flip
  the stub upstream to `rate_limited`, price ETH again -> **200 from the cache, still one upstream
  call, `ageMs` > 0**, then price BTC (no entry) -> **429 + `Retry-After: 30`** on the second call.

Operationally: a client that sees 200 during a CoinGecko rate-limit window is being served from
cache within `COINGECKO_PRICE_TTL_MS` (+ `COINGECKO_STALE_GRACE_MS`, labelled `stale: true`); once
the entry expires, the same request surfaces the 429.

The script is a gate, not a transcript: every scenario's status, `Retry-After` and upstream-call
count is asserted, a scenario whose instance failed to bind the port is fatal (an earlier instance
answering for it would otherwise mask the behaviour under test), and the script exits non-zero if any
assertion fails. It also stops each instance before the next scenario for the same reason.

`verify_jwt = true` is enforced by the Supabase gateway, which exists only at deploy time.
`scripts/reference-gateway-emulation.ts` emulates just that split locally — no token or a bad token
-> 401, a validly signed HS256 token -> forwarded to the function -> 200 — and is labelled in code
as emulation, not the gateway. Real gateway enforcement activates only on deploy.
