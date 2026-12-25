-- 20261225162636_engine_path_player_check_and_client_undo_alerts_have_classes.sql
-- @live-proof: (SELECT (smarter_private.reliability_classify('engine-crash-alarm', 'EngineProbePathFailed', 'warning', false)).incident_class = 'monitoring_self' AND (smarter_private.reliability_classify('engine-crash-alarm', 'EngineSecondProbeSilent', 'warning', false)).incident_class = 'monitoring_self' AND (smarter_private.reliability_classify('worldhub.cron-health', 'PlayerCheckFailing', 'critical', false)).incident_class = 'client_health' AND (smarter_private.reliability_classify('club-arena.client-undo', 'ClubArenaClientUndone', 'critical', false)).incident_class = 'release')
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- FOUR NEW ALERTS HAVE AN OWNING LANE (2026-12-25), so none of them arrives as
-- 'unclassified': the two engine path warnings, the all-day player check and
-- the client undo. Data only: rows in a small private table, no DDL.

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 50, 'engine-crash-alarm', 'EngineProbePathFailed', '%', 'monitoring_self',
       'warning', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = 'engine-crash-alarm' AND alertname_pattern = 'EngineProbePathFailed' AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 50, incident_class = 'monitoring_self', default_severity = 'warning',
       escalate_immediately = false, is_incident = true,
       note = 'One network path to the engine failed while the other place reached it and hands finished; resolves when the path answers (20261225162512)'
 WHERE source_pattern = 'engine-crash-alarm' AND alertname_pattern = 'EngineProbePathFailed' AND severity_pattern = '%';

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 50, 'engine-crash-alarm', 'EngineSecondProbeSilent', '%', 'monitoring_self',
       'warning', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = 'engine-crash-alarm' AND alertname_pattern = 'EngineSecondProbeSilent' AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 50, incident_class = 'monitoring_self', default_severity = 'warning',
       escalate_immediately = false, is_incident = true,
       note = 'The ops Mac stopped reporting its engine reads; resolves on the next reading (20261225162512)'
 WHERE source_pattern = 'engine-crash-alarm' AND alertname_pattern = 'EngineSecondProbeSilent' AND severity_pattern = '%';

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 100, 'worldhub.cron-health', 'PlayerCheckFailing', '%', 'client_health',
       'critical', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = 'worldhub.cron-health' AND alertname_pattern = 'PlayerCheckFailing' AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 100, incident_class = 'client_health', default_severity = 'critical',
       escalate_immediately = false, is_incident = true,
       note = 'The all-day player check (World Hub table-socket-probe) failed twice in a row; the summary names the step, and the next good run resolves it'
 WHERE source_pattern = 'worldhub.cron-health' AND alertname_pattern = 'PlayerCheckFailing' AND severity_pattern = '%';

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 100, 'club-arena.client-undo', 'ClubArenaClientUndone', '%', 'release',
       'critical', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = 'club-arena.client-undo' AND alertname_pattern = 'ClubArenaClientUndone' AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 100, incident_class = 'release', default_severity = 'critical',
       escalate_immediately = false, is_incident = true,
       note = 'An older Club Arena client was put back for players and publishing is held; resolves when a client carrying a named fix is admitted'
 WHERE source_pattern = 'club-arena.client-undo' AND alertname_pattern = 'ClubArenaClientUndone' AND severity_pattern = '%';

COMMIT;
