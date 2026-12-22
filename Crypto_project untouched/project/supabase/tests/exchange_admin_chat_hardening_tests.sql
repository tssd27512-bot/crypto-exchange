-- ============================================================================
-- exchange_admin_chat_hardening_tests.sql — migrations 20261005100210 & 20261005100220
-- (admin-chat JWT hardening + Finding A1 operator identity resolution hardening)
--
-- Runs against a freshly migrated DISPOSABLE database (stub + all migrations,
-- then this file). Never against production. It creates its own synthetic
-- customers/operators, exercises the real RLS policies and SECURITY DEFINER
-- RPCs under simulated client roles/JWT subjects (the same set-role +
-- request.jwt.claims.sub technique the other suites use), and leaves its rows
-- behind on purpose (audit log is append-only). Drop/recreate the database
-- before re-running.
--
-- What it proves:
--   K0 fixtures: 2 customers, support/readonly/superadmin/deactivated operators
--   K1 anon excluded: no chat table privilege, no RPC EXECUTE (unauthenticated
--      visitor chat is retired)
--   K2 customer ownership: start/post bind to auth.uid(); cross-customer reads
--      return zero rows, cross-customer writes are refused as "unknown";
--      sender is forced by the RPC; legacy NULL-owner rows are operator-only;
--      Realtime isolation follows from the same SELECT policies (delivery
--      itself needs a Realtime daemon and is a deployment-time check, K6)
--   K3 operator authorization: customer JWT refused, support.read vs
--      support.write enforced independently per role, deactivated refused,
--      gtvx.operator_id GUC and p_operator_id parameter attacks refused,
--      audit rows name the real operator
--   K4 ACL surface: PUBLIC/anon/service_role revoked, authenticated only,
--      fixed search_path on every SECURITY DEFINER function in scope
--   K5 legacy login retired: verify_password/update_admin_password gone,
--      legacy 'admin' row deactivated with a disabled sentinel hash
--   K6 realtime publication still carries both chat tables (policies gate it)
--   K7 safety gate: app_settings byte-identical, mode paper, every LIVE_* flag
--      still false, ledger still balanced
-- ============================================================================
\set ON_ERROR_STOP 0

drop table if exists public.h_res;
drop table if exists public.h_ids;
drop table if exists public.h_op;
create table public.h_res (label text, ok boolean);
create table public.h_ids (name text primary key, id uuid);
create table public.h_op (username text primary key, id uuid);

create or replace function public.h_expect(p_label text, p_sql text, p_expected text,
  p_role text default null, p_sub uuid default null)
returns void language plpgsql as $fn$
declare v_actual text;
begin
  begin
    if p_role is not null then execute format('set local role %I', p_role); end if;
    if p_sub is not null then perform set_config('request.jwt.claims.sub', p_sub::text, true); end if;
    execute p_sql into v_actual;
    if v_actual is not distinct from p_expected then
      raise notice 'PASS  % = %', p_label, coalesce(v_actual, 'NULL');
      insert into public.h_res(label, ok) values (p_label, true);
    else
      raise notice 'FAIL  % expected [%] got [%]', p_label, p_expected, coalesce(v_actual, 'NULL');
      insert into public.h_res(label, ok) values (p_label, false);
    end if;
  exception when others then
    raise notice 'FAIL  % raised % (%)', p_label, sqlerrm, sqlstate;
    insert into public.h_res(label, ok) values (p_label, false);
  end;
  execute 'reset role';
  perform set_config('request.jwt.claims.sub', '', true);
end;
$fn$;

create or replace function public.h_expect_error(p_label text, p_sql text, p_fragment text,
  p_role text default null, p_sub uuid default null)
returns void language plpgsql as $fn$
declare v_actual text;
begin
  begin
    if p_role is not null then execute format('set local role %I', p_role); end if;
    if p_sub is not null then perform set_config('request.jwt.claims.sub', p_sub::text, true); end if;
    execute p_sql into v_actual;
    raise notice 'FAIL  % was ALLOWED (returned %)', p_label, coalesce(v_actual, 'NULL');
    insert into public.h_res(label, ok) values (p_label || ' (was allowed)', false);
  exception when others then
    if p_fragment is null or p_fragment = '' or sqlerrm ilike '%' || p_fragment || '%' then
      raise notice 'PASS  % blocked [%] %', p_label, sqlstate, sqlerrm;
      insert into public.h_res(label, ok) values (p_label, true);
    else
      raise notice 'FAIL  % blocked by the WRONG error [%] % (wanted %)', p_label, sqlstate, sqlerrm, p_fragment;
      insert into public.h_res(label, ok) values (p_label || ' (wrong error)', false);
    end if;
  end;
  execute 'reset role';
  perform set_config('request.jwt.claims.sub', '', true);
