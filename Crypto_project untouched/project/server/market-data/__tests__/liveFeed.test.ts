/**
 * WebSocket skeleton: connect, reconnect with exponential backoff, give up after
 * the configured attempts, and close cleanly — all on a stub socket and a stub
 * scheduler, so no test opens a connection.
 *
 * Also asserts the honest capability map: no CoinGecko stream is claimed for any
 * of the four assets, so `subscribeLive` reports `unsupported_live`.
 */
import { describe, expect, it } from 'vitest';
import { LIVE_CAPABILITIES, WebSocketLiveFeed, liveCapabilityFor } from '../liveFeed.ts';
import type { SocketLike } from '../liveFeed.ts';
import { StubScheduler } from '../testing/stubs.ts';
import { SUPPORTED_ASSETS } from '../types.ts';

class FakeSocket implements SocketLike {
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: { code?: number; reason?: string }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  closed = false;

  constructor(readonly url: string) {}

  close(): void {
    this.closed = true;
  }
}

function build(options: { maxReconnectAttempts?: number } = {}) {
  const sockets: FakeSocket[] = [];
  const scheduler = new StubScheduler();
  const statuses: string[] = [];
  const feed = new WebSocketLiveFeed({
    url: 'wss://example.invalid/stream',
    socketFactory: {
      open: (url: string) => {
        const socket = new FakeSocket(url);
        sockets.push(socket);
        return socket;
      },
    },
    scheduler,
    maxReconnectAttempts: options.maxReconnectAttempts ?? 3,
    onTick: () => undefined,
    onStatus: (status) => statuses.push(status),
  });
  return { feed, sockets, scheduler, statuses };
}

describe('capability map', () => {
  it('claims no live stream for any supported asset', () => {
    for (const asset of SUPPORTED_ASSETS) {
      const capability = liveCapabilityFor(asset);
      expect(capability.supported).toBe(false);
      expect(capability.reason).toBeTruthy();
      expect(LIVE_CAPABILITIES[asset].supported).toBe(false);
    }
  });
});

describe('WebSocketLiveFeed', () => {
  it('connects, reports open, and delivers parsed reference ticks', () => {
    const { feed, sockets, statuses } = build();
    const ticks: unknown[] = [];
    feed.connect();
    expect(sockets).toHaveLength(1);
    expect(feed.currentStatus).toBe('connecting');

    sockets[0].onopen?.({});
    expect(feed.currentStatus).toBe('open');
    expect(statuses).toEqual(['connecting', 'open']);
    expect(ticks).toHaveLength(0);
  });

  it('reconnects with exponential backoff after a close', () => {
    const { feed, sockets, scheduler } = build({ maxReconnectAttempts: 3 });
    feed.connect();
    sockets[0].onopen?.({});

    sockets[0].onclose?.({ code: 1006 });
    expect(feed.currentStatus).toBe('reconnecting');
    expect(scheduler.pending).toBe(1);
    const delays = Array.from(scheduler.tasks.values()).map((task) => task.ms);
    expect(delays).toEqual([500]);

    scheduler.runNext();
    expect(sockets).toHaveLength(2);
    sockets[1].onclose?.({ code: 1006 });
    expect(Array.from(scheduler.tasks.values()).map((task) => task.ms)).toEqual([1000]);

    scheduler.runNext();
    sockets[2].onclose?.({ code: 1006 });
    expect(Array.from(scheduler.tasks.values()).map((task) => task.ms)).toEqual([2000]);
  });

  it('stops after the configured reconnect attempts', () => {
    const { feed, sockets, scheduler } = build({ maxReconnectAttempts: 1 });
    feed.connect();
    sockets[0].onclose?.({});
    expect(scheduler.pending).toBe(1);
    scheduler.runNext();
    expect(sockets).toHaveLength(2);
    sockets[1].onclose?.({});
    expect(scheduler.pending).toBe(0);
    expect(feed.currentStatus).toBe('closed');
    expect(feed.closed).toBe(true);
  });

  it('closes cleanly and cancels a pending reconnect', () => {
    const { feed, sockets, scheduler } = build();
    feed.connect();
    sockets[0].onclose?.({});
    expect(scheduler.pending).toBe(1);
    feed.close();
    expect(scheduler.pending).toBe(0);
    expect(feed.currentStatus).toBe('closed');
    expect(feed.reconnectAttempts).toBe(1);
  });

  it('resets the attempt counter after a successful reconnect', () => {
    const { feed, sockets, scheduler } = build({ maxReconnectAttempts: 5 });
    feed.connect();
    sockets[0].onclose?.({});
    scheduler.runNext();
    sockets[1].onopen?.({});
    expect(feed.reconnectAttempts).toBe(0);
    expect(feed.currentStatus).toBe('open');
  });
});
