CREATE OR REPLACE FUNCTION public.fn_cash_rake_from_snapshot(p_pot numeric, p_dealt integer, p_saw_flop boolean, p_policy jsonb)
 RETURNS numeric
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_pct numeric; v_cap numeric; v_rung jsonb;
BEGIN
  IF p_policy->'cashPolicy'->>'version' IS DISTINCT FROM '1' THEN
    RAISE EXCEPTION 'Unknown Cash Rake Policy Version';
  END IF;
  v_pct := (p_policy->>'percent')::numeric;
  v_cap := (p_policy->>'cap')::numeric;
  IF v_pct IS NULL OR v_pct NOT BETWEEN 0 AND 100 OR v_cap IS NULL OR v_cap < 0
     OR v_cap IN ('NaN'::numeric,'Infinity'::numeric) THEN
    RAISE EXCEPTION 'Invalid Cash Rake Policy Snapshot';
  END IF;
  IF COALESCE(p_dealt,0)<=2 THEN v_pct:=LEAST(v_pct,5); END IF;
  SELECT x INTO v_rung FROM jsonb_array_elements(p_policy->'playerCountCaps') x
   WHERE (x->>'players')::integer<=p_dealt ORDER BY (x->>'players')::integer DESC LIMIT 1;
  IF v_rung IS NOT NULL THEN v_cap:=LEAST(v_cap,(v_rung->>'cap')::numeric); END IF;
  IF NOT COALESCE(p_saw_flop,false) AND COALESCE((p_policy->>'noFlopNoDrop')::boolean,true) THEN RETURN 0; END IF;
  RETURN LEAST(round(COALESCE(p_pot,0)*v_pct,0)/100,v_cap);
END $function$
