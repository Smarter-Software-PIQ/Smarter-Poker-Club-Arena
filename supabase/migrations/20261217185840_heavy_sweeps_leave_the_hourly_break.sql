-- 20261217185840_heavy_sweeps_leave_the_hourly_break
-- @live-proof: (SELECT count(*) = 5 FROM cron.job j WHERE j.active AND (j.jobname, j.schedule) IN (('union-integrity-sweep', '6 * * * *'), ('ca-ratchet-watch-hourly', '16 * * * *'), ('refresh-player-stats-hourly', '13 * * * *'), ('club-tournament-leaderboard-fold', '12,42 * * * *'), ('db-saturation-selftest', '48 * * * *')))
-- @rehearsal-schema-only-exempt: reschedules five existing pg_cron jobs with cron.alter_job; the schema-only rehearsal restores no cron.job rows, and production refuses a missing job by name
--
-- HEAVY SWEEPS LEAVE THE HOURLY BREAK (2026-12-17, Lane E of the 2XL swarm)
--
-- Incident: "Unintended Delay Between Hands" after the 2026-12-13 move from
-- Supabase 4XL to 2XL (32 GB RAM): the working set no longer fits in memory,
-- so a sweep's disk reads queue with the hand commits. The worst moment is the
-- hourly tournament break (:50-:05 UTC): every table pauses, resumes and posts
-- its add-ons at once. cron.job_run_details for the last 24 hours (avg / max):
--
--   union-integrity-sweep            :03       45.5 s / 136.7 s
--   club-tournament-leaderboard-fold :24,:54   24.4 s / 106.4 s
--   ca-ratchet-watch-hourly          :56       20.0 s /  56.4 s
--   refresh-player-stats-hourly      :51        3.3 s /  10.4 s
--   db-saturation-selftest           :26       15.2 s /  34.3 s, on the same
--     minute as ca-pay-backed-payout-shortfalls-hourly (24.1 s / 75.5 s) and
--     one minute before spin_unpaid_check
--
-- Changes (schedules only; no job's work changes):
--   union-integrity-sweep            3     -> 6    (just after the break)
--   ca-ratchet-watch-hourly          56    -> 16
--   refresh-player-stats-hourly      51    -> 13
--   club-tournament-leaderboard-fold 24,54 -> 12,42 (still every 30 minutes)
--   db-saturation-selftest           26    -> 48
-- The 9 heavy hourly audits now sit at :06 :09 :13 :16 :19 :27 :35 :40 :46:
-- strictly more than 2 minutes apart, none in :50-:05, and every heavy watch
-- at least 5 minutes from spin_unpaid_check (:27). docs/attestation/
-- cron-roster.tsv carries the same schedules (wave5c roster-sync law).
--
-- Hardening: tests/heavy-sweeps-leave-the-hourly-break.law.test.ts.

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

DO $leave_the_break$
DECLARE
  v_job_id bigint;
  v_pair record;
BEGIN
  IF to_regclass('cron.job') IS NOT NULL
     AND to_regprocedure('cron.alter_job(bigint,text,text,text,text,boolean)') IS NOT NULL THEN
    FOR v_pair IN
      SELECT * FROM (VALUES
        ('union-integrity-sweep',            '6 * * * *'),
        ('ca-ratchet-watch-hourly',          '16 * * * *'),
        ('refresh-player-stats-hourly',      '13 * * * *'),
        ('club-tournament-leaderboard-fold', '12,42 * * * *'),
        ('db-saturation-selftest',           '48 * * * *')
      ) AS t(jobname, new_schedule)
    LOOP
      v_job_id := NULL;
      SELECT j.jobid INTO v_job_id
        FROM cron.job j
       WHERE j.jobname = v_pair.jobname
       ORDER BY j.jobid
       LIMIT 1;
      IF v_job_id IS NULL THEN
        RAISE EXCEPTION 'cron job % is missing', v_pair.jobname;
      END IF;
      PERFORM cron.alter_job(v_job_id, schedule := v_pair.new_schedule);
    END LOOP;
  END IF;
END $leave_the_break$;

COMMIT;