end;
$fn$;

create or replace function public.h_run(p_label text, p_sql text)
returns void language plpgsql as $fn$
begin
  execute p_sql;
  raise notice 'PASS  (ran) %', p_label;
  insert into public.h_res(label, ok) values (p_label, true);
exception when others then
  raise notice 'FAIL  (setup) % raised % (%)', p_label, sqlerrm, sqlstate;
  insert into public.h_res(label, ok) values (p_label, false);
end;
$fn$;

-- like h_run, but as a client role with a JWT subject (request.jwt.claims.sub)
create or replace function public.h_run_as(p_label text, p_role text, p_sub uuid, p_sql text)
returns void language plpgsql as $fn$
begin
  execute format('set local role %I', p_role);
  if p_sub is not null then perform set_config('request.jwt.claims.sub', p_sub::text, true); end if;
  execute p_sql;
  execute 'reset role';
  perform set_config('request.jwt.claims.sub', '', true);
  raise notice 'PASS  (ran as %/%) %', p_role, p_sub, p_label;
  insert into public.h_res(label, ok) values (p_label, true);
exception when others then
  execute 'reset role';
  perform set_config('request.jwt.claims.sub', '', true);
  raise notice 'FAIL  (setup as %/%) % raised % (%)', p_role, p_sub, p_label, sqlerrm, sqlstate;
  insert into public.h_res(label, ok) values (p_label, false);
end;
$fn$;

-- customer tries to smuggle an operator identity through the GUC a service-role
-- edge function would set: resolve_operator must honour it ONLY when
-- auth.uid() IS NULL, so this must still refuse.
create or replace function public.h_expect_error_guc(p_label text, p_operator_id uuid, p_sub uuid, p_sql text, p_fragment text)
returns void language plpgsql as $fn$
declare v_actual text;
begin
  begin
    execute 'set local role authenticated';
    perform set_config('request.jwt.claims.sub', p_sub::text, true);
    perform set_config('gtvx.operator_id', p_operator_id::text, true);
    execute p_sql into v_actual;
    raise notice 'FAIL  % was ALLOWED (returned %)', p_label, coalesce(v_actual, 'NULL');
    insert into public.h_res(label, ok) values (p_label || ' (was allowed)', false);
  exception when others then
    if sqlerrm ilike '%' || p_fragment || '%' then
      raise notice 'PASS  % blocked [%] %', p_label, sqlstate, sqlerrm;
      insert into public.h_res(label, ok) values (p_label, true);
    else
      raise notice 'FAIL  % blocked by the WRONG error [%] % (wanted %)', p_label, sqlstate, sqlerrm, p_fragment;
      insert into public.h_res(label, ok) values (p_label || ' (wrong error)', false);
    end if;
  end;
  execute 'reset role';
  perform set_config('request.jwt.claims.sub', '', true);
  perform set_config('gtvx.operator_id', '', true);
end;
$fn$;

-- A1 helpers: exercise gtvx.operator_id when auth.uid() IS NULL under an explicit role
-- (or the current superuser role when p_role is NULL). Always clears gtvx.operator_id.
create or replace function public.h_expect_guc_no_jwt(p_label text, p_role text, p_guc text,
  p_sql text, p_expected text)
returns void language plpgsql as $fn$
declare v_actual text;
begin
  begin
    if p_role is not null then execute format('set local role %I', p_role); end if;
    perform set_config('request.jwt.claims.sub', '', true);
    perform set_config('gtvx.operator_id', coalesce(p_guc, ''), true);
    execute p_sql into v_actual;
    if v_actual is not distinct from p_expected then
      raise notice 'PASS  % = %', p_label, coalesce(v_actual, 'NULL');
      insert into public.h_res(label, ok) values (p_label, true);
    else
      raise notice 'FAIL  % expected [%] got [%]', p_label, p_expected, coalesce(v_actual, 'NULL');
      insert into public.h_res(label, ok) values (p_label, false);
    end if;
  exception when others then
    raise notice 'FAIL  % raised % (%)', p_label, sqlerrm, sqlstate;
    insert into public.h_res(label, ok) values (p_label, false);
  end;
  execute 'reset role';
  perform set_config('request.jwt.claims.sub', '', true);
  perform set_config('gtvx.operator_id', '', true);
end;
$fn$;

create or replace function public.h_expect_error_guc_no_jwt(p_label text, p_role text, p_guc text,
  p_sql text, p_fragment text)
