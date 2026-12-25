-- 20261224211933_ledger_anchor_alerts_have_a_class.sql
-- @live-proof: (SELECT bool_and((smarter_private.reliability_classify('club-arena.ledger-anchor', a, 'warning', false)).incident_class = 'money_integrity') FROM unnest(ARRAY['LedgerAnchorBehind','LedgerAnchorChanged']) AS a)
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- LEDGER ANCHOR ALERTS ARE MONEY INTEGRITY ALERTS (2026-12-24).
--
-- The hourly anchor audit found thirty chip ledger days missing from git and
-- said so only on GitHub issue #12186, which nobody triages. The same pull
-- request sends its verdicts to operational_alert_events under the source
-- 'club-arena.ledger-anchor'. This row files them with the other ledger
-- alerts instead of leaving them 'unclassified'.
--
-- Data only: one row in a small private table, no DDL, no hot relation. The
-- row does nothing until the audit sends its first alert.

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

-- Insert-if-absent then update, as 20261219001552: the row is identical on
-- production, on a schema-only rehearsal copy and on a re-run.
INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 200, 'club-arena.ledger-anchor', '%', '%', 'money_integrity',
       'warning', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = 'club-arena.ledger-anchor' AND alertname_pattern = '%'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 200,
       incident_class = 'money_integrity',
       default_severity = 'warning',
       escalate_immediately = false,
       is_incident = true,
       note = 'scripts/ci/ledger-anchor-alert.mjs: chip ledger days missing from git, or changed since they were recorded (20261224211933)'
 WHERE source_pattern = 'club-arena.ledger-anchor' AND alertname_pattern = '%'
   AND severity_pattern = '%';

DO $prove$
DECLARE
  a text;
BEGIN
  FOREACH a IN ARRAY ARRAY['LedgerAnchorBehind', 'LedgerAnchorChanged'] LOOP
    IF (smarter_private.reliability_classify('club-arena.ledger-anchor', a, 'warning', false)).incident_class
         IS DISTINCT FROM 'money_integrity' THEN
      RAISE EXCEPTION '% did not classify as money_integrity', a;
    END IF;
  END LOOP;
END;
$prove$;

COMMIT;
