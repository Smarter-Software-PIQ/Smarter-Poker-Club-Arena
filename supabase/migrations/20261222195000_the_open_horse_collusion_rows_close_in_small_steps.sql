-- ═══════════════════════════════════════════════════════════════════════
-- 20261222195000_the_open_horse_collusion_rows_close_in_small_steps.sql
-- ═══════════════════════════════════════════════════════════════════════
-- TIER:         3
-- AUTHOR:       Claude (Horse ruling, 2026-12-22)
-- AFFECTS:      function smarter_private.collusion_horse_rows_close_step(integer,integer)
--               (new); pg_cron job collusion-horse-rows-close-once (new, removes itself);
--               rows: open collusion_tracking rows whose pair includes a Horse are closed
--               (status cleared, with the reason) by that job. No table, column, index,
--               trigger or grant change. No chips move. No row is deleted.
-- IRREVERSIBLE: no (rollback below)
--
-- OWNER RULING (Dan, 2026-12-22): "there can never be collusion if its against a
--   horse". A Horse is a house player.
--
-- WHERE THIS STARTS: 20261222170143 made the table refuse a pair that includes a
--   Horse and closed 36,000 old rows in its time box. Measured on production at
--   19:18 UTC on 2026-12-22, 390,058 were still open: TIMING_CORRELATION 380,422,
--   CHIP_DUMP 9,621, WIN_RATE_ANOMALY 10, SOFT_PLAY 5. 48 open rows are between
--   two people (45 TIMING_CORRELATION, 3 CHIP_DUMP) and are the owner's to decide.
--
-- WHY A JOB: one migration transaction has 8 seconds and the installed function
--   closes about 8,000 rows a second, so 390,058 rows do not fit in it. The job
--   closes 10,000 rows a run (about 1.3 s, plus at most one 1 s scan) with a 3 s
--   budget, every second minute from :06 to :48. That is 22 runs an hour, about
--   40 runs in all. The hourly break and the engine window (:50 to :05) are left
--   alone. The gaps let autovacuum reuse the old row versions between runs.
--
-- WHAT IT CANNOT TOUCH: collusion_close_horse_pairs selects only open rows where
--   player_a or player_b is a Horse. A row between two people is never selected.
--   No live game reads or writes this table; the half-hourly scan only inserts.
--
-- HOW IT ENDS: the run that closes nothing checks that no open row names a Horse
--   and then unschedules the job. The table guard refuses new ones, so the count
--   cannot grow again. Two runs never overlap: the step takes a transaction
--   advisory lock and a run that cannot take it does nothing.
--
-- periodic-work: collusion-horse-rows-close-once is a one-time clean-up cut into small steps, not compensation. The writer is already correct at the source (the table refuses a Horse pair since 20261222170143), it pays and corrects nothing, and it unschedules itself on the first run that finds nothing left.
-- @bounded-backfill: 10,000 rows and 3 s a run, about 40 runs, then the job removes itself.
-- @live-proof: position('A_HORSE_ROW_CLEANUP_ENDS_ITSELF_20261222' IN pg_get_functiondef('smarter_private.collusion_horse_rows_close_step(integer,integer)'::regprocedure)) > 0
--
-- ROLLBACK (a new migration, one BEGIN/COMMIT): unschedule the job if it is still
--   there and drop the step function. Leave the closed rows closed.
-- ═══════════════════════════════════════════════════════════════════════

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

-- 1. PRE-FLIGHT: the closing function and the guard are the ones that were read.
DO $precheck$
BEGIN
  IF md5(pg_get_functiondef('smarter_private.collusion_close_horse_pairs(text[],integer,integer)'::regprocedure))
     IS DISTINCT FROM 'a952100473f28ea44d22bed0a8b3bb4c' THEN
    RAISE EXCEPTION 'pre-flight failed: collusion_close_horse_pairs changed since it was read';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger t
                  WHERE t.tgrelid = 'public.collusion_tracking'::regclass
                    AND t.tgname = 'a_horse_pair_is_never_collusion' AND t.tgenabled = 'O') THEN
    RAISE EXCEPTION 'pre-flight failed: collusion_tracking does not refuse a Horse pair, so a clean-up would never end';
  END IF;
