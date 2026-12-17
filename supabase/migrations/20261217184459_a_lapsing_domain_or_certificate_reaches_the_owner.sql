-- 20261217184459_a_lapsing_domain_or_certificate_reaches_the_owner.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- A LAPSING DOMAIN OR CERTIFICATE REACHES THE OWNER IN TIME (2026-12-17,
-- follow-up to incident 567fc8dd).
--
-- WHAT WAS TRUE. The smarter.poker registration lapsed at 09:58:59 Chicago
-- on 2026-12-09 and took the site, the API, the engine's health checks and
-- every Alertmanager delivery down until it was renewed. 20261210074614 and
-- the domain-registration rules then watched the date, but the owner, the
-- only person who can pay a registrar, heard of it only 7 days out and only
-- by email; the 30-day notice went to the fleet's inbox alone. A lapsing TLS
-- certificate, which fails everything the same way, was not in Prometheus
-- at all (one weekly GitHub issue that reaches no inbox).
--
-- WHAT THIS CHANGES (one transaction):
--   1. The owner page route gains two kinds, each with its own episode clock
--      in ca_owner_page_state:
--        'domain_renewal'     alertmanager DomainRegistrationExpiresWithin21Days
--                             or DomainRegistrationExpiresWithin7Days, critical:
--                             title "Domain Renewal Due";
--        'certificate_expiry' alertmanager TlsCertificateExpiresWithin7Days,
--                             critical: title "Certificate Renewal Failed".
--      The summary is the alert's own (which name, how long is left). A name
--      pages once at 21 days and again at 7; a certificate only at 7 days,
--      after two weeks in the fleet's inbox have not renewed it.
--   2. The five new alerts are classified monitoring_self, like the domain
--      alerts in 20261210074614, so none lands in the 'unclassified'
--      fallback.
--   Owner decision 2026-12-10 ("NARROW", owner Messenger hears only money)
--   is untouched: this adds no Messenger message, only the governed page
--   route the hand-delay alarm already uses, and only for a payment the
--   owner alone can make or for a certificate days from failing.
--
-- Not touched: any player, chip, seat or ledger row. No hot-table lock
-- (ca_owner_page_state has 8 rows; reliability_alert_classes is a small
-- private table).
--
-- @probe-exempt: public.fn_ca_a_real_alert_reaches_the_owner trigger function on operational_alert_events, not callable directly; the probe below drives it with a synthetic firing row and unwinds
-- @live-proof: (SELECT public.fn_ca_owner_page_kind('alertmanager', 'DomainRegistrationExpiresWithin21Days', 'critical') = 'domain_renewal' AND public.fn_ca_owner_page_kind('alertmanager', 'DomainRegistrationExpiresWithin7Days', 'critical') = 'domain_renewal' AND public.fn_ca_owner_page_kind('alertmanager', 'TlsCertificateExpiresWithin7Days', 'critical') = 'certificate_expiry' AND public.fn_ca_owner_page_kind('alertmanager', 'DomainRegistrationExpiresWithin30Days', 'critical') IS NULL AND public.fn_ca_owner_page_kind('financial-alerts-backfill', 'fn_ca_hand_gap_watch', 'critical') = 'hand_delay' AND (SELECT count(*) FROM public.ca_owner_page_state WHERE kind IN ('domain_renewal', 'certificate_expiry')) = 2 AND strpos(pg_get_functiondef('public.fn_ca_a_real_alert_reaches_the_owner()'::regprocedure), 'WHEN ''domain_renewal'' THEN ''Domain Renewal Due''') > 0 AND (smarter_private.reliability_classify('alertmanager', 'TlsCertificateExpiresWithin7Days', 'critical', false)).incident_class = 'monitoring_self' AND (smarter_private.reliability_classify('alertmanager', 'DomainRegistrationExpiresWithin21Days', 'critical', false)).incident_class = 'monitoring_self')

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

-- Pre-image: the route maps none of these alerts yet, and its pages are never
-- diverted back into the store by the owner capture.
DO $pre$
BEGIN
  IF public.fn_ca_owner_page_kind('alertmanager', 'DomainRegistrationExpiresWithin7Days', 'critical') IS NOT NULL
     OR public.fn_ca_owner_page_kind('alertmanager', 'TlsCertificateExpiresWithin7Days', 'critical') IS NOT NULL
     OR public.fn_ca_owner_page_kind('financial-alerts-backfill', 'fn_ca_hand_gap_watch', 'critical') IS DISTINCT FROM 'hand_delay' THEN
    RAISE EXCEPTION 'OWNER_PAGE_KIND_PREIMAGE_CHANGED';
  END IF;
  IF public.fn_is_owner_operational_notification('47965354-0e56-43ef-931c-ddaab82af765'::uuid, 'system',
       'Domain Renewal Due',
       jsonb_build_object('source', 'owner-real-alert', 'kind', 'domain_renewal', 'alert', 'DomainRegistrationExpiresWithin21Days'))
     OR public.fn_is_owner_operational_notification('47965354-0e56-43ef-931c-ddaab82af765'::uuid, 'system',
       'Certificate Renewal Failed',
       jsonb_build_object('source', 'owner-real-alert', 'kind', 'certificate_expiry', 'alert', 'TlsCertificateExpiresWithin7Days')) THEN
    RAISE EXCEPTION 'EXPIRY_PAGE_WOULD_BE_DIVERTED';
  END IF;
