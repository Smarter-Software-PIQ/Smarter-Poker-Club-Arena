-- 20261211182440_phase6_widen_high_iops_pruner_and_sweep_cron_schedules.sql
--
-- PHASE 6 SUPABASE READ-IOPS REDUCTION: HIGH-IOPS PRUNER & SWEEP CRON WIDENING
--
-- WHAT THIS CHANGES (zero tournament changes, zero login/auth changes, zero
-- money/ledger changes, preserves active pg_cron job count):
--   Widens three high-frequency, high-IOPS pg_cron jobs via cron.alter_job
--   (only when active = true) to reduce background read-IOPS and DB time:
--     * sp_prune_hand_history_10m:                   '10 seconds'  -> '30 seconds' (~5,750 fewer runs/day, ~2.2h/day DB time saved)
--     * ca-promo-profit-hourly-sweep:                '*/2 * * * *' -> '4-59/10 * * * *' (~576 fewer runs/day, ~55m/day DB time saved)
--     * ca-hand-fact-projection-receipts-retention:  '* * * * *'   -> '2-57/5 * * * *' (~1,152 fewer runs/day, ~37m/day DB time saved)
--
-- @live-proof: to_regclass('cron.job') IS NOT NULL AND EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'sp_prune_hand_history_10m' AND active IS TRUE AND schedule = '30 seconds') AND EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'ca-promo-profit-hourly-sweep' AND active IS TRUE AND schedule = '4-59/10 * * * *') AND NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'ca-hand-fact-projection-receipts-retention' AND active IS TRUE AND schedule IS DISTINCT FROM '2-57/5 * * * *')

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

DO $alter$
DECLARE
  v_job_id bigint;
  v_pair record;
BEGIN
  IF to_regclass('cron.job') IS NOT NULL
     AND to_regprocedure('cron.alter_job(bigint,text,text,text,text,boolean)') IS NOT NULL THEN
    FOR v_pair IN
      SELECT * FROM (VALUES
        ('sp_prune_hand_history_10m',                  '30 seconds'),
        ('ca-promo-profit-hourly-sweep',               '4-59/10 * * * *'),
        ('ca-hand-fact-projection-receipts-retention', '2-57/5 * * * *')
      ) AS t(jobname, new_schedule)
    LOOP
      SELECT j.jobid INTO v_job_id
        FROM cron.job j
       WHERE j.jobname = v_pair.jobname
         AND j.active IS TRUE
       LIMIT 1;
      IF v_job_id IS NOT NULL THEN
        PERFORM cron.alter_job(v_job_id, schedule := v_pair.new_schedule);
      END IF;
    END LOOP;
  END IF;
END
$alter$;

COMMIT;
