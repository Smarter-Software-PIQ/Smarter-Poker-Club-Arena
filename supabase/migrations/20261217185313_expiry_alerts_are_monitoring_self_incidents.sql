-- 20261217185313_expiry_alerts_are_monitoring_self_incidents.sql
-- @live-proof: (SELECT (smarter_private.reliability_classify('alertmanager', 'DomainRegistrationExpiresWithin21Days', 'critical', false)).incident_class = 'monitoring_self' AND (smarter_private.reliability_classify('alertmanager', 'TlsCertificateExpiresWithin21Days', 'warning', false)).incident_class = 'monitoring_self' AND (smarter_private.reliability_classify('alertmanager', 'TlsCertificateExpiresWithin7Days', 'critical', false)).incident_class = 'monitoring_self' AND (smarter_private.reliability_classify('alertmanager', 'TlsCertificateExpiryUnreadable', 'warning', false)).incident_class = 'monitoring_self')
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- THE DOMAIN AND CERTIFICATE EXPIRY ALERTS ARE MONITORING_SELF INCIDENTS
-- (2026-12-17, follow-up to incident 567fc8dd).
--
-- WHAT THIS CHANGES. The same pull request adds four alerts to
-- infra/monitoring/alert-rules.yml: DomainRegistrationExpiresWithin21Days,
-- TlsCertificateExpiresWithin21Days, TlsCertificateExpiresWithin7Days and
-- TlsCertificateExpiryUnreadable. Each is the pager's own road (an expired
-- name or certificate stops every delivery), so each is classified
-- monitoring_self like the domain alerts in 20261210074614, never the
-- 'unclassified' fallback. The owner page route for them is 20261217184459.
--
-- Data only: four rows in a small private table, no DDL, no hot relation.

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

-- Insert-if-absent then update, as 20261210074614 and 20261214081401: the rows
-- are identical on production, on a schema-only rehearsal copy and on a re-run.
INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 100, '%', 'DomainRegistrationExpiresWithin21Days', '%', 'monitoring_self',
       'critical', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = '%' AND alertname_pattern = 'DomainRegistrationExpiresWithin21Days'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 100,
       incident_class = 'monitoring_self',
       default_severity = 'critical',
       escalate_immediately = false,
       is_incident = true,
       note = 'infra/monitoring/alert-rules.yml domain-registration and tls-certificate-expiry groups, read by collect-monitoring-health.sh (20261217184459, 20261217185313, follow-up to incident 567fc8dd)'
 WHERE source_pattern = '%' AND alertname_pattern = 'DomainRegistrationExpiresWithin21Days'
   AND severity_pattern = '%';

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 100, '%', 'TlsCertificateExpiresWithin21Days', '%', 'monitoring_self',
       'warning', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = '%' AND alertname_pattern = 'TlsCertificateExpiresWithin21Days'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 100,
       incident_class = 'monitoring_self',
       default_severity = 'warning',
       escalate_immediately = false,
       is_incident = true,
       note = 'infra/monitoring/alert-rules.yml domain-registration and tls-certificate-expiry groups, read by collect-monitoring-health.sh (20261217184459, 20261217185313, follow-up to incident 567fc8dd)'
 WHERE source_pattern = '%' AND alertname_pattern = 'TlsCertificateExpiresWithin21Days'
   AND severity_pattern = '%';

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 100, '%', 'TlsCertificateExpiresWithin7Days', '%', 'monitoring_self',
       'critical', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = '%' AND alertname_pattern = 'TlsCertificateExpiresWithin7Days'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 100,
       incident_class = 'monitoring_self',
       default_severity = 'critical',
       escalate_immediately = false,
       is_incident = true,
       note = 'infra/monitoring/alert-rules.yml domain-registration and tls-certificate-expiry groups, read by collect-monitoring-health.sh (20261217184459, 20261217185313, follow-up to incident 567fc8dd)'
 WHERE source_pattern = '%' AND alertname_pattern = 'TlsCertificateExpiresWithin7Days'
   AND severity_pattern = '%';

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 100, '%', 'TlsCertificateExpiryUnreadable', '%', 'monitoring_self',
       'warning', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = '%' AND alertname_pattern = 'TlsCertificateExpiryUnreadable'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 100,
       incident_class = 'monitoring_self',
       default_severity = 'warning',
       escalate_immediately = false,
       is_incident = true,
       note = 'infra/monitoring/alert-rules.yml domain-registration and tls-certificate-expiry groups, read by collect-monitoring-health.sh (20261217184459, 20261217185313, follow-up to incident 567fc8dd)'
 WHERE source_pattern = '%' AND alertname_pattern = 'TlsCertificateExpiryUnreadable'
   AND severity_pattern = '%';

DO $prove$
DECLARE
  v_name text;
BEGIN
  FOREACH v_name IN ARRAY ARRAY['DomainRegistrationExpiresWithin21Days', 'TlsCertificateExpiresWithin21Days',
                                'TlsCertificateExpiresWithin7Days', 'TlsCertificateExpiryUnreadable'] LOOP
    IF (smarter_private.reliability_classify('alertmanager', v_name, 'critical', false)).incident_class
         IS DISTINCT FROM 'monitoring_self' THEN
      RAISE EXCEPTION '% did not classify as monitoring_self', v_name;
    END IF;
  END LOOP;
END;
$prove$;

COMMIT;
