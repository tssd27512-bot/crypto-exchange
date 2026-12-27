/*
# 20261005100210 — admin-chat JWT hardening: retire the shared static token

Forward-only security migration. Built on top of the operator control plane
(20261005100150) and the admin support RPCs (20261005100160). NOT deployed by
this change; no LIVE_* flag is touched and app_settings is not modified.

## What changes and why

1. **The legacy username/password admin login is retired.** The pre-existing
   unlinked `admin` row (created by 20260916105205 / 20260919120000 with a
   documented default password) is deactivated and its password hash replaced
   with a non-bcrypt sentinel. `verify_password()` / `update_admin_password()`
   are dropped (REVOKEd first so nothing can call them during the window).
   The `username` / `password_hash` COLUMNS are preserved in this step because
   `resolve_operator()` returns the `public.admin_users` composite type;
   dropping the columns (and giving resolve_operator an explicit record type)
   is a deliberate follow-up migration after this one has soaked. No default
   credential is created by this migration, in code or in docs. See
   supabase/OPERATOR_BOOTSTRAP.md for how a real operator is provisioned.

2. **Operators authenticate with Supabase Auth JWTs.** The four support RPCs
   from 20261005100160 (`admin_list_support_conversations`,
   `admin_get_support_conversation`, `admin_support_reply`,
   `admin_support_set_status`) previously were EXECUTE-granted to service_role
   only and called by an edge function holding a shared static token. They now
   are granted ONLY to `authenticated`, with PUBLIC, anon AND service_role
   revoked (owner-approved: grants it only to authenticated users; no
   service-role path remains for chat). Authorization is unchanged and
   enforced INSIDE each function by `assert_operator(...)`:
     - JWT callers resolve ONLY through `admin_users.auth_user_id = auth.uid()`
       (20261005100150 resolve_operator). A signed-in customer has no operator
       row and is refused with insufficient_privilege.
     - `support.read` gates list/get; `support.write` gates reply/set-status.
       Deny by default via the operator_permissions matrix.
   The `p_operator_id` parameter is retained for the service_role path only;
   for JWT callers a mismatched p_operator_id is refused by resolve_operator,
   and the `gtvx.operator_id` GUC is honoured only when auth.uid() IS NULL, so
   a customer cannot set their way into an operator identity.

3. **Customer chat is bound to auth.uid().** `chat_conversations` gains
   `user_id` (FK to auth.users). The previous world-readable policies
   (`USING (true)` for anon+authenticated, 20260916105205) are replaced:
     - anon: no table privileges at all (unauthenticated visitor chat retired).
     - authenticated: SELECT only, scoped by RLS to (a) their own
       conversations (`user_id = auth.uid()`) or (b) operators holding
       support.read. No direct INSERT/UPDATE/DELETE.
     - messages follow the parent conversation's visibility.
   Writes go through two new SECURITY DEFINER RPCs that derive identity from
   auth.uid() server-side: `start_support_conversation()` (find-or-create the
   caller's open conversation, server-side welcome message) and
   `post_support_message(conversation_id, content)` (ownership-checked,
   sender forced to 'visitor'). Operator writes remain exclusively via the
   admin_* RPCs above. Because Realtime `postgres_changes` delivery evaluates
   the same SELECT policies, other customers receive no realtime payloads for
   conversations they do not own.

4. **Legacy anonymous conversations** (user_id IS NULL) become invisible to
   every customer and remain visible to support.read operators for audit.
   They are not backfilled or attributed to anyone.

## Compatibility notes (deliberate, owner-approved)
- The admin-chat Edge Function and its ADMIN_CHAT_TOKEN design are retired
  in the accompanying application change (direct RPC calls from the
  authenticated frontend). This migration is the database half of that change.
- Existing scratch suites that asserted the old world-readable chat RLS
  (exchange_admin_comms_tests.sql C1/C2, exchange_schema_tests.sql policy
  counts) are updated in the same change to the hardened expectations.
- Rollback guidance: revert the application; keeping this migration applied
  (admin chat offline) is safer than restoring the legacy login. Restoring
  verify_password without a shared static token would need a fresh review.

## Conventions
`$fn$` dollar quotes, `SET search_path = public, pg_temp` on every SECURITY
DEFINER function, schema-qualified references throughout.
*/

SET search_path = public, pg_temp;

-- ===========================================================================
-- 1. chat_conversations.user_id — the authenticated owner
-- ===========================================================================
ALTER TABLE public.chat_conversations
  ADD COLUMN IF NOT EXISTS user_id uuid;

DO $do$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'chat_conversations_user_id_fkey'
       AND conrelid = 'public.chat_conversations'::regclass
  ) THEN
    ALTER TABLE public.chat_conversations
      ADD CONSTRAINT chat_conversations_user_id_fkey
      FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE SET NULL;
  END IF;
END $do$;

COMMENT ON COLUMN public.chat_conversations.user_id IS
  'The authenticated customer (auth.users.id) who owns this conversation. NULL only on legacy anonymous rows created before 20261005100210; those rows are visible to support.read operators only.';

