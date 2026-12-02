/**
 * The adapter contract, run unchanged against two implementations:
 *   1. CoinGeckoProvider (fed by a stub transport — no network)
 *   2. StubMarketDataProvider (a second implementation of the same interface)
 *
 * Proving both satisfy the same contract is the swappability proof: replacing
 * CoinGecko with another vendor means implementing MarketDataProvider and
 * nothing else.
 */
import { describe, expect, it } from 'vitest';
import { createMarketDataProvider } from '../index.ts';
import { COINGECKO_ASSET_IDS } from '../assets.ts';
import type { MarketDataProvider } from '../types.ts';
import { SUPPORTED_ASSETS, HISTORICAL_RANGES } from '../types.ts';
import { RecordingSleeper, StubClock, StubMarketDataProvider, StubTransport, jsonResponse } from '../testing/stubs.ts';

const CONFIGURED_ENV = {
  MARKET_DATA_PROVIDER: 'coingecko',
  COINGECKO_API_KEY: 'test-key-not-a-real-credential',
};

interface Harness {
  provider: MarketDataProvider;
  transport: StubTransport;
  clock: StubClock;
}

function coingeckoHarness(): Harness {
  const clock = new StubClock();
  const transport = new StubTransport();
  const { provider } = createMarketDataProvider(CONFIGURED_ENV, {
    transport,
    clock,
    sleeper: new RecordingSleeper(clock),
  });
  return { provider, transport, clock };
}

function stubHarness(): Harness {
  const clock = new StubClock();
  const transport = new StubTransport();
  return { provider: new StubMarketDataProvider(), transport, clock };
}

const implementations: Array<[string, () => Harness]> = [
  ['CoinGeckoProvider (stub transport)', coingeckoHarness],
  ['StubMarketDataProvider', stubHarness],
];

describe.each(implementations)('MarketDataProvider contract: %s', (_label, build) => {
  it('is configured and reports a provider id', () => {
    const { provider } = build();
    expect(provider.isConfigured).toBe(true);
    expect(typeof provider.name).toBe('string');
  });

  it('returns reference prices tagged as reference, for the four listed assets only', async () => {
    for (const asset of SUPPORTED_ASSETS) {
      const { provider, transport } = build();
      if (provider.name === 'coingecko') {
        transport.enqueue(
          jsonResponse({ [COINGECKO_ASSET_IDS[asset]]: { usd: 123.45, last_updated_at: 1_700_000_000 } }),
        );
      }
      const result = await provider.getReferencePrice(asset);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.data.kind).toBe('reference');
      expect(result.data.asset).toBe(asset);
      expect(result.data.priceUsd).toMatch(/^\d+(\.\d+)?$/);
      expect(Number(result.data.priceUsd)).toBeGreaterThan(0);
      expect(result.data.stale).toBe(false);
      expect(typeof result.data.fetchedAt).toBe('string');
      expect(Number.isNaN(Date.parse(result.data.fetchedAt))).toBe(false);
    }
  });

  it('rejects an asset outside BTC/ETH/USDT/SOL without a network call', async () => {
    const { provider, transport } = build();
    const result = await provider.getReferencePrice('DOGE' as never);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('unsupported_asset');
    expect(transport.callCount).toBe(0);
  });

  it('returns historical reference series for every supported range', async () => {
    for (const range of HISTORICAL_RANGES) {
      const { provider, transport } = build();
      if (provider.name === 'coingecko') {
        transport.enqueue(jsonResponse({ prices: [[1_700_000_000_000, 100.5], [1_700_000_060_000, 101.5]] }));
      }
      const result = await provider.getHistorical('BTC', range);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.data.kind).toBe('reference');
      expect(result.data.range).toBe(range);
      expect(result.data.points.length).toBeGreaterThan(0);
      for (const point of result.data.points) {
        expect(typeof point.t).toBe('number');
        expect(point.priceUsd).toMatch(/^\d+(\.\d+)?$/);
      }
    }
  });

  it('rejects an unsupported historical range without a network call', async () => {
    const { provider, transport } = build();
    const result = await provider.getHistorical('BTC', '5y' as never);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('unsupported_range');
    expect(transport.callCount).toBe(0);
  });

  it('reports live streaming as unsupported instead of inventing a stream', () => {
    const { provider } = build();
    for (const asset of SUPPORTED_ASSETS) {
      const result = provider.subscribeLive(asset, () => {
        throw new Error('no tick may be delivered when live is unsupported');
      });
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.code).toBe('unsupported_live');
      expect(result.error.message.length).toBeGreaterThan(10);
    }
  });
});
