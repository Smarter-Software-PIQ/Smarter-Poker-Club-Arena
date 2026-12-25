-- 20261211175214_orphaned_checks_watch_never_races_its_daily_cadence
--
-- Reserved by scripts/reserve-migration-version.sh on 2026-12-11 17:52:14 UTC.
--
-- WHAT WAS WRONG
--
-- ca-orphaned-checks-daily runs fn_ca_orphaned_checks_watch() once every 24
-- hours (18 6 * * *), while ca_detector_registry.auto_resolve_hours for
-- fn_ca_orphaned_checks_watch was seeded at 24 hours. On 2026-12-11 at
-- 06:18:00.203Z (23 ms past 24 hours from 2026-12-10 06:18:00.180Z),
-- ca-incident-escalation-tick (* * * * *) raced with ca-orphaned-checks-daily
-- and retired open incident 778d0d84 as aged_out_unverified ("no report for
-- 24h") at the exact second fn_ca_orphaned_checks_watch() ran and opened a
-- duplicate incident e1bedf07 under a new date-rotated key
-- ('orphaned-checks:2026-12-11'). Because fn_sp_daily_digest refuses to infer
-- verified closure from aged_out_unverified, the morning digest reported
-- "1 drift incidents are open past their deadline" / "Recorded Alert;
-- Assignment Unconfirmed". In addition, when fn_ca_orphaned_checks_watch()
-- closed its financial_alerts mirror on zero orphans, it left
-- financial_alerts.resolution NULL.
--
-- WHAT THIS CHANGES
--
-- 1. Sets ca_detector_registry.auto_resolve_hours = 72 for
--    fn_ca_orphaned_checks_watch (3x its 24-hour daily cron cadence, matching
--    the registry's 3x inter-arrival rule) so a live multi-day orphan never
--    races with the 1-minute escalation tick at 24h.
-- 2. Uses a single stable dedupe_key ('orphaned-checks') instead of
--    'orphaned-checks:' || CURRENT_DATE::text in fn_ca_orphaned_checks_watch().
-- 3. Populates financial_alerts.resolution when fn_ca_orphaned_checks_watch()
--    closes its mirror on zero orphans.
-- No chips, balances, or unrelated functions change.
--
-- @live-proof: EXISTS (SELECT 1 FROM public.ca_detector_registry WHERE source = 'fn_ca_orphaned_checks_watch' AND auto_resolve_hours = 72) AND md5(pg_get_functiondef('public.fn_ca_orphaned_checks_watch()'::regprocedure)) = '1fef33f6c7c2589afdce782bbdcfe386' AND position('''orphaned-checks''' IN pg_get_functiondef('public.fn_ca_orphaned_checks_watch()'::regprocedure)) > 0 AND position('CURRENT_DATE' IN pg_get_functiondef('public.fn_ca_orphaned_checks_watch()'::regprocedure)) = 0 AND position('resolution = COALESCE(resolution,' IN pg_get_functiondef('public.fn_ca_orphaned_checks_watch()'::regprocedure)) > 0 AND NOT EXISTS (SELECT 1 FROM public.fn_ca_orphaned_checks())

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

DO $$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_orphaned_checks_watch()'::regprocedure))
     IS DISTINCT FROM 'c9fa6dc23311081f1ef7128e3bba0071' THEN
    RAISE EXCEPTION 'ORPHANED_CHECKS_WATCH_PREIMAGE_DRIFT: live md5 is %',
      md5(pg_get_functiondef('public.fn_ca_orphaned_checks_watch()'::regprocedure));
  END IF;
END $$;

UPDATE public.ca_detector_registry
   SET auto_resolve_hours = 72,
       note = 'runs once daily at 06:18 UTC (18 6 * * *); 72h quiet window (3x daily cadence) so ca-incident-escalation-tick never retires an active multi-day orphan as aged_out_unverified at 24h',
       updated_at = now()
 WHERE source = 'fn_ca_orphaned_checks_watch';

CREATE OR REPLACE FUNCTION public.fn_ca_orphaned_checks_watch()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET lock_timeout TO '2s'
 SET statement_timeout TO '30s'
AS $function$
DECLARE v_n int; v_rows jsonb;
BEGIN
  SELECT count(*), jsonb_agg(jsonb_build_object('fn', o.proname, 'args', o.args))
    INTO v_n, v_rows
    FROM public.fn_ca_orphaned_checks() o;

  IF COALESCE(v_n,0) > 0 THEN
    -- Stable key (2026-12-11): one standing orphan condition is one incident
    -- across days rather than rotating by calendar date and racing 24h age-out.
    PERFORM public.fn_ca_raise_drift_incident(
      'fn_ca_orphaned_checks_watch', 'unknown', 'warning',
      'orphaned-checks',
      0, NULL, NULL, 'ledger', 'pg_proc',
      NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
      v_n || ' integrity check function(s) exist that nothing ever runs. '
        || 'Schedule them, add them to fn_ca_conservation_sweep, or exempt them '
        || 'with a reason in ca_check_sweep_exemptions. A check nobody runs '
        || 'reads as a check finding nothing.',
      false, jsonb_build_object('orphans', v_rows));
  END IF;
  -- A WATCH CLOSES WHAT IT OPENED (20261118155109 + 20261125163000 + 20261211175214):
  -- close both the drift incident and its financial_alerts mirror once
  -- re-measured 0, recording a non-empty resolution on both.
  -- Its own subtransaction: a refused close never costs the watch its answer.
  IF COALESCE(v_n,0) = 0 THEN
    BEGIN
      UPDATE public.ca_drift_incidents
         SET status = 'resolved', closure_basis = 'verified_remeasured', resolved_at = now(),
             root_cause = 'integrity check functions existed that nothing scheduled, swept or called; each has since been scheduled, called by another function, or exempted with its reason',
             correction_ref = 'verified: fn_ca_orphaned_checks() returns no function',
             resolution = 'every integrity check is scheduled, swept, called by another function, or exempt with its reason'
       WHERE source = 'fn_ca_orphaned_checks_watch' AND resolved_at IS NULL;
      UPDATE public.financial_alerts
         SET resolved = true,
             resolved_at = now(),
             resolution = COALESCE(resolution, 'Closed by fn_ca_orphaned_checks_watch: every integrity check is scheduled, swept, called by another function, or exempt with its reason')
       WHERE source = 'drift_incident:fn_ca_orphaned_checks_watch' AND NOT resolved;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'fn_ca_orphaned_checks_watch could not close its incidents: %', SQLERRM;
    END;
  END IF;
  RETURN COALESCE(v_n,0);
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_orphaned_checks_watch() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_orphaned_checks_watch() TO service_role;

-- @probe-exempt: public.fn_ca_orphaned_checks_watch zero-arg daily watch declares 30s statement_timeout (>12s install budget); verified by plpgsql_check and live-proof

COMMIT;