CREATE INDEX IF NOT EXISTS chat_conversations_user_created_idx
  ON public.chat_conversations (user_id, created_at DESC);

-- one open conversation per customer; also makes start_support_conversation race-safe
CREATE UNIQUE INDEX IF NOT EXISTS chat_conversations_one_open_per_user_idx
  ON public.chat_conversations (user_id)
  WHERE status = 'open' AND user_id IS NOT NULL;

-- ===========================================================================
-- 2. Table privileges + RLS: anon gets nothing; customers read their own only
-- ===========================================================================
DO $do$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON public.chat_conversations FROM anon';
    EXECUTE 'REVOKE ALL ON public.chat_messages FROM anon';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    EXECUTE 'REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON public.chat_conversations FROM authenticated';
    EXECUTE 'REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON public.chat_messages FROM authenticated';
    EXECUTE 'GRANT SELECT ON public.chat_conversations TO authenticated';
    EXECUTE 'GRANT SELECT ON public.chat_messages TO authenticated';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON public.chat_conversations TO service_role';
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON public.chat_messages TO service_role';
  END IF;
END $do$;

ALTER TABLE public.chat_conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.chat_messages ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "chat_conversations_select" ON public.chat_conversations;
DROP POLICY IF EXISTS "chat_conversations_insert" ON public.chat_conversations;
DROP POLICY IF EXISTS "chat_conversations_update" ON public.chat_conversations;
DROP POLICY IF EXISTS "chat_messages_select" ON public.chat_messages;
DROP POLICY IF EXISTS "chat_messages_insert" ON public.chat_messages;

CREATE POLICY "chat_conversations_select_own_or_operator"
  ON public.chat_conversations FOR SELECT
  TO authenticated
  USING (
    user_id = auth.uid()
    OR public.operator_can_do('support.read')
  );

CREATE POLICY "chat_messages_select_own_or_operator"
  ON public.chat_messages FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.chat_conversations c
       WHERE c.id = conversation_id
         AND (c.user_id = auth.uid() OR public.operator_can_do('support.read'))
    )
  );

COMMENT ON TABLE public.chat_conversations IS
  'Support conversations bound to the authenticated owner (user_id = auth.uid()). Direct client writes are revoked; customers write via start_support_conversation()/post_support_message(), operators via the admin_* RPCs. Realtime delivery follows the SELECT policies. Legacy NULL-user_id rows are operator-only.';
COMMENT ON TABLE public.chat_messages IS
  'Support messages. Visible only to the conversation owner and support.read operators. sender is forced by the writing RPC (visitor for customers, agent for operators); there is no direct client INSERT path.';

-- ===========================================================================
-- 3. Customer RPCs — identity always from auth.uid(), never from parameters
-- ===========================================================================
CREATE OR REPLACE FUNCTION public.start_support_conversation()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_uid   uuid := auth.uid();
  v_id    uuid;
  v_email text;
  v_name  text;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'support chat requires a signed-in user'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT id INTO v_id
    FROM public.chat_conversations
   WHERE user_id = v_uid AND status = 'open'
   ORDER BY created_at DESC
   LIMIT 1
     FOR UPDATE;
  IF FOUND THEN
    RETURN jsonb_build_object('conversation_id', v_id, 'created', false);
  END IF;

  SELECT email INTO v_email FROM auth.users WHERE id = v_uid;
  v_name := COALESCE(
    NULLIF(split_part(COALESCE(v_email, ''), '@', 1), ''),
    'Signed-in user');

  INSERT INTO public.chat_conversations (user_id, visitor_id, visitor_name, status)
  VALUES (v_uid, 'auth:' || v_uid::text, v_name, 'open')
  RETURNING id INTO v_id;

  INSERT INTO public.chat_messages (conversation_id, sender, content)
  VALUES (v_id, 'agent', 'Welcome to GlobalTradeVX support. How can we help you today?');

  RETURN jsonb_build_object('conversation_id', v_id, 'created', true);
EXCEPTION WHEN unique_violation THEN
  -- a concurrent start won the one-open-conversation index; adopt theirs
  SELECT id INTO v_id
    FROM public.chat_conversations
   WHERE user_id = v_uid AND status = 'open'
   ORDER BY created_at DESC
   LIMIT 1;
  RETURN jsonb_build_object('conversation_id', v_id, 'created', false);
END $fn$;

COMMENT ON FUNCTION public.start_support_conversation() IS
  'Customer action: find-or-create the caller''s (auth.uid()) open support conversation and return its id. Creates the server-side welcome message on first creation. Refuses anonymous callers.';

