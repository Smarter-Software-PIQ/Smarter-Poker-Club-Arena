-- Production bodies read 2026-12-25 (read-only pg_get_functiondef) for scripts/ci/test-one-open-alert-row.py.
SET check_function_bodies = off;
CREATE OR REPLACE FUNCTION public.fn_record_operational_alert(p_source text, p_event_key text, p_alertname text, p_status text, p_severity text, p_payload jsonb)
 RETURNS bigint
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_id bigint;
BEGIN
  -- A repeat firing delivery on an already-firing row bumps the receipt without
  -- rewriting first-seen evidence (only stamping target_task_id if previously
  -- absent). When the row transitions across episodes (resolved -> firing or
  -- firing -> resolved) or a :resolved twin row receives updated resolution
  -- linkage (resolves_event_ids / resolves / resolved_at / summary), the row
  -- updates its status and resolution linkage so downstream triggers close
  -- newer firing episodes and reopen recurring episodes cleanly.
  INSERT INTO public.operational_alert_events (
    source, event_key, alertname, status, severity, payload, investigation_status
  )
  VALUES (
    p_source,
    p_event_key,
    p_alertname,
    p_status,
    p_severity,
    p_payload,
    CASE WHEN p_status = 'info' AND p_severity = 'info' THEN 'informational' ELSE 'new' END
  )
  ON CONFLICT (source, event_key) DO UPDATE
  SET last_received_at = clock_timestamp(),
      delivery_count = operational_alert_events.delivery_count + 1,
      status = EXCLUDED.status,
      severity = CASE
        WHEN operational_alert_events.status = 'firing' AND EXCLUDED.status = 'firing'
          THEN operational_alert_events.severity
        ELSE EXCLUDED.severity
      END,
      alertname = CASE
        WHEN operational_alert_events.status = 'firing' AND EXCLUDED.status = 'firing'
          THEN operational_alert_events.alertname
        ELSE EXCLUDED.alertname
      END,
      investigation_status = CASE
        WHEN operational_alert_events.status = 'resolved' AND EXCLUDED.status = 'firing'
          THEN 'new'
        ELSE operational_alert_events.investigation_status
      END,
      payload = CASE
        -- Repeat firing on an active firing row: preserve original evidence; only stamp missing target_task_id.
        WHEN operational_alert_events.status = 'firing' AND EXCLUDED.status = 'firing' THEN
          CASE
            WHEN jsonb_typeof(operational_alert_events.payload) = 'object'
             AND NOT (operational_alert_events.payload ? 'target_task_id')
             AND jsonb_typeof(EXCLUDED.payload -> 'target_task_id') = 'string'
              THEN operational_alert_events.payload
                   || jsonb_build_object('target_task_id', EXCLUDED.payload -> 'target_task_id')
            ELSE operational_alert_events.payload
          END
        -- New firing episode reopening a previously resolved key: install new episode evidence, keep existing target_task_id fallback.
        WHEN operational_alert_events.status = 'resolved' AND EXCLUDED.status = 'firing' THEN
          CASE
            WHEN jsonb_typeof(EXCLUDED.payload) = 'object'
             AND NOT (EXCLUDED.payload ? 'target_task_id')
             AND jsonb_typeof(operational_alert_events.payload -> 'target_task_id') = 'string'
              THEN EXCLUDED.payload
                   || jsonb_build_object('target_task_id', operational_alert_events.payload -> 'target_task_id')
            ELSE EXCLUDED.payload
          END
        -- Resolution delivery (firing -> resolved or repeat :resolved twin): refresh resolution linkage while preserving existing destination.
        WHEN EXCLUDED.status = 'resolved'
         AND jsonb_typeof(operational_alert_events.payload) = 'object'
         AND jsonb_typeof(EXCLUDED.payload) = 'object' THEN
          (operational_alert_events.payload - 'resolves_event_ids' - 'resolves' - 'resolved_at' - 'summary')
          || (EXCLUDED.payload - 'target_task_id')
          || CASE
               WHEN operational_alert_events.payload ? 'target_task_id'
                 THEN jsonb_build_object('target_task_id', operational_alert_events.payload -> 'target_task_id')
               WHEN jsonb_typeof(EXCLUDED.payload -> 'target_task_id') = 'string'
                 THEN jsonb_build_object('target_task_id', EXCLUDED.payload -> 'target_task_id')
               ELSE '{}'::jsonb
             END
        ELSE operational_alert_events.payload
      END
  RETURNING id INTO v_id;

  RETURN v_id;
END;
$function$
;
CREATE OR REPLACE FUNCTION public.fn_record_operational_alerts(p_events jsonb)
 RETURNS bigint[]
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE v_event jsonb; v_ids bigint[] := '{}';
BEGIN
  IF jsonb_typeof(p_events) IS DISTINCT FROM 'array'
     OR jsonb_array_length(p_events) NOT BETWEEN 1 AND 200 THEN
    RAISE EXCEPTION 'expected 1 to 200 alert events';
  END IF;
  FOR v_event IN SELECT value FROM jsonb_array_elements(p_events) LOOP
    v_ids := array_append(v_ids, public.fn_record_operational_alert(
      v_event->>'source',v_event->>'event_key',v_event->>'alertname',
      v_event->>'status',v_event->>'severity',v_event->'payload'));
  END LOOP;
  RETURN v_ids;
