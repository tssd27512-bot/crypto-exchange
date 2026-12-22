/*
# 20261005100220 — harden operator identity resolution (Finding A1)

Forward-only security migration built on top of 20261005100150 (operator
control plane) and 20261005100210 (admin-chat JWT hardening). NOT deployed by
this change; app_settings is untouched, mode remains paper, and every LIVE_*
flag remains false.

## Problem (Finding A1)
When `auth.uid()` is NULL, `resolve_operator()` and `current_operator_id()`
previously fell through to `gtvx.operator_id` (and `p_operator_id` in
`resolve_operator()`) without verifying that the calling database role is
trusted (`service_role` or a superuser). Because `authenticated` callers have
EXECUTE on the support RPCs and `current_operator_id()` (and can set custom
session GUCs in direct SQL contexts), an untrusted caller with a NULL JWT
subject could spoof an operator identity via `gtvx.operator_id` or
`p_operator_id`. Additionally, malformed `gtvx.operator_id` values raised an
uncaught `invalid_text_representation` (`22P02`) cast error — even inside
`current_operator_id()`, which is documented to return NULL instead of raising.

## What this migration does
1. **Preflight validation (`DO $preflight$`) — fails closed before any DDL**:
   - Verifies required roles (`anon`, `authenticated`, `service_role`) exist
     and that neither `anon` nor `authenticated` is a superuser or inherits
     `service_role` via `pg_catalog.pg_has_role(..., 'USAGE')`.
   - Verifies all **11 core function signatures** exist, are regular functions
     (`prokind = 'f'`), are `SECURITY DEFINER`, pin `search_path=public, pg_temp`,
     and have acceptable owners (not client/authenticator roles, and superuser
     or standard operator owner or member-accessible to `current_user`).
   - Verifies all **25 additional caller signatures** (together with the 4
     support RPCs in the core set, covering all 29 distinct functions / 30
     `assert_operator()` call sites across the migration history;
     `run_reconciliation` is defined in 20261005100180 and replaced in
     20261005100190) exist, are `SECURITY DEFINER`, pin
     `search_path=public, pg_temp`, and have acceptable owners.
   - Verifies effective owner permissions using `pg_catalog.pg_has_role(..., 'USAGE')`,
     including executor ownership/usage for the two replaced functions, schema
     `USAGE` (`public`, `auth`), language `USAGE` (`plpgsql`/`sql`), and
     `SELECT`/`EXECUTE` on `public.admin_users`, `pg_catalog.pg_roles`, and
     `auth.uid()`.
   - Verifies nested helper `EXECUTE` permissions for every SECURITY DEFINER
     caller/callee edge **without relying on `PUBLIC`** (`grantee = 0`), so
     the ACL policy cannot break any existing caller.
   - Verifies the intended ACL policy on all 11 core functions (and the 25
     additional callers) using `pg_catalog.aclexplode(proacl)` with
     `grantee = 0` for `PUBLIC` privilege checks.

2. **Strict JWT binding + trusted-caller gate + safe UUID parsing**:
   - `public.resolve_operator(uuid)` — replaces body in place, preserving
     signature, return type, `SECURITY DEFINER`, and `SET search_path = public, pg_temp`.
   - `public.current_operator_id()` — replaces body in place, preserving
     signature, return type, `STABLE`, `SECURITY DEFINER`, and
     `SET search_path = public, pg_temp`.
   - When `auth.uid()` is NOT NULL: binds strictly to
     `public.admin_users.auth_user_id = auth.uid()` and never honours
     `gtvx.operator_id` or mismatched `p_operator_id`.
   - When `auth.uid()` is NULL: honours `p_operator_id` / `gtvx.operator_id`
     ONLY when the server-enforced active role (`current_setting('role', true)`,
     falling back to `session_user` when unset or `'none'`) is `'service_role'`
     or a PostgreSQL superuser (`pg_catalog.pg_roles.rolsuper = true`). Never
     trusts `current_user` (SECURITY DEFINER owner) or request JWT role claims.
   - Trims `gtvx.operator_id` and catches `invalid_text_representation` (`22P02`):
     `resolve_operator()` raises `insufficient_privilege`;
     `current_operator_id()` returns `NULL`.

3. **Explicit least-privilege ACL enforcement & post-change verification**:
   - `resolve_operator`, `assert_operator`, `log_operator_action`: `service_role` only.
   - Four support RPCs: `authenticated` only.
   - `current_operator_id`, `current_operator_role`, `operator_can`, `operator_can_do`:
     `authenticated` and `service_role`.
   - Re-verifies ACLs (via `aclexplode` / `grantee = 0`), `SECURITY DEFINER`,
     pinned `search_path`, and nested helper `EXECUTE` post-change.

4. **Safety**:
   - No top-level `SET search_path` or `RESET search_path` statements.
   - No `app_settings` row, `mode`, or `LIVE_*` / deposit / withdrawal flag is modified.

## Conventions
`$fn$` / `$preflight$` / `$acl$` / `$safety$` dollar quotes,
`SET search_path = public, pg_temp` on every SECURITY DEFINER function,
schema-qualified references throughout.
*/

