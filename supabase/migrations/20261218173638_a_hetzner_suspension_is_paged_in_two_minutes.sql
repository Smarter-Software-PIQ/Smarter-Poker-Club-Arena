-- 20261218173638_a_hetzner_suspension_is_paged_in_two_minutes.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- A HETZNER SUSPENSION IS PAGED IN TWO MINUTES, AND NAMES ITS CAUSE
-- (2026-12-18, the Hetzner suspension incident).
--
-- WHAT WAS TRUE. Hetzner suspended the account for an overdue invoice (the
-- payment was returned by the bank). All seven servers kept running, but
-- Hetzner blocked their public IPv4 and IPv6 (hcloud shows
-- public_net.ipv4.blocked = true). engine.smarter.poker, the Backup standby
-- and ca-static were unreachable from 04:50:53 to about 10:18 Chicago, five
-- and a half hours, before anyone identified the cause. Three things let it
-- run that long:
--   1. The outside health watch (fn_ca_engine_crash_watch_step, every 15 s
--      from this database) saw the very first failed probe, but treats the
--      whole 4 to 6 AM Chicago window as quiet, so it declared nothing until
--      06:00 (crash event 118, 277 failed probes later).
--   2. What it then declared, EngineUnreachable, has no owner page kind, and
--      since 20261210073140 (the owner hears only money) its Messenger
--      escalation is recorded and never sent (reliability notification 1183,
--      suppressed_observe). Alertmanager's EngineDown runs on engine-01,
--      which was itself blocked. Nobody was told.
--   3. Nothing read the one flag that names the cause. Hetzner publishes it
--      on every server (public_net.ipv4.blocked / ipv6.blocked) and the
--      account's hcloud token was on the ops Mac all along.
--
-- WHAT THIS CHANGES (one transaction):
--   1. smarter_private.ca_hetzner_network_state (one row) and
--      smarter_private.ca_hetzner_network_readings (every reading, 14 days).
--   2. public.fn_ca_hetzner_network_report(reading): the ops Mac's launchd
--      service com.smarter-poker.hetzner-network-watch
--      (operations/ops-mac/hetzner_network_watch.py) reads every server with
--      hcloud each minute, off Hetzner, and hands the reading here. A server
--      with a blocked public IPv4 or IPv6 raises ONE critical
--      HetznerPublicIpBlocked per episode, naming the servers and saying
--      "account suspension (usually an unpaid or returned invoice). Do not
--      reboot or re-IP; pay the open invoice at accounts.hetzner.com."; the
--      first readable list with nothing blocked resolves it. A reading the
--      Mac could not take never resolves anything.
--   3. public.fn_ca_hetzner_network_watch(), pg_cron every minute:
--      - EngineUnreachableFromOutside, critical, once the crash watch's own
--        outside probe has failed for 2 minutes (down_failures >= 2). Inside
--        a quiet window (fn_ca_engine_quiet_reason) it waits 15 minutes, the
--        longest a planned break leaves the endpoint dark, unless Hetzner
--        reports a blocked server: then it pages at 2 minutes whatever the
--        clock says. A failure the crash watch attributed to the network
--        beside the prober (down_near_prober) is not an outage unless a
--        server is blocked. The summary names the cause: the blocked
--        servers and the instruction, or that Hetzner reports nothing
--        blocked, or that the Hetzner state is unknown. Resolved when the
--        probe answers again.
--      - HetznerNetworkWatchSilent, warning, when no readable server list
--        has arrived for 5 minutes (10 minutes after install), so a dead
--        watch is never read as "nothing is blocked"; resolved by the next
--        readable list.
--   4. The owner page route gains two kinds, each with its own episode clock:
--      'hetzner_blocked' (HetznerPublicIpBlocked, critical: "Hetzner Blocked
--      Our Servers") and 'engine_unreachable' (EngineUnreachableFromOutside,
--      critical: "Engine Unreachable From Outside"). Owner decision
--      2026-12-10 ("NARROW", Messenger hears only money) is untouched: this
--      adds no Messenger message, only the governed page route the domain and
--      certificate renewals use, for an outage only the owner can pay out of
--      and for the engine being unreachable to every player.
--   The three alerts are classified engine_crash / monitoring_self in the
--   data-only follow-on 20261218173836, which the classification hardening test
--   installs on its rebuilt controller chain.
--
-- periodic-work: the observation is the product. Hetzner's account state and the engine's public reachability change outside this database, and nothing writes here when they do, so a once-a-minute read is the only way to notice them within two minutes; it repairs, retries and replays nothing.
--
-- The watch must never run on a Hetzner host: it would be blocked too. The
-- crash watch it reads probes from this database (Supabase); the Hetzner
-- reading comes from the ops Mac, whose own silence is paged separately by
-- smarter_private.host_heartbeat_check after 15 minutes.
--
-- Not touched: any player, chip, seat or ledger row; the crash watch itself.
-- No hot-table lock (ca_owner_page_state has 10 rows).
--
-- @probe-exempt: public.fn_ca_a_real_alert_reaches_the_owner trigger function on operational_alert_events, not callable directly; the probe below drives it with the watch's own synthetic blocked reading and unwinds
-- @live-proof: (SELECT public.fn_ca_owner_page_kind('hetzner-network-watch', 'HetznerPublicIpBlocked', 'critical') = 'hetzner_blocked' AND public.fn_ca_owner_page_kind('hetzner-network-watch', 'EngineUnreachableFromOutside', 'critical') = 'engine_unreachable' AND public.fn_ca_owner_page_kind('hetzner-network-watch', 'HetznerNetworkWatchSilent', 'warning') IS NULL AND public.fn_ca_owner_page_kind('alertmanager', 'TlsCertificateExpiresWithin7Days', 'critical') = 'certificate_expiry' AND (SELECT count(*) FROM public.ca_owner_page_state WHERE kind IN ('hetzner_blocked', 'engine_unreachable')) = 2 AND strpos(pg_get_functiondef('public.fn_ca_a_real_alert_reaches_the_owner()'::regprocedure), 'WHEN ''hetzner_blocked'' THEN ''Hetzner Blocked Our Servers''') > 0 AND EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'ca-hetzner-network-watch-1m' AND schedule = '* * * * *' AND active) AND (SELECT count(*) FROM smarter_private.ca_hetzner_network_state) = 1 AND has_function_privilege('service_role', 'public.fn_ca_hetzner_network_report(jsonb,timestamptz)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_ca_hetzner_network_report(jsonb,timestamptz)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_ca_hetzner_network_watch(timestamptz)', 'EXECUTE'))

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

