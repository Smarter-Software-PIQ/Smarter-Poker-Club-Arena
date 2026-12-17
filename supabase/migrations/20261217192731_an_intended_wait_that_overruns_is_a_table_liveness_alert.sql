-- 20261217192731_an_intended_wait_that_overruns_is_a_table_liveness_alert.sql
-- @live-proof: (SELECT (smarter_private.reliability_classify('engine', 'ClubArenaIntendedWaitOverran', 'critical', false)).incident_class = 'table_liveness')
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- AN INTENDED WAIT THAT OVERRUNS IS A TABLE-LIVENESS ALERT
-- (incident "Unintended Delay Between Hands" 7c5dcaa6, 2026-12-17).
--
-- WHAT THIS CHANGES. The engine now raises ClubArenaIntendedWaitOverran
-- (server/src/tournament/intendedWaitWatch.ts) when a tournament-wide owed
-- hold (the hand-for-hand bubble barrier, or the Mystery Bounty activation
-- hold) keeps a table parked longer than the measured bound, or keeps every
-- table parked with no hand left to wait for. The hand-gap watch skips those
-- waits on purpose (ca_tournament_hand_for_hand), so before this a frozen
-- hold looked intended and nothing paged. The alert reaches the fleet through
-- the engine alert receiver (engine_alerts), like ClubArenaFleetSilent, and
-- its name matches no existing class rule (only 'ClubArenaFleet%' and exact
-- names), so without this row it would land in 'unclassified'. It gets the
-- class of the hand-gap alert it backs up: table_liveness, critical.
--
-- Data only: one row in a small private table, no DDL, no hot relation.

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 100, '%', 'ClubArenaIntendedWaitOverran', '%', 'table_liveness',
       'critical', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = '%' AND alertname_pattern = 'ClubArenaIntendedWaitOverran'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 100,
       incident_class = 'table_liveness',
       default_severity = 'critical',
       escalate_immediately = false,
       is_incident = true,
       note = 'server/src/tournament/intendedWaitWatch.ts: a hand-for-hand or Mystery Bounty hold kept tables parked past its measured bound (20261217192731)'
 WHERE source_pattern = '%' AND alertname_pattern = 'ClubArenaIntendedWaitOverran'
   AND severity_pattern = '%';

DO $prove$
BEGIN
  IF (smarter_private.reliability_classify('engine', 'ClubArenaIntendedWaitOverran', 'critical', false)).incident_class
       IS DISTINCT FROM 'table_liveness' THEN
    RAISE EXCEPTION 'ClubArenaIntendedWaitOverran did not classify as table_liveness';
  END IF;
END;
$prove$;

COMMIT;
