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

function str(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** Supabase project base URL, normalised to have no trailing slash. */
export const SUPABASE_URL = str(RAW_SUPABASE_URL).replace(/\/+$/, '');

/** Supabase anon (public) key. Ships in the client bundle by design. */
export const SUPABASE_ANON_KEY = str(RAW_SUPABASE_ANON_KEY);

/** Names of any required env vars that are missing or blank. */
export function missingSupabaseEnvVars(): string[] {
  const missing: string[] = [];
  if (!SUPABASE_URL) missing.push('VITE_SUPABASE_URL');
  if (!SUPABASE_ANON_KEY) missing.push('VITE_SUPABASE_ANON_KEY');
  return missing;
}
