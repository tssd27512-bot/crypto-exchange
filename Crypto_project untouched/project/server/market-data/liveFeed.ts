/**
 * WebSocket skeleton for live reference updates.
 *
 * CoinGecko's official API documents REST endpoints for spot prices and market
 * charts; it does not document a spot-price WebSocket stream for BTC/ETH/USDT/SOL
 * on the Analyst plan. This file therefore ships the transport skeleton —
 * connect / reconnect / exponential backoff / close, driven by an injected
 * scheduler — with an EMPTY capability map: every asset currently reports
 * `supported: false` with the reason, and the provider turns that into an honest
 * `unsupported_live` result. Nothing here fabricates a stream, and no test or
 * code path opens a socket.
 *
 * When a real stream is contracted, implementing it means: fill in
 * LIVE_CAPABILITIES for the covered assets, pass a SocketFactory, and map the
 * incoming frames to LiveTick. The reconnection logic already exists.
 */
import type { Clock, Scheduler } from './clock.ts';
import { systemClock, systemScheduler } from './clock.ts';
import type { Asset, LiveSubscription, LiveTick } from './types.ts';

/** The subset of a WebSocket this adapter needs, so tests can stub it. */
export interface SocketLike {
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: { code?: number; reason?: string }) => void) | null;
  onerror: ((event: unknown) => void) | null;
  close(): void;
}

export interface SocketFactory {
  open(url: string, headers: Record<string, string>): SocketLike;
}

export interface LiveCapability {
  supported: boolean;
  /** Present when unsupported: what the operator should tell a customer. */
  reason?: string;
}

/**
 * Per-asset live coverage. Empty by design today: no CoinGecko WebSocket is
 * configured for these assets, so live reference streaming is unsupported.
 */
export const LIVE_CAPABILITIES: Readonly<Record<Asset, LiveCapability>> = {
  BTC: {
    supported: false,
    reason:
      'No CoinGecko WebSocket stream for BTC reference prices is configured on this plan; reference prices are REST-only.',
  },
  ETH: {
    supported: false,
    reason:
      'No CoinGecko WebSocket stream for ETH reference prices is configured on this plan; reference prices are REST-only.',
  },
  USDT: {
    supported: false,
    reason:
      'No CoinGecko WebSocket stream for USDT reference prices is configured on this plan; reference prices are REST-only.',
  },
  SOL: {
    supported: false,
    reason:
      'No CoinGecko WebSocket stream for SOL reference prices is configured on this plan; reference prices are REST-only.',
  },
};

export function liveCapabilityFor(asset: Asset): LiveCapability {
  return LIVE_CAPABILITIES[asset] ?? { supported: false, reason: `${asset} is not a supported asset.` };
}

interface ResolvedLiveFeedOptions {
  url: string;
  socketFactory: SocketFactory;
  headers: Record<string, string>;
  clock: Clock;
  scheduler: Scheduler;
  baseBackoffMs: number;
  maxBackoffMs: number;
  maxReconnectAttempts: number;
  onTick: (tick: LiveTick) => void;
  onStatus?: (status: FeedStatus, detail?: string) => void;
}

export type FeedStatus = 'idle' | 'connecting' | 'open' | 'reconnecting' | 'closed';

export interface LiveFeedOptions {
  url: string;
  socketFactory: SocketFactory;
  headers?: Record<string, string>;
  clock?: Clock;
  scheduler?: Scheduler;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
  maxReconnectAttempts?: number;
  onTick: (tick: LiveTick) => void;
  onStatus?: (status: FeedStatus, detail?: string) => void;
}

/** Connect/reconnect/backoff skeleton. No asset is wired to it yet. */
export class WebSocketLiveFeed implements LiveSubscription {
  private readonly options: ResolvedLiveFeedOptions;
  private socket: SocketLike | null = null;
  private status: FeedStatus = 'idle';
  private attempts = 0;
  private timer: unknown = null;

  constructor(options: LiveFeedOptions) {
    this.options = {
      url: options.url,
      socketFactory: options.socketFactory,
      headers: options.headers ?? {},
      clock: options.clock ?? systemClock,
      scheduler: options.scheduler ?? systemScheduler,
      baseBackoffMs: options.baseBackoffMs ?? 500,
      maxBackoffMs: options.maxBackoffMs ?? 30_000,
      maxReconnectAttempts: options.maxReconnectAttempts ?? 5,
      onTick: options.onTick,
      ...(options.onStatus ? { onStatus: options.onStatus } : {}),
    };
  }

  get currentStatus(): FeedStatus {
    return this.status;
  }

  get reconnectAttempts(): number {
    return this.attempts;
  }

  get closed(): boolean {
    return this.status === 'closed';
  }

  connect(): void {
    if (this.status === 'closed') return;
    this.setStatus('connecting');
    const socket = this.options.socketFactory.open(this.options.url, this.options.headers);
    this.socket = socket;
    socket.onopen = () => {
      this.attempts = 0;
      this.setStatus('open');
    };
    socket.onmessage = (event) => {
      const tick = parseTick(event.data);
      if (tick !== null) this.options.onTick(tick);
    };
    socket.onerror = () => {
      // A close event normally follows; schedule from there so backoff is single.
    };
    socket.onclose = () => {
      this.socket = null;
      if (this.status === 'closed') return;
      this.scheduleReconnect();
    };
  }

  private scheduleReconnect(): void {
    if (this.attempts >= this.options.maxReconnectAttempts) {
      this.setStatus('closed', 'Reconnect attempts exhausted.');
      return;
    }
    this.attempts += 1;
    const delay = Math.min(
      this.options.maxBackoffMs,
      this.options.baseBackoffMs * 2 ** (this.attempts - 1),
    );
    this.setStatus('reconnecting', `Retrying in ${delay}ms (attempt ${this.attempts}).`);
    this.timer = this.options.scheduler.setTimeout(() => {
      this.timer = null;
      this.connect();
    }, delay);
  }

  close(): void {
    if (this.timer !== null) {
      this.options.scheduler.clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.socket !== null) {
      const socket = this.socket;
      this.socket = null;
      socket.onclose = null;
      socket.close();
    }
    this.setStatus('closed');
  }

  private setStatus(status: FeedStatus, detail?: string): void {
    this.status = status;
    this.options.onStatus?.(status, detail);
  }
}

function parseTick(data: unknown): LiveTick | null {
  if (typeof data !== 'string') return null;
  try {
    const parsed = JSON.parse(data) as Record<string, unknown>;
    if (typeof parsed.asset !== 'string' || typeof parsed.priceUsd !== 'string') return null;
    const at = typeof parsed.at === 'number' ? parsed.at : null;
    if (at === null) return null;
    return {
      kind: 'reference',
      asset: parsed.asset as Asset,
      priceUsd: parsed.priceUsd,
      at,
      source: 'coingecko',
    };
  } catch {
    return null;
  }
}
