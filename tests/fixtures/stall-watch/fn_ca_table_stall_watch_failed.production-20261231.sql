CREATE OR REPLACE FUNCTION public.fn_ca_table_stall_watch_failed(p_now timestamp with time zone, p_error text, p_status integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE v_state smarter_private.ca_table_stall_watch_state%ROWTYPE; v_id bigint;
BEGIN
  SELECT * INTO v_state FROM smarter_private.ca_table_stall_watch_state WHERE singleton FOR UPDATE;
  v_state.first_failure_at := COALESCE(v_state.first_failure_at, p_now);
  IF v_state.blind_alert_id IS NULL AND COALESCE(v_state.last_ok_at, v_state.first_failure_at) < p_now - interval '2 minutes' THEN
    INSERT INTO public.operational_alert_events (source, event_key, alertname, status, severity, payload)
    VALUES ('ca-stall-watch', format('blind:%s', floor(extract(epoch FROM v_state.first_failure_at))), 'StallWatchBlind', 'firing', 'warning',
            jsonb_build_object('since', v_state.first_failure_at, 'last_ok_at', v_state.last_ok_at, 'error', left(p_error, 500), 'detected_at', p_now,
              'alert', jsonb_build_object('annotations', jsonb_build_object('summary', 'The 60-second table stall watch cannot read the engine: ' || left(p_error, 200)))))
    ON CONFLICT (source, event_key) DO NOTHING RETURNING id INTO v_id;
    v_state.blind_alert_id := v_id;
  END IF;
  UPDATE smarter_private.ca_table_stall_watch_state
     SET last_run_at = p_now, last_http_status = p_status, last_error = left(p_error, 500),
         first_failure_at = v_state.first_failure_at, blind_alert_id = v_state.blind_alert_id WHERE singleton;
  RETURN jsonb_build_object('error', p_error, 'status', p_status, 'blind_alert_id', v_state.blind_alert_id);
END;
$function$

