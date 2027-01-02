-- The 5 PM Mystery Bounty invitation is retired: 20261228153507 sends it at
-- 3:31 PM Chicago, under the job mystery-bounty-invite-330pm. The old job had
-- been answering nothing since, because the function works at 3 PM only.
-- LOCKS: none. No function or table changes.
--
-- @live-proof: SELECT NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'mystery-bounty-invite-5pm')

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $retire$
BEGIN
  IF to_regclass('cron.job') IS NULL THEN RETURN; END IF;
  PERFORM cron.unschedule(j.jobid) FROM cron.job j WHERE j.jobname = 'mystery-bounty-invite-5pm';
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'mystery-bounty-invite-5pm') THEN
    RAISE EXCEPTION 'mystery-bounty-invite-5pm is still scheduled';
  END IF;
END
$retire$;

COMMIT;
