-- 20261226144100_migration_install_watch_pages_only_the_oldest_blocker.sql
--
-- ============================================================================
-- THE MIGRATION INSTALL WATCH PAGES ONLY THE OLDEST HEAD-OF-LINE BLOCKER
-- (alerts 464143..464149, MergedMigrationNotInstalled, 2026-12-26 05:24 Central)
-- ============================================================================
--
-- WHAT WENT WRONG (read from operational_alert_events 464143..464149 and
-- Apply Merged Migration runs 51933550707..51934352183 on 2026-12-26):
--   1. Apply Merged Migration installs ordinary migrations strictly in
--      ascending version order (scripts/ci/install-older-merged-first.mjs).
--      When ONE older migration (20261226012415) was refused at 04:23 Central,
--      six healthy newer migrations merged in the same 04:15-04:17 window
--      (20261226022504, 20261226024124, 20261226024815, 20261226044347,
--      20261226044400, 20261226045607) were blocked behind it solely because
--      of version ordering.
--   2. At 05:24 Central (11:24:01Z), public.fn_ca_merged_migration_install_watch
--      looped over every uninstalled ordinary migration and raised SEVEN
--      separate critical alerts (464143..464149) in the same second, blaming
--      all six innocent bystanders ("Read the refused run's result, fix the
--      file in place and merge") and inflating ca_owner_page_state.held_since_page
--      by 6 ("N more of this kind since the last alert").
--
-- THE ROOT FIX:
--   * Count how many newer uninstalled ordinary migrations are waiting behind
--     the oldest uninstalled ordinary migration (`v_waiting_behind`).
--   * Raise MergedMigrationNotInstalled ONLY for the oldest uninstalled
--     ordinary migration (`v_pending = 1`, the head-of-line blocker in version
--     order) and include the waiting-behind count in its summary and payload.
--   * Once the oldest blocker installs, is retired, or is superseded, the next
--     oldest uninstalled ordinary migration immediately becomes `v_pending = 1`
--     and pages on the next tick if it is itself broken and past its due time;
--     if it installs cleanly behind the fixed blocker, zero false alerts open.
--
-- Native proof: scripts/ci/test-a-merged-migration-left-uninstalled-is-paged.py.
-- Law test: tests/the-install-watch-hour-starts-when-the-dispatcher-may-send.law.test.ts.
--
-- @probe-exempt: public.fn_ca_merged_migration_install_watch performs live GitHub API GETs through extensions.http, which a rolled-back probe must not invoke; its body is executed end to end by scripts/ci/test-a-merged-migration-left-uninstalled-is-paged.py against a fake GitHub
-- @live-proof: strpos(pg_get_functiondef('public.fn_ca_merged_migration_install_watch(timestamp with time zone)'::regprocedure), 'HEAD-OF-LINE BLOCKER ONLY (20261226144100)') > 0 AND strpos(pg_get_functiondef('public.fn_ca_merged_migration_install_watch(timestamp with time zone)'::regprocedure), 'CONTINUE WHEN v_pending > 1;') > 0 AND strpos(pg_get_functiondef('public.fn_ca_merged_migration_install_watch(timestamp with time zone)'::regprocedure), 'newer merged migration(s) are waiting behind it in version order.') > 0 AND NOT has_function_privilege('anon', 'public.fn_ca_merged_migration_install_watch(timestamp with time zone)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_ca_merged_migration_install_watch(timestamp with time zone)', 'EXECUTE')

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $amend$
DECLARE
  v_sig constant regprocedure := 'public.fn_ca_merged_migration_install_watch(timestamp with time zone)'::regprocedure;
  v_def text := pg_get_functiondef(v_sig);
  v_before jsonb;
  v_after jsonb;
  v_a1 constant text := '  v_row record; v_id bigint; v_raised integer := 0; v_resolved integer := 0; v_pending integer := 0;';
  v_w1 constant text := '  v_row record; v_id bigint; v_raised integer := 0; v_resolved integer := 0; v_pending integer := 0; v_waiting_behind integer := 0;';
  v_a2 constant text :=
$a2$  -- 3. Merged an hour ago, ordinary route, still not installed: page once.
  --    Only on a run that read GitHub, so a removal is never missed.
  FOR v_row IN
    SELECT w.* FROM smarter_private.ca_merged_migration_watch w
     WHERE w.installed_seen_at IS NULL AND w.retired_at IS NULL AND NOT w.window_install
       AND NOT EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations sm WHERE sm.version = w.version)
       AND NOT (w.superseded_by IS NOT NULL
                AND (EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations s2 WHERE s2.version = w.superseded_by)
                     OR EXISTS (SELECT 1 FROM smarter_private.ca_merged_migration_watch w2
                                 WHERE w2.version = w.superseded_by AND w2.retired_at IS NULL)))
     ORDER BY w.version
  LOOP
    v_pending := v_pending + 1;
    CONTINUE WHEN NOT v_read OR v_row.alert_id IS NOT NULL OR smarter_private.ca_merged_migration_install_due_at(GREATEST(v_row.merged_at, v_row.modified_at)) > p_at
      OR (v_pause_since IS NOT NULL AND p_at < v_pause_since + interval '6 hours')
      OR (v_pause_ended IS NOT NULL AND v_row.merged_at <= v_pause_ended AND p_at < v_pause_ended + interval '60 minutes');
    v_id := public.fn_record_operational_alert('migration-install-watch', 'uninstalled:' || v_row.version || COALESCE('@' || left(v_row.modified_sha, 12), ''),
      'MergedMigrationNotInstalled', 'firing', 'critical', jsonb_build_object(
        'target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca',
        'summary', format('%s merged at %s Central (%s)%s and is still not installed in production after %s minutes. %s',
                          regexp_replace(v_row.file, '^supabase/migrations/', ''),
                          to_char(v_row.merged_at AT TIME ZONE c_tz, 'Mon FMDD HH24:MI'), left(v_row.merge_sha, 8),
                          CASE WHEN v_row.modified_at IS NOT NULL
                               THEN format(', fixed in place at %s Central (%s),', to_char(v_row.modified_at AT TIME ZONE c_tz, 'Mon FMDD HH24:MI'), left(v_row.modified_sha, 8))
                               ELSE '' END,
                          floor(extract(epoch FROM p_at - v_row.merged_at) / 60)::int,
                          -- THREE-HOURLY CUTOVER DEFERRAL HOLDS THE PAGE (20261123000830).
                          CASE WHEN smarter_private.ca_release_schema_freeze_holds(p_at)
                               THEN 'It is inside the nightly release schema freeze (23:45-04:15 Central): do NOT hand-dispatch Apply Merged Migration, an install now strands the 4 AM engine certificate. Read the refused run''s result, fix the file in place and merge; Dispatch Merged Migrations installs it at 04:15.'
                               WHEN smarter_private.ca_three_hourly_deferral_clears_at(p_at) IS NOT NULL
                               THEN format('It is inside a three-hourly engine cutover deferral window (clears at %s Central): do NOT hand-dispatch Apply Merged Migration, an install now strands the active cutover certificate. Read the refused run''s result, fix the file in place and merge; Dispatch Merged Migrations installs it after %s Central.',
                                           to_char(smarter_private.ca_three_hourly_deferral_clears_at(p_at) AT TIME ZONE c_tz, 'HH24:MI'),
                                           to_char(smarter_private.ca_three_hourly_deferral_clears_at(p_at) AT TIME ZONE c_tz, 'HH24:MI'))
                               ELSE 'Dispatch Apply Merged Migration for it and read the run''s result.' END),
        'version', v_row.version, 'file', v_row.file, 'merge_sha', v_row.merge_sha,
        'merged_at', v_row.merged_at, 'at', p_at));$a2$;
  v_w2 constant text :=
