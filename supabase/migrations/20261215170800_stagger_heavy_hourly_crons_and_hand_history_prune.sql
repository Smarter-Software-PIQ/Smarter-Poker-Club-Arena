-- @live-proof: SELECT jobname, schedule FROM cron.job WHERE jobname IN ('ca-ratchet-watch-hourly', 'ca-horse-exposure-watch-hourly', 'refresh-player-stats-hourly', 'sp_prune_hand_history_10m') ORDER BY jobname;
--
-- Wave 8: Stagger heavy hourly I/O crons and halve hand-history prune cadence
-- for Supabase 2XL EBS IOPS headroom.
--
-- Root cause:
--   1. `ca-ratchet-watch-hourly` (:29, ~93s IO:DataFileRead) collided directly
--      with `spin_unpaid_check` (:27, ~214s IO:DataFileRead), saturating 2XL
--      storage IOPS between :27 and :31 every hour and pushing user queries
--      (Tournament Details / Freerolls / Roster) past the 8s statement_timeout.
--      Moving it to :32 places it cleanly after `spin_unpaid_check` finishes
--      (~:30:34) and before the :35 union-sweep / escrow-shadow window.
--   2. `ca-horse-exposure-watch-hourly` and `refresh-player-stats-hourly` both
--      fired at :17 alongside 3 other hourly jobs. Moving them to empty slots
--      :46 and :51 spreads hourly I/O evenly across the clock.
--   3. `sp_prune_hand_history_10m` ran every `30 seconds` (2,880x/day), adding
--      continuous background WAL and dead-tuple churn. Moving it to `* * * * *`
--      (every 60s) halves its churn while keeping prune lag well below 10m.

BEGIN;

DO $$
DECLARE
  v_jobid bigint;
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'cron'
      AND p.proname = 'alter_job'
  ) THEN
    RETURN;
  END IF;

  SELECT jobid INTO v_jobid
  FROM cron.job
  WHERE jobname = 'ca-ratchet-watch-hourly'
  LIMIT 1;
  IF v_jobid IS NOT NULL THEN
    PERFORM cron.alter_job(v_jobid, schedule := '32 * * * *');
  END IF;

  SELECT jobid INTO v_jobid
  FROM cron.job
  WHERE jobname = 'ca-horse-exposure-watch-hourly'
  LIMIT 1;
  IF v_jobid IS NOT NULL THEN
    PERFORM cron.alter_job(v_jobid, schedule := '46 * * * *');
  END IF;

  SELECT jobid INTO v_jobid
  FROM cron.job
  WHERE jobname = 'refresh-player-stats-hourly'
  LIMIT 1;
  IF v_jobid IS NOT NULL THEN
    PERFORM cron.alter_job(v_jobid, schedule := '51 * * * *');
  END IF;

  SELECT jobid INTO v_jobid
  FROM cron.job
  WHERE jobname = 'sp_prune_hand_history_10m'
  LIMIT 1;
  IF v_jobid IS NOT NULL THEN
    PERFORM cron.alter_job(v_jobid, schedule := '* * * * *');
  END IF;
END
$$;

COMMIT;
