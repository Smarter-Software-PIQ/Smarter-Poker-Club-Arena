-- 20270101085800_the_full_main_thread_has_an_alert_class.sql
--
-- A new warning for the agents, EngineMainThreadFull in infra/monitoring/alert-rules.yml,
-- sits with the other engine core alerts. Unnamed it would be unclassified. One reference
-- row. No money, no function, no player's row, and the name is not mapped in
-- fn_ca_owner_page_kind, so it never reaches the owner.
--
-- @live-proof: EXISTS (SELECT 1 FROM smarter_private.reliability_alert_classes WHERE alertname_pattern = 'EngineMainThreadFull' AND incident_class = 'table_liveness')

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

COMMIT;
