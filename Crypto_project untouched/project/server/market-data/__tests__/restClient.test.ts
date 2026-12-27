/**
 * REST client behaviour with a stub transport: status mapping, retries with
 * backoff, timeouts and malformed bodies. No network is touched.
 */
import { describe, expect, it } from 'vitest';
import { readMarketDataConfig } from '../config.ts';
import { CoinGeckoRestClient } from '../restClient.ts';
import { HttpTimeoutError } from '../transport.ts';
import { RecordingSleeper, StubClock, StubTransport, jsonResponse } from '../testing/stubs.ts';

function build(env: Record<string, string | undefined> = {}) {
  const clock = new StubClock();
  const transport = new StubTransport();
  const sleeper = new RecordingSleeper(clock);
  const config = readMarketDataConfig({
    MARKET_DATA_PROVIDER: 'coingecko',
    COINGECKO_API_KEY: 'test-key-not-a-real-credential',
    ...env,
  });
  const client = new CoinGeckoRestClient({ config, transport, clock, sleeper });
  return { client, transport, clock, sleeper, config };
}

describe('CoinGeckoRestClient', () => {
  it('builds the documented reference-price URL for the mapped asset id', async () => {
    const { client, transport } = build();
    transport.enqueue(jsonResponse({ bitcoin: { usd: 65000, last_updated_at: 1_700_000_000 } }));
    const result = await client.getReferencePrice('BTC');
    expect(result.ok).toBe(true);
    expect(transport.calls[0].url).toBe(
      'https://pro-api.coingecko.com/api/v3/simple/price?ids=bitcoin&vs_currencies=usd&include_last_updated_at=true',
    );
  });

  it('parses a historical series and drops unusable rows', async () => {
    const { client, transport } = build();
    transport.enqueue(
      jsonResponse({
        prices: [
          [1_700_000_000_000, 65000.5],
          [1_700_000_060_000, 0],
          ['nope', 1],
          [1_700_000_120_000, 65100],
        ],
      }),
    );
    const result = await client.getHistorical('BTC', '1d');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.points).toEqual([
      { t: 1_700_000_000_000, priceUsd: '65000.5' },
      { t: 1_700_000_120_000, priceUsd: '65100' },
    ]);
    expect(transport.calls[0].url).toContain('/coins/bitcoin/market_chart?vs_currency=usd&days=1');
  });

  it('maps HTTP 429 to rate_limited and honours Retry-After', async () => {
    const { client, transport } = build();
    transport.enqueue(jsonResponse({ status: 'error' }, 429, { 'retry-after': '30' }));
    const result = await client.getReferencePrice('BTC');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('rate_limited');
    expect(result.error.retryAfterMs).toBe(30_000);
    expect(transport.callCount).toBe(1); // 429 is not retried: we honour the limit
  });

  it('retries a 5xx with exponential backoff, then reports unavailable', async () => {
    const { client, transport, sleeper } = build({ COINGECKO_MAX_RETRIES: '2' });
    transport.enqueue(jsonResponse({}, 500));
    transport.enqueue(jsonResponse({}, 502));
    transport.enqueue(jsonResponse({}, 503));
    const result = await client.getReferencePrice('ETH');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('unavailable');
    expect(transport.callCount).toBe(3);
    expect(sleeper.sleeps).toEqual([250, 500]);
  });

  it('succeeds on a retry after a transient failure', async () => {
    const { client, transport } = build({ COINGECKO_MAX_RETRIES: '2' });
    transport.enqueue(jsonResponse({}, 503));
    transport.enqueue(jsonResponse({ ethereum: { usd: 3200 } }));
    const result = await client.getReferencePrice('ETH');
    expect(result.ok).toBe(true);
    expect(transport.callCount).toBe(2);
  });

  it('maps a timeout to the timeout status', async () => {
    const { client, transport } = build({ COINGECKO_MAX_RETRIES: '0' });
    transport.enqueue(new HttpTimeoutError(8_000));
    const result = await client.getReferencePrice('BTC');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('timeout');
  });

  it('maps a network failure to unavailable', async () => {
    const { client, transport } = build({ COINGECKO_MAX_RETRIES: '0' });
    transport.enqueue(new Error('ECONNREFUSED'));
    const result = await client.getReferencePrice('BTC');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('unavailable');
  });

  it('maps an unparseable body to invalid_response without retrying', async () => {
    const { client, transport } = build();
    transport.enqueue(jsonResponse({ unexpected: true }));
    const result = await client.getReferencePrice('SOL');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('invalid_response');
    expect(transport.callCount).toBe(1);
  });

  it('never calls the transport when the provider is not configured', async () => {
    const clock = new StubClock();
    const transport = new StubTransport();
    const config = readMarketDataConfig({ MARKET_DATA_PROVIDER: 'coingecko' });
    const client = new CoinGeckoRestClient({
      config,
      transport,
      clock,
      sleeper: new RecordingSleeper(clock),
    });
    const price = await client.getReferencePrice('BTC');
    const series = await client.getHistorical('BTC', '7d');
    expect(price.ok).toBe(false);
    expect(series.ok).toBe(false);
    expect(transport.callCount).toBe(0);
  });
});
