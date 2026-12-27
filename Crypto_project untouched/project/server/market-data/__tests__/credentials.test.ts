/**
 * Credentials and the gate.
 *
 * The important assertions: with no key every call is `not_configured` and the
 * transport is never touched (zero calls, no invented data); the key is read
 * only from COINGECKO_API_KEY; a VITE_-prefixed key is never read; and no error
 * message or redacted config ever contains the key.
 */
import { describe, expect, it } from 'vitest';
import { readMarketDataConfig, redactConfig } from '../config.ts';
import { createMarketDataProvider } from '../index.ts';
import { COINGECKO_ASSET_IDS } from '../assets.ts';
import { RecordingSleeper, StubClock, StubTransport, jsonResponse } from '../testing/stubs.ts';

const KEY = 'secret-test-key-do-not-log-1234';

describe('gate defaults', () => {
  it('defaults to no provider when the environment is empty', () => {
    const config = readMarketDataConfig({});
    expect(config.provider).toBe('none');
    expect(config.enabled).toBe(false);
    expect(config.apiKey).toBeNull();
    expect(config.disabledReason).toContain('MARKET_DATA_PROVIDER');
  });

  it('stays off when the provider is set but the key is missing', () => {
    const config = readMarketDataConfig({ MARKET_DATA_PROVIDER: 'coingecko' });
    expect(config.provider).toBe('coingecko');
    expect(config.enabled).toBe(false);
    expect(config.disabledReason).toContain('COINGECKO_API_KEY');
  });

  it('enables only with provider=coingecko and a key present', () => {
    const config = readMarketDataConfig({ MARKET_DATA_PROVIDER: 'coingecko', COINGECKO_API_KEY: KEY });
    expect(config.enabled).toBe(true);
    expect(config.disabledReason).toBeNull();
  });

  it('treats an unknown provider value as none', () => {
    const config = readMarketDataConfig({ MARKET_DATA_PROVIDER: 'binance', COINGECKO_API_KEY: KEY });
    expect(config.provider).toBe('none');
    expect(config.enabled).toBe(false);
    expect(config.disabledReason).toContain('unknown value');
  });

  it('uses the public API base by default and honours COINGECKO_API_BASE', () => {
    expect(readMarketDataConfig({}).apiBase).toBe('https://pro-api.coingecko.com/api/v3');
    expect(readMarketDataConfig({ COINGECKO_API_PLAN: 'demo' }).apiBase).toBe(
      'https://api.coingecko.com/api/v3',
    );
    expect(readMarketDataConfig({ COINGECKO_API_BASE: 'https://example.invalid/api/v3' }).apiBase).toBe(
      'https://example.invalid/api/v3',
    );
  });
});

describe('unconfigured mode', () => {
  it('returns not_configured for every call and makes zero network calls (no key)', async () => {
    const transport = new StubTransport();
    const clock = new StubClock();
    const { provider } = createMarketDataProvider(
      { MARKET_DATA_PROVIDER: 'coingecko' },
      { transport, clock, sleeper: new RecordingSleeper(clock) },
    );

    expect(provider.isConfigured).toBe(false);
    expect(provider.attribution).toBeNull();

    const price = await provider.getReferencePrice('BTC');
    const series = await provider.getHistorical('ETH', '7d');
    const live = provider.subscribeLive('SOL', () => undefined);

    expect(price.ok).toBe(false);
    expect(series.ok).toBe(false);
    expect(live.ok).toBe(false);
    for (const result of [price, series, live]) {
      if (result.ok) return;
      expect(result.error.code).toBe('not_configured');
      expect(result.error.message).toContain('COINGECKO_API_KEY');
    }
    expect(transport.callCount).toBe(0);
  });

  it('returns not_configured with the default gate and makes zero network calls', async () => {
    const transport = new StubTransport();
    const clock = new StubClock();
    const { provider } = createMarketDataProvider(
      {},
      { transport, clock, sleeper: new RecordingSleeper(clock) },
    );
    expect(provider.name).toBe('none');
    expect(provider.isConfigured).toBe(false);
    const result = await provider.getReferencePrice('BTC');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('not_configured');
    expect(transport.callCount).toBe(0);
  });

  it('ignores a VITE_-prefixed key (client-bundle variables are not server secrets)', async () => {
    const transport = new StubTransport();
    const clock = new StubClock();
    const { provider, config } = createMarketDataProvider(
      { MARKET_DATA_PROVIDER: 'coingecko', VITE_COINGECKO_API_KEY: KEY },
      { transport, clock, sleeper: new RecordingSleeper(clock) },
    );
    expect(config.apiKey).toBeNull();
    expect(provider.isConfigured).toBe(false);
    const result = await provider.getReferencePrice('BTC');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('not_configured');
    expect(transport.callCount).toBe(0);
  });
});

describe('key handling when configured', () => {
  it('sends the key as the pro header and never in the URL', async () => {
    const transport = new StubTransport();
    const clock = new StubClock();
    const { provider } = createMarketDataProvider(
      { MARKET_DATA_PROVIDER: 'coingecko', COINGECKO_API_KEY: KEY },
      { transport, clock, sleeper: new RecordingSleeper(clock) },
    );
    transport.enqueue(jsonResponse({ [COINGECKO_ASSET_IDS.BTC]: { usd: 1 } }));
    await provider.getReferencePrice('BTC');

    expect(transport.calls).toHaveLength(1);
    expect(transport.calls[0].url).not.toContain(KEY);
    expect(transport.calls[0].headers['x-cg-pro-api-key']).toBe(KEY);
  });

  it('redacts the key from the config summary and from error messages', async () => {
    const transport = new StubTransport();
    const clock = new StubClock();
    const { provider, config } = createMarketDataProvider(
      { MARKET_DATA_PROVIDER: 'coingecko', COINGECKO_API_KEY: KEY },
      { transport, clock, sleeper: new RecordingSleeper(clock) },
    );
    expect(redactConfig(config).apiKey).toBe('<redacted>');

    transport.enqueue(jsonResponse({}, 401));
    const result = await provider.getReferencePrice('BTC');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.message).not.toContain(KEY);
    expect(JSON.stringify((provider as unknown as { describe(): unknown }).describe())).not.toContain(KEY);
  });
});