-- Pre-image: the route maps none of these alerts, and the crash watch state
-- this watch reads has the columns it reads.
DO $pre$
BEGIN
  IF public.fn_ca_owner_page_kind('hetzner-network-watch', 'HetznerPublicIpBlocked', 'critical') IS NOT NULL
     OR public.fn_ca_owner_page_kind('hetzner-network-watch', 'EngineUnreachableFromOutside', 'critical') IS NOT NULL
     OR public.fn_ca_owner_page_kind('alertmanager', 'TlsCertificateExpiresWithin7Days', 'critical') IS DISTINCT FROM 'certificate_expiry' THEN
    RAISE EXCEPTION 'OWNER_PAGE_KIND_PREIMAGE_CHANGED';
  END IF;
  IF (SELECT count(*) FROM information_schema.columns
       WHERE table_schema = 'smarter_private' AND table_name = 'ca_engine_crash_watch_state'
         AND column_name IN ('watch_key', 'last_run_at', 'down_since', 'down_failures', 'down_http_status',
                             'down_error', 'down_near_prober')) <> 7 THEN
    RAISE EXCEPTION 'CRASH_WATCH_STATE_PREIMAGE_CHANGED';
  END IF;
END
$pre$;

CREATE TABLE smarter_private.ca_hetzner_network_state (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  installed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  last_report_at timestamptz,
  last_ok_at timestamptz,
  last_error text,
  reporter text,
  servers jsonb NOT NULL DEFAULT '[]'::jsonb,
  blocked jsonb NOT NULL DEFAULT '[]'::jsonb,
  blocked_since timestamptz,
  blocked_alert_id bigint,
  unreachable_since timestamptz,
  unreachable_alert_id bigint,
  silent_since timestamptz,
  silent_alert_id bigint,
  last_tick_at timestamptz,
  last_tick jsonb
);
INSERT INTO smarter_private.ca_hetzner_network_state (id) VALUES (true);

CREATE TABLE smarter_private.ca_hetzner_network_readings (
  id bigserial PRIMARY KEY,
  received_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  reporter text,
  ok boolean NOT NULL,
  error text,
  servers jsonb,
  blocked jsonb
);
CREATE INDEX ca_hetzner_network_readings_received_at ON smarter_private.ca_hetzner_network_readings (received_at);

ALTER TABLE smarter_private.ca_hetzner_network_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE smarter_private.ca_hetzner_network_readings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON smarter_private.ca_hetzner_network_state, smarter_private.ca_hetzner_network_readings
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE smarter_private.ca_hetzner_network_readings_id_seq FROM PUBLIC, anon, authenticated;

