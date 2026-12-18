-- 20261218164513_a_provider_suspension_pages_the_owner.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- A PROVIDER SUSPENSION PAGES THE OWNER (2026-12-18).
--
-- WHAT WAS TRUE. At 04:50:42 America/Chicago on 2026-12-18 every Hetzner
-- server of the platform stopped answering in the same minute: the engine
-- (engine.smarter.poker, Ashburn), the client static origin
-- (ca-static.smarter.poker, Ashburn) and the Backup host (Nuremberg). The
-- provider had suspended the account's products for an overdue invoice. Only
-- the owner can pay a provider. He paid about 10:05, the block lifted about
-- 10:16, the engine restarted itself at 10:16:58 and dealt again at 10:18:28:
-- 5 hours 28 minutes with no hand dealt. Alertmanager and Prometheus run ON
-- engine-01, so every page they deliver was down with the host. The outside
-- watch (public.fn_ca_engine_crash_watch_tick, pg_cron on the database host,
-- which is not at the provider) read only the engine, and its quiet rule
-- (public.fn_ca_engine_quiet_reason) treats 04:00 to 06:00 Chicago as
-- maintenance, so EngineUnreachable waited until 06:00. Nothing told the
-- owner that the one action that could end the outage was his.
--
-- WHAT THIS CHANGES (one transaction):
--   1. The tick reads a SECOND, independent provider host. When the engine
--      read gets no HTTP answer at all, the same tick reads
--      https://ca-static.smarter.poker/build-info.json through the same
--      pgsql-http handle, bounded like the DNS reading (connect 2 s, total
--      1.5 s), and restores the shared curl options as before. No new cron
--      job: the existing 15-second tick carries it. Budget of a failing
--      tick: 5 s engine read + two DNS reads of at most 1.5 s + 1.5 s origin
--      read = 9.5 s, inside the tick's 12 s statement timeout (11 s if the
--      shared handle carries the whole-second aliases).
--   2. smarter_private.ca_provider_probe_failure_kind names what one read
--      observed: 'answered' (any HTTP status: the host is there),
--      'connection' (TCP never connected: timed out, refused, no route), or
--      'unattributed' (a TLS-phase failure, a name that did not resolve, a
--      read that connected and then stalled, or an error it does not know).
--   3. public.fn_ca_provider_hosts_watch_step gives every tick one of four
--      verdicts and keeps them apart (CLAUDE.md 10.86):
--        answering          either host returned an HTTP status;
--        dark               BOTH reads failed at connection level, AND the
--                           same tick's control read through dns.google
--                           answered with the delegation intact (the prober
--                           can reach the internet and the name still points
--                           at the hosts), AND neither failure carries the
--                           December 9 near-prober signature, AND no engine
--                           lease was written in the last 30 seconds;
--        maintenance_break  a recorded engine maintenance break covers the
--                           instant (the break rows fn_ca_engine_quiet_reason
--                           reads; NOT its blanket 04:00 to 06:00 window,
--                           which is what hid this outage for 70 minutes);
--        could_not_tell     anything else. It pages nobody, and two in a row
--                           end an undeclared stretch (the December 9 rule:
--                           one unattributed sample does not decide, two do).
--   4. ProviderHostsUnreachable (source provider-hosts-watch, critical) is
--      recorded once when the stretch has been dark for 180 seconds with at
--      least 8 dark samples, again every 12 hours while it lasts, and is
--      resolved on the first tick either host answers.
--      THE THRESHOLD AND ITS BASIS: the tick runs every 15 seconds, so 180
--      seconds is 12 ticks and 8 samples tolerate four skipped or undecided
--      ticks. It must outlast everything short that has been measured or is
--      scheduled: the December 4 reachability failure lasted 41 seconds
--      (20261205210935); the engine process is down for about 2 of the 5
--      minutes of a scheduled cutover (CLAUDE.md section 13, invariant 1),
--      which never touches the static origin; a client publish swaps one
--      symlink and takes the origin down for no time at all. 180 seconds is
--      above all three and is 0.9 percent of the 328 minutes this outage ran.
--      It is distinct from EngineUnreachable, which keeps its own 25-second
--      rule, its quiet windows and its page unchanged.
--   5. The owner page route gains the kind 'hosting_account' with its own
--      episode clock in ca_owner_page_state: title "Hosting Account Needs A
--      Look", the alert's own summary (every server at the hosting provider
--      stopped answering at once; check the provider's invoices and status
--      page first; recovery is automatic after payment). The route's shared
--      cadence applies as it does to domain_renewal: one page per episode, a
--      reminder after 12 hours.
--   6. The alert is classified monitoring_self in the data-only follow-on
--      20261218164602, as 20261217185313 did for the expiry alerts.
--
-- WHY A WATCH IS THE RIGHT SHAPE HERE (CLAUDE.md 10.11, 10.12). The cause is
-- an unpaid invoice at a provider no agent tool can read or pay; there is no
-- line of this platform to change that prevents it. What this platform got
-- wrong, and what this changes at its source, is that the only watch outside
-- the provider could not tell a provider outage from an engine outage and
-- had nobody to tell. It repairs nothing, moves no money and adds no job.
--
-- Not touched: any player, chip, seat or ledger row; the engine step
-- (public.fn_ca_engine_crash_watch_step) and its 25-second rule, lease guard,
-- quiet windows, page and outcome record. No hot-table lock and no foreign
-- key: two new private tables of two rows and a log, ca_owner_page_state
-- (10 rows), and function bodies.
--
-- Law test: tests/a-provider-suspension-pages-the-owner.law.test.ts
-- Native proof: scripts/ci/test-a-provider-suspension-pages-the-owner.py
--
-- @replaces-md5: public.fn_ca_engine_crash_watch_tick()=d2bd3db14bcfeea9e9d515b4ba2b51fb
-- @probe-exempt: public.fn_ca_engine_crash_watch_tick runs live HTTPS requests to engine-01, dns.google and the static origin and writes the live watch state; the provider step it feeds is probed below on the drill key and the native proof runs the tick itself against a stand-in http
-- @probe-exempt: public.fn_ca_a_real_alert_reaches_the_owner trigger function on operational_alert_events, not callable directly; the probe below drives it with a synthetic firing row and unwinds
-- @live-proof: (SELECT md5(pg_get_functiondef('public.fn_ca_engine_crash_watch_tick()'::regprocedure)) = '2a86554ff5cb4ee31e37cf8b91f71e03' AND public.fn_ca_owner_page_kind('provider-hosts-watch', 'ProviderHostsUnreachable', 'critical') = 'hosting_account' AND public.fn_ca_owner_page_kind('provider-hosts-watch', 'ProviderHostsWatchDrill', 'critical') IS NULL AND public.fn_ca_owner_page_kind('alertmanager', 'DomainRegistrationExpiresWithin7Days', 'critical') = 'domain_renewal' AND (SELECT count(*) FROM public.ca_owner_page_state WHERE kind = 'hosting_account') = 1 AND strpos(pg_get_functiondef('public.fn_ca_a_real_alert_reaches_the_owner()'::regprocedure), 'WHEN ''hosting_account'' THEN ''Hosting Account Needs A Look''') > 0 AND smarter_private.ca_provider_probe_failure_kind(NULL, 'Connection timed out after 5001 milliseconds') = 'connection' AND smarter_private.ca_provider_probe_failure_kind(NULL, 'Failed to connect to engine.smarter.poker port 443: Connection refused') = 'connection' AND smarter_private.ca_provider_probe_failure_kind(NULL, 'OpenSSL SSL_connect: SSL_ERROR_SYSCALL in connection to engine.smarter.poker:443') = 'unattributed' AND smarter_private.ca_provider_probe_failure_kind(NULL, 'SSL connection timeout') = 'unattributed' AND smarter_private.ca_provider_probe_failure_kind(502, NULL) = 'answered' AND (SELECT count(*) FROM smarter_private.ca_provider_hosts_watch_state WHERE watch_key IN ('live', 'drill')) = 2 AND NOT has_function_privilege('anon', 'public.fn_ca_provider_hosts_watch_step(text,jsonb,timestamp with time zone)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_ca_provider_hosts_watch_step(text,jsonb,timestamp with time zone)', 'EXECUTE') AND NOT has_table_privilege('anon', 'smarter_private.ca_provider_hosts_events', 'SELECT') AND has_function_privilege('service_role', 'public.fn_ca_engine_crash_watch_tick()', 'EXECUTE'))

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

