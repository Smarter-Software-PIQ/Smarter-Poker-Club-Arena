CREATE OR REPLACE FUNCTION smarter_private.reliability_trg_operational_alert_intake()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'smarter_private'
SET lock_timeout TO '2s'
AS $fn$
DECLARE
  v_operation text;
  v_reason text;
  v_state text;
BEGIN
  BEGIN
    v_operation := CASE WHEN TG_OP = 'INSERT' THEN 'INSERT'
                        WHEN OLD.status IS DISTINCT FROM NEW.status THEN 'STATUS_CHANGE'
                        ELSE 'REDELIVERY' END;
    PERFORM smarter_private.reliability_ingest_alert(
      NEW.id, NEW.source, NEW.event_key, NEW.alertname, NEW.status, NEW.severity, NEW.payload,
      NEW.received_at, NEW.last_received_at, NEW.delivery_count, NEW.investigation_status, v_operation);
  EXCEPTION WHEN OTHERS THEN
    v_reason := SQLERRM;
    v_state := SQLSTATE;
    BEGIN
      INSERT INTO smarter_private.reliability_intake_rejections (inbox_event_id, source, alertname, event_key, operation, reason, sqlstate)
      VALUES (NEW.id, left(NEW.source, 120), left(NEW.alertname, 240), left(NEW.event_key, 512), v_operation,
              left(v_reason, 1000), v_state);
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'reliability intake rejection for inbox row % could not be recorded: %', NEW.id, SQLERRM;
    END;
  END;
  RETURN NULL;
END
$fn$;
