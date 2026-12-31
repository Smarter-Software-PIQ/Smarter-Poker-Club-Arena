-- The daily job checks the hash of the newest 100,000 journal rows. On 2026-12-28
-- and 2026-12-29 the journal grew by 100,283 and 103,906 rows, so the first few
-- thousand rows of a day were never checked by it. It now asks for every row of the
-- last 26 hours, and never fewer than before. Same job, same time, same check.
-- @live-proof: EXISTS (SELECT 1 FROM cron.job WHERE jobname='ca-ledger-chain-verify-daily' AND position('interval ''26 hours''' in command) > 0)
BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='8s';
DO $job$
DECLARE
  v_job cron.job%ROWTYPE;
  v_old constant text := 'public.fn_ca_verify_ledger_chain(100000)';
BEGIN
  SELECT * INTO v_job FROM cron.job WHERE jobname = 'ca-ledger-chain-verify-daily';
  IF NOT FOUND THEN
    -- A copy without schedules. In production the live proof above fails if the job was not changed.
    RAISE NOTICE 'ca-ledger-chain-verify-daily is not scheduled here';
    RETURN;
  END IF;
  IF position(v_old in v_job.command) = 0 THEN
    RAISE EXCEPTION 'ca-ledger-chain-verify-daily is not the command this change was written for';
  END IF;
  PERFORM cron.alter_job(v_job.jobid, command => replace(v_job.command, v_old,
    'public.fn_ca_verify_ledger_chain((SELECT GREATEST(100000, count(*)) FROM public.chip_ledger '
    || 'WHERE created_at > now() - interval ''26 hours''))'));
END $job$;
COMMIT;