$w2$  -- 3. Merged an hour ago, ordinary route, still not installed: page once.
  --    Only on a run that read GitHub, so a removal is never missed.
  --    HEAD-OF-LINE BLOCKER ONLY (20261226144100): Apply Merged Migration
  --    installs ordinary files strictly in ascending version order, so newer
  --    files behind an uninstalled older file are blocked by it, not broken
  --    on their own. Page only the oldest uninstalled ordinary file and report
  --    how many newer files wait behind it.
  SELECT GREATEST(count(*) - 1, 0) INTO v_waiting_behind
    FROM smarter_private.ca_merged_migration_watch w
   WHERE w.installed_seen_at IS NULL AND w.retired_at IS NULL AND NOT w.window_install
     AND NOT EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations sm WHERE sm.version = w.version)
     AND NOT (w.superseded_by IS NOT NULL
              AND (EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations s2 WHERE s2.version = w.superseded_by)
                   OR EXISTS (SELECT 1 FROM smarter_private.ca_merged_migration_watch w2
                               WHERE w2.version = w.superseded_by AND w2.retired_at IS NULL)));
  FOR v_row IN
    SELECT w.* FROM smarter_private.ca_merged_migration_watch w
     WHERE w.installed_seen_at IS NULL AND w.retired_at IS NULL AND NOT w.window_install
       AND NOT EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations sm WHERE sm.version = w.version)
       AND NOT (w.superseded_by IS NOT NULL
                AND (EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations s2 WHERE s2.version = w.superseded_by)
                     OR EXISTS (SELECT 1 FROM smarter_private.ca_merged_migration_watch w2
                                 WHERE w2.version = w.superseded_by AND w2.retired_at IS NULL)))
     ORDER BY w.version
  LOOP
    v_pending := v_pending + 1;
    CONTINUE WHEN v_pending > 1;
    CONTINUE WHEN NOT v_read OR v_row.alert_id IS NOT NULL OR smarter_private.ca_merged_migration_install_due_at(GREATEST(v_row.merged_at, v_row.modified_at)) > p_at
      OR (v_pause_since IS NOT NULL AND p_at < v_pause_since + interval '6 hours')
      OR (v_pause_ended IS NOT NULL AND v_row.merged_at <= v_pause_ended AND p_at < v_pause_ended + interval '60 minutes');
    v_id := public.fn_record_operational_alert('migration-install-watch', 'uninstalled:' || v_row.version || COALESCE('@' || left(v_row.modified_sha, 12), ''),
      'MergedMigrationNotInstalled', 'firing', 'critical', jsonb_build_object(
        'target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca',
        'summary', format('%s merged at %s Central (%s)%s and is still not installed in production after %s minutes. %s%s',
                          regexp_replace(v_row.file, '^supabase/migrations/', ''),
                          to_char(v_row.merged_at AT TIME ZONE c_tz, 'Mon FMDD HH24:MI'), left(v_row.merge_sha, 8),
                          CASE WHEN v_row.modified_at IS NOT NULL
                               THEN format(', fixed in place at %s Central (%s),', to_char(v_row.modified_at AT TIME ZONE c_tz, 'Mon FMDD HH24:MI'), left(v_row.modified_sha, 8))
                               ELSE '' END,
                          floor(extract(epoch FROM p_at - v_row.merged_at) / 60)::int,
                          -- THREE-HOURLY CUTOVER DEFERRAL HOLDS THE PAGE (20261123000830).
                          CASE WHEN smarter_private.ca_release_schema_freeze_holds(p_at)
                               THEN 'It is inside the nightly release schema freeze (23:45-04:15 Central): do NOT hand-dispatch Apply Merged Migration, an install now strands the 4 AM engine certificate. Read the refused run''s result, fix the file in place and merge; Dispatch Merged Migrations installs it at 04:15.'
                               WHEN smarter_private.ca_three_hourly_deferral_clears_at(p_at) IS NOT NULL
                               THEN format('It is inside a three-hourly engine cutover deferral window (clears at %s Central): do NOT hand-dispatch Apply Merged Migration, an install now strands the active cutover certificate. Read the refused run''s result, fix the file in place and merge; Dispatch Merged Migrations installs it after %s Central.',
                                           to_char(smarter_private.ca_three_hourly_deferral_clears_at(p_at) AT TIME ZONE c_tz, 'HH24:MI'),
                                           to_char(smarter_private.ca_three_hourly_deferral_clears_at(p_at) AT TIME ZONE c_tz, 'HH24:MI'))
                               ELSE 'Dispatch Apply Merged Migration for it and read the run''s result.' END,
                          CASE WHEN v_waiting_behind > 0
                               THEN format(' %s newer merged migration(s) are waiting behind it in version order.', v_waiting_behind)
                               ELSE '' END),
        'version', v_row.version, 'file', v_row.file, 'merge_sha', v_row.merge_sha,
        'merged_at', v_row.merged_at, 'waiting_behind', v_waiting_behind, 'at', p_at));$w2$;
