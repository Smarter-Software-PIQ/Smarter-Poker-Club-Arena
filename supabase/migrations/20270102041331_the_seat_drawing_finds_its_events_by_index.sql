-- @live-proof: (SELECT count(*) = 1 FROM pg_catalog.pg_index x JOIN pg_catalog.pg_class i ON i.oid = x.indexrelid WHERE x.indrelid = 'public.tournaments'::regclass AND x.indisvalid AND x.indisready AND x.indislive AND i.relname = 'idx_tournaments_guaranteed_mystery_bounty')
-- @large-table-index-ok: Concurrent build on public.tournaments (1,008,968 rows, 1,575 MB heap) that keeps only the guaranteed Mystery Bounty rows; it blocks no reader or writer.
--
-- THE SEAT DRAWING FINDS ITS EVENTS BY INDEX (2027-01-01).
--
-- WHAT WAS WRONG. The first run of mystery-bounty-first-timer-seat, 9:40 PM Chicago on January 1, was
-- cancelled at its 15 second limit and gave no seat. smarter_private.mystery_bounty_events asks for every
-- guaranteed Mystery Bounty ever played. No index names them, so it read the whole tournaments table:
-- a million rows to find a few hundred. It took 0.7 s when it was measured on December 28 with the table
-- in memory, and over 15 s at a busy hour without it.
--
-- WHAT CHANGES. Those events have an index of their own. The same rows are returned; no function, row or
-- grant is changed. The rest of the drawing was timed on production on January 1: 0.13 s.
--
-- Nobody was owed a seat on January 1: the drawing was not announced, and it is once for each Free Buy of
-- the same day, so it starts with the January 2 Midday Free Buy.
--
-- Regression: tests/a-free-buy-first-timer-wins-one-seat.pg.law.test.ts.
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_tournaments_guaranteed_mystery_bounty
  ON public.tournaments (start_time)
  WHERE is_mystery_bounty AND guaranteed_prize > 0;

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';
DO $verify$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_catalog.pg_index x
      JOIN pg_catalog.pg_class i ON i.oid = x.indexrelid
     WHERE x.indrelid = 'public.tournaments'::regclass
       AND x.indisvalid
       AND x.indisready
       AND x.indislive
       AND i.relname = 'idx_tournaments_guaranteed_mystery_bounty'
  ) THEN
    RAISE EXCEPTION 'idx_tournaments_guaranteed_mystery_bounty is missing or invalid';
  END IF;
END
$verify$;
COMMIT;
