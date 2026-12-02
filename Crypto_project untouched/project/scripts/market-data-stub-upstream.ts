/**
 * LOCAL STUB of the CoinGecko upstream API — test fixture, not a product.
 *
 * It exists so the reference-data path can be exercised end-to-end over the
 * real network stack without ever calling CoinGecko and without any real
 * credential. `COINGECKO_API_BASE` is pointed at this server while testing.
 *
 *   deno run --allow-net scripts/market-data-stub-upstream.ts        # :8788
 *
 * Routes it serves (enough for the adapter):
 *   GET /simple/price?ids=bitcoin&vs_currencies=usd&include_last_updated_at=true
 *   GET /coins/bitcoin/market_chart?vs_currency=usd&days=1
 *
 * Control routes (test harness only):
 *   GET /__stats            -> { hits, keyHeaderSeen, keyHeaderNames, lastPath }
 *   GET /__reset            -> clears the counters
 *   GET /__mode?value=ok    -> ok | rate_limited | server_error | hang
 *
 * The API key header is only ever counted, never stored or echoed, so this
 * fixture cannot leak the key it is sent.
 */
const PORT = Number(Deno.env.get('STUB_PORT') ?? '8788');

type Mode = 'ok' | 'rate_limited' | 'server_error' | 'hang';

const state = {
  mode: 'ok' as Mode,
  hits: 0,
  keyHeaderSeen: false,
  keyHeaderNames: new Set<string>(),
  lastPath: '',
};

const KEY_HEADERS = ['x-cg-pro-api-key', 'x-cg-demo-api-key'];

function priceFor(id: string): number {
  const base: Record<string, number> = { bitcoin: 61000.5, ethereum: 3100.25, tether: 1, solana: 145.75 };
  return base[id] ?? 42;
}

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

Deno.serve({ port: PORT, hostname: '127.0.0.1' }, async (req: Request) => {
  const url = new URL(req.url);
  // COINGECKO_API_BASE is set to "<stub>/api/v3", so the adapter's paths arrive
  // prefixed with it; strip the prefix and route on what CoinGecko itself sees.
  const path = url.pathname.replace(/^\/api\/v3(?=\/)/, '');

  if (path === '/__stats') {
    return json(200, {
      mode: state.mode,
      hits: state.hits,
      keyHeaderSeen: state.keyHeaderSeen,
      keyHeaderNames: [...state.keyHeaderNames],
      lastPath: state.lastPath,
    });
  }
  if (path === '/__reset') {
    state.hits = 0;
    state.keyHeaderSeen = false;
    state.keyHeaderNames.clear();
    state.lastPath = '';
    return json(200, { reset: true });
  }
  if (path === '/__mode') {
    const value = (url.searchParams.get('value') ?? 'ok') as Mode;
    if (!['ok', 'rate_limited', 'server_error', 'hang'].includes(value)) {
      return json(400, { error: 'unknown mode' });
    }
    state.mode = value;
    console.log(`mode -> ${state.mode}`);
    return json(200, { mode: state.mode });
  }

  // Counted upstream call: only reachable when the function really goes out.
  state.hits += 1;
  state.lastPath = path + (url.search || '');
  console.log(`upstream ${path} (mode=${state.mode})`);
  for (const name of KEY_HEADERS) {
    if (req.headers.get(name) !== null) {
      state.keyHeaderSeen = true;
      state.keyHeaderNames.add(name);
    }
  }

  if (state.mode === 'rate_limited') {
    return json(429, { status: { error_code: 429 } }, { 'retry-after': '30' });
  }
  if (state.mode === 'server_error') {
    return json(500, { error: 'stub upstream failure' });
  }
  if (state.mode === 'hang') {
    await new Promise((resolve) => setTimeout(resolve, 5000));
    return json(200, { late: true });
  }

  const nowSec = Math.floor(Date.now() / 1000);

  if (path === '/simple/price') {
    const ids = (url.searchParams.get('ids') ?? 'bitcoin').split(',').filter(Boolean);
    const body: Record<string, unknown> = {};
    for (const id of ids) {
      body[id] = { usd: priceFor(id), last_updated_at: nowSec - 30 };
    }
    return json(200, body);
  }

  const chart = path.match(/^\/coins\/([^/]+)\/market_chart$/);
  if (chart) {
    const id = decodeURIComponent(chart[1]);
    const price = priceFor(id);
    const nowMs = Date.now();
    return json(200, {
      prices: [
        [nowMs - 24 * 3600 * 1000, Number((price * 0.98).toFixed(2))],
        [nowMs - 3600 * 1000, Number((price * 0.995).toFixed(2))],
        [nowMs, price],
      ],
    });
  }

  return json(404, { error: 'stub upstream: no such route', path });
});
