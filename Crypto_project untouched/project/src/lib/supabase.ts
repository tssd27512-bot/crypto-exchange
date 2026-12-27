import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { SUPABASE_CONFIG, type SupabaseConfig } from '@/lib/supabaseEnv';

export const SUPABASE_NOT_CONFIGURED_CODE = 'SUPABASE_NOT_CONFIGURED';

const DEFAULT_UNCONFIGURED_MESSAGE =
  'The exchange backend is not configured in this build (VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY are missing or invalid).';

export function createUnconfiguredClient(message = DEFAULT_UNCONFIGURED_MESSAGE): SupabaseClient {
  const error = {
    code: SUPABASE_NOT_CONFIGURED_CODE,
    name: 'AuthConfigError',
    status: 0,
    message,
  };
  const emptyResult = Promise.resolve({ data: null, error });
  const emptyAuthSessionResult = Promise.resolve({ data: { session: null, user: null }, error });
  const emptyAuthUserResult = Promise.resolve({ data: { user: null }, error });
  const queryProxy: unknown = new Proxy(
    {},
    {
      get: (_target, prop) => {
        if (prop === 'then') {
          return (onFulfilled: (v: unknown) => unknown, onRejected?: (e: unknown) => unknown) =>
            emptyResult.then(onFulfilled, onRejected);
        }
        if (prop === 'catch') {
          return (onRejected: (e: unknown) => unknown) => emptyResult.catch(onRejected);
        }
        if (prop === 'finally') {
          return (onFinally: () => void) => emptyResult.finally(onFinally);
        }
        return () => queryProxy;
      },
    },
  );
  const channelStub = {
    on: () => channelStub,
    subscribe: (cb?: (status: string) => void) => {
      cb?.('CHANNEL_ERROR');
      return channelStub;
    },
    unsubscribe: () => Promise.resolve('ok'),
  };
  return {
    from: () => queryProxy,
    rpc: () => emptyResult,
    channel: () => channelStub,
    removeChannel: () => Promise.resolve('ok'),
    auth: {
      getSession: () => emptyAuthSessionResult,
      getUser: () => emptyAuthUserResult,
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }),
      signInWithPassword: () => emptyAuthSessionResult,
      signUp: () => emptyAuthSessionResult,
      signOut: () => Promise.resolve({ error: null }),
      updateUser: () => emptyAuthUserResult,
    },
  } as unknown as SupabaseClient;
}

export interface SupabaseRuntime {
  client: SupabaseClient;
  configured: boolean;
  error: string | null;
}

/**
 * Create a real Supabase client only when config has passed validation.
 * Any missing/invalid configuration or unexpected client-factory error falls
 * back to a fail-closed stub client whose auth calls always return null
 * session and an explicit error.
 */
export function createSupabaseRuntime(
  config: SupabaseConfig,
  factory: typeof createClient = createClient,
): SupabaseRuntime {
  if (!config.configured) {
    return {
      client: createUnconfiguredClient(config.error),
      configured: false,
      error: config.error,
    };
  }
  try {
    const client = factory(config.url, config.anonKey, {
      realtime: {
        params: { eventsPerSecond: 10 },
      },
    });
    return { client, configured: true, error: null };
  } catch (err: unknown) {
    const detail = err instanceof Error && err.message ? ` (${err.message})` : '';
    const message = `The exchange backend client could not be initialized${detail}.`;
    return {
      client: createUnconfiguredClient(message),
      configured: false,
      error: message,
    };
  }
}

const runtime = createSupabaseRuntime(SUPABASE_CONFIG);

export const supabase: SupabaseClient = runtime.client;
export const isSupabaseBackendConfigured: boolean = runtime.configured;
export const supabaseBackendError: string | null = runtime.error;
