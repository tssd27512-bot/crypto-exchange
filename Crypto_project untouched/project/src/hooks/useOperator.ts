/**
 * Admin-chat hardening — who is the calling operator?
 *
 * Identity always comes from the Supabase Auth session JWT. This hook asks the
 * database who that JWT resolves to (`current_operator_id()` /
 * `current_operator_role()`, SECURITY DEFINER helpers from the operator control
 * plane) — the same resolution `assert_operator()` performs inside every
 * admin RPC. The result here is UX gating only; every RPC re-authorizes
 * server-side, so this check can never be a privilege boundary by itself.
 */
import { useEffect, useState } from 'react';
import { supabase, supabaseBackendError } from '@/lib/supabase';
import { backendConfigured } from '@/lib/api';
import { useAuth } from '@/hooks/useAuth';
import { canSupportWrite } from '@/lib/operatorLogic';

export type OperatorState =
  | { phase: 'loading' }
  | { phase: 'signed-out' }
  | { phase: 'not-operator'; userId: string }
  | { phase: 'operator'; operatorId: string; role: string | null; canWrite: boolean }
  | { phase: 'unavailable'; message: string };

export function useOperator(): OperatorState {
  const { session, loading, unavailable } = useAuth();
  const [state, setState] = useState<OperatorState>({ phase: 'loading' });

  useEffect(() => {
    if (loading) {
      setState({ phase: 'loading' });
      return;
    }
    if (!backendConfigured) {
      setState({
        phase: 'unavailable',
        message:
          supabaseBackendError ??
          'Operator verification is unavailable because the backend is not configured.',
      });
      return;
    }
    if (unavailable) {
      setState({ phase: 'unavailable', message: unavailable });
      return;
    }
    if (!session) {
      setState({ phase: 'signed-out' });
      return;
    }

    let cancelled = false;
    setState({ phase: 'loading' });

    (async () => {
      const [idRes, roleRes] = await Promise.all([
        supabase.rpc('current_operator_id'),
        supabase.rpc('current_operator_role'),
      ]);
      if (cancelled) return;
      if (idRes.error || roleRes.error) {
        const message =
          idRes.error?.message ?? roleRes.error?.message ?? 'Could not check operator status.';
        setState({
          phase: 'unavailable',
          message: `Operator status could not be verified (${message}). The backend may not be deployed yet.`,
        });
        return;
      }
      const operatorId = (idRes.data as string | null) ?? null;
      const role = (roleRes.data as string | null) ?? null;
      if (!operatorId) {
        setState({ phase: 'not-operator', userId: session.user.id });
        return;
      }
      setState({ phase: 'operator', operatorId, role, canWrite: canSupportWrite(role) });
    })().catch((err: unknown) => {
      if (cancelled) return;
      setState({
        phase: 'unavailable',
        message: err instanceof Error ? err.message : 'Could not check operator status.',
      });
    });

    return () => {
      cancelled = true;
    };
  }, [session, loading, unavailable]);

  return state;
}
