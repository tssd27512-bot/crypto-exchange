/**
 * Single place that reads the Supabase config out of the Vite environment.
 *
 * Static member access on import.meta.env: Vite replaces these textually at
 * build time. A dynamic lookup (import.meta.env[name]) is NOT substituted and
 * would silently yield undefined in a production bundle.
 *
 * Admin-chat note (hardening): there are no function-URL/header helpers here
 * any more. Operator and customer chat talk to Postgres RPCs directly through
 * the authenticated Supabase client (`supabase.rpc(...)`), so identity always
 * rides the caller's JWT and authorization happens in the database.
 */
const RAW_SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL;
const RAW_SUPABASE_ANON_KEY = import.meta.env.VITE_SUPABASE_ANON_KEY;

export type SupabaseConfig =
  | {
      configured: true;
      url: string;
      anonKey: string;
      missing: [];
      invalid: [];
      error: null;
    }
  | {
      configured: false;
      url: '';
      anonKey: '';
      missing: string[];
      invalid: string[];
      error: string;
    };

function str(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

function normalizeSupabaseUrl(raw: string): string | null {
  if (!raw || /\s/.test(raw)) return null;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
  if (!parsed.hostname) return null;
  if (parsed.protocol === 'http:' && !LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) {
    return null;
  }
  if (parsed.username || parsed.password) return null;
  if (parsed.search || parsed.hash) return null;
  if (parsed.pathname !== '' && !/^\/+$/.test(parsed.pathname)) return null;
  return parsed.origin;
}

function isValidAnonKey(raw: string): boolean {
  if (!raw || /\s/.test(raw)) return false;
  const lowered = raw.toLowerCase();
  if (lowered === 'undefined' || lowered === 'null') return false;
  return true;
}

/**
 * Pure validator for Supabase client env vars. Never echoes the key value.
 * Used both at module startup and directly by unit tests.
 */
export function resolveSupabaseConfig(rawUrl: unknown, rawAnonKey: unknown): SupabaseConfig {
  const urlStr = str(rawUrl);
  const keyStr = str(rawAnonKey);
  const missing: string[] = [];
  const invalid: string[] = [];

  let normalizedUrl: string | null = null;
  if (!urlStr) {
    missing.push('VITE_SUPABASE_URL');
  } else {
    normalizedUrl = normalizeSupabaseUrl(urlStr);
    if (!normalizedUrl) invalid.push('VITE_SUPABASE_URL');
  }

  let validKey = false;
  if (!keyStr) {
    missing.push('VITE_SUPABASE_ANON_KEY');
  } else if (!isValidAnonKey(keyStr)) {
    invalid.push('VITE_SUPABASE_ANON_KEY');
  } else {
    validKey = true;
  }

  if (normalizedUrl && validKey) {
    return {
      configured: true,
      url: normalizedUrl,
      anonKey: keyStr,
      missing: [],
      invalid: [],
      error: null,
    };
  }

  const parts: string[] = [];
  if (missing.length > 0) parts.push(`missing: ${missing.join(', ')}`);
  if (invalid.length > 0) parts.push(`invalid: ${invalid.join(', ')}`);

  return {
    configured: false,
    url: '',
    anonKey: '',
    missing,
    invalid,
    error: `The exchange backend is not configured in this build (${parts.join('; ')}).`,
  };
}

export const SUPABASE_CONFIG: SupabaseConfig = resolveSupabaseConfig(
  RAW_SUPABASE_URL,
  RAW_SUPABASE_ANON_KEY,
);

/** Supabase project base URL, normalised to have no trailing slash (empty when unconfigured/invalid). */
export const SUPABASE_URL = SUPABASE_CONFIG.url;

/** Supabase anon (public) key. Ships in the client bundle by design (empty when unconfigured/invalid). */
export const SUPABASE_ANON_KEY = SUPABASE_CONFIG.anonKey;

/** True only when both VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY are present and valid. */
export const isSupabaseConfigured = SUPABASE_CONFIG.configured;

/** Names of any required env vars that are missing or blank. */
export function missingSupabaseEnvVars(): string[] {
  return [...SUPABASE_CONFIG.missing];
}

/** Names of any required env vars that are present but malformed. */
export function invalidSupabaseEnvVars(): string[] {
  return [...SUPABASE_CONFIG.invalid];
}

/** Safe human-readable error message when unconfigured/invalid, or null when valid. */
export function supabaseConfigError(): string | null {
  return SUPABASE_CONFIG.error;
}
