-- 20261214081401_add_on_break_left_horses_unserved_is_a_tournament_lifecycle_.sql
-- @live-proof: (SELECT (smarter_private.reliability_classify('alertmanager', 'AddOnBreakLeftHorsesUnserved', 'warning', false)).incident_class = 'tournament_lifecycle')
--
-- ADD-ON BREAK LEFT HORSES UNSERVED IS A TOURNAMENT-LIFECYCLE ALERT
-- (lane lead-20, PR #13394, 2026-12-14).
--
-- WHAT THIS CHANGES. infra/monitoring/tournament-rules.yml adds
-- AddOnBreakLeftHorsesUnserved (warning): the 60-second add-on break closed
-- with Horses the owner's October 25 rule says should have added on still
-- waiting (poker_tournament_addon_break_unserved_total). Its name does not
-- start with "Tournament" or "Mtt", so without a class rule it would land in
-- the 'unclassified' fallback. It gets the class and severity of the other
-- tournament-health warnings (TournamentLobbyEmpty, rule 142).
--
-- Data only: one row in a small private table, no DDL, no hot relation.

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

-- No ON CONFLICT: the match key gained job_pattern on 2026-12-02, and the
-- classification law test rebuilds the chain before that. Insert-if-absent then
-- update keeps the row identical on both schemas and on a re-run.
INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 100, '%', 'AddOnBreakLeftHorsesUnserved', '%', 'tournament_lifecycle',
       'warning', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = '%' AND alertname_pattern = 'AddOnBreakLeftHorsesUnserved'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 100,
       incident_class = 'tournament_lifecycle',
       default_severity = 'warning',
       escalate_immediately = false,
       is_incident = true,
       note = 'infra/monitoring/tournament-rules.yml: the 60-second add-on break closed with Horses still waiting for the add-on (20261214081401, PR #13394)'
 WHERE source_pattern = '%' AND alertname_pattern = 'AddOnBreakLeftHorsesUnserved'
   AND severity_pattern = '%';

DO $prove$
BEGIN
  IF (smarter_private.reliability_classify('alertmanager', 'AddOnBreakLeftHorsesUnserved', 'warning', false)).incident_class
       IS DISTINCT FROM 'tournament_lifecycle' THEN
    RAISE EXCEPTION 'AddOnBreakLeftHorsesUnserved did not classify as tournament_lifecycle';
  END IF;
END;
$prove$;

COMMIT;