-- The sentence the owner reads. Up to three server names, then "and N more".
CREATE FUNCTION smarter_private.ca_hetzner_blocked_sentence(p_blocked jsonb, p_total integer)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path TO 'pg_catalog'
AS $fn$
  WITH n AS (
    SELECT array_agg(x->>'name' ORDER BY x->>'name') AS names
      FROM jsonb_array_elements(coalesce(p_blocked, '[]'::jsonb)) x
  )
  SELECT 'Hetzner has blocked the public IP of '
         || CASE
              WHEN cardinality(names) = 1 THEN names[1]
              WHEN cardinality(names) <= 3 THEN array_to_string(names[1:cardinality(names) - 1], ', ') || ' and ' || names[cardinality(names)]
              ELSE array_to_string(names[1:3], ', ') || format(' and %s more', cardinality(names) - 3)
            END
         || CASE WHEN p_total > 1 THEN format(' (%s of %s servers)', cardinality(names), p_total) ELSE '' END
         || ': account suspension (usually an unpaid or returned invoice). Do not reboot or re-IP; pay the open invoice at accounts.hetzner.com.'
    FROM n
   WHERE cardinality(names) > 0
$fn$;
REVOKE ALL ON FUNCTION smarter_private.ca_hetzner_blocked_sentence(jsonb, integer) FROM PUBLIC, anon, authenticated;

-- One reading from the ops Mac. Raises or resolves HetznerPublicIpBlocked at
-- once, so a suspension pages within a minute of the Mac's next read.
CREATE FUNCTION public.fn_ca_hetzner_network_report(p_reading jsonb, p_now timestamptz DEFAULT clock_timestamp())
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
SET statement_timeout TO '10s'
SET lock_timeout TO '2s'
AS $fn$
DECLARE
  c_tz constant text := 'America/Chicago';
  st smarter_private.ca_hetzner_network_state;
  v_ok boolean;
  v_error text;
  v_servers jsonb;
  v_blocked jsonb := '[]'::jsonb;
  v_reporter text := left(nullif(btrim(coalesce(p_reading->>'reporter', '')), ''), 80);
  v_summary text;
  v_result jsonb := '{}'::jsonb;
