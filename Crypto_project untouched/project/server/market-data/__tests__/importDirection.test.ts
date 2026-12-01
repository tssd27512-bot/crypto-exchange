/**
 * Reference-only enforcement, by static analysis of the source.
 *
 * The market-data adapter must have no write path into orders, trades, the
 * ledger or balances. That is enforced structurally rather than by convention:
 * every import in server/market-data resolves inside server/market-data, so the
 * module cannot reach the exchange's trading code at all. The only network call
 * site in the adapter is transport.ts.
 *
 * The scanner is exercised against synthetic samples first, so a passing result
 * cannot be a vacuous one.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ADAPTER_ROOT = resolve(HERE, '..');
const PROJECT_ROOT = resolve(ADAPTER_ROOT, '../..');

const IMPORT_PATTERN = /^\s*(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/gm;

function listTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) out.push(...listTsFiles(full));
    else if (entry.endsWith('.ts') || entry.endsWith('.tsx')) out.push(full);
  }
  return out;
}

function importSpecifiers(source: string): string[] {
  const found: string[] = [];
  for (const match of source.matchAll(IMPORT_PATTERN)) found.push(match[1]);
  return found;
}

/** True when every specifier is relative and resolves inside `root`. */
function allImportsStayInside(root: string, file: string, specifiers: string[]): boolean {
  return specifiers.every((specifier) => {
    if (!specifier.startsWith('.')) return false;
    const resolved = resolve(dirname(file), specifier);
    return resolved === root || resolved.startsWith(root + sep);
  });
}

const FORBIDDEN_IN_SPECIFIER = /(^|\/)(supabase|src|trading|orders?|ledger|balances?|matching)(\/|$)/i;

describe('scanner self-check', () => {
  it('extracts import specifiers', () => {
    const source = [
      "import { a } from './a';",
      "export * from './b';",
      "import './c';",
      "import type { T } from '../types';",
    ].join('\n');
    expect(importSpecifiers(source)).toEqual(['./a', './b', './c', '../types']);
  });

  it('rejects a bare specifier and an escaping path', () => {
    const root = '/repo/project/server/market-data';
    const file = '/repo/project/server/market-data/x.ts';
    expect(allImportsStayInside(root, file, ['./ok'])).toBe(true);
    expect(allImportsStayInside(root, file, ['@supabase/supabase-js'])).toBe(false);
    expect(allImportsStayInside(root, file, ['../../src/lib/api'])).toBe(false);
    expect(FORBIDDEN_IN_SPECIFIER.test('../../src/lib/orders')).toBe(true);
  });
});

const files = listTsFiles(ADAPTER_ROOT).filter((file) => !file.includes(`${sep}__tests__${sep}`));

describe('import direction', () => {

  it('finds the adapter source files', () => {
    expect(files.length).toBeGreaterThanOrEqual(10);
  });

  it('every adapter module imports only from inside the adapter directory', () => {
    const offenders: Array<{ file: string; specifier: string }> = [];
    for (const file of files) {
      for (const specifier of importSpecifiers(readFileSync(file, 'utf8'))) {
        const staysInside = allImportsStayInside(ADAPTER_ROOT, file, [specifier]);
        if (!staysInside || FORBIDDEN_IN_SPECIFIER.test(specifier)) {
          offenders.push({ file, specifier });
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it('the adapter never imports the trading/ledger layer or the Supabase client', () => {
    for (const file of files) {
      const source = readFileSync(file, 'utf8');
      expect(source).not.toMatch(/from\s+['"]@\//);
      expect(source).not.toMatch(/supabase/i);
      expect(source).not.toMatch(/\.rpc\(/);
      expect(source).not.toMatch(/createClient/);
    }
  });

  it('fetch appears in transport.ts only', () => {
    const usingFetch = files.filter((file) => /\bfetchImpl\s*\(|\bfetch\s*\(/.test(readFileSync(file, 'utf8')));
    expect(usingFetch.map((file) => file.slice(ADAPTER_ROOT.length + 1))).toEqual(['transport.ts']);
  });

  it('no write-to-database API is referenced anywhere in the adapter', () => {
    const writePattern = /\b(insert|upsert)\b|\.from\(|\.rpc\(|writeFileSync|appendFileSync/i;
    for (const file of files) {
      expect({ file, match: writePattern.test(readFileSync(file, 'utf8')) }).toEqual({
        file,
        match: false,
      });
    }
  });

  it('the frontend never imports the server-side adapter (no key could reach the bundle)', () => {
    const srcDir = join(PROJECT_ROOT, 'src');
    const importPattern = /(?:from\s+['"][^'"]*server\/market-data|require\(['"][^'"]*server\/market-data)/;
    const offenders = listTsFiles(srcDir).filter((file) =>
      importPattern.test(readFileSync(file, 'utf8')),
    );
    expect(offenders).toEqual([]);
  });
});

describe('no client-side API key variable', () => {
  it('the adapter reads COINGECKO_API_KEY and never a VITE_ variable', () => {
    const sources = files.map((file) => readFileSync(file, 'utf8')).join('\n');
    expect(sources).toContain('COINGECKO_API_KEY');
    expect(sources).not.toMatch(/VITE_[A-Z_]*COINGECKO/);
    expect(sources).not.toMatch(/import\.meta\.env/);
  });
});