END
$precheck$;

-- 2. ONE STEP. Returns the rows closed, or -1 when another run holds the lock.
CREATE OR REPLACE FUNCTION smarter_private.collusion_horse_rows_close_step(
  p_max_rows integer, p_budget_ms integer)
 RETURNS integer
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog'
AS $step$
DECLARE
  c_job    constant text := 'collusion-horse-rows-close-once';
  v_closed integer;
BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtext(c_job)) THEN
    RETURN -1;
  END IF;
  -- Every pattern the table allows.
  v_closed := smarter_private.collusion_close_horse_pairs(
    ARRAY['CHIP_DUMP', 'SOFT_PLAY', 'WIN_RATE_ANOMALY', 'FOLD_TO_PLAYER',
          'COORDINATED_SEATING', 'CONCURRENT_IP', 'TIMING_CORRELATION'],
    p_max_rows, p_budget_ms);
  -- A_HORSE_ROW_CLEANUP_ENDS_ITSELF_20261222: nothing closed and nothing left
  -- means the work is over, so the job removes itself.
  IF v_closed = 0
     AND to_regclass('cron.job') IS NOT NULL
     AND NOT EXISTS (
       SELECT 1 FROM public.collusion_tracking ct
        WHERE ct.status = 'open'
          AND EXISTS (SELECT 1 FROM public.profiles o
                       WHERE o.id IN (ct.player_a, ct.player_b) AND o.is_horse)) THEN
    PERFORM cron.unschedule(j.jobid) FROM cron.job j WHERE j.jobname = c_job;
  END IF;
  RETURN v_closed;
END
$step$;

REVOKE ALL ON FUNCTION smarter_private.collusion_horse_rows_close_step(integer,integer) FROM PUBLIC, anon, authenticated;

-- 3. THE JOB, only where there is something to close (a schema-only copy has none).
DO $schedule$
BEGIN
  IF to_regclass('cron.job') IS NOT NULL
     AND EXISTS (SELECT 1 FROM public.collusion_tracking ct
                  WHERE ct.status = 'open'
                    AND EXISTS (SELECT 1 FROM public.profiles o
                                 WHERE o.id IN (ct.player_a, ct.player_b) AND o.is_horse)) THEN
    PERFORM cron.schedule(
      'collusion-horse-rows-close-once',
      '6-48/2 * * * *',
      $cron$SET statement_timeout = '10s'; SET lock_timeout = '1s'; SELECT smarter_private.collusion_horse_rows_close_step(10000, 3000);$cron$
    );
  END IF;
END
$schedule$;

-- 4. PROOF: a step with a zero cap closes nothing and, while a Horse row is still
--    open, leaves the job in place. Always undone.
-- @probe-for: smarter_private.collusion_horse_rows_close_step
DO $probe$
DECLARE
  v_closed integer;
BEGIN
  v_closed := smarter_private.collusion_horse_rows_close_step(0, 0);
  IF v_closed <> 0 THEN
    RAISE EXCEPTION 'proof failed: a step with a zero cap returned %', v_closed;
  END IF;
  IF to_regclass('cron.job') IS NOT NULL
     AND EXISTS (SELECT 1 FROM public.collusion_tracking ct
                  WHERE ct.status = 'open'
                    AND EXISTS (SELECT 1 FROM public.profiles o
                                 WHERE o.id IN (ct.player_a, ct.player_b) AND o.is_horse))
     AND NOT EXISTS (SELECT 1 FROM cron.job j
                      WHERE j.jobname = 'collusion-horse-rows-close-once' AND j.active) THEN
    RAISE EXCEPTION 'proof failed: Horse rows are open and the job is not scheduled';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- 5. POST-APPLY: the closing function is still the one that was read, unchanged.
DO $post$
BEGIN
  IF md5(pg_get_functiondef('smarter_private.collusion_close_horse_pairs(text[],integer,integer)'::regprocedure))
     IS DISTINCT FROM 'a952100473f28ea44d22bed0a8b3bb4c' THEN
    RAISE EXCEPTION 'post-image mismatch: collusion_close_horse_pairs';
  END IF;
END
$post$;

COMMIT;
