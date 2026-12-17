-- 20261217193921_the_disk_wait_alert_is_a_database_incident.sql
-- @live-proof: (SELECT bool_and((smarter_private.reliability_classify(f, 'fn_ca_db_disk_wait_watch', 'warning', false)).incident_class = 'database') FROM unnest(ARRAY['financial-alerts','financial-alerts-backfill','financial-alerts-updates','drift-incidents-backfill','drift-incidents-updates']) AS f)
--
-- THE DATABASE DISK-WAIT ALERT IS A DATABASE INCIDENT, NOT A MONEY ONE
-- (2026-12-17).
--
-- The disk was saturated from 2026-12-13 (2XL, 4,000 IOPS / 150 MiB/s) and
-- the only place that said so, the daily Cost Watch card ("reads plus writes
-- peak 4,654 of 4,000 provisioned" on Dec 13, 4,580 on Dec 14, 4,314 on
-- Dec 15, 4,132 on Dec 16), is a line in an email that marks nothing red and
-- reaches no lane. Open PR #13574 adds the watch that acts on it:
-- smarter_private.fn_db_disk_wait_watch raises one warning financial_alerts
-- row, source 'fn_ca_db_disk_wait_watch', after ten minutes of iowait over
-- 20% or reads or IOPS over 85% of the provisioned disk.
--
-- THE GAP OUTSIDE #13574's FILES. A financial_alerts row reaches the
-- Reliability Controller through the financial-alerts and drift-incidents
-- feeds, and no class rule names this detector. Read from production on
-- 2026-12-17: reliability_classify('financial-alerts-updates' (and
-- -backfill, and drift-incidents-updates), 'fn_ca_db_disk_wait_watch', ...)
-- = money_integrity through the priority-400 feed fallbacks, and
-- 'financial-alerts' = unclassified. A disk alarm would have been filed as a
-- money incident, in the money lane and the money summary (the same
-- misrouting 20261212215714 fixed for the hand-gap detector), or in the class
-- nobody owns. This row files it where it belongs: database, warning, not
-- escalated (the watch's own severity; it has no owner page route).
--
-- Data only: one row in a small private table, no DDL, no hot relation. The
-- row is inert until the detector raises its first alert, so it may install
-- before or after #13574. The pattern escapes each underscore (ILIKE).

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 100, '%', 'fn\_ca\_db\_disk\_wait\_watch', '%', 'database',
       'warning', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = '%' AND alertname_pattern = 'fn\_ca\_db\_disk\_wait\_watch'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 100,
       incident_class = 'database',
       default_severity = 'warning',
       escalate_immediately = false,
       is_incident = true,
       note = 'fn_db_disk_wait_watch (PR #13574): the database is waiting on its disk; a database incident, never money (20261217193921)'
 WHERE source_pattern = '%' AND alertname_pattern = 'fn\_ca\_db\_disk\_wait\_watch'
   AND severity_pattern = '%';

DO $prove$
DECLARE
  feed text;
  cleared boolean;
  detector text := smarter_private.reliability_normalize_alertname('drift_incident:financial_alerts:fn_ca_db_disk_wait_watch');
BEGIN
  FOREACH feed IN ARRAY ARRAY['financial-alerts', 'financial-alerts-backfill', 'financial-alerts-updates',
                              'drift-incidents-backfill', 'drift-incidents-updates']
  LOOP
    FOREACH cleared IN ARRAY ARRAY[false, true] LOOP
      IF (smarter_private.reliability_classify(feed, detector, CASE WHEN cleared THEN 'info' ELSE 'warning' END, cleared)).incident_class
           IS DISTINCT FROM 'database' THEN
        RAISE EXCEPTION 'fn_ca_db_disk_wait_watch did not classify as database on feed %, resolved %', feed, cleared;
      END IF;
    END LOOP;
  END LOOP;
  -- The money fallbacks still hold for everything else on those feeds. A
  -- schema-only install (CI's production-schema check) has no class rows
  -- beyond the ones the queue inserts, so the check runs where the fallback
  -- row exists, which is production.
  IF EXISTS (SELECT 1 FROM smarter_private.reliability_alert_classes
              WHERE source_pattern = 'financial-alerts-%' AND incident_class = 'money_integrity')
     AND (smarter_private.reliability_classify('financial-alerts-updates', 'fn_ca_ledger_replay', 'critical', false)).incident_class
       IS DISTINCT FROM 'money_integrity' THEN
    RAISE EXCEPTION 'the money fallback for financial-alerts-updates changed';
  END IF;
END;
$prove$;

COMMIT;
