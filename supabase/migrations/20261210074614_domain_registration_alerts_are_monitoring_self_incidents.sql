-- 20261210074614_domain_registration_alerts_are_monitoring_self_incidents.sql
-- @live-proof: (SELECT (smarter_private.reliability_classify('alertmanager', 'DomainRegistrationExpiresWithin30Days', 'critical', false)).incident_class = 'monitoring_self' AND (smarter_private.reliability_classify('alertmanager', 'DomainRegistrationExpiryUnreadable', 'warning', false)).incident_class = 'monitoring_self')
--
-- DOMAIN REGISTRATION ALERTS ARE MONITORING-SELF INCIDENTS
-- (2026-12-10, incident 567fc8dd PagerDeliveryFailing).
--
-- WHAT WENT WRONG. The smarter.poker registration (NameCheap) lapsed at
-- 09:58:59 Chicago on 2026-12-09; the registrar parked the name and the site,
-- every API call and every Alertmanager delivery failed until it was renewed
-- (now to 2027-12-09). Nothing had warned about the date.
--
-- WHAT THIS CHANGES. infra/monitoring/alert-rules.yml adds
-- DomainRegistrationExpiresWithin30Days, DomainRegistrationExpiresWithin7Days
-- (critical) and DomainRegistrationExpiryUnreadable (warning), fed by the RDAP
-- lookup in server/scripts/collect-monitoring-health.sh. Without a class rule
-- they would land in the 'unclassified' fallback, which escalates at once.
-- A lapse takes the pager down with it, so they are the pager's own road:
-- monitoring_self, the class of PagerDeliveryFailing, not escalated at once.
--
-- Data only: three rows in a small private table, no DDL, no hot relation.

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

-- No ON CONFLICT: the match key gained job_pattern on 2026-12-02, and the
-- classification law test rebuilds the chain before that. Insert-if-absent
-- then update keeps the rows identical on both schemas and on a re-run.
INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 100, '%', 'DomainRegistrationExpiresWithin30Days', '%', 'monitoring_self',
       'critical', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = '%' AND alertname_pattern = 'DomainRegistrationExpiresWithin30Days'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 100,
       incident_class = 'monitoring_self',
       default_severity = 'critical',
       escalate_immediately = false,
       is_incident = true,
       note = 'infra/monitoring/alert-rules.yml domain-registration group: RDAP expiration of a production domain read by collect-monitoring-health.sh (20261210074614, incident 567fc8dd)'
 WHERE source_pattern = '%' AND alertname_pattern = 'DomainRegistrationExpiresWithin30Days'
   AND severity_pattern = '%';

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 100, '%', 'DomainRegistrationExpiresWithin7Days', '%', 'monitoring_self',
       'critical', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = '%' AND alertname_pattern = 'DomainRegistrationExpiresWithin7Days'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 100,
       incident_class = 'monitoring_self',
       default_severity = 'critical',
       escalate_immediately = false,
       is_incident = true,
       note = 'infra/monitoring/alert-rules.yml domain-registration group: RDAP expiration of a production domain read by collect-monitoring-health.sh (20261210074614, incident 567fc8dd)'
 WHERE source_pattern = '%' AND alertname_pattern = 'DomainRegistrationExpiresWithin7Days'
   AND severity_pattern = '%';

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 100, '%', 'DomainRegistrationExpiryUnreadable', '%', 'monitoring_self',
       'warning', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = '%' AND alertname_pattern = 'DomainRegistrationExpiryUnreadable'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 100,
       incident_class = 'monitoring_self',
       default_severity = 'warning',
       escalate_immediately = false,
       is_incident = true,
       note = 'infra/monitoring/alert-rules.yml domain-registration group: RDAP expiration of a production domain read by collect-monitoring-health.sh (20261210074614, incident 567fc8dd)'
 WHERE source_pattern = '%' AND alertname_pattern = 'DomainRegistrationExpiryUnreadable'
   AND severity_pattern = '%';

DO $prove$
DECLARE
  v_name text;
BEGIN
  FOREACH v_name IN ARRAY ARRAY['DomainRegistrationExpiresWithin30Days',
                                'DomainRegistrationExpiresWithin7Days',
                                'DomainRegistrationExpiryUnreadable'] LOOP
    IF (smarter_private.reliability_classify('alertmanager', v_name, 'critical', false)).incident_class
         IS DISTINCT FROM 'monitoring_self' THEN
      RAISE EXCEPTION '% did not classify as monitoring_self', v_name;
    END IF;
  END LOOP;
END;
$prove$;

COMMIT;