CREATE OR REPLACE FUNCTION public.post_support_message(
  p_conversation_id uuid,
  p_content         text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_uid uuid := auth.uid();
  v_conv public.chat_conversations;
  v_msg_id uuid;
  v_body text := btrim(COALESCE(p_content, ''));
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'support chat requires a signed-in user'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_conversation_id IS NULL THEN
    RAISE EXCEPTION 'a conversation id is required'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF v_body = '' OR length(v_body) > 4000 THEN
    RAISE EXCEPTION 'a message needs between 1 and 4000 characters'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  SELECT * INTO v_conv
    FROM public.chat_conversations
   WHERE id = p_conversation_id
     FOR UPDATE;
  -- uniform refusal: another customer's conversation is indistinguishable from missing
  IF NOT FOUND OR v_conv.user_id IS DISTINCT FROM v_uid THEN
    RAISE EXCEPTION 'unknown conversation %', p_conversation_id
      USING ERRCODE = 'no_data_found';
  END IF;
  IF v_conv.status <> 'open' THEN
    RAISE EXCEPTION 'conversation % is closed', v_conv.id
      USING ERRCODE = 'check_violation';
  END IF;

  INSERT INTO public.chat_messages (conversation_id, sender, content)
  VALUES (v_conv.id, 'visitor', v_body)
  RETURNING id INTO v_msg_id;

  UPDATE public.chat_conversations SET updated_at = now() WHERE id = v_conv.id;

  RETURN v_msg_id;
END $fn$;

COMMENT ON FUNCTION public.post_support_message(uuid, text) IS
  'Customer action: post a visitor message to the caller''s own open conversation (ownership from auth.uid()). sender is forced to ''visitor''; other customers'' conversations are refused as unknown.';

-- ===========================================================================
-- 4. EXECUTE grants: PUBLIC, anon and service_role revoked everywhere;
--    authenticated ONLY. Authorization itself is enforced inside each
--    function by assert_operator/auth.uid() (deny by default).
-- ===========================================================================
REVOKE ALL ON FUNCTION public.start_support_conversation() FROM PUBLIC, anon, service_role;
REVOKE ALL ON FUNCTION public.post_support_message(uuid, text) FROM PUBLIC, anon, service_role;
REVOKE ALL ON FUNCTION public.admin_list_support_conversations(text, integer, integer, uuid) FROM PUBLIC, anon, service_role;
REVOKE ALL ON FUNCTION public.admin_get_support_conversation(uuid, uuid) FROM PUBLIC, anon, service_role;
REVOKE ALL ON FUNCTION public.admin_support_reply(uuid, text, uuid) FROM PUBLIC, anon, service_role;
REVOKE ALL ON FUNCTION public.admin_support_set_status(uuid, text, uuid) FROM PUBLIC, anon, service_role;

GRANT EXECUTE ON FUNCTION public.start_support_conversation() TO authenticated;
GRANT EXECUTE ON FUNCTION public.post_support_message(uuid, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_list_support_conversations(text, integer, integer, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_get_support_conversation(uuid, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_support_reply(uuid, text, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_support_set_status(uuid, text, uuid) TO authenticated;

GRANT EXECUTE ON FUNCTION public.current_operator_id() TO authenticated;
GRANT EXECUTE ON FUNCTION public.current_operator_role() TO authenticated;

-- refresh the operator RPC comments: the user-side RLS they referred to as
-- "unchanged" is hardened by this migration; bodies are NOT changed here.
COMMENT ON FUNCTION public.admin_list_support_conversations(text, integer, integer, uuid) IS
  'Operator action (support.read, via assert_operator): newest-first page of support conversations. Callable by authenticated JWT holders; non-operators are refused inside the function. Audited as admin.support.conversations_listed.';
COMMENT ON FUNCTION public.admin_get_support_conversation(uuid, uuid) IS
  'Operator action (support.read, via assert_operator): one support conversation with its full message thread as JSON. Callable by authenticated JWT holders; non-operators are refused inside the function. Audited as admin.support.conversation_read.';
COMMENT ON FUNCTION public.admin_support_reply(uuid, text, uuid) IS
  'Operator action (support.write, via assert_operator): post an operator reply into an open conversation as sender = agent. Callable by authenticated JWT holders; non-operators and read-only operators are refused inside the function. Audited as admin.support.replied.';
COMMENT ON FUNCTION public.admin_support_set_status(uuid, text, uuid) IS
  'Operator action (support.write, via assert_operator): close or reopen a support conversation. Callable by authenticated JWT holders; non-operators and read-only operators are refused inside the function. Audited as admin.support.status_changed.';

-- ===========================================================================
-- 5. Retire the legacy password login (staged; columns preserved, see header)
-- ===========================================================================
UPDATE public.admin_users
   SET is_active = false,
       password_hash = 'DISABLED_REPLACED_BY_SUPABASE_AUTH'
 WHERE username = 'admin'
   AND auth_user_id IS NULL;

REVOKE ALL ON FUNCTION public.verify_password(text, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.update_admin_password(text) FROM PUBLIC, anon, authenticated, service_role;
DROP FUNCTION IF EXISTS public.verify_password(text, text);
DROP FUNCTION IF EXISTS public.update_admin_password(text);

DO $do$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.admin_users WHERE auth_user_id IS NOT NULL AND is_active
  ) THEN
    RAISE NOTICE '[admin-chat hardening] no linked active operator exists yet: '
      'admin chat stays locked until an operator is bootstrapped per supabase/OPERATOR_BOOTSTRAP.md '
      '(create a Supabase Auth user, link admin_users.auth_user_id, set operator_role deliberately). '
      'No default credential was created.';
  END IF;
END $do$;

RESET search_path;
