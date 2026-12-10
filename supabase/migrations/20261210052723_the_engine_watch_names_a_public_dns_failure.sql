-- 20261210052723_the_engine_watch_names_a_public_dns_failure.sql
--
-- THE ENGINE WATCH NAMES A PUBLIC DNS FAILURE
--
-- WHAT WENT WRONG. On 2026-12-09 the smarter.poker registration expired. The
-- registrar moved the domain to parking nameservers, so resolvers that picked
-- up the new delegation sent engine.smarter.poker traffic to a host that
-- reset the TLS handshake. From 10:34 AM to 12:14 PM Chicago the outside watch
-- (public.fn_ca_engine_crash_watch_tick, every 15 s) failed in seventeen
-- episodes (ca_engine_crash_events 52 to 68), every one with
-- "OpenSSL SSL_connect: SSL_ERROR_SYSCALL", while the same engine instance
-- 1-459e1022 kept dealing and renewing its table leases. Each alert said "the
-- failing component has not been identified": the watch reads only the
-- health URL, so it could not tell a DNS or registration failure from a dead
-- engine. The owner renewed the domain (now expiring 2027-12-09, auto-renew
-- on) and the failures stopped once resolvers dropped the parked delegation.
--
-- WHAT THIS CHANGES.
--   1. smarter_private.ca_engine_public_dns_reading reads, through Google's
--      public resolver, the NS delegation of smarter.poker and the A records of
--      engine.smarter.poker, and returns 'expected' when the delegation is
--      exactly ns1/ns2.vercel-dns.com, 'changed' when it is anything else, and
--      'unknown' when the resolver could not be read. Each read is bounded to
--      1.5 s so a failing tick stays inside its 12 s statement budget.
--   2. The tick takes that reading only when the health read did not return
--      HTTP 200, and passes it to the step as probe->'dns'. A healthy tick
--      makes no extra request.
--   3. The step stores the verdict and first address on every failure sample
--      and the whole reading on the outage record. An outage taken while the
--      delegation was 'changed' is recorded and paged as
--      public_dns_delegation_changed, with the nameservers and address seen;
--      its recovery says so too. 'expected' and 'unknown' keep the honest
--      "not identified" wording, now saying DNS read as intact when it did.
-- The page, its class, group and outcome recording are unchanged. Both
-- function bodies are the production bodies (md5 9bbd2e775c056db1e4e52a85d0ed5612
-- tick, e9fe054134dfebe9dd647ffb30599df1 step) with these edits; the install
-- refuses if production holds anything else.
--
-- Prevention of the cause itself is outside the database: auto-renew is on
-- with a valid payment method (owner, 2026-12-09) and the Estate Digest
-- reports registration expiry and delegation daily (PR 13043).
--
-- @probe-for is below the functions. Law test:
-- tests/the-engine-watch-names-a-public-dns-failure.law.test.ts
-- @live-proof: (SELECT strpos(pg_get_functiondef('public.fn_ca_engine_crash_watch_tick()'::regprocedure), 'smarter_private.ca_engine_public_dns_reading(v_connect_option, v_total_option)') > 0 AND strpos(pg_get_functiondef('public.fn_ca_engine_crash_watch_step(text,jsonb,timestamp with time zone)'::regprocedure), 'public_dns_delegation_changed') > 0 AND NOT has_function_privilege('anon', 'smarter_private.ca_engine_public_dns_reading(text,text)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'smarter_private.ca_engine_public_dns_reading(text,text)', 'EXECUTE'))

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

DO $guard$
BEGIN
  IF (SELECT md5(p.prosrc) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'public' AND p.proname = 'fn_ca_engine_crash_watch_tick')
     IS DISTINCT FROM '9bbd2e775c056db1e4e52a85d0ed5612' THEN
    RAISE EXCEPTION 'fn_ca_engine_crash_watch_tick changed since it was read on 2026-12-10; re-derive this edit from the live body';
  END IF;
  IF (SELECT md5(p.prosrc) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'public' AND p.proname = 'fn_ca_engine_crash_watch_step')
     IS DISTINCT FROM 'e9fe054134dfebe9dd647ffb30599df1' THEN
    RAISE EXCEPTION 'fn_ca_engine_crash_watch_step changed since it was read on 2026-12-10; re-derive this edit from the live body';
  END IF;
END
$guard$;

CREATE OR REPLACE FUNCTION smarter_private.ca_engine_public_dns_reading(p_connect_option text, p_total_option text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog'
AS $function$
DECLARE
  -- The delegation smarter.poker must have. Anything else means the domain's
  -- registration or DNS moved away from the engine (2026-12-09: expiry put it
  -- on registrar parking nameservers while the engine kept serving).
  c_expected_ns constant text[] := ARRAY['ns1.vercel-dns.com', 'ns2.vercel-dns.com'];
  v_status integer;
  v_body text;
  v_ns text[];
  v_a text[];
  v_verdict text;
BEGIN
  IF p_connect_option NOT IN ('CURLOPT_CONNECTTIMEOUT', 'CURLOPT_CONNECTTIMEOUT_MS')
     OR p_total_option NOT IN ('CURLOPT_TIMEOUT', 'CURLOPT_TIMEOUT_MS') THEN
    RAISE EXCEPTION 'unexpected curl option alias % / %', p_connect_option, p_total_option;
  END IF;
  -- Each resolver read is bounded so a failing tick stays inside its 12 s
  -- statement budget (5 s health read + two reads of at most 2 s). The tick
  -- restores its own options afterwards.
  PERFORM extensions.http_set_curlopt(p_connect_option,
    CASE p_connect_option WHEN 'CURLOPT_CONNECTTIMEOUT_MS' THEN '1500' ELSE '2' END);
  PERFORM extensions.http_set_curlopt(p_total_option,
    CASE p_total_option WHEN 'CURLOPT_TIMEOUT_MS' THEN '1500' ELSE '2' END);
  BEGIN
    SELECT h.status, h.content INTO v_status, v_body
      FROM extensions.http(('GET', 'https://dns.google/resolve?name=smarter.poker&type=NS',
        ARRAY[extensions.http_header('Accept', 'application/dns-json')], NULL, NULL)::extensions.http_request) h;
    IF v_status = 200 THEN
      SELECT coalesce(array_agg(DISTINCT lower(rtrim(a->>'data', '.')) ORDER BY lower(rtrim(a->>'data', '.'))), '{}')
        INTO v_ns
        FROM jsonb_array_elements(coalesce(v_body::jsonb->'Answer', '[]'::jsonb)) a
       WHERE a->>'type' = '2';
    END IF;
    SELECT h.status, h.content INTO v_status, v_body
      FROM extensions.http(('GET', 'https://dns.google/resolve?name=engine.smarter.poker&type=A',
        ARRAY[extensions.http_header('Accept', 'application/dns-json')], NULL, NULL)::extensions.http_request) h;
    IF v_status = 200 THEN
      SELECT coalesce(array_agg(DISTINCT a->>'data' ORDER BY a->>'data'), '{}')
        INTO v_a
        FROM jsonb_array_elements(coalesce(v_body::jsonb->'Answer', '[]'::jsonb)) a
       WHERE a->>'type' = '1';
    END IF;
  EXCEPTION
    WHEN query_canceled OR assert_failure THEN RAISE;
    WHEN OTHERS THEN
      RETURN jsonb_strip_nulls(jsonb_build_object('resolver', 'dns.google', 'delegation', 'unknown',
        'ns', to_jsonb(v_ns), 'a', to_jsonb(v_a), 'error', left(SQLERRM, 120)));
  END;
  v_verdict := CASE
    WHEN v_ns IS NULL THEN 'unknown'
    WHEN v_ns = c_expected_ns THEN 'expected'
    ELSE 'changed' END;
  RETURN jsonb_strip_nulls(jsonb_build_object('resolver', 'dns.google', 'delegation', v_verdict,
    'ns', to_jsonb(v_ns), 'a', to_jsonb(v_a)));
END
$function$;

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
  v_dns jsonb;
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
    -- 20261210052723: a failed read also reads public DNS through an outside
    -- resolver, so the alert names whether the domain's delegation, rather
    -- than the engine, failed (the 2026-12-09 expiry moved smarter.poker to
    -- parking nameservers while the engine kept serving).
    IF v_status IS DISTINCT FROM 200 THEN
      v_dns := smarter_private.ca_engine_public_dns_reading(v_connect_option, v_total_option);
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
  v_elapsed_ms := trunc(extract(epoch FROM clock_timestamp() - v_started) * 1000);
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
  RETURN public.fn_ca_engine_crash_watch_step('live', jsonb_build_object(
    'health', v_health, 'http_status', v_status, 'error', v_error, 'elapsed_ms', v_elapsed_ms, 'dns', v_dns));
END
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_engine_crash_watch_step(p_key text, p_probe jsonb, p_now timestamp with time zone DEFAULT clock_timestamp())
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'smarter_private'
AS $function$
DECLARE
  st smarter_private.ca_engine_crash_watch_state;
  h jsonb := p_probe->'health';
  v_alive boolean;
  v_instance text;
  v_uptime numeric;
  v_snapshot jsonb;
  v_restart boolean := false;
  v_same_process boolean;
  v_elapsed numeric;
  v_cause jsonb;
  v_stopped timestamptz;
  v_boot timestamptz;
  v_quiet text;
  v_event bigint;
  v_result jsonb := '{}'::jsonb;
  v_resolve jsonb;
  v_keep jsonb := '[]'::jsonb;
  v_hb numeric;
  v_status integer := nullif(p_probe->>'http_status', '')::integer;
  v_diag text;
  v_emit jsonb;
  v_down_s numeric;
  v_samples jsonb := '[]'::jsonb;
  v_recovery_evidence jsonb := '{}'::jsonb;
  v_outcome jsonb;  -- 20261205210935
  v_dns_seen text;  -- 20261210052723
  -- Legacy and manual readings can omit timing. Keep observed times as
  -- nonnegative integer milliseconds even if the wall clock is adjusted.
  v_timing jsonb := CASE WHEN jsonb_typeof(p_probe->'elapsed_ms') = 'number'
    THEN jsonb_build_object('elapsed_ms', greatest(0, least(2147483647, trunc((p_probe->>'elapsed_ms')::numeric)))::integer)
    ELSE '{}'::jsonb END;
BEGIN
  IF p_key NOT IN ('live', 'drill') THEN
    RAISE EXCEPTION 'unknown watch key %', p_key;
  END IF;
  SELECT * INTO STRICT st FROM smarter_private.ca_engine_crash_watch_state WHERE watch_key = p_key FOR UPDATE;

  IF st.down_since IS NOT NULL AND st.down_failures > 0 THEN
    IF jsonb_typeof(st.last_result->'failure_samples') = 'array' THEN
      v_samples := st.last_result->'failure_samples';
    ELSIF st.last_result->>'ok' = 'false' AND st.last_result->>'at' IS NOT NULL THEN
      -- An episode may already be in progress at rollout. The preceding
      -- watcher preserved this one completion, not all the earlier failures.
      v_samples := jsonb_build_array(jsonb_strip_nulls(jsonb_build_object(
        'attempt', st.down_failures, 'at', st.last_result->'at', 'http_status', st.down_http_status,
        'error', nullif(regexp_replace(left(st.down_error,80),'[[:cntrl:]]+',' ','g'),''))));
    END IF;
  END IF;

  -- Resolve the alerts this watch raised once 30 seconds have passed.
  FOR v_resolve IN SELECT * FROM jsonb_array_elements(st.pending_resolves) LOOP
    IF (v_resolve->>'at')::timestamptz <= p_now - interval '30 seconds' THEN
      PERFORM public.fn_record_operational_alert('engine-crash-alarm', (v_resolve->>'event_key') || ':resolved',
        v_resolve->>'alertname', 'resolved', 'critical',
        jsonb_build_object('target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca',
                           'resolved_at', p_now, 'resolves', v_resolve->>'event_key',
                           'labels', jsonb_build_object('alertname', v_resolve->>'alertname', 'severity', 'critical', 'component', 'engine',
                                                        'scope_id', CASE WHEN p_key = 'drill' THEN 'engine-crash-alarm-drill' ELSE 'club-arena-engine' END,
                                                        'run', v_resolve->>'run')));
    ELSE
      v_keep := v_keep || jsonb_build_array(v_resolve);
    END IF;
  END LOOP;
  st.pending_resolves := v_keep;

  v_alive := jsonb_typeof(h) = 'object' AND jsonb_typeof(h->'uptime') = 'number';

  IF v_alive THEN
    IF st.down_event_id IS NOT NULL AND jsonb_array_length(v_samples) > 0 THEN
      v_recovery_evidence := jsonb_build_object('failures', st.down_failures, 'failure_samples', v_samples);
    END IF;
    v_uptime := (h->>'uptime')::numeric;
    v_instance := coalesce(nullif(h->>'instanceId', ''), nullif(h#>>'{lease,instanceId}', ''), 'pid-' || coalesce(h->>'pid', '?'));
    v_snapshot := jsonb_strip_nulls(jsonb_build_object(
      'release', left(coalesce(nullif(h->>'version', ''), nullif(h->>'releaseSha', '')), 8),
      'uptime_s', round(v_uptime),
      'games', h#>'{cluster,games}',
      'tables_dealing', h#>'{dealRate,tablesExpectedDealing}',
      'players_seated', h->'humansSeatedTotal',
      'rss_mb', h#>'{memory,rssMb}',
      'host_total_mb', h#>'{memory,hostTotalMb}',
      'status', h->>'status',
      'instance', v_instance,
      'at', p_now));

    -- A restart is a process that started after the last healthy read: its
    -- uptime is shorter than the time since then. (An instance id that
    -- changes on a process that kept running is not a restart.)
    v_elapsed := extract(epoch FROM (p_now - st.last_ok_at));
    -- A process already young on the preceding read may still be inside the
    -- timing tolerance. Its predicted uptime must also have gone backwards.
    v_restart := v_elapsed IS NOT NULL AND v_uptime < v_elapsed + 5
                 AND (st.uptime_s IS NULL OR v_uptime + 5 < st.uptime_s + v_elapsed
                      OR (st.instance_id IS DISTINCT FROM v_instance AND v_uptime <= v_elapsed));
    v_same_process := st.instance_id = v_instance AND v_instance NOT LIKE 'pid-%'
                      AND st.uptime_s IS NOT NULL AND v_uptime >= st.uptime_s
                      AND v_uptime > v_elapsed;

    IF v_restart THEN
      v_cause := public.fn_ca_engine_exit_cause(st.instance_id, st.snapshot);
      v_boot := p_now - make_interval(secs => v_uptime);
      v_stopped := coalesce(nullif(v_cause->>'logged_at', '')::timestamptz, st.down_since, st.last_ok_at, v_boot);
      IF v_stopped > v_boot THEN v_stopped := coalesce(st.last_ok_at, v_boot); END IF;
      IF p_key = 'live' THEN
        v_quiet := coalesce(public.fn_ca_engine_quiet_reason(v_stopped), public.fn_ca_engine_quiet_reason(v_boot));
      END IF;
      INSERT INTO smarter_private.ca_engine_crash_events
        (watch_key, kind, detected_at, stopped_at, back_at, crashed_instance, new_instance, release, new_release,
         quiet_reason, cause, snapshot, probe)
      VALUES (p_key, 'restart', p_now, v_stopped, v_boot, st.instance_id, v_instance, st.release, v_snapshot->>'release',
              v_quiet, v_cause, st.snapshot, jsonb_strip_nulls(jsonb_build_object('uptime_s', round(v_uptime),
                                                                      'preceding_outage_event', st.down_event_id)))
      RETURNING id INTO v_event;
      IF st.down_event_id IS NOT NULL THEN
        -- Close an already announced outage even if a break began meanwhile.
        UPDATE smarter_private.ca_engine_crash_events SET back_at = p_now,
               new_instance = v_instance, new_release = v_snapshot->>'release', cause = v_cause,
               probe = coalesce(probe, '{}'::jsonb) || v_recovery_evidence
         WHERE id = st.down_event_id;
        PERFORM smarter_private.ca_engine_crash_followup(st.down_event_id, v_event,
          'The health endpoint is reachable again. The recovered process reports a new boot.');
      ELSIF v_quiet IS NULL THEN
        v_emit := smarter_private.ca_engine_crash_emit(p_key,
          CASE WHEN p_key = 'drill' THEN 'EngineCrashAlarmDrill' ELSE 'EngineCrashed' END,
          'restart:' || p_key || ':' || v_instance, v_event,
          'The engine crashed and restarted: ' || coalesce(v_cause->>'headline', 'cause unknown'));
        st.pending_resolves := st.pending_resolves || jsonb_build_array(jsonb_build_object(
          'event_key', 'restart:' || p_key || ':' || v_instance, 'at', p_now,
          'alertname', CASE WHEN p_key = 'drill' THEN 'EngineCrashAlarmDrill' ELSE 'EngineCrashed' END,
          'run', 'crash-event-' || v_event::text));
      END IF;
      -- THE OUTCOME (20261205210935): a new process answered, so this is a
      -- confirmed restart, and so is the announced outage it ended. Recorded
      -- after the page, so the incident the page opened receives it.
      v_outcome := jsonb_build_object(
        'instance', v_instance, 'uptime_s', round(v_uptime),
        'previous_instance', st.instance_id, 'previous_uptime_s', st.uptime_s,
        'seconds_since_last_healthy_read', round(v_elapsed), 'restart_event', v_event);
      PERFORM smarter_private.ca_engine_crash_record_outcome(v_event, 'confirmed_restart', v_outcome, 'watch', p_now);
      IF st.down_event_id IS NOT NULL THEN
        PERFORM smarter_private.ca_engine_crash_record_outcome(st.down_event_id, 'confirmed_restart',
          v_outcome || v_recovery_evidence, 'watch', p_now);
      END IF;
      v_result := jsonb_build_object('restart', v_event, 'quiet', v_quiet, 'emit', v_emit);
    ELSIF st.down_event_id IS NOT NULL THEN
      -- 20261210052723: the DNS readings taken during the outage name the
      -- failing component when they can. 'changed' wins over 'expected'.
      SELECT CASE WHEN bool_or(s->>'dns' = 'changed') THEN 'changed'
                  WHEN bool_or(s->>'dns' = 'expected') THEN 'expected' END
        INTO v_dns_seen FROM jsonb_array_elements(v_samples) s;
      v_cause := jsonb_build_object(
        'kind', CASE WHEN v_dns_seen = 'changed' THEN 'public_dns_delegation_changed'
                     WHEN v_same_process THEN 'same_process_reachable' ELSE 'endpoint_reachable' END,
        'headline', CASE
          WHEN v_dns_seen = 'changed' THEN
          'public DNS for smarter.poker was not delegated to its Vercel nameservers during the failed probes (domain registration or DNS), while the engine '
          || CASE WHEN v_same_process THEN 'kept serving with continuous uptime' ELSE 'answered again' END
          WHEN v_same_process AND v_dns_seen = 'expected' THEN
          'the same engine instance answered again with continuous uptime. Public DNS delegation read as intact at dns.google during the failures, so DNS is not confirmed as the cause; the network path or TLS front is unconfirmed'
          WHEN v_same_process THEN
          'the same engine instance answered again with continuous uptime. The component responsible for the failed probe is unknown'
          ELSE 'the endpoint answered again. Process continuity and the component responsible for the failed probe are unconfirmed' END,
        'evidence', format('recovery instance %s, uptime %s seconds; preceding healthy instance %s, uptime %s seconds',
                            v_instance, round(v_uptime), coalesce(st.instance_id, 'unknown'), coalesce(st.uptime_s::text, 'unknown')));
      UPDATE smarter_private.ca_engine_crash_events SET back_at = p_now, cause = v_cause,
             probe = coalesce(probe, '{}'::jsonb) || v_recovery_evidence,
             new_instance = v_instance, new_release = v_snapshot->>'release'
       WHERE id = st.down_event_id;
      -- THE OUTCOME (20261205210935): the engine was not replaced. The same
      -- identified instance with continuous uptime kept serving, so this was
      -- a failure of public reachability; anything less is unconfirmed.
      v_outcome := jsonb_build_object(
        'instance', v_instance, 'uptime_s', round(v_uptime),
        'previous_instance', st.instance_id, 'previous_uptime_s', st.uptime_s,
        'seconds_since_last_healthy_read', round(v_elapsed)) || v_recovery_evidence;
      PERFORM smarter_private.ca_engine_crash_record_outcome(st.down_event_id,
        CASE WHEN v_same_process THEN 'same_instance_kept_serving' ELSE 'endpoint_recovered_unconfirmed' END,
        v_outcome, 'watch', p_now);
      PERFORM smarter_private.ca_engine_crash_followup(st.down_event_id, st.down_event_id, NULL);
      v_result := jsonb_build_object(CASE WHEN v_same_process THEN 'recovered_same_instance'
                                     ELSE 'recovered_endpoint' END, st.down_event_id);
    END IF;

    IF st.down_alert_id IS NOT NULL OR st.down_event_id IS NOT NULL THEN
      st.pending_resolves := st.pending_resolves || coalesce((
        SELECT jsonb_agg(jsonb_build_object('event_key', a.event_key, 'at', p_now, 'alertname', a.alertname,
                                            'run', 'crash-event-' || st.down_event_id::text))
          FROM public.operational_alert_events a WHERE a.id = st.down_alert_id), '[]'::jsonb);
    END IF;

    UPDATE smarter_private.ca_engine_crash_watch_state
       SET last_run_at = clock_timestamp(), last_ok_at = p_now, instance_id = v_instance,
           release = v_snapshot->>'release', uptime_s = round(v_uptime), snapshot = v_snapshot,
           down_since = NULL, down_failures = 0, down_http_status = NULL, down_error = NULL,
           down_event_id = NULL, down_alert_id = NULL, pending_resolves = st.pending_resolves,
           ticks = ticks + 1, last_result = v_result || v_timing || jsonb_build_object('ok', true, 'at', p_now)
     WHERE watch_key = p_key;
    RETURN v_result || jsonb_build_object('ok', true);
  END IF;

  -- Not answering.
  st.down_since := coalesce(st.down_since, p_now);
  st.down_failures := st.down_failures + 1;
  -- Keep the first two and latest two available completions, including
  -- after paging. The full count and attempt numbers make omissions clear.
  IF jsonb_array_length(v_samples) >= 4 THEN v_samples := v_samples - 2; END IF;
  v_samples := v_samples || jsonb_build_array(v_timing || jsonb_strip_nulls(jsonb_build_object(
    'attempt', st.down_failures, 'at', p_now, 'http_status', v_status,
    'error', nullif(regexp_replace(left(p_probe->>'error',80),'[[:cntrl:]]+',' ','g'),''),
    'dns', p_probe#>>'{dns,delegation}', 'resolved', p_probe#>>'{dns,a,0}')));

  v_down_s := extract(epoch FROM (p_now - st.down_since));
  IF st.down_event_id IS NULL AND st.down_failures >= 2 AND v_down_s >= 25 THEN
    IF p_key = 'live' AND public.fn_ca_engine_quiet_reason(st.down_since) IS NOT NULL
       AND public.fn_ca_engine_quiet_reason(p_now) IS NOT NULL THEN
      v_result := jsonb_build_object('down_quiet', public.fn_ca_engine_quiet_reason(p_now));
    ELSE
      IF p_key = 'live' THEN
        SELECT extract(epoch FROM (clock_timestamp() - max(l.heartbeat_at))) INTO v_hb
          FROM public.engine_table_leases l
         WHERE st.instance_id IS NOT NULL AND l.instance_id = st.instance_id;
      ELSE
        v_hb := nullif(p_probe->>'heartbeat_age_s', '')::numeric;
      END IF;
      v_diag := CASE
        WHEN p_probe#>>'{dns,delegation}' = 'changed' THEN
          format('public DNS moved: smarter.poker is delegated to %s and engine.smarter.poker resolves to %s, not the Vercel nameservers. The domain registration or DNS failed%s',
                 coalesce(p_probe#>>'{dns,ns}', 'no nameservers'), coalesce(p_probe#>>'{dns,a}', 'no address'),
                 CASE WHEN v_hb >= 0 AND v_hb < 30 THEN format('; instance %s updated its table leases %s seconds before detection', st.instance_id, round(v_hb)) ELSE '' END)
        WHEN v_hb >= 0 AND v_hb < 30 THEN
          format('instance %s updated its table leases %s seconds before detection', st.instance_id, round(v_hb))
        WHEN v_status = 200 THEN 'the endpoint returned HTTP 200 without a valid engine health report'
        WHEN v_status IS NOT NULL THEN format('the endpoint returned HTTP %s', v_status)
        ELSE 'the external probe received no HTTP health response' END;
      v_cause := jsonb_build_object(
        'kind', CASE WHEN p_probe#>>'{dns,delegation}' = 'changed' THEN 'public_dns_delegation_changed' ELSE 'health_probe_failed' END,
        'headline', CASE WHEN p_probe#>>'{dns,delegation}' = 'changed' THEN
          'the external health check failed because public DNS for smarter.poker no longer points at the engine (domain registration or DNS)'
          WHEN p_probe#>>'{dns,delegation}' = 'expected' THEN
          'the external health check failed while public DNS delegation read as intact at dns.google. The failing component (network path, TLS front or engine) has not been identified'
          ELSE 'the external health check failed. The failing component has not been identified' END,
        'evidence', v_diag);
      INSERT INTO smarter_private.ca_engine_crash_events
        (watch_key, kind, detected_at, stopped_at, crashed_instance, release, cause, snapshot, probe)
      VALUES (p_key, 'outage', p_now, st.down_since, st.instance_id, st.release, v_cause, st.snapshot,
              jsonb_strip_nulls(jsonb_build_object('http_status', v_status, 'error', left(p_probe->>'error', 300),
                                                   'dns', p_probe->'dns',
                                                   'heartbeat_age_s', round(v_hb), 'diagnosis', v_diag,
                                                   'failures', st.down_failures, 'failure_samples', v_samples,
                                                   'event_key', 'outage:' || p_key || ':' || floor(extract(epoch FROM st.down_since))::bigint::text)))
      RETURNING id INTO v_event;
      v_emit := smarter_private.ca_engine_crash_emit(p_key,
        CASE WHEN p_key = 'drill' THEN 'EngineCrashAlarmDrill' ELSE 'EngineUnreachable' END,
        'outage:' || p_key || ':' || floor(extract(epoch FROM st.down_since))::bigint::text, v_event,
        'The external engine health check failed: ' || v_diag);
      st.down_event_id := v_event;
      st.down_alert_id := nullif(v_emit->>'alert_event_id', '')::bigint;
      v_result := jsonb_build_object('outage', v_event, 'emit', v_emit);
    END IF;
  END IF;

  UPDATE smarter_private.ca_engine_crash_watch_state
     SET last_run_at = clock_timestamp(), down_since = st.down_since, down_failures = st.down_failures,
         down_http_status = v_status, down_error = left(p_probe->>'error', 300),
         down_event_id = st.down_event_id, down_alert_id = st.down_alert_id,
         pending_resolves = st.pending_resolves, ticks = ticks + 1,
         last_result = v_result || v_timing || jsonb_build_object('ok', false, 'at', p_now, 'http_status', v_status,
                                                      'failure_samples', v_samples)
   WHERE watch_key = p_key;
  RETURN v_result || jsonb_build_object('ok', false, 'failures', st.down_failures);
END
$function$;

REVOKE ALL ON FUNCTION smarter_private.ca_engine_public_dns_reading(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION smarter_private.ca_engine_public_dns_reading(text, text) TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_engine_crash_watch_tick() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_engine_crash_watch_tick() TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_engine_crash_watch_step(text, jsonb, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_engine_crash_watch_step(text, jsonb, timestamptz) TO service_role;

-- @probe-for: smarter_private.ca_engine_public_dns_reading
-- Reads the public delegation once (two bounded GETs to dns.google) and
-- requires a verdict; a resolver outage returns 'unknown', never an error.
DO $probe$
DECLARE
  v_out jsonb;
BEGIN
  v_out := smarter_private.ca_engine_public_dns_reading('CURLOPT_CONNECTTIMEOUT_MS', 'CURLOPT_TIMEOUT_MS');
  PERFORM extensions.http_reset_curlopt();
  IF coalesce(v_out->>'delegation', '') NOT IN ('expected', 'changed', 'unknown') THEN
    RAISE EXCEPTION 'dns reading probe: no verdict (%)', v_out;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-exempt: public.fn_ca_engine_crash_watch_tick it reads the live engine over HTTPS and runs the live watch; its new DNS branch is executed by the reading probe above and its result handling by the step probe below

-- @probe-for: public.fn_ca_engine_crash_watch_step
-- Puts the drill stream into a clean healthy state, then feeds it two failed
-- reads 30 s apart whose DNS reading says the delegation moved. The outage it
-- records must be public_dns_delegation_changed and name the parked
-- nameserver. Unwinds, so nothing persists.
DO $probe$
DECLARE
  v_now timestamptz := clock_timestamp();
  v_probe jsonb := jsonb_build_object('health', NULL, 'http_status', NULL,
    'error', 'install probe: SSL_ERROR_SYSCALL',
    'dns', jsonb_build_object('resolver', 'dns.google', 'delegation', 'changed',
                              'ns', jsonb_build_array('dns1.registrar-servers.com'),
                              'a', jsonb_build_array('192.0.2.7')));
  v_out jsonb;
  v_event bigint;
BEGIN
  BEGIN
    -- A schema-only rehearsal copy has no watch rows; the probe brings its own.
    IF NOT EXISTS (SELECT 1 FROM smarter_private.ca_engine_crash_watch_state WHERE watch_key = 'drill') THEN
      INSERT INTO smarter_private.ca_engine_crash_watch_state (watch_key) VALUES ('drill');
    END IF;
    UPDATE smarter_private.ca_engine_crash_watch_state
       SET down_since = NULL, down_failures = 0, down_event_id = NULL, down_alert_id = NULL,
           pending_resolves = '[]'::jsonb, last_ok_at = v_now - interval '20 seconds'
     WHERE watch_key = 'drill';
    PERFORM public.fn_ca_engine_crash_watch_step('drill', v_probe, v_now);
    v_out := public.fn_ca_engine_crash_watch_step('drill', v_probe, v_now + interval '30 seconds');
    v_event := nullif(v_out->>'outage', '')::bigint;
    IF v_event IS NULL THEN
      RAISE EXCEPTION 'dns watch probe: no outage was recorded (%)', v_out;
    END IF;
    IF (SELECT cause->>'kind' FROM smarter_private.ca_engine_crash_events WHERE id = v_event)
         IS DISTINCT FROM 'public_dns_delegation_changed'
       OR strpos((SELECT probe->>'diagnosis' FROM smarter_private.ca_engine_crash_events WHERE id = v_event),
                 'dns1.registrar-servers.com') = 0 THEN
      RAISE EXCEPTION 'dns watch probe: the outage did not name the DNS failure (%)',
        (SELECT row_to_json(e) FROM smarter_private.ca_engine_crash_events e WHERE id = v_event);
    END IF;
    RAISE EXCEPTION 'probe-unwind';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
  END;
END
$probe$;

COMMIT;