BEGIN
  SELECT * INTO STRICT st FROM smarter_private.ca_hetzner_network_state WHERE id FOR UPDATE;

  -- A readable list is ok=true, a non-empty array, every element named, and
  -- each blocked flag a boolean or null (no public address of that family).
  v_servers := CASE WHEN jsonb_typeof(p_reading->'servers') = 'array' THEN p_reading->'servers' END;
  v_ok := coalesce(p_reading->>'ok', '') = 'true'
          AND v_servers IS NOT NULL AND jsonb_array_length(v_servers) > 0
          AND NOT EXISTS (
            SELECT 1 FROM jsonb_array_elements(v_servers) s
             WHERE jsonb_typeof(s) <> 'object'
                OR jsonb_typeof(s->'name') IS DISTINCT FROM 'string'
                OR coalesce(jsonb_typeof(s->'ipv4_blocked'), 'null') NOT IN ('boolean', 'null')
                OR coalesce(jsonb_typeof(s->'ipv6_blocked'), 'null') NOT IN ('boolean', 'null'));
  IF NOT v_ok THEN
    v_error := left(coalesce(nullif(btrim(p_reading->>'error'), ''),
                             CASE WHEN coalesce(p_reading->>'ok', '') = 'true' THEN 'the reading carried no readable server list'
                                  ELSE 'the reading did not say ok' END), 300);
  ELSE
    SELECT coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
             'name', s->>'name', 'id', s->'id',
             'ipv4', CASE WHEN s->'ipv4_blocked' = 'true'::jsonb THEN s->'ipv4' END,
             'ipv6', CASE WHEN s->'ipv6_blocked' = 'true'::jsonb THEN s->'ipv6' END))
           ORDER BY s->>'name'), '[]'::jsonb)
      INTO v_blocked
      FROM jsonb_array_elements(v_servers) s
     WHERE s->'ipv4_blocked' = 'true'::jsonb OR s->'ipv6_blocked' = 'true'::jsonb;
  END IF;

  INSERT INTO smarter_private.ca_hetzner_network_readings (received_at, reporter, ok, error, servers, blocked)
  VALUES (p_now, v_reporter, v_ok, v_error, CASE WHEN v_ok THEN v_servers END, CASE WHEN v_ok THEN v_blocked END);

  IF NOT v_ok THEN
    -- Unknown is never "nothing is blocked": the open page stays open.
    UPDATE smarter_private.ca_hetzner_network_state
       SET last_report_at = p_now, last_error = v_error, reporter = coalesce(v_reporter, reporter)
     WHERE id;
    RETURN jsonb_build_object('ok', false, 'error', v_error, 'blocked_open', st.blocked_alert_id IS NOT NULL);
  END IF;

  IF jsonb_array_length(v_blocked) > 0 THEN
    IF st.blocked_alert_id IS NULL THEN
      st.blocked_since := p_now;
      v_summary := smarter_private.ca_hetzner_blocked_sentence(v_blocked, jsonb_array_length(v_servers));
      st.blocked_alert_id := public.fn_record_operational_alert('hetzner-network-watch',
        'blocked:' || floor(extract(epoch FROM st.blocked_since))::bigint::text,
        'HetznerPublicIpBlocked', 'firing', 'critical', jsonb_build_object(
          'target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca',
          'summary', v_summary,
          'labels', jsonb_build_object('alertname', 'HetznerPublicIpBlocked', 'severity', 'critical',
                                       'component', 'hetzner', 'scope_id', 'hetzner-project-smarter-poker'),
          'alert', jsonb_build_object(
            'labels', jsonb_build_object('alertname', 'HetznerPublicIpBlocked', 'severity', 'critical', 'component', 'hetzner'),
            'annotations', jsonb_build_object('summary', v_summary)),
          'blocked', v_blocked, 'servers', jsonb_array_length(v_servers),
          'detected_at', p_now, 'reporter', v_reporter, 'read_at', p_reading->'read_at'));
      v_result := jsonb_build_object('raised', st.blocked_alert_id);
    END IF;
  ELSIF st.blocked_alert_id IS NOT NULL THEN
    UPDATE public.operational_alert_events e
       SET status = 'resolved', last_received_at = p_now,
           payload = e.payload || jsonb_build_object('resolved_at', p_now,
             'resolution', format('Hetzner reports every public IP of all %s servers unblocked at %s Central, after %s minutes',
                                  jsonb_array_length(v_servers), to_char(p_now AT TIME ZONE c_tz, 'HH24:MI'),
                                  floor(extract(epoch FROM p_now - st.blocked_since) / 60)::int))
     WHERE e.id = st.blocked_alert_id AND e.status = 'firing';
    v_result := jsonb_build_object('resolved', st.blocked_alert_id);
    st.blocked_alert_id := NULL;
    st.blocked_since := NULL;
  END IF;

  -- A readable list also ends a silent watch at once.
  IF st.silent_alert_id IS NOT NULL THEN
    UPDATE public.operational_alert_events e
       SET status = 'resolved', last_received_at = p_now,
           payload = e.payload || jsonb_build_object('resolved_at', p_now,
             'resolution', format('the watch delivered a readable list of %s servers at %s Central',
                                  jsonb_array_length(v_servers), to_char(p_now AT TIME ZONE c_tz, 'HH24:MI')))
     WHERE e.id = st.silent_alert_id AND e.status = 'firing';
    st.silent_alert_id := NULL;
  END IF;

  UPDATE smarter_private.ca_hetzner_network_state
     SET last_report_at = p_now, last_ok_at = p_now, last_error = NULL, reporter = coalesce(v_reporter, reporter),
         servers = v_servers, blocked = v_blocked,
         blocked_since = st.blocked_since, blocked_alert_id = st.blocked_alert_id,
         silent_since = CASE WHEN st.silent_alert_id IS NULL THEN NULL ELSE silent_since END,
         silent_alert_id = st.silent_alert_id
   WHERE id;
  RETURN v_result || jsonb_build_object('ok', true, 'servers', jsonb_array_length(v_servers),
                                        'blocked', jsonb_array_length(v_blocked));