END
$pre$;

ALTER TABLE public.ca_owner_page_state DROP CONSTRAINT ca_owner_page_state_kind_check;
ALTER TABLE public.ca_owner_page_state ADD CONSTRAINT ca_owner_page_state_kind_check
  CHECK (kind IN ('dealing', 'restarts', 'money', 'releases', 'daily_window', 'migrations',
                  'cutover_readiness', 'hand_delay', 'domain_renewal', 'certificate_expiry')) NOT VALID;
ALTER TABLE public.ca_owner_page_state VALIDATE CONSTRAINT ca_owner_page_state_kind_check;
INSERT INTO public.ca_owner_page_state (kind) VALUES ('domain_renewal'), ('certificate_expiry')
  ON CONFLICT (kind) DO NOTHING;

DO $patch$
DECLARE
  v_kind text := pg_get_functiondef('public.fn_ca_owner_page_kind(text,text,text)'::regprocedure);
  v_page text := pg_get_functiondef('public.fn_ca_a_real_alert_reaches_the_owner()'::regprocedure);
  c_kind_old constant text := E'THEN ''hand_delay''\n  END;';
  c_title_old constant text := E'               WHEN ''hand_delay'' THEN ''Unintended Delay Between Hands''\n';
  c_once constant text := 'anchor did not match exactly once';
BEGIN
  IF (length(v_kind) - length(replace(v_kind, c_kind_old, ''))) / length(c_kind_old) <> 1 THEN
    RAISE EXCEPTION 'fn_ca_owner_page_kind %', c_once;
  END IF;
  IF (length(v_page) - length(replace(v_page, c_title_old, ''))) / length(c_title_old) <> 1 THEN
    RAISE EXCEPTION 'fn_ca_a_real_alert_reaches_the_owner %', c_once;
  END IF;
  EXECUTE replace(v_kind, c_kind_old,
    E'THEN ''hand_delay''\n'
    || E'    WHEN p_source = ''alertmanager'' AND p_alertname IN (''DomainRegistrationExpiresWithin21Days'', ''DomainRegistrationExpiresWithin7Days'') AND p_severity = ''critical'' THEN ''domain_renewal''\n'
    || E'    WHEN p_source = ''alertmanager'' AND p_alertname = ''TlsCertificateExpiresWithin7Days'' AND p_severity = ''critical'' THEN ''certificate_expiry''\n'
    || E'  END;');
  EXECUTE replace(v_page, c_title_old,
    c_title_old
    || E'               WHEN ''domain_renewal'' THEN ''Domain Renewal Due''\n'
    || E'               WHEN ''certificate_expiry'' THEN ''Certificate Renewal Failed''\n');
END
$patch$;

-- The five new alerts are the pager's own road: monitoring_self, never the
-- 'unclassified' fallback. Insert-if-absent then update, as 20261210074614.
INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 100, '%', 'DomainRegistrationExpiresWithin21Days', '%', 'monitoring_self',
       'critical', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = '%' AND alertname_pattern = 'DomainRegistrationExpiresWithin21Days'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 100,
       incident_class = 'monitoring_self',
       default_severity = 'critical',
       escalate_immediately = false,
       is_incident = true,
       note = 'infra/monitoring/alert-rules.yml domain-registration and tls-certificate-expiry groups, read by collect-monitoring-health.sh (20261217184459, follow-up to incident 567fc8dd)'
 WHERE source_pattern = '%' AND alertname_pattern = 'DomainRegistrationExpiresWithin21Days'
   AND severity_pattern = '%';

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 100, '%', 'TlsCertificateExpiresWithin21Days', '%', 'monitoring_self',
       'warning', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = '%' AND alertname_pattern = 'TlsCertificateExpiresWithin21Days'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 100,
       incident_class = 'monitoring_self',
       default_severity = 'warning',
       escalate_immediately = false,
       is_incident = true,
       note = 'infra/monitoring/alert-rules.yml domain-registration and tls-certificate-expiry groups, read by collect-monitoring-health.sh (20261217184459, follow-up to incident 567fc8dd)'
 WHERE source_pattern = '%' AND alertname_pattern = 'TlsCertificateExpiresWithin21Days'
   AND severity_pattern = '%';

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 100, '%', 'TlsCertificateExpiresWithin7Days', '%', 'monitoring_self',
       'critical', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = '%' AND alertname_pattern = 'TlsCertificateExpiresWithin7Days'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 100,
       incident_class = 'monitoring_self',
       default_severity = 'critical',
       escalate_immediately = false,
       is_incident = true,
       note = 'infra/monitoring/alert-rules.yml domain-registration and tls-certificate-expiry groups, read by collect-monitoring-health.sh (20261217184459, follow-up to incident 567fc8dd)'
 WHERE source_pattern = '%' AND alertname_pattern = 'TlsCertificateExpiresWithin7Days'
   AND severity_pattern = '%';

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 100, '%', 'TlsCertificateExpiryUnreadable', '%', 'monitoring_self',
       'warning', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = '%' AND alertname_pattern = 'TlsCertificateExpiryUnreadable'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 100,
       incident_class = 'monitoring_self',
       default_severity = 'warning',
       escalate_immediately = false,
       is_incident = true,
       note = 'infra/monitoring/alert-rules.yml domain-registration and tls-certificate-expiry groups, read by collect-monitoring-health.sh (20261217184459, follow-up to incident 567fc8dd)'
 WHERE source_pattern = '%' AND alertname_pattern = 'TlsCertificateExpiryUnreadable'
   AND severity_pattern = '%';

