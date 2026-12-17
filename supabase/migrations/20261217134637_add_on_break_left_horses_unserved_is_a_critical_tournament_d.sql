-- 20261217134637_add_on_break_left_horses_unserved_is_a_critical_tournament_d.sql
-- @live-proof: (SELECT (smarter_private.reliability_classify('alertmanager', 'AddOnBreakLeftHorsesUnserved', 'critical', false)).default_severity = 'critical')
--
-- ADD-ON BREAK LEFT HORSES UNSERVED IS A TOURNAMENT DEFECT THAT NEEDS ACTION
-- (lane lead-21, 2026-12-17).
--
-- WHAT THIS CHANGES. 20261214081401 classified AddOnBreakLeftHorsesUnserved
-- as tournament_lifecycle with default severity 'warning', the class of the
-- tournament-health warnings. A warning reaches nobody: from December 14
-- 20:55 to December 17 01:36 Chicago it fired at all ten add-on breaks that
-- were cut off (156 to 570 Horses unserved each time, the Nightly 35K three
-- evenings running, Midway Free Buys down to 47% against the owner's 90%)
-- and the one incident it opened recurred eight times with no escalation.
-- The rule's own text says what an increase is: a Horse the owner's October
-- 25 rule says should have added on, and did not. That is a tournament defect,
-- so the row takes the severity the other tournament defects carry
-- (TournamentsDecidedButUnfinished, rule 143): critical. The rule's label in
-- infra/monitoring/tournament-rules.yml changes in the same pull request.
--
-- The class, the pattern, the hold-down and the escalation flag are unchanged.
-- Data only: one row in a small private table, no DDL, no hot relation.

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

-- Insert-if-absent then update, like 20261214081401: the row is identical on a
-- database that has it (production) and on one that does not (a schema-only
-- rehearsal copy), and on a re-run.
INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 100, '%', 'AddOnBreakLeftHorsesUnserved', '%', 'tournament_lifecycle',
       'critical', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = '%' AND alertname_pattern = 'AddOnBreakLeftHorsesUnserved'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET default_severity = 'critical',
       note = 'infra/monitoring/tournament-rules.yml: the 60-second add-on break closed with Horses still waiting for the add-on; a tournament defect that needs action (20261214081401, 20261217134637)'
 WHERE source_pattern = '%' AND alertname_pattern = 'AddOnBreakLeftHorsesUnserved'
   AND severity_pattern = '%';

DO $prove$
DECLARE
  v_row smarter_private.reliability_alert_classes;
BEGIN
  v_row := smarter_private.reliability_classify('alertmanager', 'AddOnBreakLeftHorsesUnserved', 'critical', false);
  IF v_row.incident_class IS DISTINCT FROM 'tournament_lifecycle'
     OR v_row.default_severity IS DISTINCT FROM 'critical'
     OR v_row.is_incident IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'AddOnBreakLeftHorsesUnserved is not a critical tournament_lifecycle incident';
  END IF;
END;
$prove$;

COMMIT;
