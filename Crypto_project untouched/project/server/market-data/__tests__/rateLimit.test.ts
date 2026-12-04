/**
 * Rate limiting: token bucket + concurrency, on a stub clock. Also proves the
 * provider reports `rate_limited` (with a retry hint) instead of hanging or
 * hammering the provider when its budget is spent.
 */
import { describe, expect, it } from 'vitest';
import { ConcurrencyLimiter, RateLimiter, TokenBucket } from '../rateLimit.ts';
import { createMarketDataProvider } from '../index.ts';
import { COINGECKO_ASSET_IDS } from '../assets.ts';
import { RecordingSleeper, StubClock, StubTransport, jsonResponse } from '../testing/stubs.ts';

describe('TokenBucket', () => {
  it('allows a burst up to capacity, then refuses', () => {
    const clock = new StubClock();
    const bucket = new TokenBucket({ capacity: 3, refillPerSecond: 1, clock });
    expect(bucket.take()).toBe(true);
    expect(bucket.take()).toBe(true);
    expect(bucket.take()).toBe(true);
    expect(bucket.take()).toBe(false);
  });

  it('refills at the configured rate as the clock advances', () => {
    const clock = new StubClock();
    const bucket = new TokenBucket({ capacity: 2, refillPerSecond: 0.5, clock }); // 1 token / 2s
    bucket.take();
    bucket.take();
    expect(bucket.take()).toBe(false);
    clock.advance(2_000);
    expect(bucket.take()).toBe(true);
    expect(bucket.available).toBeCloseTo(0, 5);
  });

  it('never exceeds capacity when left alone', () => {
    const clock = new StubClock();
    const bucket = new TokenBucket({ capacity: 2, refillPerSecond: 10, clock });
    clock.advance(600_000);
    expect(bucket.available).toBe(2);
  });

  it('reports how long until a token is available', () => {
    const clock = new StubClock();
    const bucket = new TokenBucket({ capacity: 1, refillPerSecond: 0.5, clock }); // 1 / 2s
    expect(bucket.take()).toBe(true);
    expect(bucket.msUntil(1)).toBe(2_000);
    clock.advance(1_000);
    expect(bucket.msUntil(1)).toBe(1_000);
  });
});

describe('ConcurrencyLimiter', () => {
  it('caps in-flight work and drains the queue', async () => {
    const limiter = new ConcurrencyLimiter(2);
    let peak = 0;
    let active = 0;
    const job = async () => {
      active += 1;
      peak = Math.max(peak, active);
      await Promise.resolve();
      active -= 1;
    };
    await Promise.all([limiter.run(job), limiter.run(job), limiter.run(job), limiter.run(job)]);
    expect(peak).toBeLessThanOrEqual(2);
    expect(limiter.inFlight).toBe(0);
    expect(limiter.queued).toBe(0);
  });
});

describe('RateLimiter', () => {
  it('sizes its bucket from calls-per-minute', () => {
    const clock = new StubClock();
    const limiter = new RateLimiter({ callsPerMinute: 60, burst: 2, clock });
    expect(limiter.tryAcquire()).toBe(true);
    expect(limiter.tryAcquire()).toBe(true);
    expect(limiter.tryAcquire()).toBe(false);
    clock.advance(1_000); // 60/min = 1 per second
    expect(limiter.tryAcquire()).toBe(true);
  });
});

describe('provider under its own rate limit', () => {
  it('returns rate_limited with a retry hint and makes no further call', async () => {
    const clock = new StubClock();
    const transport = new StubTransport();
    const { provider } = createMarketDataProvider(
      {
        MARKET_DATA_PROVIDER: 'coingecko',
        COINGECKO_API_KEY: 'test-key-not-a-real-credential',
        COINGECKO_MAX_CALLS_PER_MINUTE: '1',
        COINGECKO_MAX_BURST: '1',
      },
      { transport, clock, sleeper: new RecordingSleeper(clock) },
    );
    transport.enqueue(jsonResponse({ [COINGECKO_ASSET_IDS.BTC]: { usd: 65000 } }));

    const first = await provider.getReferencePrice('BTC');
    expect(first.ok).toBe(true);
    expect(transport.callCount).toBe(1);

    const second = await provider.getReferencePrice('ETH');
    expect(second.ok).toBe(false);
    if (second.ok) return;
    expect(second.error.code).toBe('rate_limited');
    expect(second.error.retryAfterMs).toBeGreaterThan(0);
    expect(transport.callCount).toBe(1); // budget spent: no second call
  });
});
