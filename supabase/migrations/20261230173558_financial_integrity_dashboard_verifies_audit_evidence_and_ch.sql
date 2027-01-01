-- Only aggregate counts are available to global reviewers. Never return hand samples.
-- @replaces-md5: public.fn_rake_bbj_audit(integer)=3ec18821cf4e70d701d2527e5f2d7a9a
-- @replaces-md5: public.fn_ca_gate_panel()=afb1a845a440e4851daf85433859bf7e
-- @live-proof: position('incomplete rake audit evidence' in pg_get_functiondef('public.fn_rake_bbj_audit(integer)'::regprocedure)) > 0 AND position('ca_fee_audit_latest' in pg_get_functiondef('public.fn_ca_gate_panel()'::regprocedure)) > 0 AND to_regclass('smarter_private.ca_fee_audit_latest') IS NOT NULL
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

CREATE TABLE smarter_private.ca_fee_audit_latest (
  singleton boolean PRIMARY KEY CHECK (singleton),
  checked_at timestamptz NOT NULL,
  counts jsonb NOT NULL CHECK (jsonb_typeof(counts) = 'object')
);
ALTER TABLE smarter_private.ca_fee_audit_latest ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE smarter_private.ca_fee_audit_latest FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_rake_bbj_audit(p_hours integer DEFAULT 2)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_rows jsonb;
  v_counts jsonb;
  v_n integer;
  v_total bigint;
  v_money bigint;
  v_meter jsonb;
  v_cleared integer := 0;
BEGIN
  IF p_hours IS NULL OR p_hours < 1 THEN
    RAISE EXCEPTION 'invalid audit window';
  END IF;
  IF NOT EXISTS (SELECT FROM public.ca_rake_rules
                 WHERE id = 1 AND bbj_min_players_dealt > 0
                   AND bbj_ineligible_variants IS NOT NULL
                   AND array_position(bbj_ineligible_variants, NULL) IS NULL) THEN
    RAISE EXCEPTION 'missing jackpot eligibility rules';
  END IF;
  SELECT count(*), jsonb_object_agg(check_name, violations),
         COALESCE(jsonb_object_agg(check_name, jsonb_build_object('n', violations, 'sample', detail)), '{}'::jsonb),
         COALESCE(SUM(violations), 0),
         COALESCE(SUM(violations) FILTER (WHERE check_name IN
           ('I3_deductions_exceed_pot','I5_drop_not_banked_to_pool','I7_raked_hand_never_banked')), 0)
    INTO v_n, v_counts, v_rows, v_total, v_money
    FROM public.fn_rake_bbj_invariants(p_hours);

  -- A truncated result, duplicate key or null count cannot clear an alert.
  IF v_n <> 9 OR NOT (v_counts ?& ARRAY['I1_drop_under_3_dealt',
    'I2_drop_on_ineligible_variant',
    'I3_deductions_exceed_pot',
    'I4_eligible_flop_no_drop',
    'I5_drop_not_banked_to_pool',
    'I6_ledger_not_reconciled',
    'I7_raked_hand_never_banked',
    'I8_rake_banked_late',
    'I9_rake_owed_by_a_pending_envelope'])
     OR EXISTS (SELECT FROM jsonb_each_text(v_counts) e WHERE e.value IS NULL OR e.value::bigint < 0)
  THEN
    RAISE EXCEPTION 'incomplete rake audit evidence';
  END IF;

  IF p_hours = 2 THEN
    INSERT INTO smarter_private.ca_fee_audit_latest AS a (singleton, checked_at, counts)
    VALUES (true, now(), v_counts)
    ON CONFLICT (singleton) DO UPDATE SET checked_at = excluded.checked_at, counts = excluded.counts
      WHERE a.checked_at < excluded.checked_at;
    IF NOT FOUND THEN RAISE EXCEPTION 'superseded rake audit'; END IF;
  END IF;

  IF v_total > 0 THEN
    INSERT INTO public.financial_alerts (severity, source, message, context)
    VALUES (CASE WHEN v_money > 0 THEN 'critical' ELSE 'warning' END,
            'fn_rake_bbj_audit',
            'RAKE_BBJ_INVARIANT_VIOLATION: ' || v_total ||
              ' violation(s) in the last ' || p_hours || 'h. The collection law is: drop on every ' ||
              'flop with 3+ dealt; deductions never exceed the pot; every fee banked and attributed.',
            v_rows);
  ELSIF p_hours = 2 THEN
    /* THE NET IS EXPECTED TO FIND NOTHING (10.11 rule 5, added 2026-09-07).
       This raised alerts and could not close one. 24 criticals were open when
       that was noticed, oldest 2026-08-31, every one of them
       I7_raked_hand_never_banked - rake the engine took from a pot and did not
       survive to bank, which fn_rake_repair_unbanked recovers. The invariants
       had been clean for 21 hours and the list still read critical.
       A clean window resolves what this source raised before it. */
    UPDATE public.financial_alerts fa
       SET resolved = true,
           resolved_at = now(),
           resolution = format(
             'Cleared by fn_rake_bbj_audit: every rake/BBJ invariant returned zero over the last %sh, so the condition this alert reported no longer holds. The rake of every accepted cash hand is owed by its post-commit envelope and banked by fn_ca_process_hand_post_commit_obligations; no job banks it afterwards, so if this class returns a new alert is raised rather than this one staying open.',
             p_hours)
     WHERE fa.source = 'fn_rake_bbj_audit'
       AND fa.resolved IS NOT TRUE
       AND fa.created_at < now();
    GET DIAGNOSTICS v_cleared = ROW_COUNT;
  END IF;

  BEGIN
    v_meter := public.fn_bbj_meter_read_moved_pools();
  EXCEPTION
    WHEN SQLSTATE '40P01' OR SQLSTATE '40001' OR SQLSTATE '55P03' OR SQLSTATE '57014' THEN
      RAISE;
    WHEN OTHERS THEN
      v_meter := jsonb_build_object('error', SQLERRM);
  END;

  RETURN jsonb_build_object('checked_hours', p_hours, 'violations', v_total,
                            'money_violations', v_money, 'alerts_cleared', v_cleared,
                            'detail', v_rows, 'meter', v_meter);