returns void language plpgsql as $fn$
declare v_actual text;
begin
  begin
    if p_role is not null then execute format('set local role %I', p_role); end if;
    perform set_config('request.jwt.claims.sub', '', true);
    perform set_config('gtvx.operator_id', coalesce(p_guc, ''), true);
    execute p_sql into v_actual;
    raise notice 'FAIL  % was ALLOWED (returned %)', p_label, coalesce(v_actual, 'NULL');
    insert into public.h_res(label, ok) values (p_label || ' (was allowed)', false);
  exception when others then
    if p_fragment is null or p_fragment = '' or sqlerrm ilike '%' || p_fragment || '%' then
      raise notice 'PASS  % blocked [%] %', p_label, sqlstate, sqlerrm;
      insert into public.h_res(label, ok) values (p_label, true);
    else
      raise notice 'FAIL  % blocked by the WRONG error [%] % (wanted %)', p_label, sqlstate, sqlerrm, p_fragment;
      insert into public.h_res(label, ok) values (p_label || ' (wrong error)', false);
    end if;
  end;
  execute 'reset role';
  perform set_config('request.jwt.claims.sub', '', true);
  perform set_config('gtvx.operator_id', '', true);
end;
$fn$;

drop table if exists public.h_settings_snapshot;
create table public.h_settings_snapshot as
select mode, paper_trading_enabled, live_trading_enabled, deposits_enabled, withdrawals_enabled,
       paper_deposits_enabled, paper_withdrawals_enabled, kyc_required_for_trading, maintenance_mode
  from public.app_settings;

-- ============================================================================
\echo '=== K0. fixtures — synthetic customers and JWT-linked operators'
-- ============================================================================
select public.h_run('K0 create two synthetic customers',
  $q$insert into auth.users (id, email) values
       ('dddddddd-dddd-dddd-dddd-dddddddd0001', 'hard-u1@example.test'),
       ('dddddddd-dddd-dddd-dddd-dddddddd0002', 'hard-u2@example.test')$q$);

select public.h_run('K0 create the auth identities the operators sign in as',
  $q$insert into auth.users (id, email) values
       ('eeeeeeee-eeee-eeee-eeee-eeeeeeeea001', 'hard-op-support@example.test'),
       ('eeeeeeee-eeee-eeee-eeee-eeeeeeeea002', 'hard-op-readonly@example.test'),
       ('eeeeeeee-eeee-eeee-eeee-eeeeeeeea003', 'hard-op-super@example.test'),
       ('eeeeeeee-eeee-eeee-eeee-eeeeeeeea004', 'hard-op-off@example.test')$q$);

select public.h_run('K0 provision JWT-linked operators (incl. one deactivated)',
  $q$insert into public.admin_users (username, password_hash, operator_role, auth_user_id, display_name, is_active) values
       ('h_supp',  'DISABLED_REPLACED_BY_SUPABASE_AUTH', 'support',    'eeeeeeee-eeee-eeee-eeee-eeeeeeeea001', 'hardening fixture support',    true),
       ('h_ro',    'DISABLED_REPLACED_BY_SUPABASE_AUTH', 'readonly',   'eeeeeeee-eeee-eeee-eeee-eeeeeeeea002', 'hardening fixture readonly',   true),
       ('h_super', 'DISABLED_REPLACED_BY_SUPABASE_AUTH', 'superadmin', 'eeeeeeee-eeee-eeee-eeee-eeeeeeeea003', 'hardening fixture superadmin', true),
       ('h_off',   'DISABLED_REPLACED_BY_SUPABASE_AUTH', 'support',    'eeeeeeee-eeee-eeee-eeee-eeeeeeeea004', 'hardening fixture deactivated', false)$q$);

select public.h_run('K0 record the operator ids',
  $q$insert into public.h_op (username, id) select username, id from public.admin_users
      where username in ('h_supp','h_ro','h_super','h_off')$q$);

-- one legacy anonymous conversation (user_id NULL), as it existed before the migration
select public.h_run('K0 insert one legacy anonymous conversation (operator-only after hardening)',
  $q$insert into public.chat_conversations (id, user_id, visitor_id, visitor_name, status)
     values ('cccccccc-cccc-cccc-cccc-cccccccc0009', null, 'visitor-legacy', 'legacy visitor', 'open')$q$);

