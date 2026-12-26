/**
 * Pure session/unavailable state transitions for AuthProvider (B1).
 *
 * Guarantees:
 * - Missing or invalid Supabase config stays permanently unavailable (auth
 *   events can never clear it or inject a session).
 * - A transient getSession() failure sets `unavailable`, and a subsequent
 *   valid auth event carrying a real session clears it so the app recovers
 *   without a page reload.
 * - A null-session auth event (such as INITIAL_SESSION before sign-in) never
 *   silently clears a transient error.
 * - Once onAuthStateChange delivers an event, a slower initial getSession()
 *   promise cannot overwrite the newer state.
 */
import type { Session } from '@supabase/supabase-js';

export interface AuthState {
  session: Session | null;
  loading: boolean;
  unavailable: string | null;
}

export type AuthEventAction =
  | {
      type: 'unconfigured';
      message: string;
    }
  | {
      type: 'getSessionResult';
      backendConfigured: boolean;
      configError: string | null;
      session: Session | null;
      errorMessage: string | null;
      authEventAlreadyReceived: boolean;
    }
  | {
      type: 'authStateChange';
      backendConfigured: boolean;
      configError: string | null;
      event: string;
      session: Session | null;
    };

const DEFAULT_UNCONFIGURED =
  'Authentication is not configured in this build (VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY are missing or invalid).';

export function createInitialAuthState(): AuthState {
  return { session: null, loading: true, unavailable: null };
}

export function reduceAuthState(state: AuthState, action: AuthEventAction): AuthState {
  if (action.type === 'unconfigured') {
    return {
      session: null,
      loading: false,
      unavailable: action.message || DEFAULT_UNCONFIGURED,
    };
  }

  if (!action.backendConfigured) {
    return {
      session: null,
      loading: false,
      unavailable: action.configError ?? DEFAULT_UNCONFIGURED,
    };
  }

  if (action.type === 'getSessionResult') {
    if (action.authEventAlreadyReceived) {
      return state.loading ? { ...state, loading: false } : state;
    }
    if (action.errorMessage) {
      return {
        session: null,
        loading: false,
        unavailable: action.errorMessage,
      };
    }
    return {
      session: action.session,
      loading: false,
      unavailable: null,
    };
  }

  // authStateChange while backend is configured
  if (action.session) {
    return {
      session: action.session,
      loading: false,
      // Valid session on a configured backend clears transient unavailable state.
      unavailable: null,
    };
  }

  return {
    session: null,
    loading: false,
    // Keep transient unavailable error intact if a null-session event fires
    // (e.g. INITIAL_SESSION) while backend reads are failing.
    unavailable: state.unavailable,
  };
}

/**
 * Pure helper mirroring useOperator's phase check to verify recovery once
 * AuthProvider clears a transient `unavailable` error on SIGNED_IN.
 */
export function resolveOperatorGate(params: {
  loading: boolean;
  backendConfigured: boolean;
  unavailable: string | null;
  session: Session | null;
}): 'loading' | 'unavailable' | 'signed-out' | 'check-operator' {
  if (params.loading) return 'loading';
  if (!params.backendConfigured || params.unavailable) return 'unavailable';
  if (!params.session) return 'signed-out';
  return 'check-operator';
}
