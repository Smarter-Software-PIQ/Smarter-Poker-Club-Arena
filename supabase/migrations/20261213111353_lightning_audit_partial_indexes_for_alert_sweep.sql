-- @live-proof: (SELECT count(*) = 3 FROM pg_catalog.pg_index i JOIN pg_catalog.pg_class c ON c.oid = i.indexrelid JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relname IN ('idx_lightning_pool_session_closed_by_anchor_player', 'idx_cash_player_session_open_blind_off', 'idx_table_seats_live_leave_pending') AND i.indisvalid AND i.indisready AND i.indislive)
-- 20261213111353_lightning_audit_partial_indexes_for_alert_sweep
--
-- Reserved by scripts/reserve-migration-version.sh on 2026-12-13 11:13:53 UTC.
--
-- Why:
--   fn_lightning_alert_sweep runs every minute across the Lightning estate and
--   executes three observation-only probes added in Wave 1 (20261213053925) and
--   hardened in Wave 2 (20261213111138):
--     - B7 (stranded_anchor_seat): looks up the latest closed
--       lightning_pool_session by (anchor_seat_id, player_id, exited_at DESC).
--     - B8 (stalled_blind_off): scans open cash_player_session rows with
--       hr_blind_off IS TRUE.
--     - B9 (stuck_leave_pending): scans live table_seats rows with
--       left_at IS NULL AND leave_pending IS TRUE.
--   Without targeted partial indexes, B7 re-reads all historical sessions for
--   reused anchor seats and B8/B9 scan all open sessions/seats every minute.
--
-- What this changes:
--   1. Builds three small partial btree indexes CONCURRENTLY outside the
--      transaction block per the Migration Hygiene Law:
--      - idx_lightning_pool_session_closed_by_anchor_player
--      - idx_cash_player_session_open_blind_off
--      - idx_table_seats_live_leave_pending
--   2. Runs a bounded post-build transaction confirming all three indexes exist
--      in public with indisvalid AND indisready AND indislive so an INVALID
--      partial build can never commit silently.

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_lightning_pool_session_closed_by_anchor_player
  ON public.lightning_pool_session (anchor_seat_id, player_id, exited_at DESC)
  WHERE exited_at IS NOT NULL;

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_cash_player_session_open_blind_off
  ON public.cash_player_session (id)
  WHERE closed_at IS NULL AND hr_blind_off IS TRUE;

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_table_seats_live_leave_pending
  ON public.table_seats (id)
  WHERE left_at IS NULL AND leave_pending IS TRUE;

BEGIN;

SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $index_is_valid$
DECLARE
  v_valid_count integer;
BEGIN
  SELECT count(*)
    INTO v_valid_count
    FROM pg_catalog.pg_index i
    JOIN pg_catalog.pg_class c ON c.oid = i.indexrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'public'
     AND c.relname IN (
       'idx_lightning_pool_session_closed_by_anchor_player',
       'idx_cash_player_session_open_blind_off',
       'idx_table_seats_live_leave_pending'
     )
     AND i.indisvalid
     AND i.indisready
     AND i.indislive;

  IF v_valid_count IS DISTINCT FROM 3 THEN
    RAISE EXCEPTION 'lightning_audit partial indexes missing or invalid (valid_count=%)', v_valid_count;
  END IF;
END $index_is_valid$;

COMMIT;