END
$fn$;
REVOKE ALL ON FUNCTION public.fn_ca_hetzner_network_report(jsonb, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_hetzner_network_report(jsonb, timestamptz) TO service_role;

-- Every minute: the engine as players reach it, and whether the watch is alive.
CREATE FUNCTION public.fn_ca_hetzner_network_watch(p_now timestamptz DEFAULT clock_timestamp())
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
SET statement_timeout TO '20s'
SET lock_timeout TO '2s'
AS $fn$
DECLARE
  c_tz constant text := 'America/Chicago';
  c_page_after constant interval := interval '2 minutes';
  c_quiet_page_after constant interval := interval '15 minutes';
  c_reading_fresh constant interval := interval '5 minutes';
  c_install_grace constant interval := interval '10 minutes';
  st smarter_private.ca_hetzner_network_state;
  cw smarter_private.ca_engine_crash_watch_state;
  v_probe_fresh boolean;
  v_down boolean;
  v_down_for interval;
  v_fresh boolean;
  v_blocked_now boolean;
  v_quiet text;
  v_page boolean;
  v_held text;
  v_summary text;
  v_cause text;
  v_mins integer;
  v_result jsonb := '{}'::jsonb;
BEGIN
  SELECT * INTO st FROM smarter_private.ca_hetzner_network_state WHERE id FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('skipped', 'busy');
  END IF;

  DELETE FROM smarter_private.ca_hetzner_network_readings
   WHERE id IN (SELECT id FROM smarter_private.ca_hetzner_network_readings
                 WHERE received_at < p_now - interval '14 days' ORDER BY id LIMIT 5000);

  v_fresh := st.last_ok_at IS NOT NULL AND st.last_ok_at > p_now - c_reading_fresh;
  v_blocked_now := v_fresh AND jsonb_array_length(st.blocked) > 0;

  -- 1. The watch itself. No readable list for 5 minutes is blindness, never
  --    an all-clear (10 minutes after install, before the first reading).
  IF NOT v_fresh AND coalesce(st.last_ok_at, st.installed_at + c_install_grace - c_reading_fresh) <= p_now - c_reading_fresh THEN
    IF st.silent_alert_id IS NULL THEN
      st.silent_since := p_now;
      v_mins := CASE WHEN st.last_ok_at IS NULL THEN NULL ELSE floor(extract(epoch FROM p_now - st.last_ok_at) / 60)::int END;
      v_summary := format('The Hetzner network watch has delivered no readable server list %s%s. A Hetzner account suspension would not be named until it reports again. Check launchd com.smarter-poker.hetzner-network-watch and hcloud on the ops Mac.',
                          CASE WHEN v_mins IS NULL THEN 'since it was installed' ELSE format('for %s minutes', v_mins) END,
                          CASE WHEN st.last_error IS NOT NULL THEN format(' (last error: %s)', left(st.last_error, 160)) ELSE '' END);
      st.silent_alert_id := public.fn_record_operational_alert('hetzner-network-watch',
        'silent:' || floor(extract(epoch FROM p_now))::bigint::text,
        'HetznerNetworkWatchSilent', 'firing', 'warning', jsonb_build_object(
          'target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca',
          'summary', v_summary,
          'labels', jsonb_build_object('alertname', 'HetznerNetworkWatchSilent', 'severity', 'warning',
                                       'component', 'hetzner', 'scope_id', 'hetzner-network-watch'),
          'alert', jsonb_build_object(
            'labels', jsonb_build_object('alertname', 'HetznerNetworkWatchSilent', 'severity', 'warning', 'component', 'hetzner'),
            'annotations', jsonb_build_object('summary', v_summary)),
          'last_ok_at', st.last_ok_at, 'last_report_at', st.last_report_at, 'last_error', st.last_error));
      v_result := v_result || jsonb_build_object('silent_raised', st.silent_alert_id);
    END IF;
  ELSIF v_fresh AND st.silent_alert_id IS NOT NULL THEN
    UPDATE public.operational_alert_events e
       SET status = 'resolved', last_received_at = p_now,
           payload = e.payload || jsonb_build_object('resolved_at', p_now,
             'resolution', format('the watch delivered a readable server list at %s Central', to_char(st.last_ok_at AT TIME ZONE c_tz, 'HH24:MI')))
     WHERE e.id = st.silent_alert_id AND e.status = 'firing';
    st.silent_alert_id := NULL;
    st.silent_since := NULL;
  END IF;

  -- 2. The engine as players reach it: the crash watch's outside probe.
  SELECT * INTO cw FROM smarter_private.ca_engine_crash_watch_state WHERE watch_key = 'live';
  v_probe_fresh := FOUND AND cw.last_run_at > p_now - interval '2 minutes';
  v_down := v_probe_fresh AND cw.down_since IS NOT NULL AND cw.down_failures >= 2;
  v_down_for := CASE WHEN v_down THEN p_now - cw.down_since END;

  -- An open page ends when the probe answers again, or when it belongs to an
  -- outage that is no longer the current one.
  IF st.unreachable_alert_id IS NOT NULL AND v_probe_fresh
     AND (cw.down_since IS NULL OR cw.down_since IS DISTINCT FROM st.unreachable_since) THEN
    UPDATE public.operational_alert_events e
       SET status = 'resolved', last_received_at = p_now,
           payload = e.payload || jsonb_build_object('resolved_at', p_now,
             'resolution', format('engine.smarter.poker/health answered from outside again by %s Central, %s minutes after the first failed probe',
                                  to_char(p_now AT TIME ZONE c_tz, 'HH24:MI'),
                                  floor(extract(epoch FROM p_now - st.unreachable_since) / 60)::int))
     WHERE e.id = st.unreachable_alert_id AND e.status = 'firing';
    v_result := v_result || jsonb_build_object('unreachable_resolved', st.unreachable_alert_id);
    st.unreachable_alert_id := NULL;
    st.unreachable_since := NULL;
  END IF;

  IF v_down AND st.unreachable_alert_id IS NULL AND v_down_for >= c_page_after THEN
    v_quiet := public.fn_ca_engine_quiet_reason(p_now);
    v_page := true;
    IF v_blocked_now THEN
      v_held := NULL;  -- a blocked server pages at 2 minutes whatever the clock says
    ELSIF cw.down_near_prober IS TRUE THEN
      v_page := false;
      v_held := 'the crash watch attributes every failure to the network beside the prober';
    ELSIF v_quiet IS NOT NULL AND v_down_for < c_quiet_page_after THEN
      v_page := false;
      v_held := format('inside %s; pages at %s minutes', v_quiet, extract(epoch FROM c_quiet_page_after)::int / 60);
    END IF;

    IF v_page THEN
      v_mins := floor(extract(epoch FROM v_down_for) / 60)::int;
      v_cause := CASE
        WHEN v_blocked_now THEN
          ' Cause: ' || smarter_private.ca_hetzner_blocked_sentence(st.blocked, jsonb_array_length(st.servers))
        WHEN v_fresh THEN
          format(' Hetzner reports no blocked public IP on any of its %s servers (read %s Central), so this is not an account suspension.',
                 jsonb_array_length(st.servers), to_char(st.last_ok_at AT TIME ZONE c_tz, 'HH24:MI'))
        ELSE
          ' Whether Hetzner has blocked the servers is unknown: the Hetzner network watch has no readable list from the last 5 minutes.'
        END;
      v_summary := format('engine.smarter.poker/health has not answered from outside the engine host for %s minutes (since %s Central; last probe: %s).%s%s',
                          v_mins, to_char(cw.down_since AT TIME ZONE c_tz, 'HH24:MI'),
                          coalesce(left(regexp_replace(cw.down_error, '[[:cntrl:]]+', ' ', 'g'), 80),
                                   'HTTP ' || cw.down_http_status::text, 'no response'),
                          v_cause,
                          CASE WHEN v_quiet IS NOT NULL AND NOT v_blocked_now
                               THEN ' It is past any planned break inside ' || v_quiet || '.' ELSE '' END);
      st.unreachable_since := cw.down_since;
      st.unreachable_alert_id := public.fn_record_operational_alert('hetzner-network-watch',
        'unreachable:' || floor(extract(epoch FROM cw.down_since))::bigint::text,
        'EngineUnreachableFromOutside', 'firing', 'critical', jsonb_build_object(
          'target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca',
          'summary', v_summary,
          'labels', jsonb_build_object('alertname', 'EngineUnreachableFromOutside', 'severity', 'critical',
                                       'component', 'engine', 'scope_id', 'club-arena-engine'),
          'alert', jsonb_build_object(
            'labels', jsonb_build_object('alertname', 'EngineUnreachableFromOutside', 'severity', 'critical', 'component', 'engine'),
            'annotations', jsonb_build_object('summary', v_summary)),
          'down_since', cw.down_since, 'failures', cw.down_failures, 'http_status', cw.down_http_status,
          'error', left(cw.down_error, 300), 'hetzner_blocked', CASE WHEN v_blocked_now THEN st.blocked END,
          'hetzner_reading_at', st.last_ok_at, 'quiet_reason', v_quiet));
      v_result := v_result || jsonb_build_object('unreachable_raised', st.unreachable_alert_id);
    ELSE
      v_result := v_result || jsonb_build_object('unreachable_held', v_held);
    END IF;
  END IF;

  v_result := v_result || jsonb_build_object(
    'probe', CASE WHEN NOT v_probe_fresh THEN 'stale' WHEN v_down THEN 'down' ELSE 'up' END,
    'down_minutes', CASE WHEN v_down THEN floor(extract(epoch FROM v_down_for) / 60)::int END,
    'hetzner', CASE WHEN NOT v_fresh THEN 'unknown' WHEN v_blocked_now THEN 'blocked' ELSE 'clear' END);
  UPDATE smarter_private.ca_hetzner_network_state
     SET unreachable_since = st.unreachable_since, unreachable_alert_id = st.unreachable_alert_id,
         silent_since = st.silent_since, silent_alert_id = st.silent_alert_id,
         last_tick_at = p_now, last_tick = v_result
   WHERE id;
  RETURN v_result;
END
$fn$;
REVOKE ALL ON FUNCTION public.fn_ca_hetzner_network_watch(timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_hetzner_network_watch(timestamptz) TO service_role;

-- The owner page route: two kinds, each with its own episode clock.
ALTER TABLE public.ca_owner_page_state DROP CONSTRAINT ca_owner_page_state_kind_check;
ALTER TABLE public.ca_owner_page_state ADD CONSTRAINT ca_owner_page_state_kind_check
  CHECK (kind IN ('dealing', 'restarts', 'money', 'releases', 'daily_window', 'migrations',
                  'cutover_readiness', 'hand_delay', 'domain_renewal', 'certificate_expiry',
                  'hetzner_blocked', 'engine_unreachable')) NOT VALID;
ALTER TABLE public.ca_owner_page_state VALIDATE CONSTRAINT ca_owner_page_state_kind_check;
INSERT INTO public.ca_owner_page_state (kind) VALUES ('hetzner_blocked'), ('engine_unreachable')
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
    || E'    WHEN p_source = ''hetzner-network-watch'' AND p_alertname = ''HetznerPublicIpBlocked'' AND p_severity = ''critical'' THEN ''hetzner_blocked''\n'
    || E'    WHEN p_source = ''hetzner-network-watch'' AND p_alertname = ''EngineUnreachableFromOutside'' AND p_severity = ''critical'' THEN ''engine_unreachable''\n'
    || E'  END;');
  EXECUTE replace(v_page, c_title_old,
    c_title_old
    || E'               WHEN ''hetzner_blocked'' THEN ''Hetzner Blocked Our Servers''\n'
    || E'               WHEN ''engine_unreachable'' THEN ''Engine Unreachable From Outside''\n');
END
$patch$;

DO $cron$
BEGIN
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'ca-hetzner-network-watch-1m') THEN
    PERFORM cron.unschedule('ca-hetzner-network-watch-1m');
  END IF;
  PERFORM cron.schedule('ca-hetzner-network-watch-1m', '* * * * *',
    'SELECT public.fn_ca_hetzner_network_watch();');
