-- 20261227190144_migration_watch_single_hold_helper_and_compact_summary.sql
--
-- ============================================================================
-- SINGLE SQL HOLD-CLEAR HELPER AND COMPACT INSTALL-WATCH SUMMARY (2026-12-27)
-- ============================================================================
--
-- WHAT THIS IMPROVES:
--   1. Adds smarter_private.ca_migration_hold_clears_at(p_at timestamptz) as
--      the single DST-aware SQL source of truth for when an active migration
--      hold (nightly 23:45-04:15 Central release schema freeze or three-hourly
--      O3 deferral, including the 22:30-23:44 -> 01:10 -> 04:15 handoff) clears.
--      Returns NULL when no hold is active.
--   2. Amends public.fn_ca_merged_migration_install_watch(timestamptz) to read
--      smarter_private.ca_migration_hold_clears_at(p_at) and keep the held
--      alert summary concise so the trailing waiting-behind count
--      ("N newer merged migration(s) are waiting behind it in version order.")
--      never truncates in SMS/Telegram pages.
--
-- Native proof: scripts/ci/test-a-merged-migration-left-uninstalled-is-paged.py.
-- Law test: tests/the-install-watch-hour-starts-when-the-dispatcher-may-send.law.test.ts.
--
-- @probe-exempt: public.fn_ca_merged_migration_install_watch performs live GitHub API GETs through extensions.http, which a rolled-back probe must not invoke; its body and ca_migration_hold_clears_at are executed end to end by scripts/ci/test-a-merged-migration-left-uninstalled-is-paged.py
-- @live-proof: to_regprocedure('smarter_private.ca_migration_hold_clears_at(timestamp with time zone)') IS NOT NULL AND smarter_private.ca_migration_hold_clears_at('2026-12-27 05:14:00+00') = '2026-12-27 10:15:00+00' AND smarter_private.ca_migration_hold_clears_at('2026-11-22 21:35:11+00') = '2026-11-22 22:10:00+00' AND smarter_private.ca_migration_hold_clears_at('2026-11-22 19:20:00+00') IS NULL AND strpos(pg_get_functiondef('public.fn_ca_merged_migration_install_watch(timestamp with time zone)'::regprocedure), 'SINGLE HOLD HELPER 20261227190144') > 0 AND NOT has_function_privilege('anon', 'smarter_private.ca_migration_hold_clears_at(timestamp with time zone)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'smarter_private.ca_migration_hold_clears_at(timestamp with time zone)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_ca_merged_migration_install_watch(timestamp with time zone)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_ca_merged_migration_install_watch(timestamp with time zone)', 'EXECUTE')

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION smarter_private.ca_migration_hold_clears_at(p_at timestamptz)
 RETURNS timestamptz
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog'
AS $function$
  SELECT CASE
           WHEN p_at IS NULL THEN NULL
           WHEN smarter_private.ca_release_schema_freeze_holds(r.raw_clear) THEN
             (((r.raw_clear AT TIME ZONE 'America/Chicago')::date
               + CASE WHEN (r.raw_clear AT TIME ZONE 'America/Chicago')::time >= time '23:45' THEN 1 ELSE 0 END)
              + time '04:15') AT TIME ZONE 'America/Chicago'
           WHEN r.o3_clear IS NOT NULL THEN r.o3_clear
           ELSE NULL
         END
    FROM (
      SELECT smarter_private.ca_three_hourly_deferral_clears_at(p_at) AS o3_clear,
             COALESCE(smarter_private.ca_three_hourly_deferral_clears_at(p_at), p_at) AS raw_clear
    ) r
$function$;

REVOKE ALL ON FUNCTION smarter_private.ca_migration_hold_clears_at(timestamptz) FROM PUBLIC, anon, authenticated;

-- Prove fixed instants across open windows, daytime O3, 22:30-23:44 nightly handoff,
-- nightly freeze, DST spring-forward, and DST fall-back.
DO $probe$
BEGIN
  IF smarter_private.ca_migration_hold_clears_at(NULL) IS NOT NULL
     OR smarter_private.ca_migration_hold_clears_at('2026-11-22 19:20:00+00') IS NOT NULL               -- 13:20 CST (open window)
     OR smarter_private.ca_migration_hold_clears_at('2026-11-22 21:35:11+00') <> '2026-11-22 22:10:00+00' -- 15:35 CST -> 16:10 CST
     OR smarter_private.ca_migration_hold_clears_at('2026-12-27 05:14:00+00') <> '2026-12-27 10:15:00+00' -- 23:14 CST -> 04:15 CST (never 01:10)
     OR smarter_private.ca_migration_hold_clears_at('2026-12-27 06:00:00+00') <> '2026-12-27 10:15:00+00' -- 00:00 CST -> 04:15 CST
     OR smarter_private.ca_migration_hold_clears_at('2026-07-15 03:30:00+00') <> '2026-07-15 09:15:00+00' -- 22:30 CDT -> 04:15 CDT
     OR smarter_private.ca_migration_hold_clears_at('2026-03-08 05:00:00+00') <> '2026-03-08 09:15:00+00' -- spring-forward 23:00 CST -> 04:15 CDT
     OR smarter_private.ca_migration_hold_clears_at('2026-11-01 04:00:00+00') <> '2026-11-01 10:15:00+00' -- fall-back 23:00 CDT -> 04:15 CST
  THEN
    RAISE EXCEPTION 'MIGRATION_HOLD_CLEARS_AT_PROBE_FAILED';
  END IF;
END
$probe$;

DO $amend$
DECLARE
  v_sig constant regprocedure := 'public.fn_ca_merged_migration_install_watch(timestamp with time zone)'::regprocedure;
  v_def text := pg_get_functiondef(v_sig);
  v_before jsonb;
  v_after jsonb;
  v_anchor constant text :=
$a$                          -- THREE-HOURLY CUTOVER DEFERRAL HOLDS THE PAGE (20261123000830; 01:10->04:15 NIGHTLY HANDOFF 20261227070343).
                          CASE WHEN smarter_private.ca_release_schema_freeze_holds(p_at)
                               THEN 'It is inside the nightly release schema freeze (23:45-04:15 Central): do NOT hand-dispatch Apply Merged Migration, an install now strands the 4 AM engine certificate. Read the refused run''s result, fix the file in place and merge; Dispatch Merged Migrations installs it at 04:15.'
                               WHEN smarter_private.ca_three_hourly_deferral_clears_at(p_at) IS NOT NULL
                                    AND smarter_private.ca_release_schema_freeze_holds(smarter_private.ca_three_hourly_deferral_clears_at(p_at))
                               THEN 'It is inside a three-hourly engine cutover deferral window continuing into the nightly release schema freeze (23:45-04:15 Central): do NOT hand-dispatch Apply Merged Migration, an install now strands the active cutover certificate. Read the refused run''s result, fix the file in place and merge; Dispatch Merged Migrations installs it at 04:15 Central.'
                               WHEN smarter_private.ca_three_hourly_deferral_clears_at(p_at) IS NOT NULL
                               THEN format('It is inside a three-hourly engine cutover deferral window (clears at %s Central): do NOT hand-dispatch Apply Merged Migration, an install now strands the active cutover certificate. Read the refused run''s result, fix the file in place and merge; Dispatch Merged Migrations installs it after %s Central.',
                                           to_char(smarter_private.ca_three_hourly_deferral_clears_at(p_at) AT TIME ZONE c_tz, 'HH24:MI'),
                                           to_char(smarter_private.ca_three_hourly_deferral_clears_at(p_at) AT TIME ZONE c_tz, 'HH24:MI'))
                               ELSE 'Dispatch Apply Merged Migration for it and read the run''s result.' END,$a$;
  v_replacement constant text :=
$r$                          -- THREE-HOURLY CUTOVER DEFERRAL HOLDS THE PAGE (20261123000830; 01:10->04:15 NIGHTLY HANDOFF 20261227070343; SINGLE HOLD HELPER 20261227190144).
                          CASE WHEN smarter_private.ca_migration_hold_clears_at(p_at) IS NOT NULL
                               THEN format('Hold until %s Central: do NOT hand-dispatch (strands cutover cert). Fix in place & merge; dispatcher installs at %s Central.',
                                           to_char(smarter_private.ca_migration_hold_clears_at(p_at) AT TIME ZONE c_tz, 'HH24:MI'),
                                           to_char(smarter_private.ca_migration_hold_clears_at(p_at) AT TIME ZONE c_tz, 'HH24:MI'))
                               ELSE 'Dispatch Apply Merged Migration for it and read the run''s result.' END,$r$;
BEGIN
  IF strpos(v_def, 'SINGLE HOLD HELPER 20261227190144') > 0 THEN
    RAISE NOTICE 'fn_ca_merged_migration_install_watch already uses ca_migration_hold_clears_at';
    RETURN;
  END IF;
  SELECT jsonb_build_array(pg_get_userbyid(p.proowner), p.prosecdef, p.provolatile, p.proacl::text, p.proconfig)
    INTO v_before FROM pg_proc p WHERE p.oid = v_sig;
  IF (length(v_def) - length(replace(v_def, v_anchor, ''))) / length(v_anchor) <> 1 THEN
    RAISE EXCEPTION 'MIGRATION_WATCH_SINGLE_HOLD_ANCHOR_NOT_ONCE';
  END IF;
  v_def := replace(v_def, v_anchor, v_replacement);
  EXECUTE v_def;
  SELECT jsonb_build_array(pg_get_userbyid(p.proowner), p.prosecdef, p.provolatile, p.proacl::text, p.proconfig)
    INTO v_after FROM pg_proc p WHERE p.oid = v_sig;
  IF v_after IS DISTINCT FROM v_before THEN
    RAISE EXCEPTION 'MIGRATION_WATCH_SINGLE_HOLD_IDENTITY_CHANGED';
  END IF;
  IF strpos(pg_get_functiondef(v_sig), 'SINGLE HOLD HELPER 20261227190144') = 0
     OR strpos(pg_get_functiondef(v_sig), 'ca_migration_hold_clears_at(p_at)') = 0 THEN
    RAISE EXCEPTION 'MIGRATION_WATCH_SINGLE_HOLD_NOT_READ_BACK';
  END IF;
END
$amend$;

REVOKE ALL ON FUNCTION public.fn_ca_merged_migration_install_watch(timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_merged_migration_install_watch(timestamptz) TO service_role;

COMMIT;