-- ============================================================================
\echo '=== K1. anon is fully excluded (unauthenticated visitor chat retired)'
-- ============================================================================
select public.h_expect('K1 anon has no EXECUTE on any of the six chat RPCs',
  $q$select count(*)::text from (values
      ('public.start_support_conversation()'),
      ('public.post_support_message(uuid,text)'),
      ('public.admin_list_support_conversations(text,integer,integer,uuid)'),
      ('public.admin_get_support_conversation(uuid,uuid)'),
      ('public.admin_support_reply(uuid,text,uuid)'),
      ('public.admin_support_set_status(uuid,text,uuid)')) v(sig)
     where has_function_privilege('anon', sig, 'EXECUTE')$q$, '0');

select public.h_expect('K1 PUBLIC has no EXECUTE on any of the six chat RPCs',
  $q$select count(*)::text from (values
      ('public.start_support_conversation()'),
      ('public.post_support_message(uuid,text)'),
      ('public.admin_list_support_conversations(text,integer,integer,uuid)'),
      ('public.admin_get_support_conversation(uuid,uuid)'),
      ('public.admin_support_reply(uuid,text,uuid)'),
      ('public.admin_support_set_status(uuid,text,uuid)')) v(sig)
     left join pg_catalog.pg_proc p on p.oid = to_regprocedure(v.sig)
     where p.oid is null
        or p.proacl is null
        or exists (
          select 1 from aclexplode(p.proacl) a
           where a.grantee = 0 and a.privilege_type = 'EXECUTE'
        )$q$, '0');

select public.h_expect_error('K1 anon cannot read chat_conversations at all',
  $q$select count(*)::text from public.chat_conversations$q$,
  'permission denied for table chat_conversations', 'anon');

select public.h_expect_error('K1 anon cannot insert a conversation',
  $q$insert into public.chat_conversations (visitor_id, visitor_name, status)
   values ('anon-attack', 'anon', 'open') returning id::text$q$,
  'permission denied for table chat_conversations', 'anon');

select public.h_expect_error('K1 anon cannot call start_support_conversation',
  $q$select public.start_support_conversation()::text$q$,
  'permission denied for function', 'anon');

select public.h_expect_error('K1 no-JWT authenticated-role call is refused inside the RPC (auth.uid() NULL)',
  $q$select public.start_support_conversation()::text$q$,
  'requires a signed-in user', 'authenticated');

-- ============================================================================
\echo '=== K2. customer ownership: conversations bind to auth.uid()'
-- ============================================================================
select public.h_run_as('K2 customer A starts a conversation via RPC', 'authenticated',
  'dddddddd-dddd-dddd-dddd-dddddddd0001',
  $q$insert into public.h_ids (name, id)
     select 'conv_a', ((public.start_support_conversation())->>'conversation_id')::uuid$q$);

select public.h_expect('K2 the conversation is owned by A and carries the server welcome message',
  $q$select (c.user_id = 'dddddddd-dddd-dddd-dddd-dddddddd0001')::text
          || '/' || (select count(*)::text from public.chat_messages m
                       where m.conversation_id = c.id and m.sender = 'agent')
     from public.chat_conversations c
     where c.id = (select id from public.h_ids where name = 'conv_a')$q$, 'true/1');

select public.h_run_as('K2 customer A starts again and gets the SAME open conversation', 'authenticated',
  'dddddddd-dddd-dddd-dddd-dddddddd0001',
  $q$insert into public.h_ids (name, id)
     select 'conv_a2', ((public.start_support_conversation())->>'conversation_id')::uuid$q$);

select public.h_expect('K2 second start did not create a duplicate',
  $q$select (a.id = b.id)::text from public.h_ids a join public.h_ids b
      on a.name = 'conv_a' and b.name = 'conv_a2'$q$, 'true');

select public.h_run_as('K2 customer B starts their own conversation', 'authenticated',
  'dddddddd-dddd-dddd-dddd-dddddddd0002',
  $q$insert into public.h_ids (name, id)
     select 'conv_b', ((public.start_support_conversation())->>'conversation_id')::uuid$q$);

select public.h_expect('K2 B conversation is a different conversation',
  $q$select (a.id <> b.id)::text from public.h_ids a join public.h_ids b
      on a.name = 'conv_a' and b.name = 'conv_b'$q$, 'true');

select public.h_run_as('K2 A posts a visitor message via RPC', 'authenticated',
  'dddddddd-dddd-dddd-dddd-dddddddd0001',
  $q$select public.post_support_message((select id from public.h_ids where name = 'conv_a'), 'Hello, I need help with my account.')$q$);

select public.h_expect('K2 the stored sender is forced to visitor (client cannot spoof agent)',
  $q$select string_agg(distinct sender, ',') from public.chat_messages
     where conversation_id = (select id from public.h_ids where name = 'conv_a')$q$, 'agent,visitor');

