-- 20261227070343_migration_install_watch_chains_0110_into_nightly_freeze.sql
--
-- ============================================================================
-- THE MIGRATION INSTALL WATCH CHAINS THE 01:00 DEFERRAL INTO THE 04:15 FREEZE
-- (MergedMigrationNotInstalled, 2026-12-26 23:14 Central)
-- ============================================================================
--
-- WHAT WENT WRONG (read from the 2026-12-26 23:14 Central page for 20261227002853):
--   1. Between 22:30 and 23:44 America/Chicago, the 01:00 three-hourly cutover
--      deferral window is active and ca_three_hourly_deferral_clears_at(p_at)
--      returns 01:10 Central.
--   2. 01:10 Central falls inside RELEASE_SCHEMA_FREEZE_CHICAGO (23:45-04:15
--      Central). While ca_merged_migration_install_due_at and
--      scripts/release/three-hourly-readiness.py both chain 01:10 into 04:15,
--      public.fn_ca_merged_migration_install_watch(p_at) printed the raw
--      ca_three_hourly_deferral_clears_at(p_at) value whenever p_at was before
--      23:45 Central.
--   3. At 23:14 Central on 2026-12-26, the alert paged:
--        "clears at 01:10 Central ... Dispatch Merged Migrations installs it
--         after 01:10 Central."
--      That misled both active lanes (#14675 and #14678) into expecting a 01:10
--      merge/install window that never opens because the nightly freeze holds
--      until 04:15 Central.
--
-- THE ROOT FIX:
--   * When ca_three_hourly_deferral_clears_at(p_at) IS NOT NULL AND
--     ca_release_schema_freeze_holds(ca_three_hourly_deferral_clears_at(p_at))
--     is true, state that the deferral continues into the nightly release schema
--     freeze (23:45-04:15 Central) and installs at 04:15 Central (never 01:10).
--
-- Native proof: scripts/ci/test-a-merged-migration-left-uninstalled-is-paged.py.
-- Law test: tests/the-install-watch-hour-starts-when-the-dispatcher-may-send.law.test.ts.
--
-- @probe-exempt: public.fn_ca_merged_migration_install_watch performs live GitHub API GETs through extensions.http, which a rolled-back probe must not invoke; its body is executed end to end by scripts/ci/test-a-merged-migration-left-uninstalled-is-paged.py against a fake GitHub
-- @live-proof: strpos(pg_get_functiondef('public.fn_ca_merged_migration_install_watch(timestamp with time zone)'::regprocedure), '01:10->04:15 NIGHTLY HANDOFF 20261227070343') > 0 AND strpos(pg_get_functiondef('public.fn_ca_merged_migration_install_watch(timestamp with time zone)'::regprocedure), 'ca_release_schema_freeze_holds(smarter_private.ca_three_hourly_deferral_clears_at(p_at))') > 0 AND NOT has_function_privilege('anon', 'public.fn_ca_merged_migration_install_watch(timestamp with time zone)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_ca_merged_migration_install_watch(timestamp with time zone)', 'EXECUTE')

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $amend$
DECLARE
  v_sig constant regprocedure := 'public.fn_ca_merged_migration_install_watch(timestamp with time zone)'::regprocedure;
  v_def text := pg_get_functiondef(v_sig);
  v_before jsonb;
  v_after jsonb;
  v_anchor constant text :=
$a$                          -- THREE-HOURLY CUTOVER DEFERRAL HOLDS THE PAGE (20261123000830).
                          CASE WHEN smarter_private.ca_release_schema_freeze_holds(p_at)
                               THEN 'It is inside the nightly release schema freeze (23:45-04:15 Central): do NOT hand-dispatch Apply Merged Migration, an install now strands the 4 AM engine certificate. Read the refused run''s result, fix the file in place and merge; Dispatch Merged Migrations installs it at 04:15.'
                               WHEN smarter_private.ca_three_hourly_deferral_clears_at(p_at) IS NOT NULL
                               THEN format('It is inside a three-hourly engine cutover deferral window (clears at %s Central): do NOT hand-dispatch Apply Merged Migration, an install now strands the active cutover certificate. Read the refused run''s result, fix the file in place and merge; Dispatch Merged Migrations installs it after %s Central.',
                                           to_char(smarter_private.ca_three_hourly_deferral_clears_at(p_at) AT TIME ZONE c_tz, 'HH24:MI'),
                                           to_char(smarter_private.ca_three_hourly_deferral_clears_at(p_at) AT TIME ZONE c_tz, 'HH24:MI'))
                               ELSE 'Dispatch Apply Merged Migration for it and read the run''s result.' END,$a$;
  v_replacement constant text :=
$r$                          -- THREE-HOURLY CUTOVER DEFERRAL HOLDS THE PAGE (20261123000830; 01:10->04:15 NIGHTLY HANDOFF 20261227070343).
                          CASE WHEN smarter_private.ca_release_schema_freeze_holds(p_at)
                               THEN 'It is inside the nightly release schema freeze (23:45-04:15 Central): do NOT hand-dispatch Apply Merged Migration, an install now strands the 4 AM engine certificate. Read the refused run''s result, fix the file in place and merge; Dispatch Merged Migrations installs it at 04:15.'
                               WHEN smarter_private.ca_three_hourly_deferral_clears_at(p_at) IS NOT NULL
                                    AND smarter_private.ca_release_schema_freeze_holds(smarter_private.ca_three_hourly_deferral_clears_at(p_at))
                               THEN 'It is inside a three-hourly engine cutover deferral window continuing into the nightly release schema freeze (23:45-04:15 Central): do NOT hand-dispatch Apply Merged Migration, an install now strands the active cutover certificate. Read the refused run''s result, fix the file in place and merge; Dispatch Merged Migrations installs it at 04:15 Central.'
                               WHEN smarter_private.ca_three_hourly_deferral_clears_at(p_at) IS NOT NULL
                               THEN format('It is inside a three-hourly engine cutover deferral window (clears at %s Central): do NOT hand-dispatch Apply Merged Migration, an install now strands the active cutover certificate. Read the refused run''s result, fix the file in place and merge; Dispatch Merged Migrations installs it after %s Central.',
                                           to_char(smarter_private.ca_three_hourly_deferral_clears_at(p_at) AT TIME ZONE c_tz, 'HH24:MI'),
                                           to_char(smarter_private.ca_three_hourly_deferral_clears_at(p_at) AT TIME ZONE c_tz, 'HH24:MI'))
                               ELSE 'Dispatch Apply Merged Migration for it and read the run''s result.' END,$r$;
BEGIN
  IF strpos(v_def, '01:10->04:15 NIGHTLY HANDOFF 20261227070343') > 0 THEN
    RAISE NOTICE 'fn_ca_merged_migration_install_watch already chains 01:10 deferral into the nightly freeze';
    RETURN;
  END IF;
  SELECT jsonb_build_array(pg_get_userbyid(p.proowner), p.prosecdef, p.provolatile, p.proacl::text, p.proconfig)
    INTO v_before FROM pg_proc p WHERE p.oid = v_sig;
  IF (length(v_def) - length(replace(v_def, v_anchor, ''))) / length(v_anchor) <> 1 THEN
    RAISE EXCEPTION 'MIGRATION_WATCH_NIGHTLY_HANDOFF_ANCHOR_NOT_ONCE';
  END IF;
  v_def := replace(v_def, v_anchor, v_replacement);
  EXECUTE v_def;
  SELECT jsonb_build_array(pg_get_userbyid(p.proowner), p.prosecdef, p.provolatile, p.proacl::text, p.proconfig)
    INTO v_after FROM pg_proc p WHERE p.oid = v_sig;
  IF v_after IS DISTINCT FROM v_before THEN
    RAISE EXCEPTION 'MIGRATION_WATCH_NIGHTLY_HANDOFF_IDENTITY_CHANGED';
  END IF;
  IF strpos(pg_get_functiondef(v_sig), '01:10->04:15 NIGHTLY HANDOFF 20261227070343') = 0
     OR strpos(pg_get_functiondef(v_sig), 'ca_release_schema_freeze_holds(smarter_private.ca_three_hourly_deferral_clears_at(p_at))') = 0 THEN
    RAISE EXCEPTION 'MIGRATION_WATCH_NIGHTLY_HANDOFF_NOT_READ_BACK';
  END IF;
END
$amend$;

REVOKE ALL ON FUNCTION public.fn_ca_merged_migration_install_watch(timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_merged_migration_install_watch(timestamptz) TO service_role;

COMMIT;
