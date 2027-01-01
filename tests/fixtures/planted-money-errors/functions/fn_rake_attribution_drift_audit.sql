CREATE OR REPLACE FUNCTION public.fn_rake_attribution_drift_audit(p_hours integer DEFAULT 24)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_n bigint := 0;
  v_chips numeric := 0;
  v_sample jsonb := '[]'::jsonb;
BEGIN
  SELECT count(*), COALESCE(SUM(difference), 0),
         COALESCE(jsonb_agg(jsonb_build_object('hand', hand_id, 'rake', rake_amount,
                                               'allocated', allocated, 'diff', difference)), '[]'::jsonb)
    INTO v_n, v_chips, v_sample
    FROM (SELECT * FROM public.fn_rake_attribution_drift(p_hours) LIMIT 25) d;

  IF v_n > 0 THEN
    INSERT INTO public.financial_alerts (severity, source, message, context)
    VALUES ('critical', 'fn_rake_attribution_drift_audit',
            'RAKE_ALLOCATION_MISMATCH (db-side watchdog): ' || v_n ||
              ' weighted hand(s) in the last ' || p_hours || 'h whose per-player ledger does not ' ||
              'sum to the rake collected (net ' || round(v_chips, 2) || ' chips). The allocator ' ||
              'guarantees this by construction, so a hit means a lost ledger write or disagreeing code.',
            jsonb_build_object('hours', p_hours, 'hands', v_n,
                               'net_chips', round(v_chips, 2), 'sample', v_sample));
  END IF;

  RETURN jsonb_build_object('hours', p_hours, 'drift_hands', v_n, 'net_chips', round(v_chips, 2));
END $function$
