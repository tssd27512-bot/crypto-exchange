/**
 * Frontend mirror of the `support.write` permission-matrix row
 * (operator_permissions, migration 20261005100160).
 *
 * This is UX gating ONLY: it decides whether the reply controls render.
 * Authorization is enforced server-side by `assert_operator('support.write')`
 * inside every admin RPC — a tampered client still gets `insufficient_privilege`
 * from the database, and readonly operators are refused there regardless.
 */
export const SUPPORT_WRITE_ROLES = ['superadmin', 'compliance', 'support'] as const;

export function canSupportWrite(role: string | null): boolean {
  return role !== null && (SUPPORT_WRITE_ROLES as readonly string[]).includes(role);
}
