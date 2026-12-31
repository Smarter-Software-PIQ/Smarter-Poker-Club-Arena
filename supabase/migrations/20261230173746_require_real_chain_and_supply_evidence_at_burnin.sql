-- @replaces-md5: public.fn_ca_midway_burnin_gate(integer)=07d300acabc5156ed66c585d8952c8ae
-- @live-proof: position('v_chain.checked > 0' in pg_get_functiondef('public.fn_ca_midway_burnin_gate(integer)'::regprocedure)) > 0
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';
CREATE OR REPLACE FUNCTION public.fn_ca_midway_burnin_gate(p_hours integer DEFAULT 24)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
 SET work_mem TO '64MB'
AS $function$
DECLARE
  v_since timestamptz := now() - make_interval(hours => GREATEST(p_hours, 1));
  c_open_criticals integer; c_new_criticals integer; c_unresolved_unknown integer;
  c_suspense_rows integer; c_suspense_chips numeric;
  c_write_failures integer; c_mint_incidents integer;
  c_failed_settlements integer; c_stuck_settlements integer;
  v_chain record; c_guards_missing integer; c_rpc_drift integer;
  v_supply record; v_checks jsonb; v_pass boolean;
  v_settled_by timestamptz; v_open_before bigint;
  v_horizon timestamptz; v_before timestamptz; v_prev jsonb; v_proof jsonb;
  v_open uuid[] := '{}';
