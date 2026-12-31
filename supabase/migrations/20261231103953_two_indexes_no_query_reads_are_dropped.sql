-- @install-window: daily-maintenance
-- @locks: public.tables
-- @live-proof: to_regclass('public.idx_tables_live_by_club') IS NULL AND to_regclass('public.ca_club_data_pacific_cash_records_day_idx') IS NULL AND to_regclass('public.idx_tables_club_id') IS NOT NULL AND to_regclass('public.ca_club_data_pacific_cash_records_source_idx') IS NOT NULL AND to_regclass('public.ca_club_data_pacific_cash_records_window_idx') IS NOT NULL
--
-- 20261231103953_two_indexes_no_query_reads_are_dropped
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch.
--
-- TWO INDEXES NO QUERY HAS READ IN SEVENTY-FOUR DAYS ARE DROPPED
-- (2026-12-17, lane seat-write-cold-pages).
--
-- WHAT WAS MEASURED (production, 2026-12-17 15:20 to 15:40 UTC, read-only):
--   public.index_usage_snapshots keeps the last counters of the previous
--   postmaster (2026-10-04 00:09 UTC to 2026-12-13 10:32 UTC) beside the
--   current one. Every non-unique, constraint-free index on the tables a cash
--   buy-in, a cash-out or a tournament seat move writes was compared in both.
--   Exactly one on that path was never read in either, and one more off it was
--   found by the same query over every public index of 20 MB or more whose
--   name appears in no function, test or law:
--
--   idx_tables_live_by_club ON public.tables (club_id)
--     WHERE tournament_id IS NULL AND is_deleted IS NOT TRUE
--       AND status <> ALL (ARRAY['closed','deleted'])
--     81,920 bytes. idx_scan 0 and idx_tup_read 0 in both postmaster lives
--     (74 days, ten weekly closes). public.tables carries 25 indexes; a seat
--     write that changes current_players is not a HOT update (tables: 18.7 %
--     HOT since 2026-12-13), so it writes an entry into every one of them
--     whose predicate the row meets, and a backend that plans its first
--     statement on public.tables opens every one of them. The readers this index was shaped for
--     (20260823290000, 20260903160000) have been answered by
--     idx_tables_club_id (11.7 M scans), idx_tables_open_by_club,
--     idx_tables_club_open and idx_tables_club_activity_live the whole time.
--
--   ca_club_data_pacific_cash_records_day_idx
--     ON public.ca_club_data_pacific_cash_records (utc_day, rake_record_id)
--     34,103,296 bytes. idx_scan 0 and idx_tup_read 0 in both postmaster
--     lives. The table took 20,378 inserts in the last four days, each of
--     which also wrote this index. Its readers use
--     ca_club_data_pacific_cash_records_source_idx (415,766 scans) and
--     ca_club_data_pacific_cash_records_window_idx (149 scans). Named only by
--     its creating migration 20261116181617.
--
--   Neither is unique, primary, a replica identity or the index of a
--   constraint, and pg_depend holds nothing that depends on either.
--
-- READ AGAIN 2026-12-31 10:20 UTC (rebuilt from #13600): both still idx_scan 0,
-- last_idx_scan null, same definitions; the second has grown to 43 MB.
--
-- WHAT WAS DELIBERATELY LEFT (see docs/changelog/2026-12-31-two-indexes-nothing-reads.md):
--   every index with even one scan in either postmaster life, every index a
--   test, law or function names, and the four idx_scan = 0 indexes that
--   20261212204344 kept as pinned.
--
-- WINDOW: DROP INDEX needs ACCESS EXCLUSIVE on its table, and public.tables is
-- held by some transaction in every instant of play, so this installs in the
-- daily 04:00 America/Chicago window (CLAUDE.md section 2 rule 10). DROP INDEX
-- unlinks the file; it scans nothing. It sets no timeout of its own: the
-- installer bounds it.

BEGIN;

DO $unused$
DECLARE
  v_name text;
  v_def text;
  v_target regclass;
BEGIN
  FOR v_name, v_def IN
    SELECT * FROM (VALUES
      ('idx_tables_live_by_club',
       'CREATE INDEX idx_tables_live_by_club ON public.tables USING btree (club_id) WHERE ((tournament_id IS NULL) AND (is_deleted IS NOT TRUE) AND (status <> ALL (ARRAY[''closed''::text, ''deleted''::text])))'),
      ('ca_club_data_pacific_cash_records_day_idx',
       'CREATE INDEX ca_club_data_pacific_cash_records_day_idx ON public.ca_club_data_pacific_cash_records USING btree (utc_day, rake_record_id)')
    ) AS t(name, def)
  LOOP
    v_target := to_regclass('public.' || v_name);
    CONTINUE WHEN v_target IS NULL;

    -- Refuse if the planner has started reading it since it was measured.
    IF EXISTS (
      SELECT 1 FROM pg_stat_all_indexes s
       WHERE s.indexrelid = v_target AND s.idx_scan > 0
    ) THEN
      RAISE EXCEPTION 'seat_path_dead_index_now_used: % has scans; re-judge before dropping', v_name;
    END IF;

    -- Refuse if it is not the index that was measured.
    IF pg_get_indexdef(v_target) IS DISTINCT FROM v_def THEN
      RAISE EXCEPTION 'seat_path_dead_index_changed: % is now %', v_name, pg_get_indexdef(v_target);
    END IF;

    -- Refuse if it has come to back a constraint or an identity.
    IF EXISTS (
      SELECT 1 FROM pg_index i
       WHERE i.indexrelid = v_target
         AND (i.indisunique OR i.indisprimary OR i.indisreplident)
    ) OR EXISTS (
      SELECT 1 FROM pg_constraint c WHERE c.conindid = v_target
    ) THEN
      RAISE EXCEPTION 'seat_path_dead_index_backs_constraint: refusing to drop %', v_name;
    END IF;
  END LOOP;

  -- Refuse if an index the readers fall back to is gone.
  IF to_regclass('public.idx_tables_club_id') IS NULL
     OR to_regclass('public.ca_club_data_pacific_cash_records_source_idx') IS NULL
     OR to_regclass('public.ca_club_data_pacific_cash_records_window_idx') IS NULL THEN
    RAISE EXCEPTION 'seat_path_dead_index_fallback_missing: a fallback index is gone';
  END IF;
END $unused$;

DROP INDEX IF EXISTS public.idx_tables_live_by_club;
DROP INDEX IF EXISTS public.ca_club_data_pacific_cash_records_day_idx;

COMMIT;
