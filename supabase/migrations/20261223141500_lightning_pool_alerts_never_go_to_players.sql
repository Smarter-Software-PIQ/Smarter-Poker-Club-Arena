-- ═══════════════════════════════════════════════════════════════════════
-- 20261223141500_lightning_pool_alerts_never_go_to_players.sql
-- ═══════════════════════════════════════════════════════════════════════
-- TIER:         3
-- AUTHOR:       Claude (owner ruling, 2026-12-23)
-- AFFECTS:      pg_cron job lightning-prime-time-live-alert-5m (removed). No table,
--               column, function, grant or row change. No chips move.
-- IRREVERSIBLE: no (rollback below)
--
-- OWNER RULING (Dan, 2026-12-23): "remove any thing that displays any thing about
--   lightning pools. that was an internal thing, and not a forward facing prompt
--   for users. remove it completly."
--
-- WHAT IT STOPS: the job sent players a notification twice a day ("Lightning Prime
--   Time Is Live" / "Lightning Peak Is Live") whose body is each pool's player and
--   table count. The client's switches for it are removed in the same change, so a
--   player would otherwise keep receiving an alert with no way to turn it off.
--
-- WHAT IT LEAVES ALONE: the games, their schedule and their targets; the internal
--   check, report and digest jobs; the sender function, which nothing now calls;
--   and the read and preference functions, which clients still open on the previous
--   build call until they reload.
--
-- @live-proof: NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'lightning-prime-time-live-alert-5m')
--
-- ROLLBACK (a new migration): cron.schedule the job again at */5 14-17,21-23 * * *
--   with SELECT public.fn_lightning_prime_time_alert_send().
-- ═══════════════════════════════════════════════════════════════════════

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

DO $retire$
BEGIN
  IF to_regclass('cron.job') IS NULL THEN
    RETURN;
  END IF;
  PERFORM cron.unschedule(j.jobid)
     FROM cron.job j
    WHERE j.jobname = 'lightning-prime-time-live-alert-5m';
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'lightning-prime-time-live-alert-5m') THEN
    RAISE EXCEPTION 'lightning-prime-time-live-alert-5m is still scheduled';
  END IF;
END
$retire$;

COMMIT;