BEGIN
  SELECT count(*) FILTER (WHERE status <> 'resolved' AND severity = 'critical'),
         count(*) FILTER (WHERE severity = 'critical' AND detected_at > v_since),
         count(*) FILTER (WHERE status <> 'resolved' AND classification = 'unknown' AND severity <> 'info')
    INTO c_open_criticals, c_new_criticals, c_unresolved_unknown
    FROM public.ca_drift_incidents;

  SELECT count(*), COALESCE(sum(CASE WHEN to_type = 'settlement_suspense' THEN amount ELSE -amount END),0) INTO c_suspense_rows, c_suspense_chips
    FROM public.chip_ledger
   WHERE (from_type='settlement_suspense' OR to_type='settlement_suspense')
     AND created_at > GREATEST(v_since, '2026-08-31 19:01:00+00'::timestamptz);

  SELECT count(*) INTO c_write_failures FROM public.ca_ledger_write_failures WHERE occurred_at > v_since;

  SELECT count(*) INTO c_mint_incidents FROM public.ca_drift_incidents
   WHERE dedupe_key LIKE 'tourney-cashout-blocked:%' AND detected_at > v_since AND status <> 'resolved';

  /* THE GATE COUNTS SETTLEMENTS WITHOUT READING THE TABLE (2026-10-11).
     The FILTER below reads the heap of every row updated in the window
     (about 1.2 million in 24 h, 47 s; the cron timed out 8 of 24 runs). Both
     counts only ever count NON-final rows. One statement, so one snapshot:
     rows updated in (since, now - 10 min] minus the 'final' rows in the same
     range, two index-only scans (idx_ca_settlements_updated_at and the partial
     idx_ca_settlements_final_updated_at). When that is 0, no row old enough
     to be stuck is non-final, so stuck is exactly 0 and failed is exactly the
     failed rows updated in the last 10 minutes. Otherwise the original exact
     query runs. */
  /* THE GATE READS ONLY THE NEW HOUR (2026-10-12). The two counts above
     were index-only in name only: the pages of the last day are rarely
     all-visible (pruned pages are refilled) and each settlement transition
     leaves a dead entry in idx_ca_settlements_updated_at, so one hour cost
     278,829 heap fetches and the cron crept back to 74 s of its 120 s.
     'final' is terminal and every other transition stamps updated_at :=
     now(), so the non-final rows of a range read with no writer still open
     inside it can only shrink. Each run stores them as a proof (from,
     before, open ids) in its ca_gate_runs row; the next run re-reads the
     open ids by primary key and only the rows dated since. The proof ends at
     the horizon: 10 minutes ago, or the start of the oldest open client
     transaction if earlier. fn_ca_burnin_gate_tick reads pg_stat_activity
     before this snapshot and the reading is held for the transaction, so
     nothing can commit between the two. No usable proof means the whole
     window is read once. Failed and stuck keep their exact meaning. */
  v_settled_by := now() - interval '10 minutes';
  v_horizon := LEAST(v_settled_by,
                     COALESCE((SELECT min(a.xact_start)
                                 FROM pg_catalog.pg_stat_activity a
                                WHERE a.backend_type = 'client backend'
                                  AND a.pid <> pg_backend_pid()
                                  AND a.xact_start IS NOT NULL),
                              'infinity'::timestamptz));
  SELECT r.result->'checks'->'no_failed_or_stuck_settlements'->'proof'
    INTO v_prev
    FROM public.ca_gate_runs r
   ORDER BY r.run_at DESC
   LIMIT 1;
  v_before := (v_prev->>'before')::timestamptz;
  IF v_prev IS NULL OR jsonb_typeof(v_prev->'open') IS DISTINCT FROM 'array'
     OR (v_prev->>'from')::timestamptz IS NULL
     OR (v_prev->>'from')::timestamptz > v_since
     OR v_before IS NULL OR v_before <= v_since OR v_before > now() THEN
    v_before := v_since;
    v_open := '{}';
  ELSE
    SELECT COALESCE(array_agg(s.id), '{}') INTO v_open
      FROM public.ca_settlements s
     WHERE s.id IN (SELECT o.v::uuid FROM jsonb_array_elements_text(v_prev->'open') AS o(v))
       AND s.state <> 'final'
       AND s.updated_at > v_since AND s.updated_at < v_before;
  END IF;

  IF v_horizon > v_before THEN
    SELECT (SELECT count(*) FROM public.ca_settlements
             WHERE updated_at >= v_before AND updated_at > v_since AND updated_at < v_horizon)
         - (SELECT count(*) FROM public.ca_settlements
             WHERE state = 'final'
               AND updated_at >= v_before AND updated_at > v_since AND updated_at < v_horizon)
      INTO v_open_before;
    IF v_open_before <> 0 THEN
      SELECT v_open || COALESCE(array_agg(s.id), '{}') INTO v_open
        FROM public.ca_settlements s
       WHERE s.updated_at >= v_before AND s.updated_at > v_since AND s.updated_at < v_horizon
         AND s.state <> 'final';
    END IF;
    v_before := v_horizon;
  END IF;

  SELECT count(*) FILTER (WHERE s.state = 'failed'),
         count(*) FILTER (WHERE s.state NOT IN ('final','failed') AND s.updated_at < now() - interval '10 minutes')
    INTO c_failed_settlements, c_stuck_settlements
    FROM public.ca_settlements s
   WHERE s.id = ANY (v_open) AND s.updated_at > v_since AND s.updated_at < v_before;
  SELECT c_failed_settlements + count(*) FILTER (WHERE s.state = 'failed'),
         c_stuck_settlements + count(*) FILTER (WHERE s.state NOT IN ('final','failed') AND s.updated_at < now() - interval '10 minutes')
    INTO c_failed_settlements, c_stuck_settlements
    FROM public.ca_settlements s
   WHERE s.updated_at >= v_before AND s.updated_at > v_since;

  IF cardinality(v_open) <= 1000 THEN
    v_proof := jsonb_build_object('from', v_since, 'before', v_before, 'open', to_jsonb(v_open));
  END IF;

  SELECT * INTO v_chain FROM public.fn_ca_verify_ledger_chain(50000);

  SELECT count(*) INTO c_guards_missing FROM (
    SELECT g.id FROM public.ca_guard_inventory g WHERE g.active
    EXCEPT SELECT g2.id FROM public.ca_guard_inventory g2 WHERE g2.active AND (
      (g2.kind='trigger'     AND EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgname=g2.object_a AND NOT t.tgisinternal)) OR
      (g2.kind='cron'        AND EXISTS (SELECT 1 FROM cron.job j WHERE j.jobname=g2.object_a AND j.active)) OR
      (g2.kind='function'    AND EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname=g2.object_a)) OR
      (g2.kind NOT IN ('trigger','cron','function'))
    )) miss;

  SELECT count(*) INTO c_rpc_drift FROM public.fn_ca_money_rpc_drift();

  SELECT s.unexplained, s.taken_at INTO v_supply
    FROM public.ca_supply_snapshots s ORDER BY s.taken_at DESC LIMIT 1;

  v_checks := jsonb_build_object(
    'no_open_critical_incidents',        jsonb_build_object('pass', c_open_criticals = 0, 'value', c_open_criticals),
    'no_new_criticals_in_window',        jsonb_build_object('pass', c_new_criticals = 0, 'value', c_new_criticals),
    'no_unresolved_unknowns',            jsonb_build_object('pass', c_unresolved_unknown = 0, 'value', c_unresolved_unknown),
    'zero_suspense_flow',                jsonb_build_object('pass', round(c_suspense_chips,2) = 0, 'rows', c_suspense_rows, 'chips', round(c_suspense_chips,2)),
    'zero_ledger_write_failures',        jsonb_build_object('pass', c_write_failures = 0, 'value', c_write_failures),
    'zero_blocked_tournament_mints',     jsonb_build_object('pass', c_mint_incidents = 0, 'value', c_mint_incidents),
    'no_failed_or_stuck_settlements',    jsonb_build_object('pass', c_failed_settlements = 0 AND c_stuck_settlements = 0, 'failed', c_failed_settlements, 'stuck', c_stuck_settlements, 'proof', v_proof),
    'ledger_chain_clean',                jsonb_build_object('pass', COALESCE(v_chain.checked > 0 AND v_chain.breaks = 0, false), 'checked', COALESCE(v_chain.checked,0), 'breaks', COALESCE(v_chain.breaks,0)),
    'all_structural_guards_present',     jsonb_build_object('pass', c_guards_missing = 0, 'missing', c_guards_missing),
    'no_unregistered_money_rpcs',        jsonb_build_object('pass', c_rpc_drift = 0, 'value', c_rpc_drift),
    'last_supply_snapshot_explained',    jsonb_build_object('pass', COALESCE(v_supply.taken_at BETWEEN now() - interval '2 hours' AND now() AND abs(v_supply.unexplained) <= 100, false), 'unexplained', round(v_supply.unexplained,2), 'taken_at', v_supply.taken_at),
    'play_chip_conservation_clean',      (SELECT jsonb_build_object(
         'pass', COALESCE(bool_and(COALESCE((fa.context->>'minted_games')::int,0) = 0
                              AND COALESCE((fa.context->>'destroyed_games')::int,0) = 0), true),
         'alerts_in_window', count(*))
       FROM public.financial_alerts fa
      WHERE fa.source IN ('fn_tournament_chip_conservation_check', 'fn_spin_chip_conservation_check')
        AND fa.created_at > v_since)
  );

  SELECT count(*) = 12 AND bool_and(COALESCE((v->'pass')::boolean,false)) INTO v_pass FROM jsonb_each(v_checks) AS e(k, v);

  RETURN jsonb_build_object(
    'gate', CASE WHEN v_pass THEN 'PASS - hardened accounting proven for this window' ELSE 'FAIL - do not restart Midway/Shark/JAQK yet' END,
    'pass', v_pass, 'window_hours', p_hours, 'since', v_since, 'checked_at', now(),
    'checks', v_checks);
END $function$;
REVOKE ALL ON FUNCTION public.fn_ca_midway_burnin_gate(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_midway_burnin_gate(integer) TO service_role;
-- @probe-exempt: public.fn_ca_midway_burnin_gate Production chain and settlement verification exceeds the installation time budget. Verified on the hourly read.
DO $declare$
BEGIN
  PERFORM public.fn_ca_declare_guard_redefinition('fn_ca_midway_burnin_gate', 'migration 20261230173746_require_real_chain_and_supply_evidence_at_burnin');
END $declare$;
COMMIT;