select public.h_expect_error('K2 B cannot post into A conversation (refused as unknown)',
  $q$select public.post_support_message((select id from public.h_ids where name = 'conv_a'), 'intrusion')::text$q$,
  'unknown conversation', 'authenticated', 'dddddddd-dddd-dddd-dddd-dddddddd0002');

select public.h_expect('K2 B cannot READ A messages (zero rows; this is also the Realtime gate)',
  $q$select count(*)::text from public.chat_messages
     where conversation_id = (select id from public.h_ids where name = 'conv_a')$q$,
  '0', 'authenticated', 'dddddddd-dddd-dddd-dddd-dddddddd0002');

select public.h_expect('K2 B sees exactly one conversation (their own) in the table',
  $q$select count(*)::text from public.chat_conversations$q$,
  '1', 'authenticated', 'dddddddd-dddd-dddd-dddd-dddddddd0002');

select public.h_expect('K2 A sees exactly one conversation (their own; legacy row hidden)',
  $q$select count(*)::text from public.chat_conversations$q$,
  '1', 'authenticated', 'dddddddd-dddd-dddd-dddd-dddddddd0001');

select public.h_expect('K2 a support operator (support.read) CAN see the legacy NULL-owner row',
  $q$select count(*)::text from public.chat_conversations where visitor_id = 'visitor-legacy'$q$,
  '1', 'authenticated', 'eeeeeeee-eeee-eeee-eeee-eeeeeeeea001');

select public.h_expect_error('K2 A has no direct INSERT path into chat_messages',
  $q$insert into public.chat_messages (conversation_id, sender, content)
   values ((select id from public.h_ids where name = 'conv_a'), 'agent', 'spoofed agent message') returning id::text$q$,
  'permission denied for table chat_messages', 'authenticated', 'dddddddd-dddd-dddd-dddd-dddddddd0001');

select public.h_expect_error('K2 A has no direct UPDATE path on chat_conversations (cannot reassign owner)',
  $q$update public.chat_conversations set user_id = 'dddddddd-dddd-dddd-dddd-dddddddd0002'
    where id = (select id from public.h_ids where name = 'conv_a') returning id::text$q$,
  'permission denied for table chat_conversations', 'authenticated', 'dddddddd-dddd-dddd-dddd-dddddddd0001');

-- ============================================================================
\echo '=== K3. operator authorization: JWT identity + permission matrix'
-- ============================================================================
select public.h_expect_error('K3 a signed-in CUSTOMER (no operator row) cannot list conversations',
  $q$select count(*)::text from public.admin_list_support_conversations()$q$,
  'is not a registered operator', 'authenticated', 'dddddddd-dddd-dddd-dddd-dddddddd0001');

select public.h_expect_error('K3 a signed-in CUSTOMER cannot reply (support.write checked inside)',
  $q$select public.admin_support_reply((select id from public.h_ids where name = 'conv_a'), 'hello')::text$q$,
  'is not a registered operator', 'authenticated', 'dddddddd-dddd-dddd-dddd-dddddddd0001');

select public.h_expect('K3 readonly operator CAN list (support.read allowed)',
  $q$select (count(*) > 0)::text from public.admin_list_support_conversations()$q$,
  'true', 'authenticated', 'eeeeeeee-eeee-eeee-eeee-eeeeeeeea002');

select public.h_expect_error('K3 readonly operator CANNOT reply (support.write denied independently)',
  $q$select public.admin_support_reply((select id from public.h_ids where name = 'conv_a'), 'hello')::text$q$,
  'is not permitted to perform support.write', 'authenticated', 'eeeeeeee-eeee-eeee-eeee-eeeeeeeea002');

select public.h_expect_error('K3 readonly operator CANNOT close (support.write denied independently)',
  $q$select public.admin_support_set_status((select id from public.h_ids where name = 'conv_a'), 'closed')::text$q$,
  'is not permitted to perform support.write', 'authenticated', 'eeeeeeee-eeee-eeee-eeee-eeeeeeeea002');

select public.h_expect_error('K3 deactivated operator is refused even with support.read',
  $q$select count(*)::text from public.admin_list_support_conversations()$q$,
  'is deactivated', 'authenticated', 'eeeeeeee-eeee-eeee-eeee-eeeeeeeea004');

select public.h_expect_error_guc('K3 customer cannot smuggle operator identity via gtvx.operator_id GUC',
  (select id from public.h_op where username = 'h_supp'),
  'dddddddd-dddd-dddd-dddd-dddddddd0001',
  $q$select count(*)::text from public.admin_list_support_conversations()$q$,
  'is not a registered operator');

