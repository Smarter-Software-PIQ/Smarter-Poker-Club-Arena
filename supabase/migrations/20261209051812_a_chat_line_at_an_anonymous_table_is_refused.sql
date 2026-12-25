-- @install-window: daily-maintenance
-- @locks: public.table_chat
-- @live-proof: EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'table_chat' AND policyname = 'table_chat_not_at_an_anonymous_table' AND permissive = 'RESTRICTIVE' AND cmd = 'INSERT' AND with_check ~ 'fn_ca_chat_table_hides_identity')
--
-- 20261209051812_a_chat_line_at_an_anonymous_table_is_refused.sql
--
-- Version reserved by scripts/new-migration.mjs.
--
-- A CHAT LINE AT AN ANONYMOUS TABLE IS REFUSED (2026-12-09). Found while
-- closing security review F4.3 (anonymous tables): a table_chat row carries
-- its author's user_id, and everyone who can read the table's chat reads it.
-- The browser never offers chat at an anonymous table, but the database let a
-- signed-in account insert one directly, which would publish that account's
-- id to every reader of an anonymous table. Production held 0 such rows in
-- the 14 days to 2026-12-09.
--
-- WHAT THIS CHANGES: one RESTRICTIVE INSERT policy for authenticated callers
-- refuses a row whose table is anonymous (or is not a known table). It sits
-- beside table_chat_insert and does not redefine it, so it does not depend on
-- 20261208170417. Server jobs (service_role) are not browser roles and keep
-- their path. Needs a brief lock on table_chat, a hot table, so it waits for
-- the daily break (CLAUDE.md section 2 rule 10).
--
-- CALLERS TRACED: the Club Arena table chat (gated in the browser at
-- anonymous tables); no other browser writer of table_chat. periodic-work:
-- none added.

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';

-- Anonymous, or not a table at all. Definer, so the answer does not depend on
-- whether the inserting account can read the tables row.
CREATE OR REPLACE FUNCTION public.fn_ca_chat_table_hides_identity(p_table_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT COALESCE((SELECT t.is_anonymous IS TRUE FROM public.tables t WHERE t.id = p_table_id), true);
$function$;
COMMENT ON FUNCTION public.fn_ca_chat_table_hides_identity(uuid) IS
  'True when a chat line for this table would name its author at an anonymous table, or the table is unknown. Asked by the restrictive INSERT policy table_chat_not_at_an_anonymous_table.';
REVOKE ALL ON FUNCTION public.fn_ca_chat_table_hides_identity(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_ca_chat_table_hides_identity(uuid) TO authenticated, service_role;

DROP POLICY IF EXISTS table_chat_not_at_an_anonymous_table ON public.table_chat;
CREATE POLICY table_chat_not_at_an_anonymous_table
  ON public.table_chat
  AS RESTRICTIVE
  FOR INSERT TO authenticated
  WITH CHECK (
    NOT public.fn_ca_chat_table_hides_identity(table_id)
  );

DO $post$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'table_chat'
                  AND policyname = 'table_chat_not_at_an_anonymous_table'
                  AND permissive = 'RESTRICTIVE' AND cmd = 'INSERT') THEN
    RAISE EXCEPTION 'ANONYMOUS_CHAT_POSTCONDITION: the restriction is missing';
  END IF;
END
$post$;

COMMIT;
