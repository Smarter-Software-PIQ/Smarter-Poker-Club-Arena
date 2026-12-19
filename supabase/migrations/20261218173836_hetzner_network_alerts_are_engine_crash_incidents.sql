-- 20261218173836_hetzner_network_alerts_are_engine_crash_incidents.sql
-- @live-proof: (SELECT (smarter_private.reliability_classify('hetzner-network-watch', 'HetznerPublicIpBlocked', 'critical', false)).incident_class = 'engine_crash' AND (smarter_private.reliability_classify('hetzner-network-watch', 'EngineUnreachableFromOutside', 'critical', false)).incident_class = 'engine_crash' AND (smarter_private.reliability_classify('hetzner-network-watch', 'HetznerNetworkWatchSilent', 'warning', false)).incident_class = 'monitoring_self')
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- THE HETZNER NETWORK ALERTS ARE ENGINE_CRASH AND MONITORING_SELF INCIDENTS
-- (2026-12-18, the Hetzner suspension incident).
--
-- WHAT THIS CHANGES. 20261218173638 adds three alerts from source
-- hetzner-network-watch: HetznerPublicIpBlocked (Hetzner blocked a server's
-- public IP, so the engine, Backup and ca-static are unreachable) and
-- EngineUnreachableFromOutside (the engine's outside health probe has failed
-- for 2 minutes) are classified engine_crash beside the crash watch's own
-- EngineUnreachable, so one outage is one incident family; HetznerNetworkWatchSilent
-- (the watch delivered no readable list) is monitoring_self. Never the
-- 'unclassified' fallback.
--
-- Data only: three rows in a small private table, no DDL, no hot relation.

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

-- Insert-if-absent then update, as 20261217185313: the rows are identical on
-- production, on a schema-only rehearsal copy and on a re-run.
INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 50, 'hetzner-network-watch', 'HetznerPublicIpBlocked', '%', 'engine_crash',
       'critical', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = 'hetzner-network-watch' AND alertname_pattern = 'HetznerPublicIpBlocked'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 50,
       incident_class = 'engine_crash',
       default_severity = 'critical',
       escalate_immediately = false,
       is_incident = true,
       note = 'public.fn_ca_hetzner_network_report, fed every minute by the ops Mac (operations/ops-mac/hetzner_network_watch.py); 20261218173638, 20261218173836'
 WHERE source_pattern = 'hetzner-network-watch' AND alertname_pattern = 'HetznerPublicIpBlocked'
   AND severity_pattern = '%';

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 50, 'hetzner-network-watch', 'EngineUnreachableFromOutside', '%', 'engine_crash',
       'critical', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = 'hetzner-network-watch' AND alertname_pattern = 'EngineUnreachableFromOutside'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 50,
       incident_class = 'engine_crash',
       default_severity = 'critical',
       escalate_immediately = false,
       is_incident = true,
       note = 'public.fn_ca_hetzner_network_watch (pg_cron ca-hetzner-network-watch-1m) over the crash watch''s outside probe; 20261218173638, 20261218173836'
 WHERE source_pattern = 'hetzner-network-watch' AND alertname_pattern = 'EngineUnreachableFromOutside'
   AND severity_pattern = '%';

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 50, 'hetzner-network-watch', 'HetznerNetworkWatchSilent', '%', 'monitoring_self',
       'warning', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = 'hetzner-network-watch' AND alertname_pattern = 'HetznerNetworkWatchSilent'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 50,
       incident_class = 'monitoring_self',
       default_severity = 'warning',
       escalate_immediately = false,
       is_incident = true,
       note = 'public.fn_ca_hetzner_network_watch: no readable Hetzner server list for 5 minutes; 20261218173638, 20261218173836'
 WHERE source_pattern = 'hetzner-network-watch' AND alertname_pattern = 'HetznerNetworkWatchSilent'
   AND severity_pattern = '%';

DO $prove$
BEGIN
  IF (smarter_private.reliability_classify('hetzner-network-watch', 'HetznerPublicIpBlocked', 'critical', false)).incident_class
       IS DISTINCT FROM 'engine_crash'
     OR (smarter_private.reliability_classify('hetzner-network-watch', 'EngineUnreachableFromOutside', 'critical', false)).incident_class
       IS DISTINCT FROM 'engine_crash'
     OR (smarter_private.reliability_classify('hetzner-network-watch', 'HetznerNetworkWatchSilent', 'warning', false)).incident_class
       IS DISTINCT FROM 'monitoring_self' THEN
    RAISE EXCEPTION 'the Hetzner network alerts did not classify as engine_crash / monitoring_self';
  END IF;
END;
$prove$;

COMMIT;
