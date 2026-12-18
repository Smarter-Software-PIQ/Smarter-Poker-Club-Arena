-- 20261218164602_provider_hosts_unreachable_is_a_monitoring_self_incident.sql
-- @live-proof: (SELECT (smarter_private.reliability_classify('provider-hosts-watch', 'ProviderHostsUnreachable', 'critical', false)).incident_class = 'monitoring_self' AND (smarter_private.reliability_classify('provider-hosts-watch', 'ProviderHostsUnreachable', 'critical', true)).incident_class = 'monitoring_self')
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- PROVIDER HOSTS UNREACHABLE IS A MONITORING_SELF INCIDENT (2026-12-18).
--
-- WHAT THIS CHANGES. 20261218164513 makes the outside watch record
-- ProviderHostsUnreachable (source provider-hosts-watch) when the engine and
-- the client static origin are both dark at connection level for 180
-- seconds. Alertmanager and Prometheus run on engine-01, so a suspended
-- provider account stops every delivery they make: it is the pager's own
-- road, classified monitoring_self like the domain and certificate expiry
-- alerts in 20261217185313, never the 'unclassified' fallback. The owner
-- page route for it is 20261218164513.
--
-- Data only: one row in a small private table, no DDL, no hot relation.

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

-- Insert-if-absent then update, as 20261217185313: the row is identical on
-- production, on a schema-only rehearsal copy and on a re-run.
INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 100, '%', 'ProviderHostsUnreachable', '%', 'monitoring_self',
       'critical', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = '%' AND alertname_pattern = 'ProviderHostsUnreachable'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 100,
       incident_class = 'monitoring_self',
       default_severity = 'critical',
       escalate_immediately = false,
       is_incident = true,
       note = 'public.fn_ca_provider_hosts_watch_step, fed by the outside watch fn_ca_engine_crash_watch_tick: the engine and the client static origin both dark at connection level for 180 seconds, which is the hosting provider account (20261218164513, 20261218164602, outage of 2026-12-18)'
 WHERE source_pattern = '%' AND alertname_pattern = 'ProviderHostsUnreachable'
   AND severity_pattern = '%';

DO $prove$
BEGIN
  IF (smarter_private.reliability_classify('provider-hosts-watch', 'ProviderHostsUnreachable', 'critical', false)).incident_class
       IS DISTINCT FROM 'monitoring_self' THEN
    RAISE EXCEPTION 'ProviderHostsUnreachable did not classify as monitoring_self';
  END IF;
END;
$prove$;

COMMIT;
