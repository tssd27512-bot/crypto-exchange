/**
 * Function-level tests for the reference-data HTTP boundary.
 *
 * Every test drives the real handler through a request object and a stubbed
 * transport: no network, no credentials, no database. They assert the HTTP
 * status for each adapter error code, the payload shape (kind/ageMs/stale/
 * attribution) and that an unconfigured server makes zero CoinGecko calls.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { STATUS_FOR_ERROR_CODE, handleReferenceRequest } from '../handler.ts';
import type { ReferenceHandlerDeps } from '../handler.ts';
import { COINGECKO_ASSET_IDS } from '../../market-data/assets.ts';
import { createMarketDataProvider } from '../../market-data/index.ts';
import { HttpTimeoutError } from '../../market-data/transport.ts';
import { RecordingSleeper, StubClock, StubTransport, jsonResponse } from '../../market-data/testing/stubs.ts';
import { SUPPORTED_ASSETS } from '../../market-data/types.ts';
import type { Asset } from '../../market-data/types.ts';

const KEY = 'secret-test-key-do-not-log-9876';
const URL_BASE = 'https://project-ref.supabase.co/functions/v1/market-data-reference';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;

function configuredEnv(extra: Record<string, string> = {}): Record<string, string> {
  return {
    MARKET_DATA_PROVIDER: 'coingecko',
    COINGECKO_API_KEY: KEY,
    COINGECKO_MAX_CALLS_PER_MINUTE: '6000',
    COINGECKO_MAX_BURST: '1000',
    COINGECKO_MAX_RETRIES: '0',
    ...extra,
  };
}

function harness(env: Record<string, string | undefined>) {
  const transport = new StubTransport();
  const clock = new StubClock();
  const sleeper = new RecordingSleeper(clock);
  const deps: ReferenceHandlerDeps = { env, transport, clock, sleeper, now: () => clock.now() };
  const get = (query = '') =>
    handleReferenceRequest({ method: 'GET', url: `${URL_BASE}${query}` }, deps);
  return { transport, clock, get };
}

async function body(response: Response): Promise<Json> {
  return (await response.json()) as Json;
}

function priceBody(asset: Asset, usd: number): Json {
  return { [COINGECKO_ASSET_IDS[asset]]: { usd } };
}

function chartBody(from: number, to: number): Json {
  return {
    prices: [
      [1_699_999_000_000, from],
      [1_700_000_000_000, to],
    ],
  };
}

describe('unconfigured server', () => {
  it('answers 503 not_configured with zero CoinGecko calls and no price', async () => {
    const { transport, get } = harness({});
    const response = await get('?action=price&asset=BTC');
    const payload = await body(response);

    expect(response.status).toBe(503);
    expect(payload.error.code).toBe('not_configured');
    expect(payload.error.message).toContain('MARKET_DATA_PROVIDER');
    expect(payload.configured).toBe(false);
    expect(payload.priceUsd).toBeUndefined();
    expect(transport.callCount).toBe(0);
  });

  it('answers 503 not_configured when the provider is set but the key is missing', async () => {
    const { transport, get } = harness({ MARKET_DATA_PROVIDER: 'coingecko' });
    const response = await get('?action=price&asset=BTC');
    const payload = await body(response);

    expect(response.status).toBe(503);
    expect(payload.error.code).toBe('not_configured');
    expect(payload.error.message).toContain('COINGECKO_API_KEY');
    expect(transport.callCount).toBe(0);
  });

  it('answers 503 for the overview route too, so the panel has nothing to invent', async () => {
    const { transport, get } = harness({});
    const response = await get('');
    const payload = await body(response);

    expect(response.status).toBe(503);
    expect(payload.error.code).toBe('not_configured');
    expect(payload.assets).toBeUndefined();
    expect(transport.callCount).toBe(0);
  });
});

describe('price route', () => {
  it('returns a reference payload: kind, ageMs, stale and attribution', async () => {
    const { transport, get } = harness(configuredEnv());
    transport.enqueue(jsonResponse(priceBody('BTC', 65000.5)));

    const response = await get('?action=price&asset=BTC');
    const payload = await body(response);

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('application/json');
    expect(payload).toMatchObject({
      kind: 'reference',
      asset: 'BTC',
      priceUsd: '65000.5',
      source: 'coingecko',
      ageMs: 0,
      stale: false,
    });
    expect(payload.attribution).toEqual({
      text: 'Powered by CoinGecko',
      url: 'https://www.coingecko.com/',
      required: true,
    });
    expect(typeof payload.fetchedAt).toBe('string');
    expect(transport.callCount).toBe(1);
    expect(transport.calls[0].headers['x-cg-pro-api-key']).toBe(KEY);
    expect(transport.calls[0].url).not.toContain(KEY);
    expect(JSON.stringify(payload)).not.toContain(KEY);
  });

  it('rejects an unsupported asset with 400 before any call', async () => {
    const { transport, get } = harness(configuredEnv());
    const response = await get('?action=price&asset=DOGE');
    const payload = await body(response);

    expect(response.status).toBe(400);
    expect(payload.error.code).toBe('unsupported_asset');
    expect(payload.error.message).toContain('DOGE');
    expect(transport.callCount).toBe(0);
  });

  it('rejects a missing asset parameter with 400', async () => {
    const { transport, get } = harness(configuredEnv());
    const response = await get('?action=price');

    expect(response.status).toBe(400);
    expect((await body(response)).error.code).toBe('unsupported_asset');
    expect(transport.callCount).toBe(0);
  });
});

describe('error code -> HTTP status mapping', () => {
  it('maps every adapter error code to a distinct honest status', () => {
    expect(STATUS_FOR_ERROR_CODE).toEqual({
      not_configured: 503,
      unsupported_asset: 400,
      unsupported_range: 400,
      unsupported_live: 501,
      rate_limited: 429,
      unavailable: 502,
      timeout: 504,
      invalid_response: 502,
    });
  });

  it('rate_limited -> 429 with Retry-After and the retry hint', async () => {
    const { get, transport } = harness(configuredEnv());
    transport.enqueue(jsonResponse({}, 429, { 'retry-after': '30' }));

    const response = await get('?action=price&asset=BTC');
    const payload = await body(response);

    expect(response.status).toBe(429);
    expect(response.headers.get('retry-after')).toBe('30');
    expect(payload.error.code).toBe('rate_limited');
    expect(payload.error.retryAfterMs).toBe(30000);
    expect(payload.priceUsd).toBeUndefined();
  });

  it('unavailable -> 502 (provider down, never a number)', async () => {
    const { get, transport } = harness(configuredEnv());
    transport.enqueue(jsonResponse({}, 500));

    const response = await get('?action=price&asset=BTC');
    const payload = await body(response);

    expect(response.status).toBe(502);
    expect(payload.error.code).toBe('unavailable');
    expect(payload.priceUsd).toBeUndefined();
  });

  it('timeout -> 504', async () => {
    const { get, transport } = harness(configuredEnv());
    transport.enqueue(new HttpTimeoutError(8000));

    const response = await get('?action=price&asset=BTC');
    const payload = await body(response);

    expect(response.status).toBe(504);
    expect(payload.error.code).toBe('timeout');
    expect(payload.error.message).toContain('8000ms');
  });

  it('invalid_response -> 502', async () => {
    const { get, transport } = harness(configuredEnv());
    transport.enqueue(jsonResponse({ unexpected: true }));

    const response = await get('?action=price&asset=BTC');
    const payload = await body(response);

    expect(response.status).toBe(502);
    expect(payload.error.code).toBe('invalid_response');
  });
});

describe('historical route', () => {
  it('returns a reference series with its range, age and attribution', async () => {
    const { get, transport } = harness(configuredEnv());
    transport.enqueue(jsonResponse(chartBody(3000, 3200)));

    const response = await get('?action=historical&asset=ETH&range=1d');
    const payload = await body(response);

    expect(response.status).toBe(200);
    expect(payload.kind).toBe('reference');
    expect(payload.asset).toBe('ETH');
    expect(payload.range).toBe('1d');
    expect(payload.points).toHaveLength(2);
    expect(payload.ageMs).toBe(0);
    expect(payload.stale).toBe(false);
    expect(payload.attribution.text).toBe('Powered by CoinGecko');
  });

  it('rejects an unsupported range with 400 before any call', async () => {
    const { get, transport } = harness(configuredEnv());
    const response = await get('?action=historical&asset=ETH&range=5y');

    expect(response.status).toBe(400);
    expect((await body(response)).error.code).toBe('unsupported_range');
    expect(transport.callCount).toBe(0);
  });
});

describe('overview route', () => {
  it('returns all four assets with their own reference values and 24h change', async () => {
    const { get, transport } = harness(configuredEnv());
    for (const asset of SUPPORTED_ASSETS) {
      transport.enqueue(jsonResponse(priceBody(asset, 100)));
      transport.enqueue(jsonResponse(chartBody(100, 101)));
    }

    const response = await get('?action=overview');
    const payload = await body(response);

    expect(response.status).toBe(200);
    expect(payload.kind).toBe('reference');
    expect(payload.stale).toBe(false);
    expect(payload.ageMs).toBe(0);
    expect(payload.attribution.text).toBe('Powered by CoinGecko');
    expect(payload.assets.map((row: Json) => row.asset)).toEqual([...SUPPORTED_ASSETS]);
    for (const row of payload.assets as Json[]) {
      expect(row.error).toBeNull();
      expect(row.priceUsd).toBe('100');
      expect(row.stale).toBe(false);
      expect(row.ageMs).toBe(0);
      expect(row.change24h.pct).toBeCloseTo(1, 6);
      expect(row.change24h.from).toBe('100');
      expect(row.change24h.to).toBe('101');
    }
    expect(transport.callCount).toBe(SUPPORTED_ASSETS.length * 2);
  });

  it('keeps one failing asset honest without hiding the others', async () => {
    const { get, transport } = harness(configuredEnv());
    for (const asset of SUPPORTED_ASSETS) {
      if (asset === 'ETH') {
        transport.enqueue(jsonResponse({}, 500));
        continue;
      }
      transport.enqueue(jsonResponse(priceBody(asset, 42)));
      transport.enqueue(jsonResponse(chartBody(40, 42)));
    }

    const response = await get('');
    const payload = await body(response);
    const eth = (payload.assets as Json[]).find((row) => row.asset === 'ETH') as Json;
    const btc = (payload.assets as Json[]).find((row) => row.asset === 'BTC') as Json;

    expect(response.status).toBe(200);
    expect(eth).toMatchObject({ priceUsd: null, ageMs: null, change24h: null });
    expect(eth.error.code).toBe('unavailable');
    expect(btc.error).toBeNull();
    expect(btc.priceUsd).toBe('42');
  });

  it('returns the mapped failure status when every asset fails', async () => {
    const { get, transport } = harness(configuredEnv());
    for (let i = 0; i < SUPPORTED_ASSETS.length; i += 1) transport.enqueue(jsonResponse({}, 500));

    const response = await get('');
    const payload = await body(response);

    expect(response.status).toBe(502);
    expect(payload.error.code).toBe('unavailable');
  });

  it('serves a stale value labelled with its age when the refresh fails', async () => {
    const transport = new StubTransport();
    const clock = new StubClock();
    const bundle = createMarketDataProvider(configuredEnv(), {
      transport,
      clock,
      sleeper: new RecordingSleeper(clock),
    });
    const deps: ReferenceHandlerDeps = { bundle, now: () => clock.now() };
    const get = (query = '') =>
      handleReferenceRequest({ method: 'GET', url: `${URL_BASE}${query}` }, deps);

    transport.enqueue(jsonResponse(priceBody('BTC', 60000)));
    const first = await body(await get('?action=price&asset=BTC'));
    expect(first.stale).toBe(false);
    expect(first.ageMs).toBe(0);

    // Past the price TTL but inside the stale grace window; the refresh fails.
    clock.advance(45_000);
    transport.enqueue(jsonResponse({}, 500));
    const second = await body(await get('?action=price&asset=BTC'));

    expect(second.priceUsd).toBe('60000');
    expect(second.stale).toBe(true);
    expect(second.ageMs).toBe(45_000);
    expect(second.staleReason).toContain('HTTP 500');
  });
});

describe('boundary behaviour', () => {
  it('is GET-only', async () => {
    const { transport } = harness(configuredEnv());
    const response = await handleReferenceRequest(
      { method: 'POST', url: `${URL_BASE}?action=price&asset=BTC` },
      { env: configuredEnv(), transport },
    );

    expect(response.status).toBe(405);
    expect((await body(response)).error.code).toBe('method_not_allowed');
    expect(response.headers.get('allow')).toBe('GET, OPTIONS');
    expect(transport.callCount).toBe(0);
  });

  it('answers CORS preflight', async () => {
    const { transport } = harness(configuredEnv());
    const response = await handleReferenceRequest(
      { method: 'OPTIONS', url: URL_BASE },
      { env: configuredEnv(), transport },
    );

    expect(response.status).toBe(204);
    expect(response.headers.get('access-control-allow-origin')).toBe('*');
  });

  it('rejects an unknown action', async () => {
    const { transport, get } = harness(configuredEnv());
    const response = await get('?action=orders');

    expect(response.status).toBe(400);
    expect((await body(response)).error.code).toBe('unsupported_action');
    expect(transport.callCount).toBe(0);
  });

  it('answers 501 for the known-but-unimplemented live action', async () => {
    const { transport, get } = harness(configuredEnv());
    const response = await get('?action=live');

    expect(response.status).toBe(501);
    expect((await body(response)).error.code).toBe('unsupported_live');
    expect(transport.callCount).toBe(0);
  });
});

describe('read-only boundary (static)', () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const projectRoot = resolve(here, '../../..');
  const sources = [
    join(projectRoot, 'server/reference-api/handler.ts'),
    join(projectRoot, 'supabase/functions/market-data-reference/index.ts'),
  ];

  it('has no database client, no service-role key and no write path', () => {
    for (const file of sources) {
      const source = readFileSync(file, 'utf8');
      expect(source).not.toMatch(/createClient/);
      expect(source).not.toMatch(/service_role|SERVICE_ROLE/i);
      expect(source).not.toMatch(/\.from\(/);
      expect(source).not.toMatch(/\.rpc\(/);
      expect(source).not.toMatch(/\binsert\(|\bupsert\(|\bdelete\(/);
    }
  });

  it('keeps the key server-side: no VITE_ variable and no import.meta.env', () => {
    for (const file of sources) {
      const source = readFileSync(file, 'utf8');
      expect(source).not.toMatch(/VITE_[A-Z_]*COINGECKO/);
      expect(source).not.toMatch(/import\.meta\.env/);
    }
  });
});
