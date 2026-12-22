-- @live-proof: (SELECT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'tourney_payout_sweep_detect_daily' AND schedule = '11 6 * * *' AND active))
--
-- Stagger `tourney_payout_sweep_detect_daily` out of the 02:30-03:00 UTC Prime Time peak.
--
-- Root cause (2026-12-22 02:46 UTC `fn_ca_hand_gap_watch` incident `4345e404`):
--   `tourney_payout_sweep_detect_daily` ran at `31 2 * * *` (02:31 UTC) - 1 minute
--   after Prime Time Free Buy (392 re-entry players) launched on top of Nightly 35K
--   (661 re-entry players), burning 16.6 s of full-tournament sweep I/O directly inside
--   the 02:30-02:56 UTC hand-gap cliff on Supabase 2XL storage.
--   Moving this daily sweep to `11 6 * * *` (06:11 UTC / 12:11 AM Chicago) keeps daily
--   coverage intact while staying completely outside Prime Time and well outside the
--   04:00-04:05 America/Chicago engine maintenance window.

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
  WHERE jobname = 'tourney_payout_sweep_detect_daily'
  LIMIT 1;
  IF v_jobid IS NOT NULL THEN
    PERFORM cron.alter_job(v_jobid, schedule := '11 6 * * *');
  END IF;
END
$$;

COMMIT;
