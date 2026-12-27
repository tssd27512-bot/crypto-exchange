/**
 * Attribution: CoinGecko's terms require its attribution wherever its data is
 * shown. The server constant and the React component must carry the same text
 * and link, so a future edit to one cannot silently break compliance.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { COINGECKO_ATTRIBUTION, COINGECKO_ATTRIBUTION_NOTE } from '../attribution.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const COMPONENT = resolve(HERE, '../../../src/components/marketData/CoinGeckoAttribution.tsx');

describe('CoinGecko attribution', () => {
  it('carries the required text and link', () => {
    expect(COINGECKO_ATTRIBUTION.required).toBe(true);
    expect(COINGECKO_ATTRIBUTION.text).toBe('Powered by CoinGecko');
    expect(COINGECKO_ATTRIBUTION.url).toBe('https://www.coingecko.com/');
    expect(COINGECKO_ATTRIBUTION_NOTE).toContain('Reference');
  });

  it('is rendered by the frontend component with the same text and href', () => {
    const source = readFileSync(COMPONENT, 'utf8');
    expect(source).toContain(`'${COINGECKO_ATTRIBUTION.text}'`);
    expect(source).toContain(COINGECKO_ATTRIBUTION.url);
    expect(source).toContain('rel="noopener noreferrer"');
  });
});
