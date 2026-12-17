-- 20261217153140_between_hands_calls_waiting_is_a_table_liveness_alert.sql
-- @live-proof: (SELECT (smarter_private.reliability_classify('alertmanager', 'EventDbBetweenHandsCallsWaiting', 'warning', false)).incident_class = 'table_liveness')
--
-- BETWEEN-HANDS CALLS WAITING IN THE ENGINE IS A TABLE-LIVENESS ALERT
-- (incident "Unintended Delay Between Hands", 2026-12-16).
--
-- WHAT THIS CHANGES. infra/monitoring/alert-rules.yml adds
-- EventDbBetweenHandsCallsWaiting (warning): between-hands database calls
-- waited over 250 ms in the engine's event bulkhead faster than 10 a minute
-- for 5 minutes (poker_event_db_bulkhead_queue_wait_ms, priority high). On
-- 2026-12-16 the bulkhead made 4,451 such calls wait over 250 ms in four
-- hours (about 18 a minute) while the database was healthy, and the only
-- alert was the hand-gap grade 15 minutes later, which named the hands but
-- not the cause. Its name does not start with a prefix an existing rule
-- covers, so without a class rule it would land in 'unclassified'. It gets
-- the class of the hand-gap alerts it explains: table_liveness, warning.
--
-- Data only: one row in a small private table, no DDL, no hot relation.

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 100, '%', 'EventDbBetweenHandsCallsWaiting', '%', 'table_liveness',
       'warning', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = '%' AND alertname_pattern = 'EventDbBetweenHandsCallsWaiting'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 100,
       incident_class = 'table_liveness',
       default_severity = 'warning',
       escalate_immediately = false,
       is_incident = true,
       note = 'infra/monitoring/alert-rules.yml (postgres-health): between-hands calls waiting over 250 ms in the engine event bulkhead (20261217153140)'
 WHERE source_pattern = '%' AND alertname_pattern = 'EventDbBetweenHandsCallsWaiting'
   AND severity_pattern = '%';

DO $prove$
BEGIN
  IF (smarter_private.reliability_classify('alertmanager', 'EventDbBetweenHandsCallsWaiting', 'warning', false)).incident_class
       IS DISTINCT FROM 'table_liveness' THEN
    RAISE EXCEPTION 'EventDbBetweenHandsCallsWaiting did not classify as table_liveness';
  END IF;
END;
$prove$;

COMMIT;
