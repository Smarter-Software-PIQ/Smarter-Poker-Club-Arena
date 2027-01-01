-- @live-proof: (SELECT count(*) = 1 FROM pg_catalog.pg_index x JOIN pg_catalog.pg_class i ON i.oid = x.indexrelid WHERE x.indisvalid AND x.indisready AND x.indislive AND i.relnamespace = 'public'::regnamespace AND i.relname = 'idx_cash_game_roster_game_user_joined_cover')
-- @large-table-index-ok: Concurrent covering index on public.cash_game_roster (369k rows, 4,362 pages) for fn_nit_sitting_since per-hand lookups across all visits; eliminates 2,205-buffer heap scans per seat with zero table lock or balance writes.
-- 20261229041700_cash_game_roster_nit_sitting_since_cover_index.sql
--
-- Root cause (incident hand-gap-load-next-hand-inputs-20261229, table b1be3603 PLO5 0.10/0.25 Classic):
-- public.cash_game_roster carried partial indexes on (game_id, user_id) WHERE left_at IS NULL and
-- a single-column index idx_cash_game_roster_game_id ON (game_id), but no composite index across
-- closed and open visits for (game_id, user_id, joined_at). Every between-hands fn_nit_status and
-- fn_nit_enforce call invoked fn_nit_sitting_since(p_game_id, p_user_id, p_fallback) once per
-- seated player, scanning every historical row of idx_cash_game_roster_game_id for the entire game
-- (6,021 rows / 2,205 heap buffers per seat -> 19,726 shared buffers and 62.35 ms per hand on a
-- 6-seat table). A covering index on (game_id, user_id, joined_at) INCLUDE (left_at) serves the
-- ordered window scan via Index-Only Scan in ~1 page per seat.
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_cash_game_roster_game_user_joined_cover
  ON public.cash_game_roster (game_id, user_id, joined_at)
  INCLUDE (left_at);

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';
DO $verify$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_catalog.pg_index x
      JOIN pg_catalog.pg_class i ON i.oid = x.indexrelid
     WHERE x.indisvalid
       AND x.indisready
       AND x.indislive
       AND i.relnamespace = 'public'::regnamespace
       AND i.relname = 'idx_cash_game_roster_game_user_joined_cover'
  ) THEN
    RAISE EXCEPTION 'idx_cash_game_roster_game_user_joined_cover is missing or invalid';
  END IF;
END
$verify$;
COMMIT;
