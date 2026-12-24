-- 20261224142900_a_refused_terms_acceptance_is_a_client_health_incident.sql
-- @live-proof: (SELECT (smarter_private.reliability_classify('alertmanager', 'TermsAcceptanceRefused', 'warning', false)).incident_class = 'client_health')
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- A REFUSED TERMS ACCEPTANCE IS A CLIENT_HEALTH INCIDENT (2026-12-24).
--
-- WHAT THIS CHANGES. The same pull request adds TermsAcceptanceRefused to
-- infra/monitoring/alert-rules.yml: players press Accept on the terms and are
-- refused, so they cannot enter Club Arena. It is classified client_health, like
-- ClientErrorSpike, never the 'unclassified' fallback.
--
-- Data only: one row in a small private table, no DDL, no hot relation.

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

-- Insert-if-absent then update, as 20261219001552: the row is identical on
-- production, on a schema-only rehearsal copy and on a re-run.
INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 100, '%', 'TermsAcceptanceRefused', '%', 'client_health',
       'warning', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = '%' AND alertname_pattern = 'TermsAcceptanceRefused'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 100,
       incident_class = 'client_health',
       default_severity = 'warning',
       escalate_immediately = false,
       is_incident = true,
       note = 'infra/monitoring/alert-rules.yml, poker_client_terms_refused_users_60m from collect-monitoring-health.sh (20261224142900)'
 WHERE source_pattern = '%' AND alertname_pattern = 'TermsAcceptanceRefused'
   AND severity_pattern = '%';

DO $prove$
BEGIN
  IF (smarter_private.reliability_classify('alertmanager', 'TermsAcceptanceRefused', 'warning', false)).incident_class
       IS DISTINCT FROM 'client_health' THEN
    RAISE EXCEPTION 'TermsAcceptanceRefused did not classify as client_health';
  END IF;
END;
$prove$;

COMMIT;