END;
$function$
;
CREATE OR REPLACE FUNCTION smarter_private.host_heartbeat_check()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  h record;
  d record;
  n timestamptz := clock_timestamp();
  fired int := 0;
  disks int := 0;
  k text;
BEGIN
  FOR h IN
    SELECT *
      FROM smarter_private.host_heartbeats
     WHERE expected
       AND silence_event_key IS NULL
       AND beat_at < n - max_silence
     FOR UPDATE
  LOOP
    k := 'missing:' || h.host || ':' || to_char(h.beat_at AT TIME ZONE 'UTC', 'YYYYMMDD"T"HH24MISS');
    PERFORM public.fn_record_operational_alert(
      'host-heartbeat',
      k,
      'HostHeartbeatMissing',
      'firing',
      'critical',
      jsonb_build_object(
        'target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca',
        'host', h.host,
        'last_beat', h.beat_at,
        'silence', (n - h.beat_at)::text,
        'allowed', h.max_silence::text,
        'last_details', h.details
      )
    );
    UPDATE smarter_private.host_heartbeats
       SET silent_since = n,
           silence_event_key = k
     WHERE host = h.host;
    fired := fired + 1;
  END LOOP;

  FOR d IN
    SELECT hb.host, v.key AS volume, (v.value ->> 'free_pct')::numeric AS free_pct, v.value AS info
      FROM smarter_private.host_heartbeats hb,
           jsonb_each(CASE WHEN jsonb_typeof(hb.details -> 'disks') = 'object' THEN hb.details -> 'disks' ELSE '{}'::jsonb END) v
     WHERE hb.expected
       AND jsonb_typeof(v.value -> 'free_pct') = 'number'
       AND (v.value ->> 'free_pct')::numeric < 5
  LOOP
    PERFORM public.fn_record_operational_alert(
      'host-heartbeat',
      'disk:' || d.host || ':' || d.volume || ':' || to_char(n AT TIME ZONE 'America/Chicago', 'YYYYMMDD'),
      'HostDiskNearlyFull',
      'firing',
      'warning',
      jsonb_build_object(
        'target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca',
        'host', d.host,
        'volume', d.volume,
        'free_pct', d.free_pct,
        'disk', d.info
      )
    );
    disks := disks + 1;
  END LOOP;

  -- A disk warning resolves once its volume is back above 5% free (2026-11-24).
  UPDATE public.operational_alert_events e
     SET status = 'resolved',
         payload = e.payload || jsonb_build_object('resolved_at', n, 'resolution', 'free space is back above 5%')
   WHERE e.source = 'host-heartbeat'
     AND e.alertname = 'HostDiskNearlyFull'
     AND e.status = 'firing'
     AND EXISTS (
       SELECT 1
         FROM smarter_private.host_heartbeats hb
        WHERE hb.host = e.payload ->> 'host'
          AND hb.expected
          AND jsonb_typeof(hb.details -> 'disks' -> (e.payload ->> 'volume') -> 'free_pct') = 'number'
     )
     AND NOT EXISTS (
       SELECT 1
         FROM smarter_private.host_heartbeats hb
        WHERE hb.host = e.payload ->> 'host'
          AND hb.expected
          AND jsonb_typeof(hb.details -> 'disks' -> (e.payload ->> 'volume') -> 'free_pct') = 'number'
          AND (hb.details -> 'disks' -> (e.payload ->> 'volume') ->> 'free_pct')::numeric < 5
     );

  -- An unmounted volume alert resolves once its host reports the volume mounted again (2026-12-22).
  UPDATE public.operational_alert_events e
     SET status = 'resolved',
         payload = e.payload || jsonb_build_object('resolved_at', n, 'resolution', 'volume is mounted in host_heartbeats')
   WHERE e.source = 'host-heartbeat'
     AND e.alertname = 'HostVolumeNotMounted'
     AND e.status = 'firing'
     AND EXISTS (
       SELECT 1
         FROM smarter_private.host_heartbeats hb
        WHERE hb.host = e.payload ->> 'host'
          AND hb.expected
          AND jsonb_typeof(hb.details -> 'disks' -> (e.payload ->> 'volume')) = 'object'
          AND (
            (hb.details -> 'disks' -> (e.payload ->> 'volume') ->> 'mounted') = 'true'
            OR jsonb_typeof(hb.details -> 'disks' -> (e.payload ->> 'volume') -> 'free_pct') = 'number'
          )
     );

  RETURN jsonb_build_object('checked_at', n, 'silences_fired', fired, 'disk_warnings', disks);
END
$function$
;
