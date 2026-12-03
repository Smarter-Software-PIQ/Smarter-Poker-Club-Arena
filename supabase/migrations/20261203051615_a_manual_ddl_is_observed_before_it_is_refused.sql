-- 20261203051615_a_manual_ddl_is_observed_before_it_is_refused.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- A MANUAL DDL IS OBSERVED BEFORE IT IS REFUSED
-- (2026-12-03, follow-up to incident 77e30480).
--
-- WHY. The 2026-12-02 22:40 UTC probe that locked the hand save came in as
-- login role postgres through Supavisor, the direct pooler. Since
-- 20261119053515 and 20261202233707 the database refuses that session's DDL
-- on a live table; it still admits every other manual DDL from a postgres
-- session that is not the claimed migration applier. Refusing all of it is
-- the obvious next step and would be wrong today, because this database is
-- shared. public.ca_ddl_events since 2026-11-19, all as postgres:
--   apply-recorded-migration (the installer, claimed)  1,255
--   pg_cron                                             1,391
--   mgmt-api (Supabase MCP / management API, used daily
--     by World Hub trivia, training, academy, bankroll)   709
--   antigravity-sql-push:kuklfnapbkmacvwxktbh            152
--   Supavisor (direct pooler, the probe's route)          68
-- A refusal built on a guess about who runs DDL here would break other repos'
-- daily work. So this file only WATCHES: it records each DDL that a later
-- refuse rule would refuse, so that rule can be written from rows. Refusing
-- is a later, separate change.
--
-- WHAT. One table, two event-trigger functions, two event triggers, one
-- summary reader:
--   public.ca_manual_ddl_would_refuse            one row per observed DDL
--   smarter_private.fn_ca_manual_ddl_observe_end   ddl_command_end
--   smarter_private.fn_ca_manual_ddl_observe_drop  sql_drop (DROP ... only)
--   ca_manual_ddl_observed / ca_manual_ddl_observed_drops
--   smarter_private.fn_ca_manual_ddl_would_refuse_summary(interval)
--
-- THE ORDER, first match wins, each step "nothing" means no row:
--   1. not governed by public.fn_ca_break_window_governs(session_user,
--      application_name) (the break-window guard's own test: a login role
--      that is a member of postgres and not a superuser)  -> nothing
--   2. application_name pg_cron                           -> nothing
--   3. GRANT / REVOKE (no reload, owner rule 5)           -> nothing
--   4. every object temporary (pg_temp)                   -> nothing
--   5. the claimed migration applier
--      (smarter_private.fn_ca_migration_applier_claimed)  -> nothing
--   6. the same pid recorded the same (application_name, command_tag, first
--      object identity) in the last 60 s                  -> nothing
--   7. otherwise one row, verdict 'would_refuse'.
-- The growth bound is step 6, inside the write itself: no cron, no sweep.
-- A DROP fires ddl_command_end with no command rows, so the end trigger says
-- nothing about it and the drop trigger records it; ALTER TABLE ... DROP
-- COLUMN is an ALTER and is recorded once, by the end trigger.
--
-- IT NEVER REFUSES ANYTHING. Each function wraps its whole body in one
-- EXCEPTION WHEN OTHERS handler: an internal error is recorded as
-- 'could_not_tell' where that insert itself can be made, and is otherwise
-- dropped. There is no RAISE in either function. It writes only its own
-- table (RowExclusiveLock on a table nobody else locks), reads only the
-- catalog, and never touches or locks a live table. A transaction that a
-- later guard refuses takes its row with it: the table records DDL that was
-- applied.
--
-- FIRING ORDER. Event triggers on one event fire in name order.
-- ca_manual_ddl_observed sorts after ca_live_tables_refuse_manual_ddl_held and
-- before ca_money_law_change_reasks_refusals, ca_release_freeze_refuses_ddl
-- and pgrst_ddl_watch; ca_manual_ddl_observed_drops sorts after
-- ca_break_window_refuses_drops and ca_dropped_function_body_is_superseded and
-- before ca_release_freeze_refuses_drops. An observer that never raises and
-- writes no relation any guard reads cannot change an earlier guard's outcome
-- or a later one's.
--
-- Native proof: scripts/ci/test-manual-ddl-is-observed-postgres.py
-- (PostgreSQL 16 and 17, .github/workflows/manual-ddl-guard-proof.yml).
-- Law: tests/a-manual-ddl-is-observed-before-it-is-refused.law.test.ts.
-- Write-up: docs/changelog/2026-12-03-a-manual-ddl-is-observed-before-it-is-refused.md.
--
-- @live-proof: to_regclass('public.ca_manual_ddl_would_refuse') IS NOT NULL AND (SELECT count(*) FROM pg_event_trigger WHERE evtname IN ('ca_manual_ddl_observed', 'ca_manual_ddl_observed_drops') AND evtenabled = 'O') = 2 AND to_regprocedure('smarter_private.fn_ca_manual_ddl_would_refuse_summary(interval)') IS NOT NULL

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

CREATE TABLE public.ca_manual_ddl_would_refuse (
  id                bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  observed_at       timestamptz NOT NULL DEFAULT now(),
  session_role      text,
  application_name  text,
  pid               integer,
  backend_start     timestamptz,
  txid              bigint,
  command_tag       text,
  object_identities text[],
  schema_names      text[],
  statement_start   text,
  claimed           boolean,
  verdict           text NOT NULL CHECK (verdict IN ('would_refuse', 'could_not_tell'))
);
CREATE INDEX ca_manual_ddl_would_refuse_observed_at_idx ON public.ca_manual_ddl_would_refuse (observed_at);
COMMENT ON TABLE public.ca_manual_ddl_would_refuse IS
  'Observe-only: each manual DDL from a postgres-family session that is not the claimed migration applier, pg_cron, a GRANT/REVOKE or temporary, recorded by event triggers ca_manual_ddl_observed(_drops). Nothing is refused. Evidence for a later refuse rule.';
ALTER TABLE public.ca_manual_ddl_would_refuse ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ca_manual_ddl_would_refuse FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.ca_manual_ddl_would_refuse TO service_role;

-- @probe-exempt: smarter_private.fn_ca_manual_ddl_observe_end event trigger function, never called directly; it fires on ddl_command_end and is proved natively by scripts/ci/test-manual-ddl-is-observed-postgres.py
CREATE FUNCTION smarter_private.fn_ca_manual_ddl_observe_end()
RETURNS event_trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_app     text;
  v_objs    text[];
  v_schemas text[];
  v_claimed boolean;
BEGIN
  -- Observe only: every path below ends in RETURN, and the handler swallows.
  BEGIN
    v_app := coalesce(current_setting('application_name', true), '');
    -- 1. Not governed: a superuser, Supabase's own roles, or not postgres-family.
    IF NOT coalesce(public.fn_ca_break_window_governs(session_user::text, v_app), false) THEN
      RETURN;
    END IF;
    -- 2. pg_cron.
    IF v_app = 'pg_cron' THEN
      RETURN;
    END IF;
    -- 3. GRANT / REVOKE.
    IF TG_TAG IN ('GRANT', 'REVOKE') THEN
      RETURN;
    END IF;
    -- 4. Every object temporary (the break-window guard's own test).
    SELECT array_agg(c.object_identity ORDER BY c.ord),
           array_agg(DISTINCT c.schema_name) FILTER (WHERE c.schema_name IS NOT NULL)
      INTO v_objs, v_schemas
      FROM pg_catalog.pg_event_trigger_ddl_commands() WITH ORDINALITY AS c(classid, objid, objsubid, command_tag,
             object_type, schema_name, object_identity, in_extension, command, ord)
     WHERE c.schema_name IS DISTINCT FROM 'pg_temp'
       AND coalesce(c.object_identity, '') NOT LIKE 'pg_temp.%';
    IF v_objs IS NULL THEN
      RETURN;
    END IF;
    IF current_setting('transaction_read_only', true) = 'on' THEN
      RETURN;
    END IF;
    -- 5. The claimed migration applier.
    v_claimed := coalesce(smarter_private.fn_ca_migration_applier_claimed(), false);
    IF v_claimed THEN
      RETURN;
    END IF;
    -- 6. The growth bound: one row per pid, application, tag and first object a minute.
    IF EXISTS (SELECT 1
                 FROM public.ca_manual_ddl_would_refuse w
                WHERE w.observed_at > pg_catalog.clock_timestamp() - interval '60 seconds'
                  AND w.pid = pg_catalog.pg_backend_pid()
                  AND w.application_name IS NOT DISTINCT FROM v_app
                  AND w.command_tag IS NOT DISTINCT FROM TG_TAG
                  AND w.object_identities[1] IS NOT DISTINCT FROM v_objs[1]) THEN
      RETURN;
    END IF;
    -- 7. One row.
    INSERT INTO public.ca_manual_ddl_would_refuse
      (session_role, application_name, pid, backend_start, txid, command_tag, object_identities,
       schema_names, statement_start, claimed, verdict)
    SELECT session_user::text, v_app, pg_catalog.pg_backend_pid(), a.backend_start, pg_catalog.txid_current(), TG_TAG,
           v_objs, coalesce(v_schemas, '{}'), left(pg_catalog.current_query(), 300), v_claimed, 'would_refuse'
      FROM (SELECT (SELECT s.backend_start FROM pg_catalog.pg_stat_activity s
                     WHERE s.pid = pg_catalog.pg_backend_pid()) AS backend_start) a;
  EXCEPTION WHEN OTHERS THEN
    BEGIN
      INSERT INTO public.ca_manual_ddl_would_refuse
        (session_role, application_name, pid, txid, command_tag, object_identities, schema_names,
         statement_start, claimed, verdict)
      VALUES (session_user::text, v_app, pg_catalog.pg_backend_pid(), pg_catalog.txid_current(), TG_TAG,
              v_objs, v_schemas, left(pg_catalog.current_query(), 300), v_claimed, 'could_not_tell');
    EXCEPTION WHEN OTHERS THEN
      NULL;
    END;
  END;
END
$fn$;
REVOKE ALL ON FUNCTION smarter_private.fn_ca_manual_ddl_observe_end() FROM PUBLIC, anon, authenticated, service_role;

-- @probe-exempt: smarter_private.fn_ca_manual_ddl_observe_drop event trigger function, never called directly; it fires on sql_drop and is proved natively by scripts/ci/test-manual-ddl-is-observed-postgres.py
CREATE FUNCTION smarter_private.fn_ca_manual_ddl_observe_drop()
RETURNS event_trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_app     text;
  v_objs    text[];
  v_schemas text[];
  v_claimed boolean;
BEGIN
  -- Observe only: every path below ends in RETURN, and the handler swallows.
  BEGIN
    v_app := coalesce(current_setting('application_name', true), '');
    -- 1. Not governed.
    IF NOT coalesce(public.fn_ca_break_window_governs(session_user::text, v_app), false) THEN
      RETURN;
    END IF;
    -- 2. pg_cron.
    IF v_app = 'pg_cron' THEN
      RETURN;
    END IF;
    -- 3. GRANT / REVOKE never drops; anything that is not a DROP command
    --    (ALTER TABLE ... DROP COLUMN) is recorded once, by the end trigger.
    IF TG_TAG IN ('GRANT', 'REVOKE') OR TG_TAG NOT LIKE 'DROP %' THEN
      RETURN;
    END IF;
    -- 4. Every object temporary.
    -- The objects the command named (original); their dependent rows (a
    -- table's row type and array type) only when nothing original is left.
    SELECT coalesce(array_agg(d.object_identity ORDER BY d.ord) FILTER (WHERE d.original),
                    array_agg(d.object_identity ORDER BY d.ord)),
           array_agg(DISTINCT d.schema_name) FILTER (WHERE d.schema_name IS NOT NULL)
      INTO v_objs, v_schemas
      FROM pg_catalog.pg_event_trigger_dropped_objects() WITH ORDINALITY AS d(classid, objid, objsubid, original,
             normal, is_temporary, object_type, schema_name, object_name, object_identity, address_names,
             address_args, ord)
     WHERE NOT d.is_temporary;
    IF v_objs IS NULL THEN
      RETURN;
    END IF;
    IF current_setting('transaction_read_only', true) = 'on' THEN
      RETURN;
    END IF;
    -- 5. The claimed migration applier.
    v_claimed := coalesce(smarter_private.fn_ca_migration_applier_claimed(), false);
    IF v_claimed THEN
      RETURN;
    END IF;
    -- 6. The growth bound.
    IF EXISTS (SELECT 1
                 FROM public.ca_manual_ddl_would_refuse w
                WHERE w.observed_at > pg_catalog.clock_timestamp() - interval '60 seconds'
                  AND w.pid = pg_catalog.pg_backend_pid()
                  AND w.application_name IS NOT DISTINCT FROM v_app
                  AND w.command_tag IS NOT DISTINCT FROM TG_TAG
                  AND w.object_identities[1] IS NOT DISTINCT FROM v_objs[1]) THEN
      RETURN;
    END IF;
    -- 7. One row.
    INSERT INTO public.ca_manual_ddl_would_refuse
      (session_role, application_name, pid, backend_start, txid, command_tag, object_identities,
       schema_names, statement_start, claimed, verdict)
    SELECT session_user::text, v_app, pg_catalog.pg_backend_pid(), a.backend_start, pg_catalog.txid_current(), TG_TAG,
           v_objs, coalesce(v_schemas, '{}'), left(pg_catalog.current_query(), 300), v_claimed, 'would_refuse'
      FROM (SELECT (SELECT s.backend_start FROM pg_catalog.pg_stat_activity s
                     WHERE s.pid = pg_catalog.pg_backend_pid()) AS backend_start) a;
  EXCEPTION WHEN OTHERS THEN
    BEGIN
      INSERT INTO public.ca_manual_ddl_would_refuse
        (session_role, application_name, pid, txid, command_tag, object_identities, schema_names,
         statement_start, claimed, verdict)
      VALUES (session_user::text, v_app, pg_catalog.pg_backend_pid(), pg_catalog.txid_current(), TG_TAG,
              v_objs, v_schemas, left(pg_catalog.current_query(), 300), v_claimed, 'could_not_tell');
    EXCEPTION WHEN OTHERS THEN
      NULL;
    END;
  END;
END
$fn$;
REVOKE ALL ON FUNCTION smarter_private.fn_ca_manual_ddl_observe_drop() FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION smarter_private.fn_ca_manual_ddl_would_refuse_summary(p_since interval DEFAULT '24 hours')
RETURNS TABLE (application_name text, schema_name text, verdict text, observed bigint,
               first_seen timestamptz, last_seen timestamptz)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT coalesce(nullif(w.application_name, ''), 'none'), s.schema_name, w.verdict, count(*),
         min(w.observed_at), max(w.observed_at)
    FROM public.ca_manual_ddl_would_refuse w
    CROSS JOIN LATERAL (
      SELECT DISTINCT u AS schema_name
        FROM unnest(CASE WHEN cardinality(w.schema_names) > 0 THEN w.schema_names ELSE ARRAY['none'] END) AS u
    ) s
   WHERE w.observed_at >= now() - p_since
   GROUP BY 1, 2, 3
   ORDER BY 4 DESC, 1, 2, 3;
$fn$;
REVOKE ALL ON FUNCTION smarter_private.fn_ca_manual_ddl_would_refuse_summary(interval) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION smarter_private.fn_ca_manual_ddl_would_refuse_summary(interval) TO service_role;

-- The reader answers, proved before COMMIT on rows this file writes and undoes.
-- @probe-for: smarter_private.fn_ca_manual_ddl_would_refuse_summary
DO $probe$
DECLARE
  v text;
BEGIN
  INSERT INTO public.ca_manual_ddl_would_refuse (application_name, command_tag, schema_names, verdict, observed_at)
  VALUES ('probe', 'CREATE FUNCTION', ARRAY['public', 'smarter_private'], 'would_refuse', now()),
         ('probe', 'DROP TABLE', '{}', 'would_refuse', now()),
         ('probe', 'CREATE TABLE', ARRAY['public'], 'would_refuse', now() - interval '2 days');
  SELECT string_agg(r.schema_name || '=' || r.observed, ',' ORDER BY r.schema_name) INTO v
    FROM smarter_private.fn_ca_manual_ddl_would_refuse_summary('24 hours') r
   WHERE r.application_name = 'probe';
  IF v IS DISTINCT FROM 'none=1,public=1,smarter_private=1' THEN
    RAISE EXCEPTION 'the summary must count each schema once per row inside the window: %', v USING ERRCODE = '55000';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- Postimage: observe-only and private, asserted before the triggers go live.
DO $post$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['smarter_private.fn_ca_manual_ddl_observe_end()', 'smarter_private.fn_ca_manual_ddl_observe_drop()'] LOOP
    IF pg_get_functiondef(f::regprocedure) ~* 'raise' THEN
      RAISE EXCEPTION '% must never raise', f USING ERRCODE = '55000';
    END IF;
    IF NOT (SELECT p.prosecdef FROM pg_proc p WHERE p.oid = f::regprocedure) THEN
      RAISE EXCEPTION '% must be SECURITY DEFINER', f USING ERRCODE = '55000';
    END IF;
    IF has_function_privilege('authenticated', f, 'EXECUTE') OR has_function_privilege('anon', f, 'EXECUTE') THEN
      RAISE EXCEPTION '% must not be callable by clients', f USING ERRCODE = '55000';
    END IF;
  END LOOP;
  IF NOT (SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = 'public.ca_manual_ddl_would_refuse'::regclass)
     OR has_table_privilege('authenticated', 'public.ca_manual_ddl_would_refuse', 'SELECT')
     OR has_table_privilege('anon', 'public.ca_manual_ddl_would_refuse', 'SELECT')
     OR has_table_privilege('service_role', 'public.ca_manual_ddl_would_refuse', 'INSERT')
     OR NOT has_table_privilege('service_role', 'public.ca_manual_ddl_would_refuse', 'SELECT') THEN
    RAISE EXCEPTION 'ca_manual_ddl_would_refuse must be RLS on, service_role read only' USING ERRCODE = '55000';
  END IF;
END $post$;

CREATE EVENT TRIGGER ca_manual_ddl_observed ON ddl_command_end
  EXECUTE FUNCTION smarter_private.fn_ca_manual_ddl_observe_end();
CREATE EVENT TRIGGER ca_manual_ddl_observed_drops ON sql_drop
  EXECUTE FUNCTION smarter_private.fn_ca_manual_ddl_observe_drop();

COMMIT;
