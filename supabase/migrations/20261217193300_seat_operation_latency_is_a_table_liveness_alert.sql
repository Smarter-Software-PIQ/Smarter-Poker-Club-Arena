-- 20261217193300_seat_operation_latency_is_a_table_liveness_alert.sql
-- @live-proof: (SELECT (smarter_private.reliability_classify('alertmanager', 'SeatOperationSlowP95', 'warning', false)).incident_class = 'table_liveness' AND (smarter_private.reliability_classify('alertmanager', 'SeatOperationNearTimeout', 'warning', false)).incident_class = 'table_liveness')
--
-- A SLOW BUY-IN, HORSE FUNDING OR CASH-OUT IS A TABLE-LIVENESS ALERT
-- (2026-12-17).
--
-- WHAT THIS CHANGES. infra/monitoring/alert-rules.yml adds
-- SeatOperationSlowP95 (5-minute p95 of buy_in, horse_funding or cash_out
-- attempts over 3000 ms for 5 minutes, labelled with its cause: seat_function
-- or database_wide) and SeatOperationNearTimeout (one attempt past 10 s in 10
-- minutes), both warning, both read from poker_seat_operation_duration_ms.
-- From 2026-12-13 buy-ins averaged 2.2 s and some took almost 30 s with no
-- alert; it surfaced only because a slow cash-out held the next deal. Neither
-- name starts with a prefix an existing class rule covers, so without these
-- rows both would land in 'unclassified'. They get the class of the hand-gap
-- alerts a slow seat operation causes: table_liveness, warning.
--
-- Data only: two rows in a small private table, no DDL, no hot relation.

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 100, '%', 'SeatOperationSlowP95', '%', 'table_liveness', 'warning', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = '%' AND alertname_pattern = 'SeatOperationSlowP95'
      AND severity_pattern = '%');

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 100, '%', 'SeatOperationNearTimeout', '%', 'table_liveness', 'warning', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = '%' AND alertname_pattern = 'SeatOperationNearTimeout'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 100,
       incident_class = 'table_liveness',
       default_severity = 'warning',
       escalate_immediately = false,
       is_incident = true,
       note = 'infra/monitoring/alert-rules.yml (postgres-health): buy-in, horse funding or cash-out slower than its measured healthy bound (20261217193300)'
 WHERE source_pattern = '%' AND alertname_pattern = 'SeatOperationSlowP95'
   AND severity_pattern = '%';

UPDATE smarter_private.reliability_alert_classes
   SET priority = 100,
       incident_class = 'table_liveness',
       default_severity = 'warning',
       escalate_immediately = false,
       is_incident = true,
       note = 'infra/monitoring/alert-rules.yml (postgres-health): buy-in, horse funding or cash-out slower than its measured healthy bound (20261217193300)'
 WHERE source_pattern = '%' AND alertname_pattern = 'SeatOperationNearTimeout'
   AND severity_pattern = '%';

DO $prove$
BEGIN
  IF (smarter_private.reliability_classify('alertmanager', 'SeatOperationSlowP95', 'warning', false)).incident_class
       IS DISTINCT FROM 'table_liveness'
     OR (smarter_private.reliability_classify('alertmanager', 'SeatOperationNearTimeout', 'warning', false)).incident_class
       IS DISTINCT FROM 'table_liveness' THEN
    RAISE EXCEPTION 'the seat operation alerts did not classify as table_liveness';
  END IF;
END;
$prove$;

COMMIT;
