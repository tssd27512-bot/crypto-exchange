# Operator bootstrap — admin-chat hardening

How a real operator gains access after migration
`20261005100210_admin_chat_jwt_hardening.sql`. There are **no default
credentials**: the migration creates no login, no password, and no
auto-provisioned operator. Until an operator is bootstrapped, the admin
console fails closed (signed-in customers and unlinked accounts are denied).

## Prerequisites

- Migration `20261005100210` applied (disposable/local review database first;
  production only by separate approval).
- Access to the Supabase dashboard SQL editor or `psql` with a role allowed to
  write `public.admin_users` (never expose this to the browser).

## Steps (owner / superadmin only)

1. **Create the operator's Supabase Auth user** in the dashboard
   (Authentication → Users → Add user) with a strong, unique password, and
   confirm the email if the project requires confirmation. Record the user's
   `auth.users.id` (UUID). Do not reuse a customer account as an operator.
2. **Link the operator row** — run once per operator, replacing the
   placeholders. Grant the *minimum* role the person needs:

   ```sql
   insert into public.admin_users
     (username, password_hash, operator_role, auth_user_id, display_name, is_active)
   values
     ('<operator-login-label>',
      'DISABLED_REPLACED_BY_SUPABASE_AUTH',
      '<support|readonly|superadmin|compliance>',
      '<auth.users.id UUID>',
      '<display name>',
      true);
   ```

   - `password_hash` is a disabled sentinel, never a real password — Supabase
     Auth owns the credential (`verify_password`/`update_admin_password` were
     dropped by the migration; the columns remain only because
     `resolve_operator()` returns the `admin_users` composite type).
   - `operator_role` defaults to `readonly` semantics for new rows unless set
     explicitly: `support.read` (list/read conversations) is granted to
     superadmin/compliance/support/readonly, while `support.write` (reply /
     close) is granted only to superadmin/compliance/support.
3. **Verify linkage** (read-only):

   ```sql
   select username, operator_role, is_active, auth_user_id
     from public.admin_users
    where auth_user_id is not null;
   ```

4. **Sign in** with that Auth user at `/admin`. The console resolves the
   operator via `current_operator_id()` / `current_operator_role()` under the
   caller's JWT; confirm the role banner matches the row. A customer account
   (no linked row) correctly sees “Not an operator account”.

## Deactivation & password changes

- **Deactivate:** `update public.admin_users set is_active = false where auth_user_id = '<uuid>';`
  Every admin RPC refuses deactivated operators immediately (audit history is
  preserved; rows are never deleted).
- **Password:** the operator changes only their *own* password — sign in,
  open the console's key/settings modal (re-authenticate, then
  `auth.updateUser`). There is no admin path to reset another operator's
  password; use the Supabase Auth admin flows for recovery.
- **Promotion:** changing `operator_role` is an owner decision recorded in
  the normal change process; the permission matrix in
  `operator_permissions` remains deny-by-default.

## Legacy account

The pre-hardening unlinked `admin` row is deactivated by the migration with
its password hash replaced by the disabled sentinel. It cannot sign in by any
path. Do not re-link it to a new Auth user with a predictable password; if the
label `admin` is ever reused, treat it as a brand-new operator provisioned
by the steps above.

## Deployment note (Edge Function retirement)

Deleting `supabase/functions/admin-chat/` from this branch does **not** delete
an already-deployed production function. Production is unchanged until a
separately approved deployment/deactivation removes or disables it and the
`ADMIN_CHAT_TOKEN` secret is retired.