-- ===========================================================================
-- 1. Preflight validation (read-only; aborts before any DDL on drift)
-- ===========================================================================
DO $preflight$
DECLARE
  v_exec_is_super boolean;
  v_role_name     text;
  v_rec           record;
  v_oid           oid;
  v_owner_name    name;
  v_owner_super   boolean;
  v_lang_name     name;
  v_prosecdef     boolean;
  v_proconfig     text[];
  v_proacl        aclitem[];
  v_prokind       "char";
  v_provolatile   "char";
  v_prorettype    oid;
  v_has_public    boolean;
  v_has_anon      boolean;
  v_has_auth      boolean;
  v_has_sr        boolean;
  v_caller_oid    oid;
  v_callee_oid    oid;
  v_caller_owner  oid;
  v_callee_owner  oid;
  v_callee_acl    aclitem[];
  v_caller_super  boolean;
  v_survives      boolean;
  v_edge          record;
BEGIN
  -- 1a. Required roles and non-escalation sanity checks
  SELECT COALESCE(r.rolsuper, false)
    INTO v_exec_is_super
    FROM pg_catalog.pg_roles r
   WHERE r.rolname = current_user;

  FOREACH v_role_name IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = v_role_name) THEN
      RAISE EXCEPTION '[A1 preflight] required role % does not exist', v_role_name
        USING ERRCODE = 'undefined_object';
    END IF;
  END LOOP;

  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles
     WHERE rolname IN ('anon', 'authenticated')
       AND rolsuper
  ) THEN
    RAISE EXCEPTION '[A1 preflight] client role (anon/authenticated) must not be a superuser'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF pg_catalog.pg_has_role('anon', 'service_role', 'USAGE')
     OR pg_catalog.pg_has_role('authenticated', 'service_role', 'USAGE') THEN
    RAISE EXCEPTION '[A1 preflight] client role (anon/authenticated) must not have effective USAGE on service_role'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- Required objects referenced directly by resolve_operator / current_operator_id
  IF pg_catalog.to_regclass('public.admin_users') IS NULL THEN
    RAISE EXCEPTION '[A1 preflight] required table public.admin_users does not exist'
      USING ERRCODE = 'undefined_table';
  END IF;
  IF pg_catalog.to_regprocedure('auth.uid()') IS NULL THEN
    RAISE EXCEPTION '[A1 preflight] required function auth.uid() does not exist'
      USING ERRCODE = 'undefined_function';
  END IF;

  -- 1b. All 11 core function signatures: existence, SECURITY DEFINER,
  --     pinned search_path, acceptable owner, effective owner schema/language
  --     privileges, and intended ACL policy.
  FOR v_rec IN
    SELECT * FROM (VALUES
      ('public.resolve_operator(uuid)',                                       'service_role_only',     true,  'public.admin_users', NULL::"char", 'plpgsql'),
      ('public.assert_operator(text,uuid)',                                   'service_role_only',     false, NULL,                 NULL::"char", 'plpgsql'),
      ('public.log_operator_action(text,text,uuid,uuid,jsonb,uuid)',          'service_role_only',     false, NULL,                 NULL::"char", 'plpgsql'),
      ('public.current_operator_id()',                                        'auth_and_service_role', true,  'uuid',               's'::"char",  'plpgsql'),
      ('public.current_operator_role()',                                      'auth_and_service_role', false, NULL,                 's'::"char",  'sql'),
      ('public.operator_can(text,text)',                                      'auth_and_service_role', false, NULL,                 's'::"char",  'sql'),
      ('public.operator_can_do(text)',                                        'auth_and_service_role', false, NULL,                 's'::"char",  'sql'),
      ('public.admin_list_support_conversations(text,integer,integer,uuid)',  'authenticated_only',    false, NULL,                 NULL::"char", 'plpgsql'),
      ('public.admin_get_support_conversation(uuid,uuid)',                    'authenticated_only',    false, NULL,                 NULL::"char", 'plpgsql'),
      ('public.admin_support_reply(uuid,text,uuid)',                          'authenticated_only',    false, NULL,                 NULL::"char", 'plpgsql'),
      ('public.admin_support_set_status(uuid,text,uuid)',                     'authenticated_only',    false, NULL,                 NULL::"char", 'plpgsql')
    ) AS core(sig, acl_policy, is_replaced, expected_rettype, expected_volatile, expected_lang)
  LOOP
    v_oid := pg_catalog.to_regprocedure(v_rec.sig);
    IF v_oid IS NULL THEN
      RAISE EXCEPTION '[A1 preflight] missing core function signature: %', v_rec.sig
        USING ERRCODE = 'undefined_function';
    END IF;

    SELECT p.prokind, p.prosecdef, p.proconfig, p.proacl, p.provolatile, p.prorettype,
           r.rolname, r.rolsuper, l.lanname
      INTO v_prokind, v_prosecdef, v_proconfig, v_proacl, v_provolatile, v_prorettype,
           v_owner_name, v_owner_super, v_lang_name
      FROM pg_catalog.pg_proc p
      JOIN pg_catalog.pg_roles r ON r.oid = p.proowner
      JOIN pg_catalog.pg_language l ON l.oid = p.prolang
     WHERE p.oid = v_oid;

    IF v_prokind <> 'f' THEN
      RAISE EXCEPTION '[A1 preflight] core object % is not a regular function (prokind=%)', v_rec.sig, v_prokind
        USING ERRCODE = 'wrong_object_type';
    END IF;
    IF NOT v_prosecdef THEN
      RAISE EXCEPTION '[A1 preflight] core function % must be SECURITY DEFINER', v_rec.sig
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM unnest(COALESCE(v_proconfig, '{}'::text[])) cfg
       WHERE cfg = 'search_path=public, pg_temp'
    ) THEN
      RAISE EXCEPTION '[A1 preflight] core function % does not pin search_path=public, pg_temp (proconfig=%)',
        v_rec.sig, v_proconfig
        USING ERRCODE = 'invalid_parameter_value';
    END IF;
    IF v_lang_name <> v_rec.expected_lang THEN
      RAISE EXCEPTION '[A1 preflight] core function % expected language %, found %',
        v_rec.sig, v_rec.expected_lang, v_lang_name
        USING ERRCODE = 'invalid_parameter_value';
    END IF;
    IF v_rec.expected_volatile IS NOT NULL AND v_provolatile <> v_rec.expected_volatile THEN
      RAISE EXCEPTION '[A1 preflight] core function % expected volatility %, found %',
        v_rec.sig, v_rec.expected_volatile, v_provolatile
        USING ERRCODE = 'invalid_parameter_value';
    END IF;
    IF v_rec.expected_rettype IS NOT NULL AND v_prorettype <> v_rec.expected_rettype::regtype THEN
      RAISE EXCEPTION '[A1 preflight] core function % return type mismatch (expected %)',
        v_rec.sig, v_rec.expected_rettype
        USING ERRCODE = 'invalid_parameter_value';
    END IF;

    -- Acceptable owner check (never a client or authenticator role)
    IF v_owner_name IN ('anon', 'authenticated', 'authenticator', 'service_role')
       OR NOT (
         v_owner_super
         OR v_owner_name IN ('postgres', 'supabase_admin')
         OR pg_catalog.pg_has_role(current_user, v_owner_name, 'USAGE')
       ) THEN
      RAISE EXCEPTION '[A1 preflight] core function % has unacceptable owner %', v_rec.sig, v_owner_name
        USING ERRCODE = 'insufficient_privilege';
    END IF;

    -- Effective owner privileges on schema and language
    IF NOT pg_catalog.has_schema_privilege(v_owner_name, 'public', 'USAGE') THEN
      RAISE EXCEPTION '[A1 preflight] owner % of % lacks USAGE on schema public', v_owner_name, v_rec.sig
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NOT pg_catalog.has_language_privilege(v_owner_name, v_lang_name, 'USAGE') THEN
      RAISE EXCEPTION '[A1 preflight] owner % of % lacks USAGE on language %', v_owner_name, v_rec.sig, v_lang_name
        USING ERRCODE = 'insufficient_privilege';
    END IF;

    -- Replaced functions: verify migration executor effective owner access via
    -- pg_has_role(..., 'USAGE'), plus auth schema, table SELECT, and auth.uid()
    IF v_rec.is_replaced THEN
      IF NOT (v_exec_is_super OR pg_catalog.pg_has_role(current_user, v_owner_name, 'USAGE')) THEN
        RAISE EXCEPTION '[A1 preflight] executor % lacks effective USAGE on owner % for replacing %',
          current_user, v_owner_name, v_rec.sig
          USING ERRCODE = 'insufficient_privilege';
      END IF;
      IF NOT pg_catalog.has_schema_privilege(v_owner_name, 'auth', 'USAGE') THEN
        RAISE EXCEPTION '[A1 preflight] owner % of % lacks USAGE on schema auth', v_owner_name, v_rec.sig
          USING ERRCODE = 'insufficient_privilege';
      END IF;
      IF NOT pg_catalog.has_function_privilege(v_owner_name, 'auth.uid()', 'EXECUTE') THEN
        RAISE EXCEPTION '[A1 preflight] owner % of % lacks EXECUTE on auth.uid()', v_owner_name, v_rec.sig
          USING ERRCODE = 'insufficient_privilege';
      END IF;
      IF NOT pg_catalog.has_table_privilege(v_owner_name, 'public.admin_users', 'SELECT') THEN
        RAISE EXCEPTION '[A1 preflight] owner % of % lacks SELECT on public.admin_users', v_owner_name, v_rec.sig
          USING ERRCODE = 'insufficient_privilege';
      END IF;
      IF NOT pg_catalog.has_table_privilege(v_owner_name, 'pg_catalog.pg_roles', 'SELECT') THEN
        RAISE EXCEPTION '[A1 preflight] owner % of % lacks SELECT on pg_catalog.pg_roles', v_owner_name, v_rec.sig
          USING ERRCODE = 'insufficient_privilege';
      END IF;
    END IF;

    -- ACL policy check (using aclexplode grantee = 0 for PUBLIC)
    v_has_public := (v_proacl IS NULL) OR EXISTS (
      SELECT 1 FROM pg_catalog.aclexplode(v_proacl) a
       WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE'
    );
    v_has_anon := pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE');
    v_has_auth := pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE');
    v_has_sr   := pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE');

    IF v_has_public OR v_has_anon THEN
      RAISE EXCEPTION '[A1 preflight] core function % must not grant EXECUTE to PUBLIC (%) or anon (%)',
        v_rec.sig, v_has_public, v_has_anon
        USING ERRCODE = 'insufficient_privilege';
    END IF;

    IF v_rec.acl_policy = 'service_role_only' AND (v_has_auth OR NOT v_has_sr) THEN
      RAISE EXCEPTION '[A1 preflight] core function % violates service_role-only ACL policy (authenticated=%, service_role=%)',
        v_rec.sig, v_has_auth, v_has_sr
        USING ERRCODE = 'insufficient_privilege';
    ELSIF v_rec.acl_policy = 'authenticated_only' AND (NOT v_has_auth OR v_has_sr) THEN
      RAISE EXCEPTION '[A1 preflight] core function % violates authenticated-only ACL policy (authenticated=%, service_role=%)',
        v_rec.sig, v_has_auth, v_has_sr
        USING ERRCODE = 'insufficient_privilege';
    ELSIF v_rec.acl_policy = 'auth_and_service_role' AND (NOT v_has_auth OR NOT v_has_sr) THEN
      RAISE EXCEPTION '[A1 preflight] core function % violates authenticated+service_role ACL policy (authenticated=%, service_role=%)',
        v_rec.sig, v_has_auth, v_has_sr
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  END LOOP;

  -- 1c. All 25 additional assert_operator() caller signatures (plus the 4
  --     support RPCs above = all 29 distinct functions / 30 migration call sites)
  FOR v_rec IN
    SELECT * FROM (VALUES
      -- 20261005100150_exchange_admin_operations.sql (18)
      ('public.admin_set_restriction(uuid,text,text,uuid)'),
      ('public.admin_clear_restriction(uuid,text,uuid)'),
      ('public.admin_add_risk_flag(uuid,text,text,text,uuid)'),
      ('public.admin_resolve_risk_flag(uuid,text,uuid)'),
      ('public.admin_kyc_set_under_review(uuid,text,uuid)'),
      ('public.admin_kyc_approve(uuid,text,uuid)'),
      ('public.admin_kyc_reject(uuid,text,uuid)'),
      ('public.admin_list_users(integer,integer,text,uuid)'),
      ('public.admin_user_overview(uuid,uuid)'),
      ('public.admin_list_security_events(integer,integer,text,uuid,uuid)'),
      ('public.admin_upsert_market(text,text,text,smallint,numeric,numeric,integer,integer,text,boolean,text,uuid)'),
      ('public.admin_set_market_fees(text,integer,integer,text,uuid)'),
      ('public.admin_set_market_status(text,text,text,uuid)'),
      ('public.admin_register_deposit_network(text,text,integer,bigint,boolean,numeric,boolean,uuid)'),
      ('public.admin_register_withdrawal_network(text,text,numeric,numeric,numeric,integer,boolean,bigint,boolean,uuid)'),
      ('public.admin_set_maintenance(boolean,text,uuid)'),
      ('public.admin_set_operator_role(text,text,uuid)'),
      ('public.admin_set_operator_active(text,boolean,uuid)'),
      -- 20261005100160_exchange_admin_comms.sql non-support (4)
      ('public.admin_send_notification(uuid,text,text,text,uuid)'),
      ('public.admin_broadcast_notification(text,text,text,uuid)'),
      ('public.admin_create_announcement(text,text,timestamptz,timestamptz,uuid)'),
      ('public.admin_deactivate_announcement(uuid,uuid)'),
      -- 20261005100170_exchange_realtime_health.sql (1)
      ('public.admin_health_recheck(uuid)'),
      -- 20261005100180_exchange_reconciliation.sql (1 non-replaced)
      ('public.acknowledge_reconciliation_alert(uuid,text,uuid)'),
      -- 20261005100190_exchange_paper_live_final.sql (1, replacing 20261005100180)
      ('public.run_reconciliation(text,uuid)')
    ) AS callers(sig)
  LOOP
    v_oid := pg_catalog.to_regprocedure(v_rec.sig);
    IF v_oid IS NULL THEN
      RAISE EXCEPTION '[A1 preflight] missing assert_operator caller signature: %', v_rec.sig
        USING ERRCODE = 'undefined_function';
    END IF;

    SELECT p.prokind, p.prosecdef, p.proconfig, p.proacl, r.rolname, r.rolsuper, l.lanname
      INTO v_prokind, v_prosecdef, v_proconfig, v_proacl, v_owner_name, v_owner_super, v_lang_name
      FROM pg_catalog.pg_proc p
      JOIN pg_catalog.pg_roles r ON r.oid = p.proowner
      JOIN pg_catalog.pg_language l ON l.oid = p.prolang
     WHERE p.oid = v_oid;

    IF v_prokind <> 'f' THEN
      RAISE EXCEPTION '[A1 preflight] caller object % is not a regular function (prokind=%)', v_rec.sig, v_prokind
        USING ERRCODE = 'wrong_object_type';
    END IF;
    IF NOT v_prosecdef THEN
      RAISE EXCEPTION '[A1 preflight] caller function % must be SECURITY DEFINER', v_rec.sig
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM unnest(COALESCE(v_proconfig, '{}'::text[])) cfg
       WHERE cfg = 'search_path=public, pg_temp'
    ) THEN
      RAISE EXCEPTION '[A1 preflight] caller function % does not pin search_path=public, pg_temp (proconfig=%)',
        v_rec.sig, v_proconfig
        USING ERRCODE = 'invalid_parameter_value';
    END IF;

    IF v_owner_name IN ('anon', 'authenticated', 'authenticator', 'service_role')
       OR NOT (
         v_owner_super
         OR v_owner_name IN ('postgres', 'supabase_admin')
         OR pg_catalog.pg_has_role(current_user, v_owner_name, 'USAGE')
       ) THEN
      RAISE EXCEPTION '[A1 preflight] caller function % has unacceptable owner %', v_rec.sig, v_owner_name
        USING ERRCODE = 'insufficient_privilege';
    END IF;

    IF NOT pg_catalog.has_schema_privilege(v_owner_name, 'public', 'USAGE') THEN
      RAISE EXCEPTION '[A1 preflight] owner % of caller % lacks USAGE on schema public', v_owner_name, v_rec.sig
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NOT pg_catalog.has_language_privilege(v_owner_name, v_lang_name, 'USAGE') THEN
      RAISE EXCEPTION '[A1 preflight] owner % of caller % lacks USAGE on language %', v_owner_name, v_rec.sig, v_lang_name
        USING ERRCODE = 'insufficient_privilege';
    END IF;

    v_has_public := (v_proacl IS NULL) OR EXISTS (
      SELECT 1 FROM pg_catalog.aclexplode(v_proacl) a
       WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE'
    );
    v_has_anon := pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE');
    v_has_auth := pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE');
    v_has_sr   := pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE');

    IF v_has_public OR v_has_anon OR v_has_auth OR NOT v_has_sr THEN
      RAISE EXCEPTION '[A1 preflight] non-chat caller % violates service_role-only ACL policy (public=%, anon=%, authenticated=%, service_role=%)',
        v_rec.sig, v_has_public, v_has_anon, v_has_auth, v_has_sr
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  END LOOP;

  -- 1d. Verify nested helper EXECUTE survives without PUBLIC (grantee = 0)
  --     for every SECURITY DEFINER caller -> callee edge in the operator layer.
  FOR v_edge IN
    SELECT c.sig AS caller_sig, h.sig AS callee_sig
      FROM (VALUES
        ('public.admin_list_support_conversations(text,integer,integer,uuid)'),
        ('public.admin_get_support_conversation(uuid,uuid)'),
        ('public.admin_support_reply(uuid,text,uuid)'),
        ('public.admin_support_set_status(uuid,text,uuid)'),
        ('public.admin_set_restriction(uuid,text,text,uuid)'),
        ('public.admin_clear_restriction(uuid,text,uuid)'),
        ('public.admin_add_risk_flag(uuid,text,text,text,uuid)'),
        ('public.admin_resolve_risk_flag(uuid,text,uuid)'),
        ('public.admin_kyc_set_under_review(uuid,text,uuid)'),
        ('public.admin_kyc_approve(uuid,text,uuid)'),
        ('public.admin_kyc_reject(uuid,text,uuid)'),
        ('public.admin_list_users(integer,integer,text,uuid)'),
        ('public.admin_user_overview(uuid,uuid)'),
        ('public.admin_list_security_events(integer,integer,text,uuid,uuid)'),
        ('public.admin_upsert_market(text,text,text,smallint,numeric,numeric,integer,integer,text,boolean,text,uuid)'),
        ('public.admin_set_market_fees(text,integer,integer,text,uuid)'),
        ('public.admin_set_market_status(text,text,text,uuid)'),
        ('public.admin_register_deposit_network(text,text,integer,bigint,boolean,numeric,boolean,uuid)'),
        ('public.admin_register_withdrawal_network(text,text,numeric,numeric,numeric,integer,boolean,bigint,boolean,uuid)'),
        ('public.admin_set_maintenance(boolean,text,uuid)'),
        ('public.admin_set_operator_role(text,text,uuid)'),
        ('public.admin_set_operator_active(text,boolean,uuid)'),
        ('public.admin_send_notification(uuid,text,text,text,uuid)'),
        ('public.admin_broadcast_notification(text,text,text,uuid)'),
        ('public.admin_create_announcement(text,text,timestamptz,timestamptz,uuid)'),
        ('public.admin_deactivate_announcement(uuid,uuid)'),
        ('public.admin_health_recheck(uuid)'),
        ('public.acknowledge_reconciliation_alert(uuid,text,uuid)'),
        ('public.run_reconciliation(text,uuid)')
      ) AS c(sig)
      CROSS JOIN (VALUES
        ('public.assert_operator(text,uuid)'),
        ('public.log_operator_action(text,text,uuid,uuid,jsonb,uuid)')
      ) AS h(sig)
    UNION ALL
    SELECT * FROM (VALUES
      ('public.assert_operator(text,uuid)',   'public.resolve_operator(uuid)'),
      ('public.assert_operator(text,uuid)',   'public.operator_can(text,text)'),
      ('public.current_operator_role()',      'public.current_operator_id()'),
      ('public.operator_can_do(text)',        'public.current_operator_role()'),
      ('public.operator_can_do(text)',        'public.operator_can(text,text)')
    ) AS internal_edges(caller_sig, callee_sig)
  LOOP
    v_caller_oid := pg_catalog.to_regprocedure(v_edge.caller_sig);
    v_callee_oid := pg_catalog.to_regprocedure(v_edge.callee_sig);

    SELECT p.proowner, r.rolsuper
      INTO v_caller_owner, v_caller_super
      FROM pg_catalog.pg_proc p
      JOIN pg_catalog.pg_roles r ON r.oid = p.proowner
     WHERE p.oid = v_caller_oid;

    SELECT p.proowner, p.proacl
      INTO v_callee_owner, v_callee_acl
      FROM pg_catalog.pg_proc p
     WHERE p.oid = v_callee_oid;

    IF NOT pg_catalog.has_function_privilege(v_caller_owner, v_callee_oid, 'EXECUTE') THEN
      RAISE EXCEPTION '[A1 preflight] SECURITY DEFINER caller % owner lacks EXECUTE on nested helper %',
        v_edge.caller_sig, v_edge.callee_sig
        USING ERRCODE = 'insufficient_privilege';
    END IF;

    -- Confirm EXECUTE does NOT depend on PUBLIC (grantee = 0)
    v_survives := v_caller_super
      OR pg_catalog.pg_has_role(v_caller_owner, v_callee_owner, 'USAGE')
      OR (
        v_callee_acl IS NOT NULL
        AND EXISTS (
          SELECT 1
            FROM pg_catalog.aclexplode(v_callee_acl) a
           WHERE a.grantee <> 0
             AND a.privilege_type = 'EXECUTE'
             AND pg_catalog.pg_has_role(v_caller_owner, a.grantee, 'USAGE')
        )
      );

    IF NOT v_survives THEN
      RAISE EXCEPTION '[A1 preflight] caller % would lose EXECUTE on helper % without PUBLIC grant',
        v_edge.caller_sig, v_edge.callee_sig
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  END LOOP;

  RAISE NOTICE '[A1 preflight] passed: 11 core signatures, 25 additional caller signatures (29 distinct / 30 call sites), owner privileges, nested helper EXECUTE, and ACL policy verified';