-- Pre-images: the tick is the body 20261210104822 installed (its recorded
-- post-image), and the route maps nothing for the new alert yet while every
-- kind it already has still answers.
DO $preimage$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_engine_crash_watch_tick()'::regprocedure))
     IS DISTINCT FROM 'd2bd3db14bcfeea9e9d515b4ba2b51fb' THEN
    RAISE EXCEPTION 'ENGINE_WATCH_PREIMAGE_CHANGED: public.fn_ca_engine_crash_watch_tick() is no longer the definition this migration read'
      USING ERRCODE = '55000';
  END IF;
  IF public.fn_ca_owner_page_kind('provider-hosts-watch', 'ProviderHostsUnreachable', 'critical') IS NOT NULL
     OR public.fn_ca_owner_page_kind('alertmanager', 'DomainRegistrationExpiresWithin7Days', 'critical') IS DISTINCT FROM 'domain_renewal'
     OR public.fn_ca_owner_page_kind('alertmanager', 'TlsCertificateExpiresWithin7Days', 'critical') IS DISTINCT FROM 'certificate_expiry'
     OR public.fn_ca_owner_page_kind('financial-alerts-backfill', 'fn_ca_hand_gap_watch', 'critical') IS DISTINCT FROM 'hand_delay' THEN
    RAISE EXCEPTION 'OWNER_PAGE_KIND_PREIMAGE_CHANGED' USING ERRCODE = '55000';
  END IF;
END
$preimage$;

-- ---------------------------------------------------------------------------
-- 1. State and record. No foreign key (DDL policy rule 7).
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS smarter_private.ca_provider_hosts_watch_state (
  watch_key text PRIMARY KEY CHECK (watch_key IN ('live', 'drill')),
  last_run_at timestamptz,
  last_verdict text CHECK (last_verdict IN ('answering', 'dark', 'maintenance_break', 'could_not_tell')),
  last_answer_at timestamptz,
  dark_since timestamptz,
  dark_samples integer NOT NULL DEFAULT 0,
  unknown_streak integer NOT NULL DEFAULT 0,
  declared_at timestamptz,
  alert_event_key text,
  last_emit_at timestamptz,
  emits integer NOT NULL DEFAULT 0,
  last_result jsonb NOT NULL DEFAULT '{}'::jsonb
);
ALTER TABLE smarter_private.ca_provider_hosts_watch_state ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON smarter_private.ca_provider_hosts_watch_state FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON smarter_private.ca_provider_hosts_watch_state TO service_role;
COMMENT ON TABLE smarter_private.ca_provider_hosts_watch_state IS
  'One row per watch key for the provider hosts watch: the current stretch in which the engine and the client static origin both failed at connection level, read from outside the provider by fn_ca_engine_crash_watch_tick (20261218164513).';
INSERT INTO smarter_private.ca_provider_hosts_watch_state (watch_key) VALUES ('live'), ('drill')
  ON CONFLICT (watch_key) DO NOTHING;

