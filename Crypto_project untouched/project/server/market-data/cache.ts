/**
 * TTL cache for reference data, so prices are fetched sparingly.
 *
 * Rules:
 *  - A hit inside the TTL is fresh.
 *  - A hit past the TTL but inside the stale grace window is returned with
 *    `stale: true` and its age, so the caller must label it as stale. The cache
 *    never reports stale data as fresh.
 *  - Past the grace window the entry is dropped: the caller must fetch again or
 *    report `unavailable`.
 */
import type { Clock } from './clock.ts';
import { systemClock } from './clock.ts';

export interface CacheLookup<T> {
  value: T;
  /** Age of the entry in milliseconds. */
  ageMs: number;
  /** Within TTL. */
  fresh: boolean;
  /** Past TTL (and within the grace window). Never both fresh and stale. */
  stale: boolean;
}

export interface TtlCacheOptions {
  ttlMs: number;
  /** How long past TTL an entry may still be served, labelled stale. 0 = never. */
  staleGraceMs?: number;
  clock?: Clock;
  /** Bounded size; the oldest entry is evicted first. */
  maxEntries?: number;
}

interface Entry<T> {
  value: T;
  storedAt: number;
}

export class TtlCache<T> {
  private readonly entries = new Map<string, Entry<T>>();
  private readonly ttlMs: number;
  private readonly staleGraceMs: number;
  private readonly clock: Clock;
  private readonly maxEntries: number;
  private hits = 0;
  private misses = 0;
  private staleHits = 0;

  constructor(options: TtlCacheOptions) {
    this.ttlMs = options.ttlMs;
    this.staleGraceMs = options.staleGraceMs ?? 0;
    this.clock = options.clock ?? systemClock;
    this.maxEntries = options.maxEntries ?? 256;
  }

  get(key: string): CacheLookup<T> | undefined {
    const entry = this.entries.get(key);
    if (entry === undefined) {
      this.misses += 1;
      return undefined;
    }
    const ageMs = Math.max(0, this.clock.now() - entry.storedAt);
    if (ageMs <= this.ttlMs) {
      this.hits += 1;
      return { value: entry.value, ageMs, fresh: true, stale: false };
    }
    if (ageMs <= this.ttlMs + this.staleGraceMs) {
      this.staleHits += 1;
      return { value: entry.value, ageMs, fresh: false, stale: true };
    }
    this.entries.delete(key);
    this.misses += 1;
    return undefined;
  }

  set(key: string, value: T): void {
    if (this.entries.size >= this.maxEntries && !this.entries.has(key)) {
      const oldest = this.entries.keys().next();
      if (!oldest.done) this.entries.delete(oldest.value);
    }
    this.entries.set(key, { value, storedAt: this.clock.now() });
  }

  delete(key: string): void {
    this.entries.delete(key);
  }

  clear(): void {
    this.entries.clear();
  }

  get size(): number {
    return this.entries.size;
  }

  get stats(): { hits: number; misses: number; staleHits: number } {
    return { hits: this.hits, misses: this.misses, staleHits: this.staleHits };
  }
}
