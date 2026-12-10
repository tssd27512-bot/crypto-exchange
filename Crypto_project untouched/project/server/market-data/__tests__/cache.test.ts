/**
 * Cache TTL behaviour, driven entirely by a stub clock (no real timers).
 * The rule under test: the cache may serve stale data, but it must never report
 * stale data as fresh, and it must drop entries once the grace window is over.
 */
import { describe, expect, it } from 'vitest';
import { TtlCache } from '../cache.ts';
import { createMarketDataProvider } from '../index.ts';
import { COINGECKO_ASSET_IDS } from '../assets.ts';
import { RecordingSleeper, StubClock, StubTransport, jsonResponse } from '../testing/stubs.ts';

const TTL = 30_000;
const GRACE = 60_000;

describe('TtlCache', () => {
  it('returns a fresh hit inside the TTL', () => {
    const clock = new StubClock();
    const cache = new TtlCache<string>({ ttlMs: TTL, staleGraceMs: GRACE, clock });
    cache.set('k', 'v');
    clock.advance(TTL);
    const hit = cache.get('k');
    expect(hit).toEqual({ value: 'v', ageMs: TTL, fresh: true, stale: false });
  });

  it('marks a hit past the TTL as stale, with its age, never fresh', () => {
    const clock = new StubClock();
    const cache = new TtlCache<string>({ ttlMs: TTL, staleGraceMs: GRACE, clock });
    cache.set('k', 'v');
    clock.advance(TTL + 1);
    const hit = cache.get('k');
    expect(hit?.fresh).toBe(false);
    expect(hit?.stale).toBe(true);
    expect(hit?.ageMs).toBe(TTL + 1);
  });

  it('drops an entry once the stale grace window is over', () => {
    const clock = new StubClock();
    const cache = new TtlCache<string>({ ttlMs: TTL, staleGraceMs: GRACE, clock });
    cache.set('k', 'v');
    clock.advance(TTL + GRACE + 1);
    expect(cache.get('k')).toBeUndefined();
    expect(cache.size).toBe(0);
  });

  it('counts hits, misses and stale hits', () => {
    const clock = new StubClock();
    const cache = new TtlCache<string>({ ttlMs: TTL, staleGraceMs: GRACE, clock });
    cache.set('k', 'v');
    cache.get('k');
    cache.get('missing');
    clock.advance(TTL + 1);
    cache.get('k');
    expect(cache.stats).toEqual({ hits: 1, misses: 1, staleHits: 1 });
  });

  it('evicts the oldest entry when full', () => {
    const clock = new StubClock();
    const cache = new TtlCache<string>({ ttlMs: TTL, staleGraceMs: GRACE, clock, maxEntries: 2 });
    cache.set('a', '1');
    cache.set('b', '2');
    cache.set('c', '3');
    expect(cache.get('a')).toBeUndefined();
    expect(cache.get('c')?.value).toBe('3');
  });
});

describe('provider caching (stub transport, stub clock)', () => {
  const env = {
    MARKET_DATA_PROVIDER: 'coingecko',
    COINGECKO_API_KEY: 'test-key-not-a-real-credential',
    COINGECKO_PRICE_TTL_MS: '30000',
    COINGECKO_STALE_GRACE_MS: '60000',
  };

  it('serves a second read from cache without a second HTTP call', async () => {
    const clock = new StubClock();
    const transport = new StubTransport();
    const { provider } = createMarketDataProvider(env, {
      transport,
      clock,
      sleeper: new RecordingSleeper(clock),
    });
    transport.enqueue(jsonResponse({ [COINGECKO_ASSET_IDS.BTC]: { usd: 65000 } }));

    const first = await provider.getReferencePrice('BTC');
    const second = await provider.getReferencePrice('BTC');

    expect(first.ok && second.ok).toBe(true);
    expect(transport.callCount).toBe(1);
    if (!second.ok) return;
    expect(second.data.stale).toBe(false);
    expect(second.data.ageMs).toBe(0);
  });

  it('labels a stale cache hit as stale with its age when the provider fails', async () => {
    const clock = new StubClock();
    const transport = new StubTransport();
    const { provider } = createMarketDataProvider(env, {
      transport,
      clock,
      sleeper: new RecordingSleeper(clock),
    });
    transport.enqueue(jsonResponse({ [COINGECKO_ASSET_IDS.BTC]: { usd: 65000 } }));
    await provider.getReferencePrice('BTC');

    clock.advance(31_000); // past TTL, inside grace
    transport.enqueue(jsonResponse({}, 500));
    transport.enqueue(jsonResponse({}, 500));
    transport.enqueue(jsonResponse({}, 500)); // maxRetries = 2 -> three attempts

    const result = await provider.getReferencePrice('BTC');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.stale).toBe(true);
    expect(result.data.ageMs).toBe(31_000);
    expect(result.data.staleReason).toContain('HTTP 500');
  });

  it('reports unavailable rather than stale once the grace window has passed', async () => {
    const clock = new StubClock();
    const transport = new StubTransport();
    const { provider } = createMarketDataProvider(env, {
      transport,
      clock,
      sleeper: new RecordingSleeper(clock),
    });
    transport.enqueue(jsonResponse({ [COINGECKO_ASSET_IDS.BTC]: { usd: 65000 } }));
    await provider.getReferencePrice('BTC');

    clock.advance(30_000 + 60_000 + 1);
    transport.enqueue(jsonResponse({}, 503));
    transport.enqueue(jsonResponse({}, 503));
    transport.enqueue(jsonResponse({}, 503));

    const result = await provider.getReferencePrice('BTC');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('unavailable');
  });
});
