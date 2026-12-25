-- @install-window: daily-maintenance
-- @locks: public.cash_cluster_events
-- @live-proof: to_regclass('public.idx_cash_cluster_events_feeder_abandoned') IS NULL AND EXISTS (SELECT 1 FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relname = 'cash_cluster_events_by_game' AND i.indisvalid AND i.indisready AND i.indislive)
--
-- 20261216194158_drop_invalid_cash_cluster_events_feeder_abandoned_stub.sql
--
-- Version reserved by scripts/new-migration.mjs on 2026-12-16 19:41:58 UTC.
--
-- DROP INVALID CONCURRENT INDEX STUB ON public.cash_cluster_events
--
-- WHAT HAPPENED (production, 2026-12-16 19:28Z, Apply Merged Migration 49881371013):
--   20261216163000_wave7c_hotpath_indexes_crons_and_autovacuum.sql attempted
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_cash_cluster_events_feeder_abandoned
--   ON public.cash_cluster_events (game_id, at DESC) WHERE kind = 'feeder_abandoned'.
--   Because public.cash_cluster_events is 42 GB (5,439,498 blocks), the two-pass
--   concurrent build hit the applier's 600s statement_timeout (600242ms, SQLSTATE
--   57014) and left an INVALID index stub in production catalog:
--     oid = 464391856, indisvalid = false, indisready = true, indislive = true,
--     size = 192 kB, idx_scan = 0.
--
-- WHY IT MUST LEAVE AND WHY NOTHING LOSES A PLAN:
--   1. Postgres maintains indisready = true indexes on writes even when
--      indisvalid = false prevents the planner from ever scanning them.
--   2. public.cash_cluster_events ALREADY has valid, ready, live
--      cash_cluster_events_by_game ON public.cash_cluster_events (game_id, at DESC)
--      (317,108+ scans), which already serves every (game_id, at DESC) probe.
--   3. DROP INDEX takes ACCESS EXCLUSIVE on public.cash_cluster_events (unlinks
--      192 kB metadata with zero scan), so it installs exclusively inside the
--      04:00 America/Chicago daily maintenance freeze (CLAUDE.md section 2
--      rule 10).
--   4. Fail-closed guard: refuses if cash_cluster_events_by_game is missing or
--      invalid, OR if idx_cash_cluster_events_feeder_abandoned is VALID, unique,
--      primary, replica identity, or backs any constraint. On an empty schema or
--      post-cleanup database where the stub does not exist, DROP INDEX IF EXISTS
--      is a safe verified no-op.

BEGIN;

SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';

DO $verify_invalid_stub$
DECLARE
  v_cover oid := to_regclass('public.cash_cluster_events_by_game');
  v_stub  oid := to_regclass('public.idx_cash_cluster_events_feeder_abandoned');
  v_rec   record;
BEGIN
  IF v_cover IS NULL OR NOT EXISTS (
    SELECT 1
      FROM pg_index i
     WHERE i.indexrelid = v_cover
       AND i.indrelid = 'public.cash_cluster_events'::regclass
       AND i.indisvalid
       AND i.indisready
       AND i.indislive
  ) THEN
    RAISE EXCEPTION 'cash_cluster_events_by_game_missing_or_invalid: refusing to drop stub'
      USING ERRCODE = '55000';
  END IF;

  IF v_stub IS NOT NULL THEN
    SELECT i.indrelid, i.indisvalid, i.indisunique, i.indisprimary, i.indisreplident
      INTO v_rec
      FROM pg_index i
     WHERE i.indexrelid = v_stub;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'invalid_stub_not_an_index: oid %', v_stub USING ERRCODE = '55000';
    END IF;
    IF v_rec.indrelid <> 'public.cash_cluster_events'::regclass THEN
      RAISE EXCEPTION 'invalid_stub_wrong_table: %', v_rec.indrelid::regclass USING ERRCODE = '55000';
    END IF;
    IF v_rec.indisvalid THEN
      RAISE EXCEPTION 'refusing_to_drop_valid_index: public.idx_cash_cluster_events_feeder_abandoned is valid'
        USING ERRCODE = '55000';
    END IF;
    IF v_rec.indisunique OR v_rec.indisprimary OR v_rec.indisreplident THEN
      RAISE EXCEPTION 'refusing_to_drop_constraint_or_identity_index: public.idx_cash_cluster_events_feeder_abandoned'
        USING ERRCODE = '55000';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_constraint WHERE conindid = v_stub) THEN
      RAISE EXCEPTION 'refusing_to_drop_constraint_backed_index: public.idx_cash_cluster_events_feeder_abandoned'
        USING ERRCODE = '55000';
    END IF;
  END IF;
END $verify_invalid_stub$;

DROP INDEX IF EXISTS public.idx_cash_cluster_events_feeder_abandoned;

COMMIT;
