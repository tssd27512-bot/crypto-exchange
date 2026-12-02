/**
 * Rate limiting for the market-data provider: a token bucket (sustained budget +
 * burst) plus a concurrency cap. Both are driven by an injected clock, so the
 * tests prove the behaviour without waiting on real time.
 *
 * A request that cannot get a token is NOT queued indefinitely: the caller gets
 * `rate_limited` with the number of milliseconds until a token is available, so
 * the UI can say something true instead of hanging.
 */
import type { Clock } from './clock.ts';
import { systemClock } from './clock.ts';

export interface TokenBucketOptions {
  /** Tokens available at once. */
  capacity: number;
  /** Sustained refill rate. */
  refillPerSecond: number;
  clock?: Clock;
}

export class TokenBucket {
  private readonly capacity: number;
  private readonly refillPerSecond: number;
  private readonly clock: Clock;
  private tokens: number;
  private lastRefillAt: number;

  constructor(options: TokenBucketOptions) {
    this.capacity = Math.max(1, options.capacity);
    this.refillPerSecond = Math.max(0, options.refillPerSecond);
    this.clock = options.clock ?? systemClock;
    this.tokens = this.capacity;
    this.lastRefillAt = this.clock.now();
  }

  private refill(): void {
    const now = this.clock.now();
    const elapsedMs = Math.max(0, now - this.lastRefillAt);
    if (elapsedMs > 0) {
      this.tokens = Math.min(this.capacity, this.tokens + (elapsedMs / 1000) * this.refillPerSecond);
      this.lastRefillAt = now;
    }
  }

  get available(): number {
    this.refill();
    return this.tokens;
  }

  /** Take `count` tokens if they are there. Returns false without consuming. */
  take(count = 1): boolean {
    this.refill();
    if (this.tokens + 1e-9 >= count) {
      this.tokens -= count;
      return true;
    }
    return false;
  }

  /** Milliseconds until `count` tokens will be available (0 if available now). */
  msUntil(count = 1): number {
    this.refill();
    if (this.tokens + 1e-9 >= count) return 0;
    if (this.refillPerSecond <= 0) return Number.POSITIVE_INFINITY;
    const missing = count - this.tokens;
    return Math.ceil((missing / this.refillPerSecond) * 1000);
  }
}

/** Caps how many requests are in flight at once. */
export class ConcurrencyLimiter {
  private active = 0;
  private readonly queue: Array<() => void> = [];

  constructor(private readonly max: number) {
    this.max = Math.max(1, max);
  }

  get inFlight(): number {
    return this.active;
  }

  get queued(): number {
    return this.queue.length;
  }

  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.max) {
      await new Promise<void>((resolve) => this.queue.push(resolve));
    }
    this.active += 1;
    try {
      return await fn();
    } finally {
      this.active -= 1;
      const next = this.queue.shift();
      if (next) next();
    }
  }
}

export interface RateLimiterOptions {
  callsPerMinute: number;
  burst?: number;
  clock?: Clock;
}

export class RateLimiter {
  readonly bucket: TokenBucket;

  constructor(options: RateLimiterOptions) {
    this.bucket = new TokenBucket({
      capacity: options.burst ?? Math.max(1, Math.min(options.callsPerMinute, 5)),
      refillPerSecond: options.callsPerMinute / 60,
      clock: options.clock,
    });
  }

  tryAcquire(): boolean {
    return this.bucket.take(1);
  }

  msUntilAvailable(): number {
    return this.bucket.msUntil(1);
  }
}
