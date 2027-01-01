CREATE OR REPLACE FUNCTION smarter_private.ca_owner_alert_trial_watch(p_source text DEFAULT NULL)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  r record;
  v_open integer := 0;
  v_keys text[] := '{}';
  v_key text;
BEGIN
  FOR r IN
    SELECT a.source, a.alertname, a.kind, t.started_at, COALESCE(t.unjudged, 0) AS unjudged, COALESCE(t.false_alarms, 0) AS false_alarms
      FROM smarter_private.ca_owner_page_alerts() a
      LEFT JOIN smarter_private.ca_owner_alert_trials t ON t.source = a.source AND t.alertname = a.alertname
     WHERE t.graduated_at IS NULL AND (p_source IS NULL OR a.source = p_source)
     ORDER BY a.source, a.alertname
  LOOP
    v_open := v_open + 1;
    v_key := 'owner-alert-on-trial:' || r.source || ':' || r.alertname;
    v_keys := v_keys || v_key;
    CONTINUE WHEN EXISTS (SELECT 1 FROM public.operational_alert_events e
                           WHERE e.source = 'alert-route-drill' AND e.event_key = v_key AND e.status = 'firing');
    PERFORM public.fn_record_operational_alert(
      'alert-route-drill', v_key, 'OwnerAlertOnTrial', 'firing', 'warning',
      jsonb_build_object(
        'summary', format('%s (%s) is mapped to the owner as %s and is on trial: its alerts do not reach him until 24 hours have passed since its first one with no false alarm. %s',
                          r.alertname, r.source, r.kind,
                          CASE WHEN r.started_at IS NULL THEN 'It has not fired yet.'
                               ELSE format('%s of its alerts wait for a verdict and %s were wrong.', r.unjudged, r.false_alarms) END),
        'next', 'Judge every alert of this name with smarter_private.ca_owner_alert_trial_verdict. Until it finishes its trial, a real fault it reports is yours to act on: he is not told.',
        'runbook', 'docs/runbooks/alert-route-drill.md')
        || jsonb_build_object('target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca'));
  END LOOP;
  UPDATE public.operational_alert_events e
     SET status = 'resolved', last_received_at = clock_timestamp(),
         payload = e.payload || jsonb_build_object('resolved_at', clock_timestamp(),
                     'resolution', 'this alert name finished its trial, or is no longer mapped to the owner')
   WHERE e.source = 'alert-route-drill' AND e.alertname = 'OwnerAlertOnTrial' AND e.status = 'firing'
     AND starts_with(e.event_key, 'owner-alert-on-trial:' || COALESCE(p_source || ':', ''))
     AND NOT e.event_key = ANY (v_keys);
  RETURN v_open;
END;
$function$;
