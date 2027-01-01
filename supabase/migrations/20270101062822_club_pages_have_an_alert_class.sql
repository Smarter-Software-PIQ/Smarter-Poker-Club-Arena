-- 20270101062822_club_pages_have_an_alert_class.sql
--
-- The check that opens every club page after an app update reports to the
-- operational inbox under its own name (club-pages-after-publish.yml). It belongs
-- with the other certificates, in the release class; unnamed it would be unclassified.
-- One reference row. No money, no function, no player's row.
--
-- @live-proof: EXISTS (SELECT 1 FROM smarter_private.reliability_alert_classes WHERE source_pattern = 'club-arena.club-pages-after-publish' AND incident_class = 'release')

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 200, 'club-arena.club-pages-after-publish', '%', '%', 'release',
       'warning', false, true, 'Every club page opened after an app update (20270101062822)'
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = 'club-arena.club-pages-after-publish' AND alertname_pattern = '%'
      AND severity_pattern = '%');

COMMIT;
