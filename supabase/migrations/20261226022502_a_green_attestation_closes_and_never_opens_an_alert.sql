-- A GREEN ATTESTATION CLOSES, IT NEVER OPENS (alerts 464015, 463886).
--
-- "Midway burn-in gate is GREEN" says so in data.gate, and the recorder read
-- only data.green, so a passed gate stood as a firing warning (464015). A green
-- chip-integrity result was resolved but still carried severity warning
-- (463886). A green attestation is now recorded resolved, severity info.
--
-- Each new attestation also closed every older one of any kind. The burn-in
-- gate and the chip-integrity check are two measurements: a green gate would
-- have closed an open "Chip integrity: attention needed". An attestation now
-- supersedes only its own kind. The step itself stays:
-- A NEWER CHIP-INTEGRITY ATTESTATION SUPERSEDES the older ones (20261124).
--
-- @replaces-md5: public.fn_try_record_owner_notification(uuid)=1d82b3e152b5acdba36f368f11d40fd0
-- @live-proof: position('A GREEN ATTESTATION NEVER OPENS (20261226)' in pg_get_functiondef('public.fn_try_record_owner_notification(uuid)'::regprocedure)) > 0
-- @live-proof: NOT EXISTS (SELECT 1 FROM public.operational_alert_events e WHERE e.id = 464015 AND e.status = 'firing')
BEGIN;
SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '10s';

DO $edit$
DECLARE
  v_def text := pg_get_functiondef('public.fn_try_record_owner_notification(uuid)'::regprocedure);
  v_status constant text := $o$    v_status := CASE WHEN n->'data'->>'green'='true' OR $o$;
  v_severity constant text := $o$        THEN n->'data'->>'severity' ELSE 'warning' END;
$o$;
  v_kind constant text := $o$         AND e.id < v_id AND e.alertname LIKE 'financial_attestation:%';$o$;
BEGIN
  IF md5(v_def) IS DISTINCT FROM '1d82b3e152b5acdba36f368f11d40fd0' THEN
    RAISE EXCEPTION 'green-attestation-20261226: pre-image drift: got %', md5(v_def);
  END IF;
  IF (length(v_def) - length(replace(v_def, v_status, ''))) / length(v_status) <> 1
     OR (length(v_def) - length(replace(v_def, v_severity, ''))) / length(v_severity) <> 1
     OR (length(v_def) - length(replace(v_def, v_kind, ''))) / length(v_kind) <> 1 THEN
    RAISE EXCEPTION 'green-attestation-20261226: an anchor is not unique';
  END IF;
  v_def := replace(v_def, v_status, $n$    v_status := CASE WHEN n->'data'->>'green'='true' OR n->'data'->>'gate'='green' OR $n$);
  v_def := replace(v_def, v_severity, v_severity || $n$    -- A GREEN ATTESTATION NEVER OPENS (20261226): resolved above, and info here.
    IF n->>'type'='financial_attestation' AND v_status='resolved' THEN v_severity := 'info'; END IF;
$n$);
  v_def := replace(v_def, v_kind, $n$         AND e.id < v_id AND e.alertname LIKE 'financial_attestation:%'
         -- Its own kind only: the burn-in gate and chip integrity are two measurements.
         AND coalesce((e.payload#>'{original_notification,data}') ? 'gate', false) = coalesce((n->'data') ? 'gate', false);$n$);
  EXECUTE v_def;
END
$edit$;

-- The green result standing open today: it was never a problem.
UPDATE public.operational_alert_events e
   SET status = 'resolved',
       payload = e.payload || jsonb_build_object('resolved_at', clock_timestamp(), 'resolution',
         'a green result, recorded as firing by mistake'),
       investigation_status = CASE WHEN e.investigation_status = 'new' THEN 'informational' ELSE e.investigation_status END,
       investigation = coalesce(e.investigation, '{}'::jsonb) || jsonb_build_object('green_attestation_20261226',
         'The gate passed. The recorder read data.green and this notice says data.gate; fixed by this migration.')
 WHERE e.source = 'owner-operational-notifications' AND e.status = 'firing'
   AND e.alertname LIKE 'financial_attestation:%'
   AND e.payload#>>'{original_notification,data,gate}' = 'green';
COMMIT;