BEGIN
  IF strpos(v_def, 'HEAD-OF-LINE BLOCKER ONLY (20261226144100)') > 0 THEN
    RAISE NOTICE 'fn_ca_merged_migration_install_watch already pages only the oldest blocker';
    RETURN;
  END IF;
  SELECT jsonb_build_array(pg_get_userbyid(p.proowner), p.prosecdef, p.provolatile, p.proacl::text, p.proconfig)
    INTO v_before FROM pg_proc p WHERE p.oid = v_sig;
  IF (length(v_def) - length(replace(v_def, v_a1, ''))) / length(v_a1) <> 1 THEN
    RAISE EXCEPTION 'MIGRATION_WATCH_HOL_ANCHOR_1_NOT_ONCE';
  END IF;
  IF (length(v_def) - length(replace(v_def, v_a2, ''))) / length(v_a2) <> 1 THEN
    RAISE EXCEPTION 'MIGRATION_WATCH_HOL_ANCHOR_2_NOT_ONCE';
  END IF;
  v_def := replace(v_def, v_a1, v_w1);
  v_def := replace(v_def, v_a2, v_w2);
  EXECUTE v_def;
  SELECT jsonb_build_array(pg_get_userbyid(p.proowner), p.prosecdef, p.provolatile, p.proacl::text, p.proconfig)
    INTO v_after FROM pg_proc p WHERE p.oid = v_sig;
  IF v_after IS DISTINCT FROM v_before THEN
    RAISE EXCEPTION 'MIGRATION_WATCH_HOL_IDENTITY_CHANGED';
  END IF;
  IF strpos(pg_get_functiondef(v_sig), 'HEAD-OF-LINE BLOCKER ONLY (20261226144100)') = 0
     OR strpos(pg_get_functiondef(v_sig), 'CONTINUE WHEN v_pending > 1;') = 0
     OR strpos(pg_get_functiondef(v_sig), 'newer merged migration(s) are waiting behind it in version order.') = 0 THEN
    RAISE EXCEPTION 'MIGRATION_WATCH_HOL_AMENDMENT_NOT_READ_BACK';
  END IF;
END
$amend$;

REVOKE ALL ON FUNCTION public.fn_ca_merged_migration_install_watch(timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_merged_migration_install_watch(timestamptz) TO service_role;

COMMIT;
