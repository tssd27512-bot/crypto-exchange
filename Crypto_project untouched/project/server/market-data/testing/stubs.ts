/**
 * Test doubles. Nothing here is used in production code paths: the adapter tests
 * inject these so no test ever reaches the network or waits on a real timer.
 */
import type { Clock, Scheduler, Sleeper } from '../clock.ts';
import type { HttpResponse, Transport, HttpRequest } from '../transport.ts';
import type {
  Asset,
  Attribution,
  HistoricalRange,
  HistoricalSeries,
  LiveSubscription,
  LiveTick,
  MarketDataProvider,
  ReferencePrice,
  Result,
} from '../types.ts';
import { err, isHistoricalRange, isSupportedAsset, ok } from '../types.ts';

/** A clock the test moves by hand. */
export class StubClock implements Clock {
  private current: number;

  constructor(start = 1_700_000_000_000) {
    this.current = start;
  }

  now(): number {
    return this.current;
  }

  advance(ms: number): void {
    this.current += ms;
  }
}

/** Records requested sleeps and advances the stub clock by the same amount. */
export class RecordingSleeper implements Sleeper {
  readonly sleeps: number[] = [];

  constructor(private readonly clock: StubClock) {}

  async sleep(ms: number): Promise<void> {
    this.sleeps.push(ms);
    this.clock.advance(ms);
  }
}

/** A scheduler the test fires by hand. */
export class StubScheduler implements Scheduler {
  private seq = 0;
  readonly tasks = new Map<number, { fn: () => void; ms: number }>();

  setTimeout(fn: () => void, ms: number): unknown {
    this.seq += 1;
    this.tasks.set(this.seq, { fn, ms });
    return this.seq;
  }

  clearTimeout(handle: unknown): void {
    this.tasks.delete(handle as number);
  }

  get pending(): number {
    return this.tasks.size;
  }

  /** Fire the earliest scheduled task. */
  runNext(): void {
    const first = this.tasks.entries().next();
    if (first.done) return;
    const [handle, task] = first.value;
    this.tasks.delete(handle);
    task.fn();
  }
}

/** Canned responses; every call is recorded so tests can assert zero calls. */
export class StubTransport implements Transport {
  readonly calls: Array<{ url: string; headers: Record<string, string> }> = [];
  private readonly queue: Array<HttpResponse | Error> = [];

  enqueue(response: HttpResponse | Error): this {
    this.queue.push(response);
    return this;
  }

  get callCount(): number {
    return this.calls.length;
  }

  async send(request: HttpRequest): Promise<HttpResponse> {
    this.calls.push({ url: request.url, headers: { ...request.headers } });
    const next = this.queue.shift();
    if (next === undefined) {
      throw new Error('StubTransport: no response queued for this request');
    }
    if (next instanceof Error) throw next;
    return next;
  }
}

export function jsonResponse(
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
): HttpResponse {
  return { status, headers, body };
}

/**
 * A second, independent implementation of MarketDataProvider with fixed values.
 *
 * Its whole job is to prove the interface is swappable: the contract suite runs
 * unchanged against this and against the CoinGecko provider (fed by a stub
 * transport). It is exported for tests only — the factory cannot select it.
 */
export class StubMarketDataProvider implements MarketDataProvider {
  readonly name = 'stub' as const;
  readonly attribution: Attribution | null = null;
  readonly isConfigured = true;
  private readonly prices: Record<Asset, string> = {
    BTC: '65000.00',
    ETH: '3200.00',
    USDT: '1.00',
    SOL: '150.00',
  };

  async getReferencePrice(asset: Asset): Promise<Result<ReferencePrice>> {
    if (!isSupportedAsset(asset)) {
      return err<ReferencePrice>('unsupported_asset', `${String(asset)} is not supported.`);
    }
    return ok({
      kind: 'reference',
      asset,
      priceUsd: this.prices[asset],
      source: this.name,
      fetchedAt: new Date(1_700_000_000_000).toISOString(),
      ageMs: 0,
      stale: false,
    });
  }

  async getHistorical(asset: Asset, range: HistoricalRange): Promise<Result<HistoricalSeries>> {
    if (!isSupportedAsset(asset)) {
      return err<HistoricalSeries>('unsupported_asset', `${String(asset)} is not supported.`);
    }
    if (!isHistoricalRange(range)) {
      return err<HistoricalSeries>('unsupported_range', `${String(range)} is not supported.`);
    }
    return ok({
      kind: 'reference',
      asset,
      range,
      points: [
        { t: 1_699_999_000_000, priceUsd: this.prices[asset] },
        { t: 1_700_000_000_000, priceUsd: this.prices[asset] },
      ],
      source: this.name,
      fetchedAt: new Date(1_700_000_000_000).toISOString(),
      ageMs: 0,
      stale: false,
    });
  }

  subscribeLive(asset: Asset, _onTick: (tick: LiveTick) => void): Result<LiveSubscription> {
    void _onTick; // stub offers no live stream
    return err<LiveSubscription>(
      'unsupported_live',
      `Stub provider has no live stream for ${String(asset)}.`,
    );
  }
}
