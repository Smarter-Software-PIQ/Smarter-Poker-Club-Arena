-- A credential that needs renewing is a security incident (2026-12-25).
--
-- Two daily checks raise CredentialNeedsRenewal: the World Hub's provider account
-- watch and the Mac's credential_watch.py. The second also raises
-- EnvFileReadableByOthers. Each has a source of its own and raises nothing else,
-- so the class follows the source. Without a rule they land in `unclassified`
-- and escalate as unknown alerts (law: every-emitted-alert-has-a-reliability-class);
-- the World Hub's first live run did, at 12:33 PM Chicago on December 25.
-- Same class and shape as HostEnvCredentialRejected (20261211143825).
--
-- @live-proof: (SELECT count(*) = 2 FROM smarter_private.reliability_alert_classes WHERE source_pattern IN ('worldhub.credential-watch', 'host-credential-watch') AND alertname_pattern = '%' AND severity_pattern = '%' AND incident_class = 'security_access' AND default_severity = 'warning' AND is_incident AND NOT escalate_immediately)

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 100, 'worldhub.credential-watch', '%', '%', 'security_access',
       'warning', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = 'worldhub.credential-watch' AND alertname_pattern = '%'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 100,
       incident_class = 'security_access',
       default_severity = 'warning',
       escalate_immediately = false,
       is_incident = true,
       note = 'World Hub src/lib/security/credentialWatch.mjs: a provider refused a stored credential, or it ends within 14 days (20261225)'
 WHERE source_pattern = 'worldhub.credential-watch' AND alertname_pattern = '%'
   AND severity_pattern = '%';

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 100, 'host-credential-watch', '%', '%', 'security_access',
       'warning', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = 'host-credential-watch' AND alertname_pattern = '%'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 100,
       incident_class = 'security_access',
       default_severity = 'warning',
       escalate_immediately = false,
       is_incident = true,
       note = 'operations/ops-mac/credential_watch.py: the same for the Mac, and a .env file other accounts can read (20261225)'
 WHERE source_pattern = 'host-credential-watch' AND alertname_pattern = '%'
   AND severity_pattern = '%';

COMMIT;