END
$cron$;

-- @probe-for: public.fn_ca_hetzner_network_report
-- @probe-for: public.fn_ca_hetzner_network_watch
-- @probe-for: public.fn_ca_owner_page_kind
-- @probe-for: smarter_private.ca_hetzner_blocked_sentence
-- The incident, replayed: a reading with the engine's public IPv4 blocked
-- raises one critical HetznerPublicIpBlocked that pages the owner with the
-- instruction; a second reading adds nothing; a reading the Mac could not
-- take resolves nothing; the engine probe down for 3 minutes pages, naming
-- the block; a clear list and a healthy probe resolve both. Everything
-- unwinds.
DO $probe$
DECLARE
  c_now constant timestamptz := clock_timestamp();
  v_owner uuid;
  v_r jsonb;
  v_blocked_id bigint;
  v_unreach_id bigint;
  v_text text;
  v_paged bigint;
  c_servers constant jsonb := '[{"id":1,"name":"club-arena-engine","status":"running","ipv4":"192.0.2.1","ipv4_blocked":true,"ipv6":"2001:db8::/64","ipv6_blocked":true},{"id":2,"name":"ca-static-origin-cpx11","status":"running","ipv4":"192.0.2.2","ipv4_blocked":false,"ipv6":"2001:db8:1::/64","ipv6_blocked":false}]';
