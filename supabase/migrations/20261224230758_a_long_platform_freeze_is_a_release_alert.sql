-- 20261224230758_a_long_platform_freeze_is_a_release_alert.sql
-- @live-proof: (SELECT (smarter_private.reliability_classify('alertmanager', 'PlatformFreezeRanLong', 'warning', false)).incident_class = 'release')
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- A BREAK HELD PAST ITS END IS A RELEASE INCIDENT (2026-12-24).
--
-- infra/monitoring/alert-rules.yml gains PlatformFreezeRanLong with
-- 20261224221038. This files it with the other release alerts, so a long break
-- is recorded as one and never falls to 'unclassified'. It is a migration of
-- its own because 20261224221038 needs the live maintenance tables, and the
-- classification proof (scripts/ci/test-reliability-alert-classification-
-- hardening.py) installs classification rows on a chain that has none.
--
-- Data only: one row in a small private table, no DDL, no hot relation.

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 100, '%', 'PlatformFreezeRanLong', '%', 'release', 'warning', false, true,
       'infra/monitoring/alert-rules.yml: one maintenance break held past its end (20261224230758)'
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = '%' AND alertname_pattern = 'PlatformFreezeRanLong'
      AND severity_pattern = '%');

DO $prove$
BEGIN
  IF (smarter_private.reliability_classify('alertmanager', 'PlatformFreezeRanLong', 'warning', false)).incident_class
       IS DISTINCT FROM 'release' THEN
    RAISE EXCEPTION 'PlatformFreezeRanLong did not classify as release';
  END IF;
END;
$prove$;

COMMIT;
