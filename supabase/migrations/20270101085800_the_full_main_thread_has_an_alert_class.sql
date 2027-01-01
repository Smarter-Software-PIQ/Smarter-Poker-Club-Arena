-- 20270101085800_the_full_main_thread_has_an_alert_class.sql
--
-- Two new warnings for the agents, in infra/monitoring/alert-rules.yml:
-- EngineMainThreadFull sits with the other engine core alerts, and
-- TournamentHorseTurnsWaitTooLong with the other late Horse turns. Unnamed they would
-- be unclassified. Two reference rows. No money, no function, no player's row, and
-- neither name is mapped in fn_ca_owner_page_kind, so neither reaches the owner.
--
-- @live-proof: (SELECT count(*) FROM smarter_private.reliability_alert_classes WHERE (alertname_pattern, incident_class) IN (('EngineMainThreadFull', 'table_liveness'), ('TournamentHorseTurnsWaitTooLong', 'horse_decision_delivery'))) = 2

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 100, '%', 'EngineMainThreadFull', '%', 'table_liveness',
       'warning', false, true, 'rule file; the engine main thread is full, for the agents (20270101085800)'
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = '%' AND alertname_pattern = 'EngineMainThreadFull'
      AND severity_pattern = '%');

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 100, '%', 'TournamentHorseTurnsWaitTooLong', '%', 'horse_decision_delivery',
       'warning', false, true, 'rule file; tournament Horse turns wait for the main thread, for the agents (20270101085800)'
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = '%' AND alertname_pattern = 'TournamentHorseTurnsWaitTooLong'
      AND severity_pattern = '%');

COMMIT;