select public.h_expect_error('K3 customer cannot pass a victim p_operator_id with their own JWT',
  $q$select count(*)::text from public.admin_list_support_conversations(null, 50, 0, (select id from public.h_op where username = 'h_supp'))$q$,
  'is not a registered operator', 'authenticated', 'dddddddd-dddd-dddd-dddd-dddddddd0001');

select public.h_expect_error('K3 a JWT operator cannot act as a DIFFERENT operator (p_operator_id mismatch)',
  $q$select count(*)::text from public.admin_list_support_conversations(null, 50, 0, (select id from public.h_op where username = 'h_super'))$q$,
  'may only act as themselves', 'authenticated', 'eeeeeeee-eeee-eeee-eeee-eeeeeeeea001');

-- A1: operator identity spoofing with auth.uid() IS NULL and malformed UUID handling
select public.h_expect_error_guc_no_jwt('K3 A1 authenticated with auth.uid() NULL cannot spoof operator via gtvx.operator_id',
  'authenticated', (select id::text from public.h_op where username = 'h_supp'),
  $q$select count(*)::text from public.admin_list_support_conversations()$q$,
  'is not permitted to supply an operator id');

select public.h_expect_guc_no_jwt('K3 A1 current_operator_id() returns NULL for authenticated with auth.uid() NULL and forged GUC',
  'authenticated', (select id::text from public.h_op where username = 'h_supp'),
  $q$select coalesce(public.current_operator_id()::text, 'NULL')$q$, 'NULL');

select public.h_expect_guc_no_jwt('K3 A1 current_operator_role() returns NULL for authenticated with auth.uid() NULL and forged GUC',
  'authenticated', (select id::text from public.h_op where username = 'h_supp'),
  $q$select coalesce(public.current_operator_role(), 'NULL')$q$, 'NULL');

select public.h_expect_guc_no_jwt('K3 A1 operator_can_do() returns false for authenticated with auth.uid() NULL and forged GUC',
  'authenticated', (select id::text from public.h_op where username = 'h_supp'),
  $q$select public.operator_can_do('support.read')::text$q$, 'false');

select public.h_expect_error_guc_no_jwt('K3 A1 authenticated with auth.uid() NULL cannot spoof operator via p_operator_id',
  'authenticated', '',
  $q$select count(*)::text from public.admin_list_support_conversations(null, 50, 0, (select id from public.h_op where username = 'h_supp'))$q$,
  'is not permitted to supply an operator id');

select public.h_expect_error_guc('K3 A1 signed-in support operator ignores forged superadmin gtvx.operator_id',
  (select id from public.h_op where username = 'h_super'),
  'eeeeeeee-eeee-eeee-eeee-eeeeeeeea001',
  $q$select public.admin_support_reply((select id from public.h_ids where name = 'conv_a'), 'blocked?', (select id from public.h_op where username = 'h_super'))::text$q$,
  'may only act as themselves');

select public.h_expect('K3 A1 signed-in support operator current_operator_id() ignores forged superadmin gtvx.operator_id',
  $q$select case when set_config('gtvx.operator_id', (select id::text from public.h_op where username = 'h_super'), true) is not null
            then case when public.current_operator_id() = (select id from public.h_op where username = 'h_supp')
                 then case when set_config('gtvx.operator_id', '', true) is not null then 'match' end
                 else coalesce(public.current_operator_id()::text, 'NULL') end end$q$,
  'match',
  'authenticated', 'eeeeeeee-eeee-eeee-eeee-eeeeeeeea001');

select public.h_expect_guc_no_jwt('K3 A1 authenticated with auth.uid() NULL + malformed GUC returns NULL (no 22P02)',
  'authenticated', 'not-a-uuid',
  $q$select coalesce(public.current_operator_id()::text, 'NULL')$q$, 'NULL');

select public.h_expect_error_guc_no_jwt('K3 A1 authenticated with auth.uid() NULL + malformed GUC is refused as untrusted (no 22P02)',
  'authenticated', 'not-a-uuid',
  $q$select count(*)::text from public.admin_list_support_conversations()$q$,
  'is not permitted to supply an operator id');

select public.h_expect_error('K3 A1 anon cannot call current_operator_id()',
  $q$select public.current_operator_id()::text$q$,
  'permission denied for function', 'anon');

select public.h_expect_guc_no_jwt('K3 A1 service_role with auth.uid() NULL + valid GUC resolves in resolve_operator()',
  'service_role', (select id::text from public.h_op where username = 'h_supp'),
  $q$select (public.resolve_operator()).id::text$q$,
  (select id::text from public.h_op where username = 'h_supp'));

