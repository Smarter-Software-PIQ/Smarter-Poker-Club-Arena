-- 20261210104822_the_engine_watch_keeps_both_the_dns_reading_and_the_probe_pa.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- THE ENGINE WATCH KEEPS BOTH THE DNS READING AND THE PROBE PATH
--
-- Two migrations merged on 2026-12-10 redefined the same two functions,
-- public.fn_ca_engine_crash_watch_tick() and public.fn_ca_engine_crash_watch_step():
--
--   20261210052723 (PR 13052) made a failed health read also read public DNS
--   through dns.google, so an alert names a moved delegation.
--   20261210053624 (PR 13054) added the reference round trip and the
--   near-prober attribution (probe_path_blind).
--
-- 053624 was written against the bodies from before 052723 and pinned no
-- pre-image, so it installed second and replaced both functions without the
-- DNS reading. Read from production on 2026-12-10: neither function contains
-- the DNS reading (tick md5 a1f4a17a, step md5 0f3ce4cd, both byte-identical
-- to 053624's bodies). smarter_private.ca_engine_public_dns_reading is still
-- installed but nothing calls it. main also fails
-- tests/the-engine-watch-names-a-public-dns-failure.law.test.ts on 053624.
--
-- This file installs a three-way merge of both changes over the bodies they
-- shared (tick from 20261204172049, step from 20261205210935): every line of
-- 053624, plus every line 052723 added. One ordering choice is new: the tick
-- takes the failed read's elapsed time BEFORE it reads DNS, so the DNS lookup
-- never counts toward the near-prober comparison 053624 makes against the
-- reference round trip.
--
-- Functions only, no table lock: an ordinary migration.
-- Pre-images pinned below; post-images read on native PostgreSQL 16 after
-- installing these bodies (check_function_bodies off, same text).
-- Law tests: tests/the-engine-watch-names-a-public-dns-failure.law.test.ts,
-- tests/a-probe-path-reset-is-not-an-engine-outage.law.test.ts
-- @live-proof: SELECT md5(pg_get_functiondef('public.fn_ca_engine_crash_watch_tick()'::regprocedure)) = 'd2bd3db14bcfeea9e9d515b4ba2b51fb'; -- post-image over production's pre-image a1f4a17a
-- @live-proof: SELECT md5(pg_get_functiondef('public.fn_ca_engine_crash_watch_step(text,jsonb,timestamp with time zone)'::regprocedure)) = 'eea790c466eb533e4437b6f4c387f57c'; -- post-image over production's pre-image 0f3ce4cd

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

DO $preimage$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_engine_crash_watch_tick()'::regprocedure))
     IS DISTINCT FROM 'a1f4a17a6e27c0c1457e5f1d1110c432' THEN
    RAISE EXCEPTION 'ENGINE_WATCH_PREIMAGE_CHANGED: public.fn_ca_engine_crash_watch_tick() is no longer the definition this migration read'
      USING ERRCODE = '55000';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_engine_crash_watch_step(text,jsonb,timestamp with time zone)'::regprocedure))
     IS DISTINCT FROM '0f3ce4cda81dc6a5cce331e3ec7661f6' THEN
    RAISE EXCEPTION 'ENGINE_WATCH_PREIMAGE_CHANGED: public.fn_ca_engine_crash_watch_step(text,jsonb,timestamp with time zone) is no longer the definition this migration read'
      USING ERRCODE = '55000';
  END IF;
END $preimage$;

CREATE OR REPLACE FUNCTION public.fn_ca_engine_crash_watch_step(
  p_key text, p_probe jsonb, p_now timestamptz DEFAULT clock_timestamp())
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
  -- 20261210053624: the reference round trip to engine-01's own TLS listener,
  -- read by the tick from a Caddy-answered OPTIONS (no engine work).
  v_rtt_sample numeric := CASE WHEN jsonb_typeof(p_probe->'path_rtt_sample_ms') = 'number'
    AND (p_probe->>'path_rtt_sample_ms')::numeric > 0 THEN (p_probe->>'path_rtt_sample_ms')::numeric END;
  v_near boolean;
  v_path_event bigint;
  v_dns_seen text;  -- 20261210052723, restored by this migration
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

    -- A PROBE PATH EPISODE (20261210053624): every failure of this episode was
    -- a TLS reset that completed faster than engine-01 can answer, and the
    -- engine kept its leases, so no outage was declared. Keep the record.
    IF st.down_event_id IS NULL AND st.down_failures > 0 AND st.down_near_prober IS TRUE THEN
      INSERT INTO smarter_private.ca_engine_probe_path_events
        (watch_key, started_at, ended_at, failures, path_rtt_ref_ms, instance_id, recovered_instance,
         recovered_uptime_s, failure_samples)
      VALUES (p_key, st.down_since, p_now, st.down_failures, st.path_rtt_ref_ms, st.instance_id, v_instance,
              round(v_uptime), v_samples)
      RETURNING id INTO v_path_event;
      v_result := v_result || jsonb_build_object('probe_path_recovered', v_path_event);
    END IF;
    IF v_rtt_sample IS NOT NULL THEN
      IF st.path_rtt_ref_since IS NULL OR st.path_rtt_ref_since < p_now - interval '1 hour' THEN
        st.path_rtt_ref_ms := v_rtt_sample;
        st.path_rtt_ref_since := p_now;
      ELSE
        st.path_rtt_ref_ms := least(st.path_rtt_ref_ms, v_rtt_sample);
      END IF;
      st.path_rtt_sampled_at := p_now;
    END IF;

    UPDATE smarter_private.ca_engine_crash_watch_state
       SET path_rtt_ref_ms = st.path_rtt_ref_ms, path_rtt_ref_since = st.path_rtt_ref_since,
           path_rtt_sampled_at = st.path_rtt_sampled_at, down_near_prober = NULL, down_far_streak = 0,
           last_run_at = clock_timestamp(), last_ok_at = p_now, instance_id = v_instance,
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
  -- 20261210053624: was this failure produced by the network next to the
  -- prober rather than by engine-01? Only a TLS reset after TCP connected,
  -- completed in under half the reference round trip, with a fresh reference.
  v_near := coalesce(smarter_private.ca_engine_probe_reset_near_prober(v_status, p_probe->>'error',
              nullif(v_timing->>'elapsed_ms', '')::numeric, st.path_rtt_ref_ms)
            AND st.path_rtt_sampled_at > p_now - interval '2 hours', false);
  -- One unattributed sample (a cold DNS lookup can make a path reset slow)
  -- does not decide; two in a row do, and stay decided for the episode.
  st.down_far_streak := CASE WHEN v_near THEN 0
                             WHEN st.down_failures = 1 THEN 1
                             ELSE coalesce(st.down_far_streak, 0) + 1 END;
  st.down_near_prober := CASE
    WHEN st.down_far_streak >= 2 THEN false
    WHEN st.down_failures = 1 THEN CASE WHEN v_near THEN true END
    WHEN st.down_near_prober IS FALSE THEN false
    WHEN v_near THEN true
    ELSE st.down_near_prober END;
  IF jsonb_array_length(v_samples) >= 4 THEN v_samples := v_samples - 2; END IF;
  v_samples := v_samples || jsonb_build_array(v_timing || jsonb_strip_nulls(jsonb_build_object(
    'attempt', st.down_failures, 'at', p_now, 'http_status', v_status,
    'error', nullif(regexp_replace(left(p_probe->>'error',80),'[[:cntrl:]]+',' ','g'),''),
    'near_prober', v_near,
    'dns', p_probe#>>'{dns,delegation}', 'resolved', p_probe#>>'{dns,a,0}')));

  -- The engine's own lease heartbeat, read on every failed probe
  -- (20261210053624; before, only when an outage was declared).
  IF p_key = 'live' THEN
    SELECT extract(epoch FROM (clock_timestamp() - max(l.heartbeat_at))) INTO v_hb
      FROM public.engine_table_leases l
     WHERE st.instance_id IS NOT NULL AND l.instance_id = st.instance_id;
  ELSE
    v_hb := nullif(p_probe->>'heartbeat_age_s', '')::numeric;
  END IF;

  v_down_s := extract(epoch FROM (p_now - st.down_since));
  IF st.down_event_id IS NULL AND st.down_failures >= 2 AND v_down_s >= 25 THEN
    IF p_key = 'live' AND public.fn_ca_engine_quiet_reason(st.down_since) IS NOT NULL
       AND public.fn_ca_engine_quiet_reason(p_now) IS NOT NULL THEN
      v_result := jsonb_build_object('down_quiet', public.fn_ca_engine_quiet_reason(p_now));
    ELSIF st.down_near_prober IS TRUE AND v_hb >= 0 AND v_hb < 30 THEN
      -- THE PROBER IS BLIND, THE ENGINE IS NOT DOWN (20261210053624). Every
      -- failure so far was cut by the network beside the prober, so the
      -- probe observed nothing about engine-01. The engine's leases are
      -- fresh. A stale lease or any other kind of failure on a later tick
      -- declares the outage from the same down_since.
      v_result := jsonb_build_object('probe_path_blind', jsonb_build_object(
        'since', st.down_since, 'failures', st.down_failures, 'heartbeat_age_s', round(v_hb),
        'path_rtt_ref_ms', st.path_rtt_ref_ms));
    ELSE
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
         down_near_prober = st.down_near_prober, down_far_streak = st.down_far_streak,
         down_http_status = v_status, down_error = left(p_probe->>'error', 300),
         down_event_id = st.down_event_id, down_alert_id = st.down_alert_id,
         pending_resolves = st.pending_resolves, ticks = ticks + 1,
         last_result = v_result || v_timing || jsonb_build_object('ok', false, 'at', p_now, 'http_status', v_status,
                                                      'failure_samples', v_samples)
   WHERE watch_key = p_key;
  RETURN v_result || jsonb_build_object('ok', false, 'failures', st.down_failures);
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
  v_rtt_due boolean;  -- 20261210053624
  v_rtt_started timestamptz;
  v_rtt_status integer;
  v_rtt_ms numeric;
  v_dns jsonb;  -- 20261210052723, restored by this migration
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
    'health', v_health, 'http_status', v_status, 'error', v_error, 'elapsed_ms', v_elapsed_ms,
    'path_rtt_sample_ms', v_rtt_ms, 'dns', v_dns));
END
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_engine_crash_watch_step(text, jsonb, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_engine_crash_watch_step(text, jsonb, timestamptz) TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_engine_crash_watch_tick() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_engine_crash_watch_tick() TO service_role;

-- @probe-exempt: public.fn_ca_engine_crash_watch_tick runs live HTTPS requests to engine-01 and dns.google and writes the live watch state; the step it feeds is probed below with both a probe-path episode and a moved DNS delegation

-- The probes below run on the drill row and roll back: no alert is emitted,
-- no event or episode row survives. The first is 20261210053624's, the second
-- 20261210052723's, both run against the merged step.
-- @probe-for: public.fn_ca_engine_crash_watch_step
DO $probe$
DECLARE
  v_t timestamptz := clock_timestamp();
  e text := 'OpenSSL SSL_connect: SSL_ERROR_SYSCALL in connection to engine.smarter.poker:443';
  r jsonb;
  st smarter_private.ca_engine_crash_watch_state;
  v_events bigint := (SELECT count(*) FROM smarter_private.ca_engine_crash_events);
  i integer;
BEGIN
  INSERT INTO smarter_private.ca_engine_crash_watch_state(watch_key) VALUES ('drill') ON CONFLICT DO NOTHING;
  UPDATE smarter_private.ca_engine_crash_watch_state
     SET last_ok_at = v_t, instance_id = 'probe-path', uptime_s = 500, down_since = NULL, down_failures = 0,
         down_event_id = NULL, down_alert_id = NULL, pending_resolves = '[]', last_result = '{}',
         path_rtt_ref_ms = NULL, path_rtt_ref_since = NULL, path_rtt_sampled_at = NULL, down_near_prober = NULL
   WHERE watch_key = 'drill';
  -- A healthy read carrying a reference sample sets the reference.
  r := public.fn_ca_engine_crash_watch_step('drill',
    '{"health":{"instanceId":"probe-path","uptime":510},"http_status":200,"elapsed_ms":500,"path_rtt_sample_ms":251}', v_t + interval '10 seconds');
  SELECT * INTO st FROM smarter_private.ca_engine_crash_watch_state WHERE watch_key = 'drill';
  IF st.path_rtt_ref_ms IS DISTINCT FROM 251 OR st.path_rtt_sampled_at IS NULL THEN
    RAISE EXCEPTION 'the reference round trip was not kept';
  END IF;
  -- Ten near-prober resets over 150 seconds with fresh leases: blind, no outage.
  FOR i IN 1..10 LOOP
    r := public.fn_ca_engine_crash_watch_step('drill',
      jsonb_build_object('error', e, 'elapsed_ms', 80, 'heartbeat_age_s', 3), v_t + interval '10 seconds' + i * interval '15 seconds');
  END LOOP;
  SELECT * INTO st FROM smarter_private.ca_engine_crash_watch_state WHERE watch_key = 'drill';
  IF st.down_event_id IS NOT NULL OR NOT (r ? 'probe_path_blind') OR st.down_near_prober IS NOT TRUE
     OR (SELECT count(*) FROM smarter_private.ca_engine_crash_events) <> v_events
     OR st.last_result #>> '{failure_samples,0,near_prober}' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'a near-prober reset with fresh leases declared an outage: %', r;
  END IF;
  -- Recovery of the same instance keeps the episode as a probe path event.
  r := public.fn_ca_engine_crash_watch_step('drill',
    '{"health":{"instanceId":"probe-path","uptime":675},"http_status":200,"elapsed_ms":500}', v_t + interval '175 seconds');
  IF NOT (r ? 'probe_path_recovered')
     OR (SELECT failures FROM smarter_private.ca_engine_probe_path_events WHERE id = (r->>'probe_path_recovered')::bigint) <> 10
     OR (SELECT down_near_prober FROM smarter_private.ca_engine_crash_watch_state WHERE watch_key = 'drill') IS NOT NULL THEN
    RAISE EXCEPTION 'the blind episode was not recorded on recovery: %', r;
  END IF;
  -- A slow first sample (cold lookup) followed by near-prober resets is still blind.
  r := public.fn_ca_engine_crash_watch_step('drill',
    jsonb_build_object('error', e, 'elapsed_ms', 1136, 'heartbeat_age_s', 3), v_t + interval '190 seconds');
  FOR i IN 1..3 LOOP
    r := public.fn_ca_engine_crash_watch_step('drill',
      jsonb_build_object('error', e, 'elapsed_ms', 81, 'heartbeat_age_s', 3), v_t + interval '190 seconds' + i * interval '15 seconds');
  END LOOP;
  SELECT * INTO st FROM smarter_private.ca_engine_crash_watch_state WHERE watch_key = 'drill';
  IF NOT (r ? 'probe_path_blind') OR st.down_event_id IS NOT NULL
     OR (SELECT count(*) FROM smarter_private.ca_engine_crash_events) <> v_events THEN
    RAISE EXCEPTION 'one slow sample decided the episode: %', r;
  END IF;
  r := public.fn_ca_engine_crash_watch_step('drill',
    '{"health":{"instanceId":"probe-path","uptime":740},"http_status":200,"elapsed_ms":500}', v_t + interval '250 seconds');
  -- A refused connection is never attributed, and a second unattributed
  -- failure in a row ends the blindness for the episode. Checked one tick
  -- before the two-failure threshold, so nothing can emit.
  r := public.fn_ca_engine_crash_watch_step('drill',
    jsonb_build_object('error', 'Failed to connect to engine.smarter.poker port 443: Connection refused', 'elapsed_ms', 70, 'heartbeat_age_s', 3),
    v_t + interval '265 seconds');
  SELECT * INTO st FROM smarter_private.ca_engine_crash_watch_state WHERE watch_key = 'drill';
  IF st.down_near_prober IS NOT NULL OR st.down_far_streak <> 1
     OR st.last_result #>> '{failure_samples,0,near_prober}' IS DISTINCT FROM 'false' THEN
    RAISE EXCEPTION 'a refused connection was attributed to the prober path';
  END IF;
  -- Two far failures within under 25 seconds: still below the outage threshold,
  -- and no longer blind.
  r := public.fn_ca_engine_crash_watch_step('drill',
    jsonb_build_object('error', e, 'elapsed_ms', 160, 'heartbeat_age_s', 3), v_t + interval '275 seconds');
  SELECT * INTO st FROM smarter_private.ca_engine_crash_watch_state WHERE watch_key = 'drill';
  IF st.down_near_prober IS NOT FALSE OR st.down_far_streak <> 2 OR st.down_event_id IS NOT NULL THEN
    RAISE EXCEPTION 'two unattributed failures in a row did not end the blindness';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- The second step probe (from 20261210052723): a moved delegation names the DNS failure.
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