BEGIN
  IF smarter_private.ca_hetzner_blocked_sentence('[{"name":"club-arena-engine"}]', 1)
     IS DISTINCT FROM 'Hetzner has blocked the public IP of club-arena-engine: account suspension (usually an unpaid or returned invoice). Do not reboot or re-IP; pay the open invoice at accounts.hetzner.com.' THEN
    RAISE EXCEPTION 'the blocked sentence is not the one the owner must read';
  END IF;
  IF public.fn_ca_owner_page_kind('hetzner-network-watch', 'HetznerPublicIpBlocked', 'critical') IS DISTINCT FROM 'hetzner_blocked'
     OR public.fn_ca_owner_page_kind('hetzner-network-watch', 'EngineUnreachableFromOutside', 'critical') IS DISTINCT FROM 'engine_unreachable'
     OR public.fn_ca_owner_page_kind('hetzner-network-watch', 'HetznerNetworkWatchSilent', 'warning') IS NOT NULL
     OR public.fn_ca_owner_page_kind('hetzner-network-watch', 'HetznerPublicIpBlocked', 'warning') IS NOT NULL
     OR public.fn_ca_owner_page_kind('alertmanager', 'TlsCertificateExpiresWithin7Days', 'critical') IS DISTINCT FROM 'certificate_expiry'
     OR public.fn_ca_owner_page_kind('alertmanager', 'DomainRegistrationExpiresWithin7Days', 'critical') IS DISTINCT FROM 'domain_renewal' THEN
    RAISE EXCEPTION 'fn_ca_owner_page_kind does not map the Hetzner alerts alone';
  END IF;

  SELECT r.user_id INTO v_owner FROM public.ca_incident_recipients r
   WHERE r.scope = 'platform' AND r.active AND r.senior AND r.user_id IS NOT NULL LIMIT 1;
  UPDATE public.ca_owner_page_state
     SET last_firing_at = NULL, last_paged_at = NULL, window_started_at = NULL, pages_in_window = 0
   WHERE kind IN ('hetzner_blocked', 'engine_unreachable');

  v_r := public.fn_ca_hetzner_network_report(jsonb_build_object('ok', true, 'reporter', 'probe', 'servers', c_servers), c_now);
  v_blocked_id := (v_r->>'raised')::bigint;
  SELECT payload->>'summary' INTO v_text FROM public.operational_alert_events
   WHERE id = v_blocked_id AND source = 'hetzner-network-watch' AND alertname = 'HetznerPublicIpBlocked'
     AND status = 'firing' AND severity = 'critical';
  IF v_text IS DISTINCT FROM 'Hetzner has blocked the public IP of club-arena-engine (1 of 2 servers): account suspension (usually an unpaid or returned invoice). Do not reboot or re-IP; pay the open invoice at accounts.hetzner.com.' THEN
    RAISE EXCEPTION 'a blocked reading did not raise the named page: %', v_r;
  END IF;
  IF v_owner IS NOT NULL THEN
    SELECT count(*) INTO v_paged FROM public.notifications
     WHERE user_id = v_owner AND created_at >= now() AND title = 'Hetzner Blocked Our Servers';
    IF v_paged < 1 THEN
      RAISE EXCEPTION 'a blocked reading did not page the owner';
    END IF;
  END IF;
  v_r := public.fn_ca_hetzner_network_report(jsonb_build_object('ok', true, 'reporter', 'probe', 'servers', c_servers), c_now + interval '1 minute');
  v_r := public.fn_ca_hetzner_network_report(jsonb_build_object('ok', false, 'reporter', 'probe', 'error', 'probe: hcloud timed out'), c_now + interval '2 minutes');
  IF (SELECT count(*) FROM public.operational_alert_events WHERE source = 'hetzner-network-watch' AND alertname = 'HetznerPublicIpBlocked' AND status = 'firing') <> 1 THEN
    RAISE EXCEPTION 'a repeat or unreadable reading changed the open page';
  END IF;

  -- The engine probe, down for 3 minutes. With a server blocked it pages at
  -- once, inside a quiet window or not.
  -- Written, not updated: a schema-only copy (the pre-merge rehearsal) has
  -- no crash watch row, and the probe must prove the same thing there.
  INSERT INTO smarter_private.ca_engine_crash_watch_state AS w
         (watch_key, last_run_at, down_since, down_failures, down_http_status, down_error, down_near_prober)
  VALUES ('live', c_now + interval '2 minutes', c_now - interval '1 minute', 12, NULL,
          'Connection timed out after 5002 milliseconds', false)
  ON CONFLICT (watch_key) DO UPDATE
     SET last_run_at = EXCLUDED.last_run_at, down_since = EXCLUDED.down_since, down_failures = EXCLUDED.down_failures,
         down_http_status = NULL, down_error = EXCLUDED.down_error, down_near_prober = false;
  v_r := public.fn_ca_hetzner_network_watch(c_now + interval '2 minutes');
  v_unreach_id := (v_r->>'unreachable_raised')::bigint;
  SELECT payload->>'summary' INTO v_text FROM public.operational_alert_events
   WHERE id = v_unreach_id AND alertname = 'EngineUnreachableFromOutside' AND status = 'firing' AND severity = 'critical';
  IF v_text IS NULL OR strpos(v_text, 'Cause: Hetzner has blocked the public IP of club-arena-engine') = 0 THEN
    RAISE EXCEPTION 'an unreachable engine with a blocked server did not page with its cause: %', v_r;
  END IF;

  -- Clear list, healthy probe: both resolve.
  v_r := public.fn_ca_hetzner_network_report(jsonb_build_object('ok', true, 'reporter', 'probe',
           'servers', jsonb_build_array(c_servers->1, jsonb_set(jsonb_set(c_servers->0, '{ipv4_blocked}', 'false'), '{ipv6_blocked}', 'false'))),
           c_now + interval '3 minutes');
  UPDATE smarter_private.ca_engine_crash_watch_state
     SET last_run_at = c_now + interval '4 minutes', down_since = NULL, down_failures = 0
   WHERE watch_key = 'live';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'the probe lost its crash watch row';
  END IF;
  v_r := public.fn_ca_hetzner_network_watch(c_now + interval '4 minutes');
  IF (SELECT count(*) FROM public.operational_alert_events
       WHERE id IN (v_blocked_id, v_unreach_id) AND status = 'resolved') <> 2 THEN
    RAISE EXCEPTION 'a clear list and a healthy probe did not resolve both pages: %', v_r;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