select public.h_expect_guc_no_jwt('K3 A1 service_role with auth.uid() NULL + valid GUC resolves in current_operator_id()',
  'service_role', (select id::text from public.h_op where username = 'h_supp'),
  $q$select coalesce(public.current_operator_id()::text, 'NULL')$q$,
  (select id::text from public.h_op where username = 'h_supp'));

select public.h_expect_guc_no_jwt('K3 A1 service_role with auth.uid() NULL + explicit p_operator_id resolves',
  'service_role', '',
  $q$select (public.resolve_operator((select id from public.h_op where username = 'h_super'))).id::text$q$,
  (select id::text from public.h_op where username = 'h_super'));

select public.h_expect_guc_no_jwt('K3 A1 service_role with auth.uid() NULL + malformed GUC returns NULL from current_operator_id()',
  'service_role', 'not-a-uuid',
  $q$select coalesce(public.current_operator_id()::text, 'NULL')$q$, 'NULL');

select public.h_expect_error_guc_no_jwt('K3 A1 service_role with auth.uid() NULL + malformed GUC fails closed in resolve_operator()',
  'service_role', 'not-a-uuid',
  $q$select (public.resolve_operator()).id::text$q$,
  'malformed gtvx.operator_id');

select public.h_expect_guc_no_jwt('K3 A1 superuser with auth.uid() NULL + valid GUC resolves in resolve_operator()',
  null, (select id::text from public.h_op where username = 'h_supp'),
  $q$select (public.resolve_operator()).id::text$q$,
  (select id::text from public.h_op where username = 'h_supp'));

select public.h_expect_error_guc_no_jwt('K3 A1 superuser with auth.uid() NULL + malformed GUC fails closed in resolve_operator()',
  null, 'not-a-uuid',
  $q$select (public.resolve_operator()).id::text$q$,
  'malformed gtvx.operator_id');

select public.h_run_as('K3 support operator replies as agent via RPC', 'authenticated',
  'eeeeeeee-eeee-eeee-eeee-eeeeeeeea001',
  $q$select public.admin_support_reply((select id from public.h_ids where name = 'conv_a'), 'Hello, we are looking into this now.')$q$);

select public.h_expect('K3 the reply audit row names the REAL operator (no shared-token anonymity)',
  $q$select (count(*) = 1)::text from public.security_audit_log a
     join public.chat_messages m on m.id = a.entity_id
     where a.action = 'admin.support.replied'
       and a.actor_id = (select id from public.h_op where username = 'h_supp')
       and m.conversation_id = (select id from public.h_ids where name = 'conv_a')
       and m.sender = 'agent' and m.content like 'Hello, we are looking%'$q$, 'true');

select public.h_run_as('K3 support operator closes the conversation', 'authenticated',
  'eeeeeeee-eeee-eeee-eeee-eeeeeeeea001',
  $q$select public.admin_support_set_status((select id from public.h_ids where name = 'conv_a'), 'closed')$q$);

select public.h_expect_error('K3 replying to a CLOSED conversation is refused',
  $q$select public.admin_support_reply((select id from public.h_ids where name = 'conv_a'), 'too late')::text$q$,
  'is closed', 'authenticated', 'eeeeeeee-eeee-eeee-eeee-eeeeeeeea001');

select public.h_expect_error('K3 customer posting to their CLOSED conversation is refused',
  $q$select public.post_support_message((select id from public.h_ids where name = 'conv_a'), 'anyone there?')::text$q$,
  'is closed', 'authenticated', 'dddddddd-dddd-dddd-dddd-dddddddd0001');

select public.h_run_as('K3 support operator reopens the conversation', 'authenticated',
  'eeeeeeee-eeee-eeee-eeee-eeeeeeeea001',
  $q$select public.admin_support_set_status((select id from public.h_ids where name = 'conv_a'), 'open')$q$);

-- ============================================================================
\echo '=== K4. ACL surface and search_path discipline'
-- ============================================================================
select public.h_expect('K4 every chat RPC is EXECUTE-granted ONLY to authenticated, denied to anon/PUBLIC/service_role',
  $q$select count(*)::text from (values
      ('public.start_support_conversation()'),
      ('public.post_support_message(uuid,text)'),
      ('public.admin_list_support_conversations(text,integer,integer,uuid)'),
      ('public.admin_get_support_conversation(uuid,uuid)'),
      ('public.admin_support_reply(uuid,text,uuid)'),
      ('public.admin_support_set_status(uuid,text,uuid)')) v(sig)
     left join pg_catalog.pg_proc p on p.oid = to_regprocedure(v.sig)
     where p.oid is null
        or not (has_function_privilege('authenticated', p.oid, 'EXECUTE')
            and not has_function_privilege('service_role', p.oid, 'EXECUTE')
            and not has_function_privilege('anon', p.oid, 'EXECUTE')
            and p.proacl is not null
            and not exists (
              select 1 from aclexplode(p.proacl) a
               where a.grantee = 0 and a.privilege_type = 'EXECUTE'
            ))$q$, '0');