CREATE TABLE IF NOT EXISTS smarter_private.ca_provider_hosts_events (
  id bigserial PRIMARY KEY,
  watch_key text NOT NULL CHECK (watch_key IN ('live', 'drill')),
  kind text NOT NULL CHECK (kind IN ('declared', 'reminder', 'recovered')),
  at timestamptz NOT NULL,
  dark_since timestamptz NOT NULL,
  dark_samples integer NOT NULL,
  alert_event_key text,
  alert_event_id bigint,
  evidence jsonb NOT NULL DEFAULT '{}'::jsonb,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE smarter_private.ca_provider_hosts_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON smarter_private.ca_provider_hosts_events FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON SEQUENCE smarter_private.ca_provider_hosts_events_id_seq FROM PUBLIC, anon, authenticated;
GRANT SELECT ON smarter_private.ca_provider_hosts_events TO service_role;
COMMENT ON TABLE smarter_private.ca_provider_hosts_events IS
  'Each time the provider hosts watch declared, re-announced or closed an episode in which every watched host at the hosting provider was dark at once. Append-only (20261218164513).';

CREATE OR REPLACE FUNCTION smarter_private.ca_provider_hosts_events_append_only()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'pg_catalog'
AS $function$
BEGIN
  RAISE EXCEPTION 'smarter_private.ca_provider_hosts_events is append-only';
END
$function$;

DROP TRIGGER IF EXISTS ca_provider_hosts_events_append_only ON smarter_private.ca_provider_hosts_events;
CREATE TRIGGER ca_provider_hosts_events_append_only
  BEFORE UPDATE OR DELETE ON smarter_private.ca_provider_hosts_events
  FOR EACH ROW EXECUTE FUNCTION smarter_private.ca_provider_hosts_events_append_only();

-- ---------------------------------------------------------------------------
-- 2. What one read observed. 'connection' only when TCP never connected: a
--    blocked address drops or refuses the SYN. Anything that got as far as
--    TLS ("SSL connection timeout", the December 9 SSL_connect resets), a
--    name that did not resolve, or a read that connected and then stalled
--    ("... with 0 bytes received") proves nothing about the host's address
--    and stays 'unattributed'. strpos for 'SSL', not LIKE (20261210053624).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION smarter_private.ca_provider_probe_failure_kind(p_http_status integer, p_error text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path TO 'pg_catalog'
AS $function$
  SELECT CASE
    WHEN p_http_status IS NOT NULL THEN 'answered'
    WHEN p_error IS NULL OR btrim(p_error) = '' THEN 'unattributed'
    WHEN strpos(p_error, 'SSL') > 0 OR strpos(p_error, 'TLS') > 0
      OR p_error ILIKE '%certificate%' OR p_error ILIKE '%resolv%'
      OR p_error ILIKE '%bytes received%' THEN 'unattributed'
    WHEN p_error ILIKE '%connection timed out%' OR p_error ILIKE '%connection timeout%'
      OR p_error ILIKE '%failed to connect%' OR p_error ILIKE '%connection refused%'
      OR p_error ILIKE '%couldn''t connect to server%' OR p_error ILIKE '%no route to host%'
      OR p_error ILIKE '%timeout was reached%' THEN 'connection'
    ELSE 'unattributed'
  END
$function$;

-- ---------------------------------------------------------------------------
-- 3. The step: one verdict per tick, one alert per episode.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_ca_provider_hosts_watch_step(
  p_key text, p_probe jsonb, p_now timestamptz DEFAULT clock_timestamp())
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'smarter_private'
AS $function$
DECLARE
  -- 180 seconds is 12 ticks of 15 seconds. It outlasts the 41-second
  -- reachability failure of December 4 and the about 120 seconds an engine
  -- is down inside a scheduled cutover (which never touches the origin).
  c_min_dark constant interval := interval '180 seconds';
  -- 8 of those 12 ticks must have been dark: four may be skipped or undecided.
  c_min_dark_samples constant integer := 8;
  -- The owner page route reminds after 12 hours; a row one minute past that
  -- is the one it turns into the reminder.
  c_reannounce constant interval := interval '12 hours 1 minute';
  st smarter_private.ca_provider_hosts_watch_state;
  e jsonb := CASE WHEN jsonb_typeof(p_probe->'engine') = 'object' THEN p_probe->'engine' ELSE '{}'::jsonb END;
  o jsonb := CASE WHEN jsonb_typeof(p_probe->'origin') = 'object' THEN p_probe->'origin' END;
  v_engine_kind text;
  v_origin_kind text;
  v_ref_ms numeric;
  v_near boolean := false;
  v_hb numeric;
  v_dns text := p_probe#>>'{dns,delegation}';
  v_verdict text;
  v_reason text;
  v_alertname text := CASE WHEN p_key = 'drill' THEN 'ProviderHostsWatchDrill' ELSE 'ProviderHostsUnreachable' END;
  v_scope text := CASE WHEN p_key = 'drill' THEN 'provider-hosts-watch-drill' ELSE 'club-arena-provider-hosts' END;
  v_summary text;
  v_event_key text;
  v_alert bigint;
  v_event_kind text;
  v_evidence jsonb;
  v_result jsonb := '{}'::jsonb;
BEGIN
  IF p_key NOT IN ('live', 'drill') THEN
    RAISE EXCEPTION 'unknown watch key %', p_key;
  END IF;
  SELECT * INTO STRICT st FROM smarter_private.ca_provider_hosts_watch_state WHERE watch_key = p_key FOR UPDATE;

  v_engine_kind := smarter_private.ca_provider_probe_failure_kind(
    nullif(e->>'http_status', '')::integer, e->>'error');
  v_origin_kind := CASE WHEN o IS NULL THEN 'not_read'
    ELSE smarter_private.ca_provider_probe_failure_kind(nullif(o->>'http_status', '')::integer, o->>'error') END;

  IF v_engine_kind = 'answered' OR v_origin_kind = 'answered' THEN
    v_verdict := 'answering';
  ELSE
    -- The December 9 signature, judged for both reads against the engine's
    -- reference round trip (both hosts are in the same Ashburn location).
    SELECT s.path_rtt_ref_ms INTO v_ref_ms
      FROM smarter_private.ca_engine_crash_watch_state s
     WHERE s.watch_key = p_key AND s.path_rtt_sampled_at > p_now - interval '2 hours';
    v_near := smarter_private.ca_engine_probe_reset_near_prober(
                nullif(e->>'http_status', '')::integer, e->>'error', nullif(e->>'elapsed_ms', '')::numeric, v_ref_ms)
           OR smarter_private.ca_engine_probe_reset_near_prober(
                nullif(o->>'http_status', '')::integer, o->>'error', nullif(o->>'elapsed_ms', '')::numeric, v_ref_ms);
    -- Any engine writing a lease reaches this database from the provider's
    -- network, so the provider's hosts are not all dark.
    IF p_key = 'live' THEN
      SELECT extract(epoch FROM (clock_timestamp() - max(l.heartbeat_at))) INTO v_hb
        FROM public.engine_table_leases l;
    ELSE
      v_hb := nullif(p_probe->>'heartbeat_age_s', '')::numeric;
    END IF;

    IF p_key = 'live' AND public.fn_ca_engine_quiet_reason(p_now)
         IN ('a maintenance break was in progress', 'inside a logged maintenance break') THEN
      -- The scheduled cutover's own exclusion, from the break rows alone.
      v_verdict := 'maintenance_break';
    ELSIF v_engine_kind = 'connection' AND v_origin_kind = 'connection'
          AND v_dns = 'expected' AND NOT v_near
          AND NOT coalesce(v_hb >= 0 AND v_hb < 30, false) THEN
      v_verdict := 'dark';
    ELSE
      v_verdict := 'could_not_tell';
      v_reason := CASE
        WHEN v_near THEN 'a failure carries the near-prober reset signature'
        WHEN v_engine_kind <> 'connection' THEN 'the engine read did not fail at connection level'
        WHEN v_origin_kind = 'not_read' THEN 'the static origin was not read'
        WHEN v_origin_kind <> 'connection' THEN 'the static origin read did not fail at connection level'
        WHEN v_dns = 'changed' THEN 'public DNS delegation moved, which is the domain and not the provider'
        WHEN v_dns IS DISTINCT FROM 'expected' THEN 'the control read through dns.google did not answer, so the prober may be blind'
        ELSE 'an engine lease was written in the last 30 seconds' END;
    END IF;
  END IF;

  v_evidence := jsonb_strip_nulls(jsonb_build_object(
    'engine', jsonb_build_object('kind', v_engine_kind, 'http_status', e->'http_status',
                                 'error', nullif(regexp_replace(left(e->>'error', 120), '[[:cntrl:]]+', ' ', 'g'), ''),
                                 'elapsed_ms', e->'elapsed_ms'),
    'origin', jsonb_build_object('kind', v_origin_kind, 'http_status', o->'http_status',
                                 'error', nullif(regexp_replace(left(o->>'error', 120), '[[:cntrl:]]+', ' ', 'g'), ''),
                                 'elapsed_ms', o->'elapsed_ms'),
    'dns', v_dns, 'near_prober', v_near, 'lease_age_s', round(v_hb), 'reason', v_reason));

  IF v_verdict = 'answering' THEN
    IF st.declared_at IS NOT NULL THEN
      PERFORM public.fn_record_operational_alert('provider-hosts-watch', st.alert_event_key || ':resolved',
        v_alertname, 'resolved', 'critical',
        jsonb_build_object('target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca',
                           'resolved_at', p_now, 'resolves', st.alert_event_key,
                           'summary', 'A server at the hosting provider is answering again.',
                           'labels', jsonb_build_object('alertname', v_alertname, 'severity', 'critical',
                                                        'component', 'hosting-provider', 'scope_id', v_scope,
                                                        'run', st.alert_event_key),
                           'drill', p_key = 'drill'));
      INSERT INTO smarter_private.ca_provider_hosts_events
        (watch_key, kind, at, dark_since, dark_samples, alert_event_key, evidence)
      VALUES (p_key, 'recovered', p_now, st.dark_since, st.dark_samples, st.alert_event_key, v_evidence);
      v_result := jsonb_build_object('recovered', st.alert_event_key);
    END IF;
    st.last_answer_at := p_now;
    st.dark_since := NULL; st.dark_samples := 0; st.unknown_streak := 0;
    st.declared_at := NULL; st.alert_event_key := NULL; st.last_emit_at := NULL;
  ELSIF v_verdict = 'dark' THEN
    st.dark_since := coalesce(st.dark_since, p_now);
    st.dark_samples := st.dark_samples + 1;
    st.unknown_streak := 0;
    IF st.declared_at IS NULL AND p_now - st.dark_since >= c_min_dark
       AND st.dark_samples >= c_min_dark_samples THEN
      v_event_kind := 'declared';
      st.declared_at := p_now;
      st.alert_event_key := 'provider-dark:' || p_key || ':' || floor(extract(epoch FROM st.dark_since))::bigint::text;
      v_event_key := st.alert_event_key;
    ELSIF st.declared_at IS NOT NULL AND p_now - st.last_emit_at >= c_reannounce THEN
      v_event_kind := 'reminder';
      v_event_key := st.alert_event_key || ':reminder:' || st.emits::text;
    END IF;
    IF v_event_kind IS NOT NULL THEN
      v_summary := format(
        'Every server at the hosting provider stopped answering at once: the engine and the client origin have both been unreachable since %s. Check the provider''s invoices and status page first. Recovery is automatic after payment.',
        to_char(st.dark_since AT TIME ZONE 'America/Chicago', 'FMHH12:MI AM "Central on" FMMon FMDD'));
      v_alert := public.fn_record_operational_alert('provider-hosts-watch', v_event_key, v_alertname, 'firing', 'critical',
        jsonb_build_object(
          'target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca',
          'summary', v_summary, 'detected_at', p_now, 'dark_since', st.dark_since,
          'labels', jsonb_build_object('alertname', v_alertname, 'severity', 'critical',
                                       'component', 'hosting-provider', 'scope_id', v_scope,
                                       'run', st.alert_event_key),
          'alert', jsonb_build_object(
            'labels', jsonb_build_object('alertname', v_alertname, 'severity', 'critical', 'component', 'hosting-provider'),
            'annotations', jsonb_build_object('summary', v_summary)),
          'evidence', v_evidence || jsonb_build_object('dark_samples', st.dark_samples),
          'drill', p_key = 'drill'));
      st.last_emit_at := p_now;
      st.emits := st.emits + 1;
      INSERT INTO smarter_private.ca_provider_hosts_events
        (watch_key, kind, at, dark_since, dark_samples, alert_event_key, alert_event_id, evidence)
      VALUES (p_key, v_event_kind, p_now, st.dark_since, st.dark_samples, v_event_key, v_alert, v_evidence);
      v_result := jsonb_build_object(v_event_kind, v_event_key, 'alert_event_id', v_alert);
    END IF;
  ELSIF v_verdict = 'could_not_tell' THEN
    st.unknown_streak := st.unknown_streak + 1;
    -- Two undecided ticks in a row end an undeclared stretch. A declared
    -- episode ends only when a host answers.
    IF st.declared_at IS NULL AND st.unknown_streak >= 2 THEN
      st.dark_since := NULL; st.dark_samples := 0;
    END IF;
  END IF;
  -- 'maintenance_break' changes nothing: it neither counts nor resets.

  v_result := v_result || jsonb_build_object('verdict', v_verdict, 'at', p_now,
    'dark_since', st.dark_since, 'dark_samples', st.dark_samples) || jsonb_build_object('observed', v_evidence);
  UPDATE smarter_private.ca_provider_hosts_watch_state
     SET last_run_at = clock_timestamp(), last_verdict = v_verdict, last_answer_at = st.last_answer_at,
         dark_since = st.dark_since, dark_samples = st.dark_samples, unknown_streak = st.unknown_streak,
         declared_at = st.declared_at, alert_event_key = st.alert_event_key, last_emit_at = st.last_emit_at,
         emits = st.emits, last_result = v_result
   WHERE watch_key = p_key;
  RETURN v_result;
END
$function$;

-- ---------------------------------------------------------------------------
-- 4. The tick: the 20261210104822 body, plus the second read and the step.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_ca_engine_crash_watch_tick()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
SET statement_timeout TO '12s'
AS $function$
DECLARE
  v_status integer;
  v_body text;
  v_health jsonb;
  v_error text;
  v_started timestamptz;
  v_elapsed_ms numeric;
  v_connect_option text;
  v_total_option text;
  v_options jsonb;
  v_restore jsonb;
  v_legacy_timeout text;
  v_empty boolean;
  v_rtt_due boolean;  -- 20261210053624
  v_rtt_started timestamptz;
  v_rtt_status integer;
  v_rtt_ms numeric;
  v_dns jsonb;  -- 20261210052723
  v_origin_status integer;  -- 20261218164513: the second provider host
  v_origin_error text;
  v_origin_started timestamptz;
  v_origin_ms numeric;
  v_origin jsonb;
  v_engine_result jsonb;
  v_provider jsonb;
BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtextextended('ca-engine-crash-watch-tick', 0)) THEN
    RETURN jsonb_build_object('skipped', 'busy');
  END IF;

  -- pgsql-http 1.6 keeps curlopts outside SQL transactions. Save just the
  -- effective aliases. Never reset a shared handle that has unrelated options.
  SELECT count(*) = 0, coalesce(jsonb_object_agg(curlopt, value) FILTER (WHERE curlopt IN
    ('CURLOPT_CONNECTTIMEOUT','CURLOPT_CONNECTTIMEOUT_MS','CURLOPT_TIMEOUT','CURLOPT_TIMEOUT_MS')), '{}'::jsonb)
    INTO v_empty, v_options FROM extensions.http_list_curlopt();
  v_connect_option := CASE WHEN v_options ? 'CURLOPT_CONNECTTIMEOUT_MS' THEN 'CURLOPT_CONNECTTIMEOUT_MS'
                           ELSE 'CURLOPT_CONNECTTIMEOUT' END;
  v_total_option := CASE WHEN v_options ? 'CURLOPT_TIMEOUT' AND NOT v_options ? 'CURLOPT_TIMEOUT_MS'
                         THEN 'CURLOPT_TIMEOUT' ELSE 'CURLOPT_TIMEOUT_MS' END;
  v_restore := jsonb_build_object(v_connect_option, coalesce(v_options->>v_connect_option, '1'),
                                  v_total_option, coalesce(v_options->>v_total_option, '5000'));
  -- The list call above loads the extension and registers its user-settable
  -- legacy override. A nonzero override takes precedence over libcurl's total.
  v_legacy_timeout := nullif(current_setting('http.timeout_msec', true), '0');
  BEGIN
    PERFORM extensions.http_set_curlopt(v_connect_option,
      CASE v_connect_option WHEN 'CURLOPT_CONNECTTIMEOUT_MS' THEN '5000' ELSE '5' END);
    PERFORM extensions.http_set_curlopt(v_total_option,
      CASE v_total_option WHEN 'CURLOPT_TIMEOUT_MS' THEN '5000' ELSE '5' END);
    IF v_legacy_timeout IS NOT NULL THEN PERFORM set_config('http.timeout_msec', '0', true); END IF;
    v_started := clock_timestamp();
    SELECT h.status, h.content INTO v_status, v_body
      FROM extensions.http((
        'GET', 'https://engine.smarter.poker/health',
        ARRAY[extensions.http_header('User-Agent', 'club-arena-engine-crash-watch')],
        NULL, NULL)::extensions.http_request) h;
    v_elapsed_ms := trunc(extract(epoch FROM clock_timestamp() - v_started) * 1000);
    -- 20261210052723: a failed read also reads public DNS through an outside
    -- resolver, so the alert names whether the domain's delegation, rather
    -- than the engine, failed (the 2026-12-09 expiry moved smarter.poker to
    -- parking nameservers while the engine kept serving). It is read after
    -- the elapsed time is taken, so the probe-path comparison never counts it.
    IF v_status IS DISTINCT FROM 200 THEN
      v_dns := smarter_private.ca_engine_public_dns_reading(v_connect_option, v_total_option);
    END IF;
    -- THE REFERENCE ROUND TRIP (20261210053624). Every five minutes, after a
    -- healthy read, time one OPTIONS that engine-01's Caddy answers itself
    -- (204, no engine work): DNS, TCP, TLS and one request. A failure later
    -- that completes in under half of this cannot have come from engine-01.
    SELECT s.path_rtt_sampled_at IS NULL OR s.path_rtt_sampled_at < clock_timestamp() - interval '5 minutes'
      INTO v_rtt_due FROM smarter_private.ca_engine_crash_watch_state s WHERE s.watch_key = 'live';
    IF v_status = 200 AND v_rtt_due AND v_elapsed_ms < 2000 THEN
      BEGIN
        v_rtt_started := clock_timestamp();
        SELECT h.status INTO v_rtt_status
          FROM extensions.http((
            'OPTIONS', 'https://engine.smarter.poker/health',
            ARRAY[extensions.http_header('User-Agent', 'club-arena-engine-crash-watch')],
            NULL, NULL)::extensions.http_request) h;
        IF v_rtt_status BETWEEN 200 AND 299 THEN
          v_rtt_ms := trunc(extract(epoch FROM clock_timestamp() - v_rtt_started) * 1000);
        END IF;
      EXCEPTION WHEN OTHERS THEN
        v_rtt_ms := NULL;  -- a missing reference only means no failure can be attributed
      END;
    END IF;
  EXCEPTION
    WHEN query_canceled OR assert_failure THEN
      -- The local legacy override already rolled back in this subtransaction.
      IF v_empty THEN PERFORM extensions.http_reset_curlopt();
      ELSE PERFORM extensions.http_set_curlopt(key, value) FROM jsonb_each_text(v_restore); END IF;
      RAISE;
    WHEN OTHERS THEN
      v_status := NULL;
      v_error := left(SQLERRM, 300);
      -- The failed read's own duration, taken before the DNS reading below.
      v_elapsed_ms := trunc(extract(epoch FROM clock_timestamp() - v_started) * 1000);
      BEGIN
        v_dns := smarter_private.ca_engine_public_dns_reading(v_connect_option, v_total_option);
      EXCEPTION
        WHEN query_canceled OR assert_failure THEN
          IF v_empty THEN PERFORM extensions.http_reset_curlopt();
          ELSE PERFORM extensions.http_set_curlopt(key, value) FROM jsonb_each_text(v_restore); END IF;
          RAISE;
        WHEN OTHERS THEN
          v_dns := jsonb_build_object('delegation', 'unknown', 'error', left(SQLERRM, 120));
      END;
  END;
  v_elapsed_ms := coalesce(v_elapsed_ms, trunc(extract(epoch FROM clock_timestamp() - v_started) * 1000));
  -- THE SECOND PROVIDER HOST (20261218164513). When the engine read got no
  -- HTTP answer at all, read the client static origin, which shares the
  -- hosting provider and nothing else with engine-01. Both failing at
  -- connection level, with the DNS reading above as the proof that this
  -- prober can reach the internet, is the provider account and not the
  -- engine (2026-12-18: an unpaid invoice blocked every server's address).
  -- Bounded like the DNS reading so a failing tick stays inside 12 s:
  -- 5 s health read + two DNS reads of at most 1.5 s + this 1.5 s.
  IF v_status IS NULL THEN
    BEGIN
      PERFORM extensions.http_set_curlopt(v_connect_option,
        CASE v_connect_option WHEN 'CURLOPT_CONNECTTIMEOUT_MS' THEN '1500' ELSE '2' END);
      PERFORM extensions.http_set_curlopt(v_total_option,
        CASE v_total_option WHEN 'CURLOPT_TIMEOUT_MS' THEN '1500' ELSE '2' END);
      -- The failed health read's subtransaction took its override with it.
      IF v_legacy_timeout IS NOT NULL THEN PERFORM set_config('http.timeout_msec', '0', true); END IF;
      v_origin_started := clock_timestamp();
      SELECT h.status INTO v_origin_status
        FROM extensions.http((
          'GET', 'https://ca-static.smarter.poker/build-info.json',
          ARRAY[extensions.http_header('User-Agent', 'club-arena-engine-crash-watch')],
          NULL, NULL)::extensions.http_request) h;
      v_origin_ms := trunc(extract(epoch FROM clock_timestamp() - v_origin_started) * 1000);
    EXCEPTION
      WHEN query_canceled OR assert_failure THEN
        IF v_empty THEN PERFORM extensions.http_reset_curlopt();
        ELSE PERFORM extensions.http_set_curlopt(key, value) FROM jsonb_each_text(v_restore); END IF;
        RAISE;
      WHEN OTHERS THEN
        v_origin_status := NULL;
        v_origin_error := left(SQLERRM, 300);
        v_origin_ms := trunc(extract(epoch FROM clock_timestamp() - v_origin_started) * 1000);
    END;
    v_origin := jsonb_build_object('http_status', v_origin_status, 'error', v_origin_error,
                                   'elapsed_ms', v_origin_ms);
  END IF;
  IF v_legacy_timeout IS NOT NULL THEN PERFORM set_config('http.timeout_msec', v_legacy_timeout, true); END IF;
  IF v_empty THEN PERFORM extensions.http_reset_curlopt();
  ELSE PERFORM extensions.http_set_curlopt(key, value) FROM jsonb_each_text(v_restore); END IF;

  IF v_status = 200 THEN
    BEGIN
      v_health := v_body::jsonb;
    EXCEPTION WHEN OTHERS THEN
      v_error := 'the body was not JSON';
    END;
  END IF;
  v_engine_result := public.fn_ca_engine_crash_watch_step('live', jsonb_build_object(
    'health', v_health, 'http_status', v_status, 'error', v_error, 'elapsed_ms', v_elapsed_ms,
    'path_rtt_sample_ms', v_rtt_ms, 'dns', v_dns));
  -- THE PROVIDER VERDICT (20261218164513), after the engine step and never
  -- able to undo it: a failure here is a warning and a recorded error.
  BEGIN
    v_provider := public.fn_ca_provider_hosts_watch_step('live', jsonb_build_object(
      'engine', jsonb_build_object('http_status', v_status, 'error', v_error, 'elapsed_ms', v_elapsed_ms),
      'origin', v_origin, 'dns', v_dns));
  EXCEPTION
    WHEN query_canceled OR assert_failure THEN RAISE;
    WHEN OTHERS THEN
      RAISE WARNING 'fn_ca_provider_hosts_watch_step failed: % %', SQLSTATE, SQLERRM;
      v_provider := jsonb_build_object('error', left(SQLSTATE || ': ' || SQLERRM, 200));
  END;
  RETURN v_engine_result || jsonb_build_object('provider_hosts', v_provider);
END
$function$;

REVOKE ALL ON FUNCTION smarter_private.ca_provider_hosts_events_append_only() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION smarter_private.ca_provider_probe_failure_kind(integer, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_ca_provider_hosts_watch_step(text, jsonb, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_provider_hosts_watch_step(text, jsonb, timestamptz) TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_engine_crash_watch_tick() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_engine_crash_watch_tick() TO service_role;

-- ---------------------------------------------------------------------------
-- 5. The owner page route gains 'hosting_account' with its own episode clock.
-- ---------------------------------------------------------------------------
ALTER TABLE public.ca_owner_page_state DROP CONSTRAINT ca_owner_page_state_kind_check;
ALTER TABLE public.ca_owner_page_state ADD CONSTRAINT ca_owner_page_state_kind_check
  CHECK (kind IN ('dealing', 'restarts', 'money', 'releases', 'daily_window', 'migrations',
                  'cutover_readiness', 'hand_delay', 'domain_renewal', 'certificate_expiry',
                  'hosting_account')) NOT VALID;
ALTER TABLE public.ca_owner_page_state VALIDATE CONSTRAINT ca_owner_page_state_kind_check;
INSERT INTO public.ca_owner_page_state (kind) VALUES ('hosting_account')
  ON CONFLICT (kind) DO NOTHING;

DO $patch$
DECLARE
  v_kind text := pg_get_functiondef('public.fn_ca_owner_page_kind(text,text,text)'::regprocedure);
  v_page text := pg_get_functiondef('public.fn_ca_a_real_alert_reaches_the_owner()'::regprocedure);
  c_kind_old constant text := E'THEN ''certificate_expiry''\n  END;';
  c_title_old constant text := E'               WHEN ''certificate_expiry'' THEN ''Certificate Renewal Failed''\n';
  c_once constant text := 'anchor did not match exactly once';
BEGIN
  IF (length(v_kind) - length(replace(v_kind, c_kind_old, ''))) / length(c_kind_old) <> 1 THEN
    RAISE EXCEPTION 'fn_ca_owner_page_kind %', c_once;
  END IF;
  IF (length(v_page) - length(replace(v_page, c_title_old, ''))) / length(c_title_old) <> 1 THEN
    RAISE EXCEPTION 'fn_ca_a_real_alert_reaches_the_owner %', c_once;
  END IF;
  EXECUTE replace(v_kind, c_kind_old,
    E'THEN ''certificate_expiry''\n'
    || E'    WHEN p_source = ''provider-hosts-watch'' AND p_alertname = ''ProviderHostsUnreachable'' AND p_severity = ''critical'' THEN ''hosting_account''\n'
    || E'  END;');
  EXECUTE replace(v_page, c_title_old,
    c_title_old
    || E'               WHEN ''hosting_account'' THEN ''Hosting Account Needs A Look''\n');
END
$patch$;

-- ---------------------------------------------------------------------------
-- 6. Probes. Each runs inside a block that always unwinds: no alert, event,
--    state change or notification survives.
-- ---------------------------------------------------------------------------
-- @probe-for: public.fn_ca_provider_hosts_watch_step
-- On the drill key: one host down is not it, a blind prober is not it, both
-- dark for 180 seconds is, exactly once, and an answer ends it.
DO $probe$
DECLARE
  v_t timestamptz := clock_timestamp();
  c_timeout constant text := 'Connection timed out after 5001 milliseconds';
  c_refused constant text := 'Failed to connect to ca-static.smarter.poker port 443: Connection refused';
  c_reset constant text := 'OpenSSL SSL_connect: SSL_ERROR_SYSCALL in connection to engine.smarter.poker:443';
  v_dark jsonb := jsonb_build_object(
    'engine', jsonb_build_object('error', c_timeout, 'elapsed_ms', 5001),
    'origin', jsonb_build_object('error', c_refused, 'elapsed_ms', 70),
    'dns', jsonb_build_object('delegation', 'expected'), 'heartbeat_age_s', 400);
  r jsonb;
  st smarter_private.ca_provider_hosts_watch_state;
  i integer;
  v_fired bigint;
BEGIN
  IF smarter_private.ca_provider_probe_failure_kind(NULL, c_timeout) <> 'connection'
     OR smarter_private.ca_provider_probe_failure_kind(NULL, c_refused) <> 'connection'
     OR smarter_private.ca_provider_probe_failure_kind(NULL, c_reset) <> 'unattributed'
     OR smarter_private.ca_provider_probe_failure_kind(NULL, 'SSL connection timeout') <> 'unattributed'
     OR smarter_private.ca_provider_probe_failure_kind(NULL, 'Could not resolve host: engine.smarter.poker') <> 'unattributed'
     OR smarter_private.ca_provider_probe_failure_kind(NULL, 'Operation timed out after 5000 milliseconds with 0 bytes received') <> 'unattributed'
     OR smarter_private.ca_provider_probe_failure_kind(NULL, NULL) <> 'unattributed'
     OR smarter_private.ca_provider_probe_failure_kind(503, NULL) <> 'answered' THEN
    RAISE EXCEPTION 'ca_provider_probe_failure_kind does not keep connection, unattributed and answered apart';
  END IF;
  BEGIN
    INSERT INTO smarter_private.ca_provider_hosts_watch_state (watch_key) VALUES ('drill') ON CONFLICT DO NOTHING;
    INSERT INTO smarter_private.ca_engine_crash_watch_state (watch_key) VALUES ('drill') ON CONFLICT DO NOTHING;
    UPDATE smarter_private.ca_provider_hosts_watch_state
       SET dark_since = NULL, dark_samples = 0, unknown_streak = 0, declared_at = NULL,
           alert_event_key = NULL, last_emit_at = NULL, emits = 0
     WHERE watch_key = 'drill';
    UPDATE smarter_private.ca_engine_crash_watch_state
       SET path_rtt_ref_ms = 251, path_rtt_sampled_at = v_t WHERE watch_key = 'drill';

    -- (a) The engine is down and the static origin answers: 14 ticks, 195 seconds.
    FOR i IN 0..13 LOOP
      r := public.fn_ca_provider_hosts_watch_step('drill',
        v_dark || jsonb_build_object('origin', jsonb_build_object('http_status', 200, 'elapsed_ms', 240)),
        v_t + i * interval '15 seconds');
    END LOOP;
    SELECT * INTO st FROM smarter_private.ca_provider_hosts_watch_state WHERE watch_key = 'drill';
    IF r->>'verdict' <> 'answering' OR st.dark_since IS NOT NULL OR st.declared_at IS NOT NULL THEN
      RAISE EXCEPTION 'one host down with the other answering was read as the provider: %', r;
    END IF;

    -- (b) A blind prober, three ways: near-prober resets on both reads; the
    -- control read through dns.google failed; an engine lease is fresh.
    FOR i IN 0..13 LOOP
      r := public.fn_ca_provider_hosts_watch_step('drill',
        v_dark || jsonb_build_object('engine', jsonb_build_object('error', c_reset, 'elapsed_ms', 80),
                                     'origin', jsonb_build_object('error', c_reset, 'elapsed_ms', 81)),
        v_t + interval '10 minutes' + i * interval '15 seconds');
    END LOOP;
    FOR i IN 0..13 LOOP
      r := public.fn_ca_provider_hosts_watch_step('drill',
        v_dark || jsonb_build_object('dns', jsonb_build_object('delegation', 'unknown')),
        v_t + interval '20 minutes' + i * interval '15 seconds');
    END LOOP;
    FOR i IN 0..13 LOOP
      r := public.fn_ca_provider_hosts_watch_step('drill',
        v_dark || jsonb_build_object('heartbeat_age_s', 3),
        v_t + interval '30 minutes' + i * interval '15 seconds');
    END LOOP;
    SELECT * INTO st FROM smarter_private.ca_provider_hosts_watch_state WHERE watch_key = 'drill';
    IF r->>'verdict' <> 'could_not_tell' OR st.dark_since IS NOT NULL OR st.declared_at IS NOT NULL
       OR EXISTS (SELECT 1 FROM public.operational_alert_events a WHERE a.source = 'provider-hosts-watch'
                   AND a.event_key LIKE 'provider-dark:drill:%') THEN
      RAISE EXCEPTION 'a blind prober was read as the provider: %', r;
    END IF;

    -- (c) Both dark. Twelve ticks (165 seconds) declare nothing; the tick at
    -- 180 seconds declares once; later ticks add nothing.
    FOR i IN 0..11 LOOP
      r := public.fn_ca_provider_hosts_watch_step('drill', v_dark,
        v_t + interval '40 minutes' + i * interval '15 seconds');
    END LOOP;
    IF r->>'verdict' <> 'dark' OR r ? 'declared' THEN
      RAISE EXCEPTION 'the provider was declared dark before 180 seconds: %', r;
    END IF;
    -- One undecided tick in the middle does not end the stretch.
    r := public.fn_ca_provider_hosts_watch_step('drill',
      v_dark || jsonb_build_object('dns', jsonb_build_object('delegation', 'unknown')),
      v_t + interval '40 minutes' + interval '170 seconds');
    r := public.fn_ca_provider_hosts_watch_step('drill', v_dark, v_t + interval '40 minutes' + interval '180 seconds');
    IF NOT (r ? 'declared') THEN
      RAISE EXCEPTION 'both hosts dark for 180 seconds did not declare: %', r;
    END IF;
    FOR i IN 13..20 LOOP
      r := public.fn_ca_provider_hosts_watch_step('drill', v_dark,
        v_t + interval '40 minutes' + i * interval '15 seconds');
    END LOOP;
    SELECT count(*) INTO v_fired FROM public.operational_alert_events a
     WHERE a.source = 'provider-hosts-watch' AND a.alertname = 'ProviderHostsWatchDrill' AND a.status = 'firing';
    IF v_fired <> 1 OR r ? 'declared' OR r ? 'reminder' THEN
      RAISE EXCEPTION 'one dark episode recorded % firing alerts: %', v_fired, r;
    END IF;
    -- The drill name pages nobody; the live name is the only one the route maps.
    IF public.fn_ca_owner_page_kind('provider-hosts-watch', 'ProviderHostsWatchDrill', 'critical') IS NOT NULL THEN
      RAISE EXCEPTION 'the drill alert maps to an owner page';
    END IF;

    -- (d) Either host answering ends it and resolves the alert.
    r := public.fn_ca_provider_hosts_watch_step('drill',
      v_dark || jsonb_build_object('origin', jsonb_build_object('http_status', 200, 'elapsed_ms', 240)),
      v_t + interval '50 minutes');
    SELECT * INTO st FROM smarter_private.ca_provider_hosts_watch_state WHERE watch_key = 'drill';
    IF NOT (r ? 'recovered') OR st.declared_at IS NOT NULL OR st.dark_since IS NOT NULL
       OR (SELECT count(*) FROM public.operational_alert_events a
            WHERE a.source = 'provider-hosts-watch' AND a.status = 'resolved') <> 1
       OR (SELECT count(*) FROM smarter_private.ca_provider_hosts_events v
            WHERE v.watch_key = 'drill' AND v.at >= v_t) <> 2 THEN
      RAISE EXCEPTION 'an answering host did not end the episode: %', r;
    END IF;
    RAISE EXCEPTION 'probe-unwind';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
  END;
END
$probe$;

-- @probe-for: public.fn_ca_owner_page_kind
-- A synthetic firing ProviderHostsUnreachable row pages the owner once with
-- "Hosting Account Needs A Look"; a second firing row of the same episode is
-- held, not paged; other sources, the drill name and a warning page nobody.
DO $probe$
DECLARE
  v_owner uuid;
  v_paged bigint;
  c_summary constant text := 'Every server at the hosting provider stopped answering at once: the engine and the client origin have both been unreachable since 4:51 AM Central on Dec 18. Check the provider''s invoices and status page first. Recovery is automatic after payment.';
BEGIN
  IF public.fn_ca_owner_page_kind('provider-hosts-watch', 'ProviderHostsUnreachable', 'critical') IS DISTINCT FROM 'hosting_account'
     OR public.fn_ca_owner_page_kind('provider-hosts-watch', 'ProviderHostsUnreachable', 'warning') IS NOT NULL
     OR public.fn_ca_owner_page_kind('provider-hosts-watch', 'ProviderHostsWatchDrill', 'critical') IS NOT NULL
     OR public.fn_ca_owner_page_kind('alertmanager', 'ProviderHostsUnreachable', 'critical') IS NOT NULL
     OR public.fn_ca_owner_page_kind('engine-crash-alarm', 'EngineUnreachable', 'critical') IS NOT NULL
     OR public.fn_ca_owner_page_kind('alertmanager', 'DomainRegistrationExpiresWithin21Days', 'critical') IS DISTINCT FROM 'domain_renewal'
     OR public.fn_ca_owner_page_kind('alertmanager', 'TlsCertificateExpiresWithin7Days', 'critical') IS DISTINCT FROM 'certificate_expiry'
     OR public.fn_ca_owner_page_kind('financial-alerts-backfill', 'fn_ca_hand_gap_watch', 'critical') IS DISTINCT FROM 'hand_delay'
     OR public.fn_ca_owner_page_kind('cutover-readiness-watch', 'CutoverReadinessAtRisk', 'critical') IS DISTINCT FROM 'cutover_readiness' THEN
    RAISE EXCEPTION 'fn_ca_owner_page_kind does not map the provider alert alone';
  END IF;
  -- The full road, where a page has someone to reach: synthetic firing rows
  -- through the real trigger, then everything unwinds.
  SELECT r.user_id INTO v_owner FROM public.ca_incident_recipients r
   WHERE r.scope = 'platform' AND r.active AND r.senior AND r.user_id IS NOT NULL
   LIMIT 1;
  IF v_owner IS NOT NULL THEN
    UPDATE public.ca_owner_page_state
       SET last_firing_at = NULL, last_paged_at = NULL, window_started_at = NULL, pages_in_window = 0
     WHERE kind = 'hosting_account';
    INSERT INTO public.operational_alert_events (source, alertname, severity, status, event_key, payload)
    VALUES ('provider-hosts-watch', 'ProviderHostsUnreachable', 'critical', 'firing',
            'probe-20261218164513',
            jsonb_build_object('summary', c_summary, 'alert', jsonb_build_object(
              'labels', jsonb_build_object('alertname', 'ProviderHostsUnreachable', 'component', 'hosting-provider'),
              'annotations', jsonb_build_object('summary', c_summary)))),
           ('provider-hosts-watch', 'ProviderHostsUnreachable', 'critical', 'firing',
            'probe-20261218164513:reminder:1',
            jsonb_build_object('summary', c_summary, 'alert', jsonb_build_object(
              'labels', jsonb_build_object('alertname', 'ProviderHostsUnreachable', 'component', 'hosting-provider'),
              'annotations', jsonb_build_object('summary', c_summary))));
    SELECT count(*) INTO v_paged FROM public.notifications
     WHERE user_id = v_owner AND created_at >= now() AND title = 'Hosting Account Needs A Look'
       AND strpos(message, 'Check the provider''s invoices and status page first') > 0;
    IF v_paged <> 1 THEN
      RAISE EXCEPTION 'two firing rows of one provider episode paged the owner % times, expected once', v_paged;
    END IF;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
