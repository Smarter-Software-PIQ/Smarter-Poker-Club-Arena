-- The lead watcher has a reliability class (2026-12-31).
--
-- operations/ops-mac/lead_watcher_watch.py records the Facebook lead watcher's
-- faults under a source of its own, which raises nothing else, so the class
-- follows the source: the same shape as the other local.*-runtime sources.
-- Without it a new alert name from this source would land in `unclassified`
-- (law: every-emitted-alert-has-a-reliability-class). One row; no DDL.
--
-- @live-proof: (SELECT count(*) = 1 FROM smarter_private.reliability_alert_classes WHERE source_pattern = 'local.lead-watcher-runtime' AND alertname_pattern = '%' AND severity_pattern = '%' AND incident_class = 'product_health' AND default_severity = 'warning' AND is_incident AND NOT escalate_immediately)

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 240, 'local.lead-watcher-runtime', '%', '%', 'product_health',
       'warning', false, true,
       'operations/ops-mac/lead_watcher_watch.py: the Facebook lead watcher on the Mac is damaged, stopped, refused by Meta or reported a fault (20261231)'
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = 'local.lead-watcher-runtime' AND alertname_pattern = '%'
      AND severity_pattern = '%');

COMMIT;
