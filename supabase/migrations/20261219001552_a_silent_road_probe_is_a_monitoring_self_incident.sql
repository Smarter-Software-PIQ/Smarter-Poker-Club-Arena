-- 20261219001552_a_silent_road_probe_is_a_monitoring_self_incident.sql
-- @live-proof: (SELECT (smarter_private.reliability_classify('alertmanager', 'RoadProbeMetricsStale', 'warning', false)).incident_class = 'monitoring_self')
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- A SILENT ROAD PROBE IS A MONITORING_SELF INCIDENT (2026-12-18, follow-up to
-- incidents e2e05fc7 and e3a900aa).
--
-- WHAT THIS CHANGES. The same pull request adds RoadProbeMetricsStale to
-- infra/monitoring/alert-rules.yml: the probe that tells whether alerts can
-- reach the inbox has stopped reporting. It is classified monitoring_self like
-- the other blind-collector alerts, never the 'unclassified' fallback.
--
-- Data only: one row in a small private table, no DDL, no hot relation.

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

-- Insert-if-absent then update, as 20261217185313: the row is identical on
-- production, on a schema-only rehearsal copy and on a re-run.
INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 100, '%', 'RoadProbeMetricsStale', '%', 'monitoring_self',
       'warning', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = '%' AND alertname_pattern = 'RoadProbeMetricsStale'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 100,
       incident_class = 'monitoring_self',
       default_severity = 'warning',
       escalate_immediately = false,
       is_incident = true,
       note = 'infra/monitoring/alert-rules.yml, smarter_poker_web_health.prom written by collect-monitoring-health.sh (20261219001552, follow-up to incidents e2e05fc7 and e3a900aa)'
 WHERE source_pattern = '%' AND alertname_pattern = 'RoadProbeMetricsStale'
   AND severity_pattern = '%';

DO $prove$
BEGIN
  IF (smarter_private.reliability_classify('alertmanager', 'RoadProbeMetricsStale', 'warning', false)).incident_class
       IS DISTINCT FROM 'monitoring_self' THEN
    RAISE EXCEPTION 'RoadProbeMetricsStale did not classify as monitoring_self';
  END IF;
END;
$prove$;

COMMIT;
