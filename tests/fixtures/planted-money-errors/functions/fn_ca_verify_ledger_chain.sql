CREATE OR REPLACE FUNCTION public.fn_ca_verify_ledger_chain(p_last_n bigint DEFAULT 50000)
 RETURNS TABLE(checked bigint, breaks bigint, first_break_seq bigint)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  r RECORD;
  v_checked bigint := 0;
  v_breaks  bigint := 0;
  v_first   bigint := NULL;
  v_calc text;
BEGIN
  FOR r IN
    SELECT * FROM (
      SELECT * FROM public.chip_ledger
       WHERE chain_seq IS NOT NULL
       ORDER BY chain_seq DESC
       LIMIT p_last_n) t
    ORDER BY chain_seq ASC
  LOOP
    v_checked := v_checked + 1;
    v_calc := encode(extensions.digest(
      'v1'
      || '|' || r.chain_seq::text
      || '|' || COALESCE(r.epoch_id::text,'')
      || '|' || r.amount::text
      || '|' || r.from_type || ':' || COALESCE(r.from_entity_id::text,'')
      || '|' || r.to_type   || ':' || COALESCE(r.to_entity_id::text,'')
      || '|' || r.category
      || '|' || COALESCE(r.idempotency_key,'')
      || '|' || COALESCE(r.correlation_id::text,'')
      || '|' || r.created_at::text,
      'sha256'), 'hex');
    IF v_calc IS DISTINCT FROM r.row_hash THEN
      v_breaks := v_breaks + 1;
      v_first := COALESCE(v_first, r.chain_seq);
    END IF;
  END LOOP;

  IF v_breaks > 0 THEN
    PERFORM public.fn_ca_raise_drift_incident(
      'fn_ca_verify_ledger_chain', 'unauthorized_adjustment', 'critical',
      'ledger-chain-break:' || COALESCE(v_first, 0)::text,
      0, NULL, NULL, 'ledger', 'chip_ledger', NULL, NULL, NULL, NULL, NULL,
      NULL, NULL, NULL, NULL,
      'checksum verification found ' || v_breaks || ' altered row(s) starting at seq ' || v_first,
      false, jsonb_build_object('breaks', v_breaks, 'first_break_seq', v_first));
  END IF;

  checked := v_checked; breaks := v_breaks; first_break_seq := v_first;
  RETURN NEXT;
END $function$
