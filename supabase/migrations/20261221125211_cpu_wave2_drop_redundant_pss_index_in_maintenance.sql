-- @install-window: daily-maintenance
-- @locks: public.player_stats_snapshots
-- @live-proof: COALESCE(to_regclass('public.idx_pss_club_date') IS NULL AND EXISTS (SELECT 1 FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid WHERE c.relnamespace = 'public'::regnamespace AND c.relname = 'idx_pss_club_date_user_measures' AND i.indisvalid AND i.indisready AND i.indislive), false)
--
-- 20261221125211_cpu_wave2_drop_redundant_pss_index_in_maintenance.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch.
--
-- SUPABASE CPU REDUCTION - WAVE 2 DAILY MAINTENANCE WINDOW (2026-12-21)
--
-- Drops prefix-redundant non-constraint B-tree index public.idx_pss_club_date
-- (7.8 MB on public.player_stats_snapshots: USING btree (club_id, snapshot_date))
-- during the 04:00 America/Chicago maintenance break, after verifying its
-- strict leading-key superset keeper index public.idx_pss_club_date_user_measures
-- (USING btree (club_id, snapshot_date, user_id) INCLUDE (...), 39.0M live scans)
-- is valid, ready, and live. Eliminates duplicate B-tree maintenance on every
-- player_stats_snapshots upsert/refresh.

BEGIN;

SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';

DO $verify_wave2_pss_index_keeper$
DECLARE
  v_idx oid;
  v_rec record;
BEGIN
  IF to_regclass('public.idx_pss_club_date_user_measures') IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1
        FROM pg_index i
        JOIN pg_class c ON c.oid = i.indexrelid
       WHERE c.relnamespace = 'public'::regnamespace
         AND c.relname = 'idx_pss_club_date_user_measures'
         AND i.indisvalid
         AND i.indisready
         AND i.indislive
    ) THEN
      RAISE EXCEPTION 'keeper_index_invalid: refusing to drop idx_pss_club_date while idx_pss_club_date_user_measures is invalid'
        USING ERRCODE = '55000';
    END IF;
  ELSIF to_regclass('public.idx_pss_club_date') IS NOT NULL THEN
    RAISE EXCEPTION 'keeper_index_missing: refusing to drop idx_pss_club_date when idx_pss_club_date_user_measures is absent'
      USING ERRCODE = '55000';
  END IF;

  v_idx := to_regclass('public.idx_pss_club_date');
  IF v_idx IS NOT NULL THEN
    SELECT i.indrelid, i.indisunique, i.indisprimary, i.indisreplident
      INTO v_rec
      FROM pg_index i
     WHERE i.indexrelid = v_idx;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_an_index: public.idx_pss_club_date' USING ERRCODE = '55000';
    END IF;

    IF v_rec.indisunique OR v_rec.indisprimary OR v_rec.indisreplident
       OR EXISTS (SELECT 1 FROM pg_constraint WHERE conindid = v_idx) THEN
      RAISE EXCEPTION 'refusing_to_drop_constraint_or_identity_index: public.idx_pss_club_date'
        USING ERRCODE = '55000';
    END IF;
  END IF;
END $verify_wave2_pss_index_keeper$;

DROP INDEX IF EXISTS public.idx_pss_club_date;

COMMIT;
