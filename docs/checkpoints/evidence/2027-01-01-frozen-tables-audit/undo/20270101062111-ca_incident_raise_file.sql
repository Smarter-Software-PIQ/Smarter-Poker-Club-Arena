CREATE OR REPLACE FUNCTION smarter_private.ca_incident_raise_file(p_id bigint)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  q smarter_private.ca_incident_raise_queue%ROWTYPE;
  v_alert uuid;
  v_resolved boolean;
  v_failing boolean;
BEGIN
  SELECT * INTO q FROM smarter_private.ca_incident_raise_queue x WHERE x.id = p_id AND x.filed_at IS NULL FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN RETURN NULL; END IF;
  UPDATE smarter_private.ca_incident_raise_queue x SET filed_at = clock_timestamp() WHERE x.id = p_id;
  BEGIN
    IF q.args ? 'inbox_alert' THEN
      -- The promo sweep: say only what is still so.
      SELECT EXISTS (SELECT 1 FROM public.ca_promo_profit_sweep_state s WHERE s.last_error IS NOT NULL) INTO v_failing;
      IF v_failing = (q.args #>> '{inbox_alert,status}' = 'firing') THEN
        PERFORM public.fn_record_operational_alert(
          q.args #>> '{inbox_alert,source}', q.args #>> '{inbox_alert,event_key}', q.args #>> '{inbox_alert,alertname}',
          q.args #>> '{inbox_alert,status}', q.args #>> '{inbox_alert,severity}',
          (q.args #> '{inbox_alert,payload}') || jsonb_build_object('target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca'));
      END IF;
      RETURN NULL;
    END IF;

    -- An incident closes when its alert does. One filed for an alert that is
    -- already resolved would stay open for good, so the alert is held still
    -- while it is asked; its own writer goes first.
    v_alert := CASE WHEN q.args ? 'alert_raised' THEN (q.args ->> 'alert_raised')::uuid
                    WHEN starts_with(q.args ->> 'p_source', 'financial_alerts:')
                     AND pg_input_is_valid(COALESCE(q.args #>> '{p_metadata,alert_id}', ''), 'uuid')
                      THEN (q.args #>> '{p_metadata,alert_id}')::uuid END;
    IF v_alert IS NOT NULL THEN
      SELECT a.resolved INTO v_resolved FROM public.financial_alerts a WHERE a.id = v_alert FOR SHARE NOWAIT;
      IF v_resolved THEN RETURN NULL; END IF;
    END IF;
    IF q.args ? 'alert_raised' THEN
      INSERT INTO smarter_private.ca_financial_alert_retry (id, severity, source, message, context, resolved)
      SELECT a.id, a.severity, a.source, a.message, a.context, a.resolved FROM public.financial_alerts a WHERE a.id = v_alert;
      DELETE FROM smarter_private.ca_financial_alert_retry x WHERE x.id = v_alert;
      RETURN NULL;
    END IF;
    RETURN public.fn_ca_raise_drift_incident(
      p_source => q.args ->> 'p_source',
      p_classification => q.args ->> 'p_classification',
      p_severity => q.args ->> 'p_severity',
      p_dedupe_key => q.args ->> 'p_dedupe_key',
      p_discrepancy => (q.args ->> 'p_discrepancy')::numeric,
      p_expected => (q.args ->> 'p_expected')::numeric,
      p_actual => (q.args ->> 'p_actual')::numeric,
      p_layer => q.args ->> 'p_layer',
      p_entity_type => q.args ->> 'p_entity_type',
      p_entity_id => (q.args ->> 'p_entity_id')::uuid,
      p_club_id => (q.args ->> 'p_club_id')::uuid,
      p_union_id => (q.args ->> 'p_union_id')::uuid,
      p_table_id => (q.args ->> 'p_table_id')::uuid,
      p_tournament_id => (q.args ->> 'p_tournament_id')::uuid,
      p_hand_id => (q.args ->> 'p_hand_id')::uuid,
      p_settlement_id => q.args ->> 'p_settlement_id',
      p_wallet_ids => CASE WHEN jsonb_typeof(q.args -> 'p_wallet_ids') = 'array' THEN ARRAY(SELECT jsonb_array_elements_text(q.args -> 'p_wallet_ids')::uuid) END,
      p_transaction_ids => CASE WHEN jsonb_typeof(q.args -> 'p_transaction_ids') = 'array' THEN ARRAY(SELECT jsonb_array_elements_text(q.args -> 'p_transaction_ids')::uuid) END,
      p_suspected_cause => q.args ->> 'p_suspected_cause',
      p_ledger_balanced => (q.args ->> 'p_ledger_balanced')::boolean,
      p_metadata => NULLIF(q.args -> 'p_metadata', 'null'::jsonb));
  EXCEPTION
    WHEN lock_not_available OR deadlock_detected THEN
      INSERT INTO smarter_private.ca_incident_raise_queue (args) VALUES (q.args);
    WHEN OTHERS THEN
      RAISE WARNING 'queued finding % was not filed: %', p_id, SQLERRM;
      INSERT INTO public.ca_incident_file_failures (source, dedupe_key, classification, severity, discrepancy, sqlstate, message)
      VALUES ('ca_incident_raise_file', 'queue:' || p_id, 'unknown', 'warning', 0, SQLSTATE, left(SQLERRM, 1000));
  END;
  RETURN NULL;
END;
$function$;