END $function$;
REVOKE ALL ON FUNCTION public.fn_rake_bbj_audit(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_rake_bbj_audit(integer) TO service_role;



CREATE OR REPLACE FUNCTION public.fn_ca_gate_panel()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_service boolean := COALESCE(auth.role(), '') = 'service_role';
  v_global boolean;
BEGIN
  IF public.fn_ca_can_view_drift_console() IS NOT TRUE THEN
    RAISE EXCEPTION 'drift console reviewer required' USING ERRCODE = '42501';
  END IF;

  v_global := v_service
    OR COALESCE(public.fn_is_platform_admin(), false)
    OR EXISTS (
      SELECT 1
        FROM public.ca_incident_recipients r
       WHERE r.user_id = v_uid
         AND r.active
         AND r.scope IN ('platform', 'financial_ops', 'technical')
    );
  IF NOT v_global THEN RETURN NULL; END IF;

  RETURN jsonb_build_object(
    'fee_audit', (SELECT jsonb_build_object('checked_at', checked_at, 'counts', counts)
                    FROM smarter_private.ca_fee_audit_latest WHERE singleton),
    'overdue_criticals', (SELECT count(*) FROM public.ca_drift_incidents
                          WHERE status <> 'resolved' AND severity = 'critical' AND deadline_at < now()),
    'gate', (
      SELECT to_jsonb(g)
        FROM (
          SELECT run_at, pass, window_hours, failing, result
            FROM public.ca_gate_runs
           ORDER BY run_at DESC
           LIMIT 1
        ) g
    ),
    'supply_series', (
      SELECT COALESCE(jsonb_agg(to_jsonb(s) ORDER BY s.taken_at), '[]'::jsonb)
        FROM (
          SELECT taken_at, round(unexplained, 2) AS unexplained,
                 round(total, 2) AS total, round(cert_wallets, 2) AS cert_wallets,
                 round(leaderboard_liability, 2) AS leaderboard_liability
            FROM public.ca_supply_snapshots
           WHERE taken_at > now() - interval '24 hours'
           ORDER BY taken_at DESC
           LIMIT 48
        ) s
    ),
    'diamond_series', (
      SELECT COALESCE(jsonb_agg(to_jsonb(d) ORDER BY d.taken_at), '[]'::jsonb)
        FROM (
          SELECT taken_at, round(unexplained, 2) AS unexplained,
                 round(total, 2) AS total
            FROM public.ca_diamond_snapshots
           WHERE taken_at > now() - interval '24 hours'
           ORDER BY taken_at DESC
           LIMIT 48
        ) d
    ),
    'open_counts', (
      SELECT jsonb_object_agg(severity, n)
        FROM (
          SELECT severity, count(*) AS n
            FROM public.ca_drift_incidents
           WHERE status <> 'resolved'
           GROUP BY severity
        ) c
    ),
    'generated_at', now()
  );
END
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_gate_panel() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_gate_panel() TO authenticated, service_role;

-- @probe-exempt: public.fn_rake_bbj_audit Full hourly audit writes alerts and invokes the pool meter beyond the migration time budget. Covered by isolated PostgreSQL tests.
-- @probe-for: public.fn_ca_gate_panel
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claim.role','service_role',true);
  IF (public.fn_ca_gate_panel() ? 'fee_audit') IS NOT TRUE THEN
    RAISE EXCEPTION 'missing fee coverage';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
COMMIT;
