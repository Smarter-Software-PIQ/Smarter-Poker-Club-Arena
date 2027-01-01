-- 20261230232840_the_monday_payout_runs_every_minute_and_never_freezes_the_sc.sql
--
-- THE MONDAY PAYOUT RUNS EVERY MINUTE, AND A WEEKLY JOB NEVER FREEZES THE SCHEDULER.
--
-- 1. THE CADENCE. The payout runner pays ONE unit a tick: one round of one
--    union or standalone club. On Monday 2026-12-28 it ran every minute and
--    paid 10 books in 30 ticks, 4:06 to 4:35 AM Chicago; preparation
--    (weekly-prep-shard-0..3, about 45 s of work a tick each) also ran every
--    minute, 2:32 to 2:59 AM. On 2026-12-29 migrations 20261229141500 and
--    20261229191500 cut all five to one tick in four to stay under 26 job
--    starts a minute. No Monday has run on that schedule. On it, the January 4
--    plan as it stood on December 30 (the union and 23 clubs, 72 paid ticks)
--    would book at 4:06 AM and pay the union's players near 7:20 AM, and the
--    preparation of December 28 would have needed until about 4:20 AM.
--    Now: the runner every minute; the shards every minute that has room under
--    the same ceiling (59, 54, 50 and 44 of 60). The ceiling is unchanged and
--    still holds: 25 at the busiest minute, tests/todo12-ops-perf-cron-storage-20261229.law.test.ts.
--
-- 2. THE FREEZE. The "job startup timeout" rows of 2026-12-28 2:12 to 2:48 AM
--    were not a shortage of slots (at most 24 of 32 were in use). pg_cron runs
--    from one process. A command of two statements that sends a NOTICE makes
--    it collect the first result and then wait, blocked, for the last one, so
--    nothing else starts or is recorded, and a connection still opening is
--    failed after ten seconds. jobs 272 and 564 did that 17 times, up to 261 s.
--    Reproduced on PostgreSQL 17 with pg_cron: a 24 s gap with the command as
--    it was, 2 s with this change.
--    Now: the weekly commands that set session options first also set
--    client_min_messages to error for their own connection. Nothing reads
--    those notices; warnings still reach the server log, and an error still
--    fails the run and is recorded.
--
-- No job is added or removed, no function, table, balance or grant is touched.
--
-- @live-proof: (SELECT count(*) = 5 FROM cron.job j WHERE j.active AND (j.jobname, j.schedule) IN (('weekly-payout-rounds', '* * * * 1,2'), ('weekly-prep-shard-0', '0-11,13-59 6-23 * * 1'), ('weekly-prep-shard-1', '0-3,5-7,9-11,13-23,25-43,45-47,49-59 6-23 * * 1'), ('weekly-prep-shard-2', '0-3,5-7,9-11,13-15,17-19,21-23,25-36,38-43,45-47,49-51,53-59 6-23 * * 1'), ('weekly-prep-shard-3', '0-3,5-6,9-11,13-15,17,21-23,25-27,29-31,33,35-36,38-43,45-47,49-51,53-59 6-23 * * 1')))
-- @live-proof: (SELECT count(*) = 7 AND bool_and(starts_with(j.command, 'SELECT set_config(''client_min_messages'',''error'',false),')) FROM cron.job j WHERE j.active AND j.jobname IN ('union-weekly-rakeback-close', 'weekly-union-books', 'weekly-payout-rounds', 'weekly-payout-owner-updates', 'agent-weekly-statements', 'weekly-close-blocker-watch', 'weekly-close-check'))

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

DO $monday_cadence$
DECLARE
  v_pair record;
  v_job_id bigint;
BEGIN
  -- A schema-only copy has no jobs; production has all of them.
  IF to_regnamespace('cron') IS NULL OR NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'weekly-payout-rounds') THEN
    RETURN;
  END IF;
  FOR v_pair IN
    SELECT *
      FROM (VALUES
        ('weekly-payout-rounds', '* * * * 1,2'),
        ('weekly-prep-shard-0', '0-11,13-59 6-23 * * 1'),
        ('weekly-prep-shard-1', '0-3,5-7,9-11,13-23,25-43,45-47,49-59 6-23 * * 1'),
        ('weekly-prep-shard-2', '0-3,5-7,9-11,13-15,17-19,21-23,25-36,38-43,45-47,49-51,53-59 6-23 * * 1'),
        ('weekly-prep-shard-3', '0-3,5-6,9-11,13-15,17,21-23,25-27,29-31,33,35-36,38-43,45-47,49-51,53-59 6-23 * * 1')
      ) AS t(job_name, new_schedule)
  LOOP
    SELECT j.jobid INTO STRICT v_job_id FROM cron.job j WHERE j.jobname = v_pair.job_name AND j.active;
    PERFORM cron.alter_job(v_job_id, schedule := v_pair.new_schedule);
  END LOOP;
END
$monday_cadence$;

DO $quiet_commands$
DECLARE
  c_old constant text := 'SELECT set_config(''statement_timeout'',';
  c_new constant text := 'SELECT set_config(''client_min_messages'',''error'',false),set_config(''statement_timeout'',';
  v_name text;
  v_job_id bigint;
  v_command text;
BEGIN
  IF to_regnamespace('cron') IS NULL OR NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'weekly-payout-rounds') THEN
    RETURN;
  END IF;
  FOREACH v_name IN ARRAY ARRAY['union-weekly-rakeback-close', 'weekly-union-books', 'weekly-payout-rounds',
    'weekly-payout-owner-updates', 'agent-weekly-statements', 'weekly-close-blocker-watch', 'weekly-close-check'] LOOP
    SELECT j.jobid, j.command INTO STRICT v_job_id, v_command FROM cron.job j WHERE j.jobname = v_name AND j.active;
    IF starts_with(v_command, c_new) THEN
      CONTINUE;
    END IF;
    IF NOT starts_with(v_command, c_old) OR position('client_min_messages' IN v_command) > 0 THEN
      RAISE EXCEPTION 'WEEKLY_CRON_COMMAND_CHANGED: % no longer starts with its statement timeout', v_name USING ERRCODE = '55000';
    END IF;
    -- Only the front of the command changes; everything it runs is the same text.
    PERFORM cron.alter_job(v_job_id, command := c_new || substr(v_command, length(c_old) + 1));
  END LOOP;
END
$quiet_commands$;

COMMIT;
