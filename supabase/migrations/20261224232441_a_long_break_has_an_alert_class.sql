-- 20261224232441_a_long_break_has_an_alert_class.sql
-- @live-proof: (smarter_private.reliability_classify('x', 'PlatformFreezeRanLong', 'warning', false)).incident_class = 'release'
--
-- A LONG BREAK HAS AN ALERT CLASS (2026-12-24).
--
-- Four breaks since December 10 held every table for 488 to 632 seconds instead
-- of 300 and nothing said so. The rule PlatformFreezeRanLong now does. This row
-- files it with the other release alerts instead of leaving it unclassified.
--
-- Data only: one row in a small private table, no DDL, no hot relation.

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 100, '%', 'PlatformFreezeRanLong', '%', 'release', 'warning', false, true,
       'rule file: one maintenance break held past its end (20261224232441)'
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE alertname_pattern = 'PlatformFreezeRanLong');

COMMIT;
