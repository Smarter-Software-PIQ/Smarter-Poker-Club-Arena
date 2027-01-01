-- THE OPPONENT RECORD ALERTS HAVE A CLASS (2026-12-28).
--
-- server/src/services/OpponentHudStore.ts gains three alerts: OpponentRecordNotDelivered, OpponentRecordSectionsNotKept
-- and OpponentRecordStoredEmpty. The store's older alerts are filed as 'stats' by name and by the prefix OpponentHud
-- (20261125022248); these begin with OpponentRecord and would arrive unclassified. Same class, same severity, plus the
-- prefix, so the next alert of this family is filed too.
--
-- Data only: four rows in a small private table, no DDL, no hot relation.
--
-- @live-proof: (SELECT (smarter_private.reliability_classify('engine-alerts-backfill', 'OpponentRecordNotDelivered', 'warning', false)).incident_class = 'stats' AND (smarter_private.reliability_classify('engine-alerts-backfill', 'OpponentRecordSectionsNotKept', 'warning', false)).incident_class = 'stats' AND (smarter_private.reliability_classify('engine-alerts-backfill', 'OpponentRecordStoredEmpty', 'warning', false)).incident_class = 'stats')
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT v.priority, v.source_pattern, v.alertname_pattern, v.severity_pattern, v.incident_class,
       v.default_severity, v.escalate_immediately, v.is_incident, v.note
  FROM (VALUES
    (200, '%', 'OpponentRecordNotDelivered', '%', 'stats', 'warning', false, true,
     'server/src/services/OpponentHudStore.ts: a reader is on and decisions were handed no opponent record (20261228070311)'),
    (200, '%', 'OpponentRecordSectionsNotKept', '%', 'stats', 'warning', false, true,
     'server/src/services/OpponentHudStore.ts: hands applied and none filed by situation (20261228070311)'),
    (200, '%', 'OpponentRecordStoredEmpty', '%', 'stats', 'warning', false, true,
     'server/src/services/OpponentHudStore.ts: daily read-back found stored rows with no hands by situation (20261228070311)'),
    (300, '%', 'OpponentRecord%', '%', 'stats', 'warning', false, true,
     'OpponentRecord family prefix fallback (20261228070311)')
  ) AS v(priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
         default_severity, escalate_immediately, is_incident, note)
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes c
    WHERE c.source_pattern = v.source_pattern AND c.alertname_pattern = v.alertname_pattern
      AND c.severity_pattern = v.severity_pattern);

DO $prove$
DECLARE
  alert_name text;
BEGIN
  FOREACH alert_name IN ARRAY ARRAY['OpponentRecordNotDelivered', 'OpponentRecordSectionsNotKept',
                                    'OpponentRecordStoredEmpty', 'OpponentRecordAnythingLater'] LOOP
    IF (smarter_private.reliability_classify('engine-alerts-backfill', alert_name, 'warning', false)).incident_class
         IS DISTINCT FROM 'stats' THEN
      RAISE EXCEPTION '% did not classify as stats', alert_name;
    END IF;
  END LOOP;
END;
$prove$;

COMMIT;
