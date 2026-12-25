-- 20261224222649_a_terms_lockout_is_a_critical_client_health_alert.sql
-- @live-proof: (SELECT (smarter_private.reliability_classify('alertmanager', 'PlayersLockedOutByTerms', 'critical', false)).incident_class = 'client_health')
--
-- A TERMS LOCKOUT IS A CRITICAL CLIENT_HEALTH ALERT (2026-12-24).
--
-- The same pull request adds PlayersLockedOutByTerms to
-- infra/monitoring/alert-rules.yml. On 2026-12-24 the database refused the
-- published client's terms for four hours, 21 players could not enter, and no
-- alert fired. This gives that alert a class, never the 'unclassified' fallback.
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
SELECT 100, '%', 'PlayersLockedOutByTerms', '%', 'client_health',
       'critical', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = '%' AND alertname_pattern = 'PlayersLockedOutByTerms'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 100,
       incident_class = 'client_health',
       default_severity = 'critical',
       escalate_immediately = false,
       is_incident = true,
       note = 'infra/monitoring/alert-rules.yml, terms gauge written by collect-monitoring-health.sh (20261224222649)'
 WHERE source_pattern = '%' AND alertname_pattern = 'PlayersLockedOutByTerms'
   AND severity_pattern = '%';

DO $prove$
BEGIN
  IF (smarter_private.reliability_classify('alertmanager', 'PlayersLockedOutByTerms', 'critical', false)).incident_class
       IS DISTINCT FROM 'client_health' THEN
    RAISE EXCEPTION 'PlayersLockedOutByTerms did not classify as client_health';
  END IF;
END;
$prove$;

COMMIT;
