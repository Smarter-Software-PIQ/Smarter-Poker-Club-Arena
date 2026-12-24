-- 20261224184914_a_player_who_could_not_enter_is_a_client_health_alert.sql
-- @live-proof: (SELECT (smarter_private.reliability_classify('alertmanager', 'PlayersCouldNotEnterTournament', 'warning', false)).incident_class = 'client_health')
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- A PLAYER WHO COULD NOT ENTER IS A CLIENT_HEALTH ALERT (2026-12-24).
--
-- WHAT THIS CHANGES. The same pull request adds PlayersCouldNotEnterTournament to
-- infra/monitoring/alert-rules.yml: a tournament Sign Up card was open with its
-- Confirm button out of view, or was closed and reopened within seconds. It is
-- classified client_health like ClientErrorSpike, never the 'unclassified'
-- fallback.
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
SELECT 100, '%', 'PlayersCouldNotEnterTournament', '%', 'client_health',
       'warning', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = '%' AND alertname_pattern = 'PlayersCouldNotEnterTournament'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 100,
       incident_class = 'client_health',
       default_severity = 'warning',
       escalate_immediately = false,
       is_incident = true,
       note = 'infra/monitoring/alert-rules.yml, entry card gauges written by collect-monitoring-health.sh (20261224184914)'
 WHERE source_pattern = '%' AND alertname_pattern = 'PlayersCouldNotEnterTournament'
   AND severity_pattern = '%';

DO $prove$
BEGIN
  IF (smarter_private.reliability_classify('alertmanager', 'PlayersCouldNotEnterTournament', 'warning', false)).incident_class
       IS DISTINCT FROM 'client_health' THEN
    RAISE EXCEPTION 'PlayersCouldNotEnterTournament did not classify as client_health';
  END IF;
END;
$prove$;

COMMIT;
