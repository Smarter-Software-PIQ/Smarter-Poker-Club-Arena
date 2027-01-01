-- THE LEASE HEARTBEAT SESSION ALERT HAS A CLASS (2026-12-26).
--
-- infra/monitoring/alert-rules.yml gains LeaseHeartbeatSessionNotConfigured.
-- This files it with LeaseRenewalLoopStopped and LeaseHeartbeatsNotBeingKept,
-- so it never falls to 'unclassified'.
--
-- Data only: one row in a small private table, no DDL, no hot relation.
--
-- @live-proof: (SELECT (smarter_private.reliability_classify('alertmanager', 'LeaseHeartbeatSessionNotConfigured', 'warning', false)).incident_class = 'table_liveness')
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 100, '%', 'LeaseHeartbeatSessionNotConfigured', '%', 'table_liveness', 'warning', false, true,
       'infra/monitoring/alert-rules.yml: lease renewals share the game traffic pool'
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = '%' AND alertname_pattern = 'LeaseHeartbeatSessionNotConfigured'
      AND severity_pattern = '%');

DO $prove$
BEGIN
  IF (smarter_private.reliability_classify('alertmanager', 'LeaseHeartbeatSessionNotConfigured', 'warning', false)).incident_class
       IS DISTINCT FROM 'table_liveness' THEN
    RAISE EXCEPTION 'LeaseHeartbeatSessionNotConfigured did not classify as table_liveness';
  END IF;
END;
$prove$;

COMMIT;
