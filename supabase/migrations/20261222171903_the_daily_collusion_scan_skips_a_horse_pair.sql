-- ═══════════════════════════════════════════════════════════════════════
-- 20261222171903_the_daily_collusion_scan_skips_a_horse_pair.sql
-- ═══════════════════════════════════════════════════════════════════════
-- TIER:         3
-- AUTHOR:       Claude (Horse ruling, 2026-12-22)
-- AFFECTS:      function public.fn_ca_collusion_scan(integer), one clause added to
--               its qualified pairs. No table, column, index, trigger, cron or
--               grant change. No row is written or closed. No chips move.
-- IRREVERSIBLE: no (rollback below)
--
-- OWNER RULING (Dan, 2026-12-22): "there can never be collusion if its against a
--   horse". A Horse is a house player.
--
-- WHAT WAS WRONG: the daily scan (cron ca-collusion-daily, 04:20 UTC) writes one
--   ca_collusion_signals row for every pair with a one-directional chip flow
--   (20 hands, 5,000 chips, 80% one way). It never asked who the players were.
--   Checked on production, read-only, 2026-12-22: of the 5,011 rows it wrote in
--   14 days, 5,007 were between two Horses and 4 named a person and a Horse.
--   None was between two people. Those rows feed the integrity review queue.
--
-- WHAT CHANGES: a pair that includes a Horse no longer qualifies. Thresholds,
--   columns, the insert target and the reporting contract are untouched.
--   ca_detector_registry still holds fn_ca_collusion_scan at 'retired', so the
--   incident loop stays skipped. Rows already written stay as history.
--   20261222170143 does the same for collusion_tracking and anti_cheat_flags.
--
-- COST: the new clause runs on the pairs that already passed the three
--   thresholds (3,157 on the 7-day window measured by 20261110234905), one
--   primary-key lookup each. The probe below runs the function on an empty
--   window (0 days), so it reads no transfer rows at install.
--
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_collusion_scan(integer)'::regprocedure)) = 'fa74caeb2eb4e6c6f35bcd6cdf14ce36'
--
-- ROLLBACK (a new migration, one BEGIN/COMMIT): remove the clause marked
--   A_HORSE_PAIR_IS_NEVER_A_COLLUSION_SIGNAL_20261222 by the same anchored edit,
--   restoring md5 41c09223092dc82931bd5bf7ef17fd8e.
-- ═══════════════════════════════════════════════════════════════════════

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

DO $pre$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_collusion_scan(integer)'::regprocedure))
     IS DISTINCT FROM '41c09223092dc82931bd5bf7ef17fd8e' THEN
    RAISE EXCEPTION 'pre-flight failed: fn_ca_collusion_scan changed since it was read';
  END IF;
END
$pre$;

DO $skip_horse_pairs$
DECLARE
  s text;
  n text;
  k integer;
  c_sig constant text := 'public.fn_ca_collusion_scan(integer)';
  c_old constant text :=
'     WHERE hands_together >= 20
       AND abs(net_to_ua) >= 5000
       AND abs(net_to_ua) / NULLIF(gross_flow, 0) > 0.8
  ),';
  c_new constant text :=
'     WHERE hands_together >= 20
       AND abs(net_to_ua) >= 5000
       AND abs(net_to_ua) / NULLIF(gross_flow, 0) > 0.8
       -- A_HORSE_PAIR_IS_NEVER_A_COLLUSION_SIGNAL_20261222: a Horse is a house
       -- player. Chips won from one, or lost to one, are poker, not a signal.
       AND NOT EXISTS (SELECT 1 FROM public.profiles h
                        WHERE h.id IN (pairflow.ua, pairflow.ub) AND h.is_horse)
  ),';
BEGIN
  s := pg_get_functiondef(c_sig::regprocedure);
  k := (length(s) - length(replace(s, c_old, ''))) / length(c_old);
  IF k IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'anchor failed: the qualified pairs clause was found % times in %', k, c_sig;
  END IF;
  n := replace(s, c_old, c_new);
  EXECUTE n;
END
$skip_horse_pairs$;

DO $post$
DECLARE
  d text := pg_get_functiondef('public.fn_ca_collusion_scan(integer)'::regprocedure);
BEGIN
  IF md5(d) IS DISTINCT FROM 'fa74caeb2eb4e6c6f35bcd6cdf14ce36' THEN
    RAISE EXCEPTION 'post-image mismatch: fn_ca_collusion_scan';
  END IF;
  IF position('A_HORSE_PAIR_IS_NEVER_A_COLLUSION_SIGNAL_20261222' IN d) = 0
     OR position('h.id IN (pairflow.ua, pairflow.ub) AND h.is_horse' IN d) = 0 THEN
    RAISE EXCEPTION 'post-apply failed: the daily scan still qualifies a pair that includes a Horse';
  END IF;
END
$post$;

-- The probe follows every statement that names the function's text.
-- @probe-for: public.fn_ca_collusion_scan
DO $probe$
BEGIN
  PERFORM public.fn_ca_collusion_scan(0);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