END $preflight$;

-- ===========================================================================
-- 2. resolve_operator(uuid) — strict JWT binding + trusted-caller gate
--    + safe UUID parsing on gtvx.operator_id
-- ===========================================================================
CREATE OR REPLACE FUNCTION public.resolve_operator(p_operator_id uuid DEFAULT NULL)
RETURNS public.admin_users
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_uid            uuid := auth.uid();
  v_active_role    text;
  v_effective_role text;
  v_is_trusted     boolean;
  v_raw_guc        text;
  v_guc_op_id      uuid;
  v_op             public.admin_users;
BEGIN
  -- Path (a): JWT-holding caller. Identity comes strictly from auth.uid().
  -- gtvx.operator_id is never read or honoured on this path.
  IF v_uid IS NOT NULL THEN
    SELECT * INTO v_op FROM public.admin_users WHERE auth_user_id = v_uid;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'signed-in user % is not a registered operator', v_uid
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF p_operator_id IS NOT NULL AND p_operator_id <> v_op.id THEN
      RAISE EXCEPTION 'a JWT-holding operator may only act as themselves (claimed %, actual %)',
        p_operator_id, v_op.id
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NOT v_op.is_active THEN
      RAISE EXCEPTION 'operator % is deactivated', v_op.username
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN v_op;
  END IF;

  -- Path (b): auth.uid() IS NULL. Only trusted callers (service_role or a
  -- PostgreSQL superuser) may supply p_operator_id or gtvx.operator_id.
  -- Check PostgreSQL's server-enforced `role` GUC (not current_user, which
  -- is the SECURITY DEFINER owner, and not request.jwt.claims->>'role', which
  -- is a custom GUC).
  v_active_role := NULLIF(NULLIF(current_setting('role', true), ''), 'none');
  v_effective_role := COALESCE(v_active_role, session_user);
  v_is_trusted := (v_effective_role = 'service_role')
    OR COALESCE(
      (SELECT r.rolsuper FROM pg_catalog.pg_roles r WHERE r.rolname = v_effective_role),
      false
    );

  IF NOT v_is_trusted THEN
    RAISE EXCEPTION 'no operator identity: auth.uid() is NULL and caller role % is not permitted to supply an operator id',
      v_effective_role
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF p_operator_id IS NULL THEN
    v_raw_guc := NULLIF(btrim(COALESCE(current_setting('gtvx.operator_id', true), '')), '');
    IF v_raw_guc IS NOT NULL THEN
      BEGIN
        v_guc_op_id := v_raw_guc::uuid;
      EXCEPTION WHEN invalid_text_representation THEN
        RAISE EXCEPTION 'no operator identity: malformed gtvx.operator_id value (expected a UUID)'
          USING ERRCODE = 'insufficient_privilege';
      END;
    END IF;

    SELECT * INTO v_op
      FROM public.admin_users
     WHERE id = v_guc_op_id;
  ELSE
    SELECT * INTO v_op
      FROM public.admin_users
     WHERE id = p_operator_id;
  END IF;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'no operator identity: no auth.uid() and no known operator id was supplied (server-side calls must pass p_operator_id or set gtvx.operator_id)'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT v_op.is_active THEN
    RAISE EXCEPTION 'operator % is deactivated', v_op.username
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN v_op;
END $fn$;

