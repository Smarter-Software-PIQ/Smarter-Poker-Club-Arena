-- 20261210053117_world_hub_unreachable_from_monitoring_is_a_monitoring_self_i.sql
-- @live-proof: (SELECT (smarter_private.reliability_classify('alertmanager', 'WorldHubUnreachableFromMonitoring', 'critical', false)).incident_class = 'monitoring_self')
--
-- WORLD HUB UNREACHABLE FROM MONITORING IS A MONITORING-SELF INCIDENT
-- (2026-12-09, incident 567fc8dd PagerDeliveryFailing).
--
-- WHAT WENT WRONG. From 09:58:59 to about 12:06 Chicago the smarter.poker
-- registration had lapsed and the registrar parked the name. Alertmanager on
-- engine-01 posts every alert to https://smarter.poker/api/internal/
-- alertmanager-page; each POST died in the TLS handshake, 48 failed attempts in
-- fifteen minutes, and the inbox received nothing from Alertmanager between
-- 15:51:48Z and 18:06:10Z. Vercel and the database were healthy throughout
-- (no 4xx/5xx, no fn_record_operational_alerts call failed, no intake
-- rejection), so PagerDeliveryFailing's own triage (402, 401/403, 503) pointed
-- away from the cause.
--
-- WHAT THIS CHANGES. infra/monitoring/alert-rules.yml adds
-- WorldHubUnreachableFromMonitoring (the engine-01 probe of smarter.poker got
-- no HTTP status for 5 minutes; the failure kind is now a metric). Without a
-- class rule it would land in the 'unclassified' fallback (id 274). It is the
-- same class, severity and quiet window as PagerDeliveryFailing (rule 91),
-- because it is the same road failing, named one step earlier.
--
-- Data only: one row in a small private table, no DDL, no hot relation.

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

-- No ON CONFLICT: the match key gained job_pattern on 2026-12-02, and the
-- classification law test rebuilds the chain before that. Insert-if-absent then
-- update keeps the row identical on both schemas and on a re-run.
INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 100, '%', 'WorldHubUnreachableFromMonitoring', '%', 'monitoring_self',
       'critical', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = '%' AND alertname_pattern = 'WorldHubUnreachableFromMonitoring'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 100,
       incident_class = 'monitoring_self',
       default_severity = 'critical',
       escalate_immediately = false,
       is_incident = true,
       note = 'infra/monitoring/alert-rules.yml: engine-01 probe of smarter.poker got no HTTP status for 5 minutes; the operational inbox webhook cannot deliver (20261210053117, incident 567fc8dd)'
 WHERE source_pattern = '%' AND alertname_pattern = 'WorldHubUnreachableFromMonitoring'
   AND severity_pattern = '%';

DO $prove$
BEGIN
  IF (smarter_private.reliability_classify('alertmanager', 'WorldHubUnreachableFromMonitoring', 'critical', false)).incident_class
       IS DISTINCT FROM 'monitoring_self' THEN
    RAISE EXCEPTION 'WorldHubUnreachableFromMonitoring did not classify as monitoring_self';
  END IF;
  IF (smarter_private.reliability_classify('alertmanager', 'PagerDeliveryFailing', 'critical', false)).incident_class
       IS DISTINCT FROM 'monitoring_self' THEN
    RAISE EXCEPTION 'PagerDeliveryFailing classification changed';
  END IF;
END;
$prove$;

COMMIT;