-- @probe-for: public.fn_ca_owner_page_kind
-- A synthetic firing 21-day domain row pages the owner with "Domain Renewal
-- Due"; the 30-day notice and a warning page nobody. Everything unwinds.
DO $probe$
DECLARE
  v_owner uuid;
  v_paged bigint;
  v_name text;
BEGIN
  IF public.fn_ca_owner_page_kind('alertmanager', 'DomainRegistrationExpiresWithin21Days', 'critical') IS DISTINCT FROM 'domain_renewal'
     OR public.fn_ca_owner_page_kind('alertmanager', 'DomainRegistrationExpiresWithin7Days', 'critical') IS DISTINCT FROM 'domain_renewal'
     OR public.fn_ca_owner_page_kind('alertmanager', 'TlsCertificateExpiresWithin7Days', 'critical') IS DISTINCT FROM 'certificate_expiry'
     OR public.fn_ca_owner_page_kind('alertmanager', 'DomainRegistrationExpiresWithin30Days', 'critical') IS NOT NULL
     OR public.fn_ca_owner_page_kind('alertmanager', 'TlsCertificateExpiresWithin21Days', 'warning') IS NOT NULL
     OR public.fn_ca_owner_page_kind('alertmanager', 'TlsCertificateExpiresWithin7Days', 'warning') IS NOT NULL
     OR public.fn_ca_owner_page_kind('financial-alerts-backfill', 'fn_ca_hand_gap_watch', 'critical') IS DISTINCT FROM 'hand_delay'
     OR public.fn_ca_owner_page_kind('cutover-readiness-watch', 'CutoverReadinessAtRisk', 'critical') IS DISTINCT FROM 'cutover_readiness' THEN
    RAISE EXCEPTION 'fn_ca_owner_page_kind does not map the expiry alerts alone';
  END IF;
  FOREACH v_name IN ARRAY ARRAY['DomainRegistrationExpiresWithin21Days', 'TlsCertificateExpiresWithin21Days',
                                'TlsCertificateExpiresWithin7Days', 'TlsCertificateExpiryUnreadable'] LOOP
    IF (smarter_private.reliability_classify('alertmanager', v_name, 'critical', false)).incident_class
         IS DISTINCT FROM 'monitoring_self' THEN
      RAISE EXCEPTION '% did not classify as monitoring_self', v_name;
    END IF;
  END LOOP;
  -- The full road, where a page has someone to reach: a synthetic firing
  -- row through the real trigger, then everything unwinds.
  SELECT r.user_id INTO v_owner FROM public.ca_incident_recipients r
   WHERE r.scope = 'platform' AND r.active AND r.senior AND r.user_id IS NOT NULL
   LIMIT 1;
  IF v_owner IS NOT NULL THEN
    UPDATE public.ca_owner_page_state
       SET last_firing_at = NULL, last_paged_at = NULL, window_started_at = NULL, pages_in_window = 0
     WHERE kind = 'domain_renewal';
    INSERT INTO public.operational_alert_events (source, alertname, severity, status, event_key, payload)
    VALUES ('alertmanager', 'DomainRegistrationExpiresWithin21Days', 'critical', 'firing',
            'probe-20261217184459',
            jsonb_build_object('alert', jsonb_build_object(
              'labels', jsonb_build_object('alertname', 'DomainRegistrationExpiresWithin21Days', 'domain', 'probe.invalid'),
              'annotations', jsonb_build_object('summary', 'The probe.invalid registration expires in 20d; renew it at the registrar'))));
    SELECT count(*) INTO v_paged FROM public.notifications
     WHERE user_id = v_owner AND created_at >= now() AND title = 'Domain Renewal Due';
    IF v_paged < 1 THEN
      RAISE EXCEPTION 'a firing 21-day domain alert did not page the owner';
    END IF;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