COMMENT ON FUNCTION public.resolve_operator(uuid) IS
  'Resolves the CALLING operator: strictly through admin_users.auth_user_id when auth.uid() is present (never honours gtvx.operator_id or mismatched p_operator_id). When auth.uid() is NULL, honours p_operator_id or a valid-UUID gtvx.operator_id ONLY for service_role or superuser callers; refuses untrusted callers and malformed UUIDs with insufficient_privilege.';

-- ===========================================================================
-- 3. current_operator_id() — strict JWT binding + trusted-caller gate
--    + safe UUID parsing (never raises)
-- ===========================================================================
CREATE OR REPLACE FUNCTION public.current_operator_id()
RETURNS uuid
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_uid            uuid := auth.uid();
  v_active_role    text;
  v_effective_role text;
  v_is_trusted     boolean;
  v_raw_guc        text;
  v_guc_op_id      uuid;
  v_id             uuid;
BEGIN
  IF v_uid IS NOT NULL THEN
    SELECT id INTO v_id
      FROM public.admin_users
     WHERE auth_user_id = v_uid
       AND is_active;
    RETURN v_id;
  END IF;

  v_active_role := NULLIF(NULLIF(current_setting('role', true), ''), 'none');
  v_effective_role := COALESCE(v_active_role, session_user);
  v_is_trusted := (v_effective_role = 'service_role')
    OR COALESCE(
      (SELECT r.rolsuper FROM pg_catalog.pg_roles r WHERE r.rolname = v_effective_role),
      false
    );

  IF NOT v_is_trusted THEN
    RETURN NULL;
  END IF;

  v_raw_guc := NULLIF(btrim(COALESCE(current_setting('gtvx.operator_id', true), '')), '');
  IF v_raw_guc IS NULL THEN
    RETURN NULL;
  END IF;

  BEGIN
    v_guc_op_id := v_raw_guc::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    RETURN NULL;
  END;

  SELECT id INTO v_id
    FROM public.admin_users
   WHERE id = v_guc_op_id
     AND is_active;
  RETURN v_id;
