-- 20261211143825_host_env_credential_rejected_is_a_security_incident
--
-- Reserved by scripts/reserve-migration-version.sh on 2026-12-11 14:38:25 UTC.
--
-- WHAT THIS ADDS
--
-- The ops heartbeat now asks Supabase once a day whether each credential in the
-- agents' primary .env is still accepted (operations/ops-mac/env_credentials.py).
-- On 2026-12-10 its SUPABASE_SERVICE_ROLE_KEY was refused ("Unregistered API
-- key", 401) and nothing noticed until an agent's production test failed on it.
-- A rejected or missing key is raised as HostEnvCredentialRejected (source
-- host-heartbeat, warning). Without a class rule it would land in
-- `unclassified` and escalate as an unknown alert (law:
-- every-emitted-alert-has-a-reliability-class). It is a security_access
-- incident: an access credential that no longer works, never a money or table
-- fault. Insert-if-absent then update, as 20261210074614 does, so the rows are
-- identical on a re-run and on both schemas the classification law replays.
--
-- @live-proof: EXISTS (SELECT 1 FROM smarter_private.reliability_alert_classes WHERE source_pattern = '%' AND alertname_pattern = 'HostEnvCredentialRejected' AND severity_pattern = '%' AND incident_class = 'security_access' AND default_severity = 'warning' AND is_incident AND NOT escalate_immediately)

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 100, '%', 'HostEnvCredentialRejected', '%', 'security_access',
       'warning', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = '%' AND alertname_pattern = 'HostEnvCredentialRejected'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 100,
       incident_class = 'security_access',
       default_severity = 'warning',
       escalate_immediately = false,
       is_incident = true,
       note = 'operations/ops-mac/heartbeat.sh daily check (env_credentials.py): a Supabase key in the agents primary .env refused or missing (20261211143825)'
 WHERE source_pattern = '%' AND alertname_pattern = 'HostEnvCredentialRejected'
   AND severity_pattern = '%';

COMMIT;