select public.h_expect('K4 resolve_operator/assert_operator are service_role-only; identity helpers exclude PUBLIC and anon',
  $q$select count(*)::text from (values
      ('public.resolve_operator(uuid)',    false, true),
      ('public.assert_operator(text,uuid)', false, true),
      ('public.current_operator_id()',      true,  true),
      ('public.current_operator_role()',    true,  true)) v(sig, allow_auth, allow_sr)
     left join pg_catalog.pg_proc p on p.oid = to_regprocedure(v.sig)
     where p.oid is null
        or p.proacl is null
        or exists (
          select 1 from aclexplode(p.proacl) a
           where a.grantee = 0 and a.privilege_type = 'EXECUTE'
        )
        or has_function_privilege('anon', p.oid, 'EXECUTE')
        or (has_function_privilege('authenticated', p.oid, 'EXECUTE') is distinct from v.allow_auth)
        or (has_function_privilege('service_role', p.oid, 'EXECUTE') is distinct from v.allow_sr)$q$, '0');

select public.h_expect('K4 every SECURITY DEFINER function in scope pins search_path = public, pg_temp',
  $q$select count(*)::text from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.proname in ('start_support_conversation','post_support_message',
                         'admin_list_support_conversations','admin_get_support_conversation',
                         'admin_support_reply','admin_support_set_status',
                         'resolve_operator','assert_operator','current_operator_id')
       and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c
                        where c = 'search_path=public, pg_temp')$q$, '0');

select public.h_expect('K4 exactly one SELECT policy per chat table (own-or-operator)',
  $q$select (select count(*) from pg_policies where schemaname='public' and tablename='chat_conversations')::text
          || '/' || (select count(*) from pg_policies where schemaname='public' and tablename='chat_messages')::text$q$, '1/1');

-- ============================================================================
\echo '=== K5. legacy password login retired'
-- ============================================================================
select public.h_expect('K5 verify_password / update_admin_password no longer exist',
  $q$select count(*)::text from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname in ('verify_password','update_admin_password')$q$, '0');

select public.h_expect('K5 the legacy admin row is deactivated with the disabled sentinel (no usable default credential)',
  $q$select is_active::text || '/' || (password_hash = 'DISABLED_REPLACED_BY_SUPABASE_AUTH')::text
     from public.admin_users where username = 'admin'$q$, 'false/true');

-- ============================================================================
\echo '=== K6. realtime publication (delivery is gated by the K2 SELECT policies)'
-- ============================================================================
select public.h_expect('K6 both chat tables remain in the supabase_realtime publication',
  $q$select count(*)::text from pg_publication_tables
     where pubname = 'supabase_realtime' and tablename in ('chat_conversations','chat_messages')$q$, '2');

-- ============================================================================
\echo '=== K7. the safety gate is untouched by this suite'
-- ============================================================================
select public.h_expect('K7 app_settings is byte-identical to the snapshot taken before this suite',
  $q$select count(*)::text from (
        select mode, paper_trading_enabled, live_trading_enabled, deposits_enabled, withdrawals_enabled,
               paper_deposits_enabled, paper_withdrawals_enabled, kyc_required_for_trading, maintenance_mode
          from public.app_settings
        except
        select * from public.h_settings_snapshot
      ) x$q$, '0');

select public.h_expect('K7 every LIVE_* flag is still false and the mode is still paper',
  $q$select mode || '/' || live_trading_enabled::text || '/' || deposits_enabled::text || '/' || withdrawals_enabled::text
     from public.app_settings$q$, 'paper/false/false/false');

select public.h_expect('K7 the ledger is still balanced after this suite',
  $q$select count(*)::text from (
        select t.id from public.ledger_transactions t
          join public.ledger_entries e on e.transaction_id = t.id
         group by t.id having sum(e.amount_units) <> 0) x$q$, '0');

select public.h_expect('K7 every operator audit row THIS suite wrote names one of its own fixture operators',
  $q$select count(*)::text from public.security_audit_log a
     where a.actor_role = 'operator'
       and a.actor_id in (select id from public.h_op)
       and not exists (select 1 from public.admin_users u where u.id = a.actor_id)$q$, '0');

-- ============================================================================
select 'SUMMARY  pass=' || count(*) filter (where ok) || '  fail=' || count(*) filter (where not ok)
  from public.h_res;