END $fn$;

COMMENT ON FUNCTION public.current_operator_id() IS
  'The calling active operator id, or NULL when the caller is not an operator. Binds strictly to auth.uid() when present; when auth.uid() is NULL, honours a valid-UUID gtvx.operator_id ONLY for service_role or superuser callers. Never raises on malformed UUIDs.';

-- ===========================================================================
-- 4. Re-assert least-privilege ACLs on the two replaced functions and verify
--    the full core ACL policy + nested helper EXECUTE post-change
-- ===========================================================================
DO $acl$
DECLARE
  v_rec        record;
  v_oid        oid;
  v_prosecdef  boolean;
  v_proconfig  text[];
  v_proacl     aclitem[];
  v_has_public boolean;
  v_has_anon   boolean;
  v_has_auth   boolean;
  v_has_sr     boolean;
  v_caller_oid oid;
  v_callee_oid oid;
  v_caller_own oid;
  v_callee_own oid;
  v_caller_sup boolean;
  v_survives   boolean;
  v_edge       record;
BEGIN
  -- resolve_operator(uuid): server-side / internal only (service_role)
  REVOKE ALL ON FUNCTION public.resolve_operator(uuid) FROM PUBLIC, anon, authenticated;
  GRANT EXECUTE ON FUNCTION public.resolve_operator(uuid) TO service_role;

  -- current_operator_id(): read-only helper needed by authenticated views/RLS
  -- and service_role; never PUBLIC or anon.
  REVOKE ALL ON FUNCTION public.current_operator_id() FROM PUBLIC, anon;
  GRANT EXECUTE ON FUNCTION public.current_operator_id() TO authenticated, service_role;

  -- Post-change verification of all 11 core functions
  FOR v_rec IN
    SELECT * FROM (VALUES
      ('public.resolve_operator(uuid)',                                      'service_role_only'),
      ('public.assert_operator(text,uuid)',                                  'service_role_only'),
      ('public.log_operator_action(text,text,uuid,uuid,jsonb,uuid)',         'service_role_only'),
      ('public.current_operator_id()',                                       'auth_and_service_role'),
      ('public.current_operator_role()',                                     'auth_and_service_role'),
      ('public.operator_can(text,text)',                                     'auth_and_service_role'),
      ('public.operator_can_do(text)',                                       'auth_and_service_role'),
      ('public.admin_list_support_conversations(text,integer,integer,uuid)', 'authenticated_only'),
      ('public.admin_get_support_conversation(uuid,uuid)',                   'authenticated_only'),
      ('public.admin_support_reply(uuid,text,uuid)',                         'authenticated_only'),
      ('public.admin_support_set_status(uuid,text,uuid)',                    'authenticated_only')
    ) AS core(sig, acl_policy)
  LOOP
    v_oid := pg_catalog.to_regprocedure(v_rec.sig);
    SELECT p.prosecdef, p.proconfig, p.proacl
      INTO v_prosecdef, v_proconfig, v_proacl
      FROM pg_catalog.pg_proc p
     WHERE p.oid = v_oid;

    IF NOT v_prosecdef OR NOT EXISTS (
      SELECT 1 FROM unnest(COALESCE(v_proconfig, '{}'::text[])) cfg
       WHERE cfg = 'search_path=public, pg_temp'
    ) THEN
      RAISE EXCEPTION '[A1 post-check] % lost SECURITY DEFINER or search_path=public, pg_temp', v_rec.sig
        USING ERRCODE = 'invalid_parameter_value';
    END IF;

    v_has_public := (v_proacl IS NULL) OR EXISTS (
      SELECT 1 FROM pg_catalog.aclexplode(v_proacl) a
       WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE'
    );
    v_has_anon := pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE');
    v_has_auth := pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE');
    v_has_sr   := pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE');

    IF v_has_public OR v_has_anon THEN
      RAISE EXCEPTION '[A1 post-check] % grants EXECUTE to PUBLIC (%) or anon (%)',
        v_rec.sig, v_has_public, v_has_anon
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF (v_rec.acl_policy = 'service_role_only'     AND (v_has_auth OR NOT v_has_sr))
       OR (v_rec.acl_policy = 'authenticated_only' AND (NOT v_has_auth OR v_has_sr))
       OR (v_rec.acl_policy = 'auth_and_service_role' AND (NOT v_has_auth OR NOT v_has_sr)) THEN
      RAISE EXCEPTION '[A1 post-check] % violates ACL policy % (authenticated=%, service_role=%)',
        v_rec.sig, v_rec.acl_policy, v_has_auth, v_has_sr
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  END LOOP;

  -- Confirm direct nested callers of the two replaced functions retained EXECUTE without PUBLIC
  FOR v_edge IN
    SELECT * FROM (VALUES
      ('public.assert_operator(text,uuid)', 'public.resolve_operator(uuid)'),
      ('public.current_operator_role()',    'public.current_operator_id()')
    ) AS replaced_edges(caller_sig, callee_sig)
  LOOP
    v_caller_oid := pg_catalog.to_regprocedure(v_edge.caller_sig);
    v_callee_oid := pg_catalog.to_regprocedure(v_edge.callee_sig);

    SELECT p.proowner, r.rolsuper INTO v_caller_own, v_caller_sup
      FROM pg_catalog.pg_proc p
      JOIN pg_catalog.pg_roles r ON r.oid = p.proowner
     WHERE p.oid = v_caller_oid;

    SELECT p.proowner, p.proacl INTO v_callee_own, v_proacl
      FROM pg_catalog.pg_proc p
     WHERE p.oid = v_callee_oid;

    v_survives := pg_catalog.has_function_privilege(v_caller_own, v_callee_oid, 'EXECUTE')
      AND (
        v_caller_sup
        OR pg_catalog.pg_has_role(v_caller_own, v_callee_own, 'USAGE')
        OR (
          v_proacl IS NOT NULL
          AND EXISTS (
            SELECT 1 FROM pg_catalog.aclexplode(v_proacl) a
             WHERE a.grantee <> 0
               AND a.privilege_type = 'EXECUTE'
               AND pg_catalog.pg_has_role(v_caller_own, a.grantee, 'USAGE')
          )
        )
      );

    IF NOT v_survives THEN
      RAISE EXCEPTION '[A1 post-check] caller % lost effective non-PUBLIC EXECUTE on %',
        v_edge.caller_sig, v_edge.callee_sig
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  END LOOP;
END $acl$;

-- ===========================================================================
-- 5. Safety check notice (no LIVE_* flag or app_settings row is modified)
-- ===========================================================================
DO $safety$
DECLARE
  v_mode text;
  v_lt   boolean;
  v_dep  boolean;
  v_wd   boolean;
BEGIN
  SELECT mode, live_trading_enabled, deposits_enabled, withdrawals_enabled
    INTO v_mode, v_lt, v_dep, v_wd
    FROM public.app_settings;
  RAISE NOTICE '[operator identity hardening A1] app_settings unchanged: mode=%, live_trading=%, deposits=%, withdrawals=%',
    v_mode, v_lt, v_dep, v_wd;
END $safety$;
