-- @live-proof: (SELECT n.nspname FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace WHERE e.extname = 'plpgsql_check') = 'extensions' AND NOT EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.proname ~ '^_*plpgsql_') AND NOT has_table_privilege('anon', 'public.club_rake_rollup_complete', 'SELECT') AND NOT has_table_privilege('authenticated', 'public.club_rake_rollup_complete', 'SELECT')
--
-- 20261210223241_plpgsql_check_leaves_the_api_schema_and_rake_rollup_markers_.sql
--
-- Version reserved by scripts/new-migration.mjs.
--
-- PLPGSQL_CHECK LEAVES THE API SCHEMA, AND THE RAKE ROLLUP MARKERS LEAVE THE
-- BROWSER (2026-12-10, security advisor triage lane).
--
-- Every fact below was read from production's catalog on 2026-12-10 through
-- SELECT-only queries (pg_extension, pg_depend, pg_proc.proacl, pg_class.relacl,
-- pg_policies, pg_db_role_setting, supautils settings; no user rows).
--
-- WHAT WAS WRONG:
--   1. The plpgsql_check extension (2.7) is installed in schema public, the
--      schema the Data API exposes. Its 24 functions carry
--      EXECUTE for PUBLIC, anon, authenticated and service_role, granted by
--      supabase_admin. So /rest/v1/rpc/<name> answered the public API key for:
--        plpgsql_profiler_function_tb(funcoid)  every source line of ANY
--          plpgsql function in the database (5,718 of them, smarter_private
--          included). Proved as `SET LOCAL ROLE anon` on 2026-12-10: it
--          returned the body of public.get_home_group_public_detail line by
--          line. pg_catalog is not exposed by the Data API, so this RPC was
--          the bridge from the public key to every function body;
--        plpgsql_check_function / _tb, plpgsql_show_dependency_tb,
--          plpgsql_coverage_*: static analysis and dependency maps of any
--          function;
--        plpgsql_check_profiler(true) / plpgsql_check_tracer(true):
--          session-level switches. The Data API reuses pooled sessions, so
--          one anonymous call could leave profiling or statement tracing on
--          for every later request that lands on that backend;
--        plpgsql_profiler_reset_all(): wipes the shared profiler store.
--      The linter reports this as extension_in_public (WARN). It cannot be
--      closed with REVOKE: the grants were made by supabase_admin and postgres
--      holds EXECUTE without grant option (proacl "postgres=X/supabase_admin"),
--      so a REVOKE run by postgres revokes nothing and only warns. Supabase's
--      documented remedy for a non-relocatable extension (extrelocatable is
--      false for plpgsql_check) is DROP EXTENSION and CREATE EXTENSION in the
--      `extensions` schema, which the Data API does not serve. postgres may
--      do both: plpgsql_check is in supautils.privileged_extensions, and the
--      same DROP EXTENSION shape already ran from this repository
--      (20261029181526, pg_net, applied).
--   2. public.club_rake_rollup_complete (club_id, day, rows_written,
--      computed_at: which club's rake rollup finished for which day, 649 rows)
--      carried SELECT for anon and authenticated and the policy
--      club_rake_rollup_complete_read USING (true) for authenticated, so any
--      signed-in account could list every club's daily rake activity. The
--      2026-12-10 lanes closed the same shape on table_activity and
--      flash_pool_players.
--
-- WHO NEEDS WHAT (read-only grep of the three repositories,
-- /home/claude/smarter-poker-{club-arena,world-hub,commander}, 2026-12-10):
--   plpgsql_check functions:
--     - no browser, engine, World Hub or Commander source calls any
--       plpgsql_* function (grep "plpgsql_" over src/, server/src/, pages/,
--       lib/, components/: zero hits);
--     - the one database caller, smarter_private.fn_ca_unresolved_function_calls
--       (commit-time guard of 20261115020406, EXECUTE postgres only), looks
--       the extension's schema up in pg_extension and calls
--       %I.plpgsql_check_function_tb, so it follows the move;
--     - scripts/ci/plpgsql-check-changed.sh does the same lookup, and
--       restore-schema-for-rehearsal.sh, the plpgsql_check workflow and the
--       standby already install it WITH SCHEMA extensions; the test-promo-*.py
--       harnesses create their own copy in a scratch database;
--     - the postgres role's search_path is "$user", public, extensions, so an
--       operator's unqualified call still resolves;
--     - the C library is in shared_preload_libraries and every role carries
--       plpgsql_check.mode = disabled (20261110152729); dropping the SQL
--       objects does not unload the library or change those settings.
--   club_rake_rollup_complete:
--     - every reader is SECURITY DEFINER owned by postgres
--       (fn_ca_rake_by_agent, fn_agent_downline_rake, fn_union_agent_risk_report,
--       fn_club_rake_rollup_day/_catchup, fn_ca_club_data_pacific_cash_gross,
--       fn_ca_launch_*), so none reads it with the caller's grant;
--     - no view depends on it and no policy names it (pg_depend, pg_policies);
--     - the only source hits are tests and CI scripts that build it in a
--       scratch PostgreSQL.
--
-- THE FIX:
--   1. If plpgsql_check is in public with the 24 members read on 2026-12-10
--      (md5 of their sorted descriptions 15f5b1a6d00d2ed90643b30ab20dcf70),
--      DROP EXTENSION plpgsql_check RESTRICT and CREATE EXTENSION
--      plpgsql_check WITH SCHEMA extensions, then assert no plpgsql_* function
--      is left in public. RESTRICT: an unexpected dependent aborts the whole
--      transaction. If it is already in extensions (a rehearsal copy restores
--      it there) nothing is done; if the member list drifted the file refuses
--      rather than guessing.
--   2. REVOKE ALL on club_rake_rollup_complete FROM PUBLIC, anon,
--      authenticated. The open policy is left: without a grant it admits
--      nobody, and dropping it would take ACCESS EXCLUSIVE on a table the
--      rollup cron writes, for no change in who can read.
--
-- Grants named for every object changed: club_rake_rollup_complete keeps
-- postgres and service_role exactly as they were; the recreated extension's
-- functions get the default grants supautils gives a privileged extension, in
-- a schema the Data API does not serve.
--
-- Install: ordinary. No hot table is locked (DROP/CREATE EXTENSION touches only
-- the extension's own functions; REVOKE takes no relation lock). One
-- transaction, so the schema cache reloads once.

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

DO $plpgsql_check_moves$
DECLARE
  v_ext oid;
  v_schema text;
  v_count integer;
  v_hash text;
BEGIN
  SELECT e.oid, n.nspname INTO v_ext, v_schema
    FROM pg_catalog.pg_extension e
    JOIN pg_catalog.pg_namespace n ON n.oid = e.extnamespace
   WHERE e.extname = 'plpgsql_check';

  IF v_ext IS NULL OR v_schema = 'extensions' THEN
    RAISE NOTICE 'plpgsql_check is % - nothing to move',
      coalesce('in ' || v_schema, 'not installed');
    RETURN;
  END IF;

  IF v_schema <> 'public' THEN
    RAISE EXCEPTION 'PLPGSQL_CHECK_UNEXPECTED_SCHEMA: %', v_schema USING ERRCODE = '55000';
  END IF;

  SELECT count(*),
         md5(string_agg(pg_catalog.pg_describe_object(classid, objid, objsubid), E'\n'
             ORDER BY pg_catalog.pg_describe_object(classid, objid, objsubid) COLLATE "C"))
    INTO v_count, v_hash
    FROM pg_catalog.pg_depend
   WHERE refclassid = 'pg_catalog.pg_extension'::regclass
     AND refobjid = v_ext AND deptype = 'e';
  IF v_count <> 24 OR v_hash IS DISTINCT FROM '15f5b1a6d00d2ed90643b30ab20dcf70' THEN
    RAISE EXCEPTION 'PLPGSQL_CHECK_MEMBERS_CHANGED: % members, md5 %', v_count, v_hash
      USING ERRCODE = '55000';
  END IF;
END
$plpgsql_check_moves$;

-- Conditional by construction: when the DO block above returned early the
-- extension is already in extensions (or absent) and these two are no-ops.
DO $plpgsql_check_recreate$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_extension e
               JOIN pg_catalog.pg_namespace n ON n.oid = e.extnamespace
              WHERE e.extname = 'plpgsql_check' AND n.nspname = 'public') THEN
    DROP EXTENSION plpgsql_check RESTRICT;
    CREATE EXTENSION plpgsql_check WITH SCHEMA extensions;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_catalog.pg_proc p
               JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
              WHERE n.nspname = 'public' AND p.proname ~ '^_*plpgsql_') THEN
    RAISE EXCEPTION 'PLPGSQL_CHECK_STILL_IN_PUBLIC' USING ERRCODE = '55000';
  END IF;
END
$plpgsql_check_recreate$;

REVOKE ALL ON TABLE public.club_rake_rollup_complete FROM PUBLIC, anon, authenticated;

DO $rollup_markers_closed$
BEGIN
  IF has_table_privilege('anon', 'public.club_rake_rollup_complete', 'SELECT')
     OR has_table_privilege('authenticated', 'public.club_rake_rollup_complete', 'SELECT') THEN
    RAISE EXCEPTION 'CLUB_RAKE_ROLLUP_COMPLETE_STILL_BROWSER_READABLE' USING ERRCODE = '55000';
  END IF;
  IF NOT has_table_privilege('service_role', 'public.club_rake_rollup_complete', 'SELECT,INSERT,UPDATE,DELETE') THEN
    RAISE EXCEPTION 'CLUB_RAKE_ROLLUP_COMPLETE_SERVICE_ROLE_LOST' USING ERRCODE = '55000';
  END IF;
END
$rollup_markers_closed$;

COMMIT;
