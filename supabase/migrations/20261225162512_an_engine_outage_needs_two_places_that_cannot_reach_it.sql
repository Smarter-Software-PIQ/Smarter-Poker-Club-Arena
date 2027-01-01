-- 20261225162512_an_engine_outage_needs_two_places_that_cannot_reach_it.sql
-- @live-proof: (SELECT to_regprocedure('public.fn_ca_engine_second_probe_report(jsonb,timestamptz)') IS NOT NULL AND EXISTS (SELECT 1 FROM smarter_private.ca_engine_second_place WHERE place = 'ops-mac') AND position('ONE PATH FAILED, THE ENGINE DID NOT' in pg_get_functiondef('public.fn_ca_engine_crash_watch_step(text,jsonb,timestamptz)'::regprocedure)) > 0 AND position('down_one_path' in pg_get_functiondef('public.fn_ca_hetzner_network_watch(timestamptz)'::regprocedure)) > 0 AND position('ca_engine_second_place_silence' in pg_get_functiondef('public.fn_ca_engine_crash_watch_selfcheck()'::regprocedure)) > 0 AND NOT has_function_privilege('authenticated', 'public.fn_ca_engine_second_probe_report(jsonb,timestamptz)', 'EXECUTE'))
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- AN ENGINE OUTAGE NEEDS TWO PLACES THAT CANNOT REACH IT (2026-12-25, alert
-- 463683, crash event 147).
--
-- WHAT WAS TRUE. At 11:04 AM Chicago on December 24 the outside engine watch
-- (fn_ca_engine_crash_watch_step, every 15 seconds from this database host)
-- failed three reads in a row and paged EngineUnreachable. engine-01 was
-- healthy throughout: same process, leases 4 seconds old, hands finishing. The
-- reads died on the network path between the database host and engine-01. Of
-- the 23 outages the watch has ever declared outside a break, 22 ended with the
-- same engine process still serving (ca_engine_crash_outcomes). One prober
-- cannot tell its own path from an outage. The probe-path rule of
-- 20261210053624 only recognises a TLS reset that comes back too fast; these
-- were 5 second timeouts.
--
-- WHAT THIS CHANGES (one transaction):
--   1. smarter_private.ca_engine_second_place (one row): the latest reading of
--      the engine's public health endpoint taken by the ops Mac, on a different
--      network (operations/ops-mac/engine_second_probe.py, launchd, every 15
--      seconds), handed in through public.fn_ca_engine_second_probe_report.
--   2. The watch asks that reading on the tick that would declare an outage.
--      It is held as one failed path only while ALL of this is true: the Mac
--      reached the same engine process, in a reading taken since the failures
--      began and under 45 seconds old; the engine's table leases are under 30
--      seconds old; a hand finished in the last 90 seconds. Otherwise the
--      outage is declared on that same tick, as before: a silent, stale or
--      failing second place never holds a page.
--   3. While held, one warning, EngineProbePathFailed, names the path. It
--      resolves when the path answers. If the second place fails too, or hands
--      stop, the outage is declared from the original down_since.
--   4. The ops Mac's own path failing alone for a minute is the same warning
--      naming that path; the Mac not reporting for 5 minutes is
--      EngineSecondProbeSilent (warning).
--   5. fn_ca_hetzner_network_watch (EngineUnreachableFromOutside, critical at 2
--      minutes) reads the same verdict, so it does not page for one path. A
--      server Hetzner reports as blocked still pages whatever else is true.
--
-- The three function bodies are production's of 2026-12-25 with only the edits
-- marked 20261225162512.

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

CREATE TABLE smarter_private.ca_engine_second_place (
  place text PRIMARY KEY CHECK (place IN ('ops-mac', 'drill')),
  installed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  received_at timestamptz,
  read_at timestamptz,
  reached boolean,
  http_status integer,
  error text,
  elapsed_ms integer,
  instance_id text,
  uptime_s bigint,
  failing_since timestamptz,
  failures integer NOT NULL DEFAULT 0,
  path_event_key text,
  silent_event_key text,
  readings bigint NOT NULL DEFAULT 0
);
INSERT INTO smarter_private.ca_engine_second_place (place) VALUES ('ops-mac'), ('drill');
ALTER TABLE smarter_private.ca_engine_second_place ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON smarter_private.ca_engine_second_place FROM PUBLIC, anon, authenticated;

-- The live watch holds this one row every 15 seconds for a few milliseconds.
ALTER TABLE smarter_private.ca_engine_crash_watch_state
  ADD COLUMN IF NOT EXISTS down_one_path boolean,
  ADD COLUMN IF NOT EXISTS down_path_event_key text;

CREATE FUNCTION smarter_private.ca_engine_probe_path_alert(
  p_key text, p_path text, p_status text, p_event_key text, p_text text, p_now timestamptz, p_evidence jsonb)
 RETURNS bigint
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_labels jsonb := jsonb_build_object('alertname', 'EngineProbePathFailed', 'severity', 'warning', 'component', 'engine',
    'path', p_path, 'scope_id', CASE WHEN p_key = 'drill' THEN 'engine-probe-path-drill' ELSE 'engine-probe-path-' || p_path END);
  v_state jsonb := CASE WHEN p_status = 'resolved' THEN jsonb_build_object('resolves', p_event_key, 'resolved_at', p_now)
                        ELSE jsonb_build_object('detected_at', p_now) END;
BEGIN
  RETURN public.fn_record_operational_alert('engine-crash-alarm',
    p_event_key || CASE WHEN p_status = 'resolved' THEN ':resolved' ELSE '' END,
    'EngineProbePathFailed', p_status, 'warning',
    p_evidence || v_state || jsonb_build_object('target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca',
      'summary', p_text, 'labels', v_labels, 'drill', p_key = 'drill',
      'alert', jsonb_build_object('labels', v_labels, 'annotations', jsonb_build_object('summary', p_text))));
END
$function$;
REVOKE ALL ON FUNCTION smarter_private.ca_engine_probe_path_alert(text, text, text, text, text, timestamptz, jsonb)
  FROM PUBLIC, anon, authenticated;

-- What the second place saw since p_since. reached is true only for a fresh
-- reading that got a health report from the same engine process.
CREATE FUNCTION smarter_private.ca_engine_second_place_reading(p_since timestamptz, p_instance text, p_now timestamptz)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'smarter_private'
AS $function$
  SELECT jsonb_strip_nulls(jsonb_build_object(
      'reached', coalesce(s.reached AND s.read_at >= p_since AND s.read_at <= p_now + interval '10 seconds'
                          AND s.received_at > p_now - interval '45 seconds' AND s.read_at > p_now - interval '45 seconds'
                          AND s.instance_id = p_instance, false),
      'place', s.place, 'read_ok', s.reached, 'read_at', s.read_at,
      'age_s', round(extract(epoch FROM p_now - s.read_at)),
      'http_status', s.http_status, 'error', s.error, 'instance', s.instance_id))
    FROM smarter_private.ca_engine_second_place s WHERE s.place = 'ops-mac'
$function$;
REVOKE ALL ON FUNCTION smarter_private.ca_engine_second_place_reading(timestamptz, text, timestamptz)
  FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.fn_ca_engine_second_probe_report(p_reading jsonb, p_now timestamptz DEFAULT clock_timestamp())
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'smarter_private'
 SET statement_timeout TO '8s'
 SET lock_timeout TO '2s'
AS $function$
DECLARE
  s smarter_private.ca_engine_second_place;
  cw smarter_private.ca_engine_crash_watch_state;
  v_reached boolean := (p_reading->>'reached')::boolean;
  v_read_at timestamptz := (p_reading->>'read_at')::timestamptz;
  v_result jsonb := '{}'::jsonb;
BEGIN
  IF jsonb_typeof(p_reading) IS DISTINCT FROM 'object' OR v_reached IS NULL OR v_read_at IS NULL THEN
    RAISE EXCEPTION 'a second-place reading needs reached and read_at' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO STRICT s FROM smarter_private.ca_engine_second_place WHERE place = 'ops-mac' FOR UPDATE;
  IF s.read_at IS NOT NULL AND v_read_at <= s.read_at THEN
    RETURN jsonb_build_object('ignored', 'not newer than the last reading');
  END IF;
  -- A sender whose clock is ahead must not make an old reading look fresh.
  v_read_at := least(v_read_at, p_now);

  IF v_reached THEN
    IF s.path_event_key IS NOT NULL THEN
      PERFORM smarter_private.ca_engine_probe_path_alert('live', 'ops-mac', 'resolved', s.path_event_key,
        'the ops Mac reaches the engine again', p_now, '{}'::jsonb);
      v_result := jsonb_build_object('path_recovered', s.path_event_key);
    END IF;
    s.failing_since := NULL; s.failures := 0; s.path_event_key := NULL;
  ELSE
    s.failing_since := coalesce(s.failing_since, v_read_at);
    s.failures := s.failures + 1;
    SELECT * INTO cw FROM smarter_private.ca_engine_crash_watch_state WHERE watch_key = 'live';
    IF s.path_event_key IS NULL AND s.failures >= 3 AND p_now - s.failing_since >= interval '60 seconds'
       AND cw.down_since IS NULL AND cw.last_ok_at > p_now - interval '45 seconds'
       AND public.fn_ca_engine_quiet_reason(p_now) IS NULL THEN
      s.path_event_key := 'path:ops-mac:live:' || floor(extract(epoch FROM s.failing_since))::bigint::text;
      PERFORM smarter_private.ca_engine_probe_path_alert('live', 'ops-mac', 'firing', s.path_event_key,
        format('Only the path from the ops Mac to engine-01 is failing (%s failed reads since %s Central: %s). The database host still reaches the engine.',
               s.failures, to_char(s.failing_since AT TIME ZONE 'America/Chicago', 'HH24:MI:SS'),
               coalesce(left(regexp_replace(p_reading->>'error', '[[:cntrl:]]+', ' ', 'g'), 80), 'HTTP ' || (p_reading->>'http_status'), 'no response')),
        p_now, jsonb_build_object('reading', p_reading));
      v_result := jsonb_build_object('path_warned', s.path_event_key);
    END IF;
  END IF;

  IF s.silent_event_key IS NOT NULL THEN
    PERFORM public.fn_record_operational_alert('engine-crash-alarm', s.silent_event_key || ':resolved',
      'EngineSecondProbeSilent', 'resolved', 'warning',
      jsonb_build_object('target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca', 'resolves', s.silent_event_key,
        'resolved_at', p_now, 'summary', 'the ops Mac reports its engine reads again',
        'labels', jsonb_build_object('alertname', 'EngineSecondProbeSilent', 'severity', 'warning', 'component', 'engine',
                                     'scope_id', 'engine-second-probe')));
    s.silent_event_key := NULL;
  END IF;

  UPDATE smarter_private.ca_engine_second_place
     SET received_at = p_now, read_at = v_read_at, reached = v_reached,
         http_status = nullif(p_reading->>'http_status', '')::integer,
         error = left(regexp_replace(p_reading->>'error', '[[:cntrl:]]+', ' ', 'g'), 200),
         elapsed_ms = nullif(p_reading->>'elapsed_ms', '')::integer,
         instance_id = left(p_reading->>'instance_id', 80), uptime_s = nullif(p_reading->>'uptime_s', '')::bigint,
         failing_since = s.failing_since, failures = s.failures, path_event_key = s.path_event_key,
         silent_event_key = s.silent_event_key, readings = readings + 1
   WHERE place = 'ops-mac';
  RETURN v_result || jsonb_build_object('ok', true, 'reached', v_reached);
END
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_engine_second_probe_report(jsonb, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_engine_second_probe_report(jsonb, timestamptz) TO service_role;

-- Called every minute by the crash watch's self-check. Before the first
-- reading it waits an hour, for the ops Mac's side to be installed.
CREATE FUNCTION smarter_private.ca_engine_second_place_silence(p_now timestamptz)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'smarter_private'
AS $function$
DECLARE
  s smarter_private.ca_engine_second_place;
  v_text text;
BEGIN
  SELECT * INTO s FROM smarter_private.ca_engine_second_place WHERE place = 'ops-mac' FOR UPDATE SKIP LOCKED;
  IF NOT FOUND OR s.silent_event_key IS NOT NULL
     OR coalesce(s.received_at + interval '5 minutes', s.installed_at + interval '1 hour') > p_now THEN
    RETURN;
  END IF;
  s.silent_event_key := 'second-silent:' || floor(extract(epoch FROM p_now))::bigint::text;
  v_text := format('The second place that checks the engine (the ops Mac) has not reported %s. Until it does, one failed path from the database host pages as an outage again. Check launchd com.smarter-poker.engine-second-probe on the ops Mac.',
                   coalesce('since ' || to_char(s.received_at AT TIME ZONE 'America/Chicago', 'Mon DD HH24:MI') || ' Central', 'since it was installed'));
  PERFORM public.fn_record_operational_alert('engine-crash-alarm', s.silent_event_key, 'EngineSecondProbeSilent', 'firing', 'warning',
    jsonb_build_object('target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca', 'summary', v_text, 'detected_at', p_now,
      'labels', jsonb_build_object('alertname', 'EngineSecondProbeSilent', 'severity', 'warning', 'component', 'engine',
                                   'scope_id', 'engine-second-probe')));
  UPDATE smarter_private.ca_engine_second_place SET silent_event_key = s.silent_event_key WHERE place = 'ops-mac';
END
$function$;
REVOKE ALL ON FUNCTION smarter_private.ca_engine_second_place_silence(timestamptz) FROM PUBLIC, anon, authenticated;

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
  -- 20261210053624: the reference round trip to engine-01's own TLS listener,
  -- read by the tick from a Caddy-answered OPTIONS (no engine work).
  v_rtt_sample numeric := CASE WHEN jsonb_typeof(p_probe->'path_rtt_sample_ms') = 'number'
    AND (p_probe->>'path_rtt_sample_ms')::numeric > 0 THEN (p_probe->>'path_rtt_sample_ms')::numeric END;
  v_near boolean;
  v_path_event bigint;
  v_dns_seen text;  -- 20261210052723, restored by this migration
  v_second jsonb;  -- 20261225162512: what the second place saw since this began
  v_hand_age numeric;
  v_path_key text;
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
    -- 20261225162512: the one-path warning ends when this path answers again.
    IF st.down_path_event_key IS NOT NULL THEN
      PERFORM smarter_private.ca_engine_probe_path_alert(p_key, 'database', 'resolved', st.down_path_event_key,
        'the database host reaches the engine again', p_now, '{}'::jsonb);
      v_result := v_result || jsonb_build_object('one_path_recovered', st.down_path_event_key);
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
           down_one_path = NULL, down_path_event_key = NULL,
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
  -- TWO PLACES (20261225162512). The second place is asked on the tick that would
  -- declare the outage, so asking it never delays the page. Only a reading taken
  -- since the failures began, under 45 seconds old, that reached THIS engine
  -- process counts; a refused, old or missing one, or another process, leaves the
  -- outage to be declared on this tick exactly as before. Hands must still be
  -- finishing and the engine's leases be fresh.
  IF st.down_event_id IS NULL AND st.down_failures >= 2 AND v_down_s >= 25 THEN
    IF p_key = 'live' THEN
      v_second := smarter_private.ca_engine_second_place_reading(st.down_since, st.instance_id, p_now);
      SELECT extract(epoch FROM (clock_timestamp() - max(hh.created_at))) INTO v_hand_age
        FROM public.hand_history hh WHERE hh.created_at > clock_timestamp() - interval '10 minutes';
    ELSE
      v_second := p_probe->'second_place';
      v_hand_age := nullif(p_probe->>'hand_age_s', '')::numeric;
    END IF;
    st.down_one_path := coalesce((v_second->>'reached')::boolean, false)
      AND coalesce(v_hb >= 0 AND v_hb < 30, false)
      AND coalesce(v_hand_age < 90, false);
  END IF;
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
    ELSIF st.down_one_path IS TRUE THEN
      -- ONE PATH FAILED, THE ENGINE DID NOT (20261225162512, incident 463683). A
      -- warning names the path. The outage is declared from the same down_since
      -- on the first tick the second place also fails or hands stop.
      IF st.down_path_event_key IS NULL THEN
        v_path_key := 'path:database:' || p_key || ':' || floor(extract(epoch FROM st.down_since))::bigint::text;
        PERFORM smarter_private.ca_engine_probe_path_alert(p_key, 'database', 'firing', v_path_key,
          format('Only the path from the database host to engine-01 is failing (%s failed reads since %s Central). The ops Mac reached the same engine process %s seconds ago and the newest hand finished %s seconds ago, so players can play.',
                 st.down_failures, to_char(st.down_since AT TIME ZONE 'America/Chicago', 'HH24:MI:SS'),
                 coalesce(v_second->>'age_s', '?'), round(v_hand_age)),
          p_now, jsonb_build_object('second_place', v_second, 'hand_age_s', round(v_hand_age),
                                    'heartbeat_age_s', round(v_hb), 'failure_samples', v_samples));
        st.down_path_event_key := v_path_key;
      END IF;
      v_result := jsonb_build_object('one_path', jsonb_build_object('since', st.down_since,
        'failures', st.down_failures, 'second_place', v_second, 'hand_age_s', round(v_hand_age),
        'heartbeat_age_s', round(v_hb)));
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
                                                   'second_place', v_second, 'hand_age_s', round(v_hand_age),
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
      IF st.down_path_event_key IS NOT NULL THEN
        PERFORM smarter_private.ca_engine_probe_path_alert(p_key, 'database', 'resolved', st.down_path_event_key,
          'no longer one path: the outage was declared', p_now, jsonb_build_object('crash_event_id', v_event));
        st.down_path_event_key := NULL;
      END IF;
    END IF;
  END IF;

  UPDATE smarter_private.ca_engine_crash_watch_state
     SET last_run_at = clock_timestamp(), down_since = st.down_since, down_failures = st.down_failures,
         down_near_prober = st.down_near_prober, down_far_streak = st.down_far_streak,
         down_one_path = st.down_one_path, down_path_event_key = st.down_path_event_key,
         down_http_status = v_status, down_error = left(p_probe->>'error', 300),
         down_event_id = st.down_event_id, down_alert_id = st.down_alert_id,
         pending_resolves = st.pending_resolves, ticks = ticks + 1,
         last_result = v_result || v_timing || jsonb_build_object('ok', false, 'at', p_now, 'http_status', v_status,
                                                      'failure_samples', v_samples)
   WHERE watch_key = p_key;
  RETURN v_result || jsonb_build_object('ok', false, 'failures', st.down_failures);
END
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_hetzner_network_watch(p_now timestamp with time zone DEFAULT clock_timestamp())
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
 SET statement_timeout TO '20s'
 SET lock_timeout TO '2s'
AS $function$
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
    ELSIF cw.down_one_path IS TRUE AND cw.down_event_id IS NULL THEN  -- 20261225162512
      v_page := false;
      v_held := 'the ops Mac still reaches the engine and hands are finishing: one path failed, not the engine';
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
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_engine_crash_watch_selfcheck()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'smarter_private'
 SET lock_timeout TO '3s'
 SET statement_timeout TO '10s'
AS $function$
DECLARE
  st smarter_private.ca_engine_crash_watch_state;
  v_problem text;
  v_key text;
  v_tick_in_flight boolean := false;
  v_defer boolean := false;
BEGIN
  SELECT * INTO st
    FROM smarter_private.ca_engine_crash_watch_state
   WHERE watch_key = 'live'
     FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'ok', true,
      'problem', NULL,
      'last_run_at', NULL,
      'deferred_tick_in_flight', true
    );
  END IF;
  IF NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'ca-engine-crash-watch-15s' AND active) THEN
    v_problem := 'the 15-second job ca-engine-crash-watch-15s is missing or switched off';
  ELSIF st.last_run_at IS NULL OR st.last_run_at < clock_timestamp() - interval '90 seconds' THEN
    -- Probe whether ca-engine-crash-watch-15s is actively in flight (holding
    -- its exclusive transaction advisory lock). Defer firing between 90s and
    -- 150s while a live tick is completing so an in-flight probe does not
    -- false-fire EngineCrashAlarmSilent (2026-12-14 10:09:55Z incident).
    v_tick_in_flight := NOT pg_catalog.pg_try_advisory_lock_shared(hashtextextended('ca-engine-crash-watch-tick', 0));
    IF NOT v_tick_in_flight THEN
      PERFORM pg_catalog.pg_advisory_unlock_shared(hashtextextended('ca-engine-crash-watch-tick', 0));
    END IF;
    IF v_tick_in_flight AND st.last_run_at IS NOT NULL AND st.last_run_at >= clock_timestamp() - interval '150 seconds' THEN
      v_defer := true;
    ELSE
      v_problem := 'the 15-second engine crash watch has not completed a read since '
                   || smarter_private.ca_engine_crash_chicago(st.last_run_at);
    END IF;
  END IF;

  IF v_problem IS NOT NULL AND st.silent_event_key IS NULL THEN
    v_key := 'silent:' || floor(extract(epoch FROM clock_timestamp()))::bigint::text;
    PERFORM public.fn_record_operational_alert('engine-crash-alarm', v_key, 'EngineCrashAlarmSilent', 'firing', 'critical',
      jsonb_build_object('target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca',
                         'summary', 'The engine crash alarm stopped watching: ' || v_problem,
                         'detected_at', clock_timestamp(),
                         'labels', jsonb_build_object('alertname', 'EngineCrashAlarmSilent', 'severity', 'critical',
                                                      'component', 'engine', 'scope_id', 'engine-crash-alarm')));
    UPDATE smarter_private.ca_engine_crash_watch_state SET silent_event_key = v_key WHERE watch_key = 'live';
  ELSIF v_problem IS NULL AND NOT v_defer AND st.silent_event_key IS NOT NULL THEN
    PERFORM public.fn_record_operational_alert('engine-crash-alarm', st.silent_event_key || ':resolved', 'EngineCrashAlarmSilent', 'resolved', 'critical',
      jsonb_build_object('target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca',
                         'resolved_at', clock_timestamp(), 'resolves', st.silent_event_key,
                         'labels', jsonb_build_object('alertname', 'EngineCrashAlarmSilent', 'severity', 'critical',
                                                      'component', 'engine', 'scope_id', 'engine-crash-alarm')));
    UPDATE smarter_private.ca_engine_crash_watch_state SET silent_event_key = NULL WHERE watch_key = 'live';
  END IF;
  -- 20261225162512: a second place that stopped reporting is a warning of its own.
  PERFORM smarter_private.ca_engine_second_place_silence(clock_timestamp());
  RETURN jsonb_build_object('ok', v_problem IS NULL, 'problem', v_problem, 'last_run_at', st.last_run_at, 'deferred_tick_in_flight', v_defer);
END
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_engine_crash_watch_step(text, jsonb, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_ca_hetzner_network_watch(timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_ca_engine_crash_watch_selfcheck() FROM PUBLIC, anon, authenticated;

-- @probe-exempt: public.fn_ca_hetzner_network_watch is a live minute watch with a 20 second budget; tests/an-engine-outage-needs-two-places.pg.law.test.ts runs its one new branch
-- @probe-exempt: public.fn_ca_engine_crash_watch_selfcheck is a live minute watch; its one new call is probed below and the same test runs it whole

-- PROVE IT WHERE IT INSTALLS, then unwind every row. On the drill key: one path
-- failing is a warning and no outage, and the second place failing too declares
-- the outage on the tick it is seen. Then the Mac's side.
-- @probe-for: smarter_private.ca_engine_probe_path_alert
-- @probe-for: public.fn_ca_engine_second_probe_report
-- @probe-for: smarter_private.ca_engine_second_place_silence
-- @probe-for: public.fn_ca_engine_crash_watch_step
DO $probe$
DECLARE
  t timestamptz := clock_timestamp();
  bad jsonb := '{"error":"Operation timed out after 5000 milliseconds","elapsed_ms":5002,"heartbeat_age_s":4,"hand_age_s":3,"second_place":{"reached":true,"age_s":5}}'::jsonb;
  r jsonb;
BEGIN
  -- A schema-only rehearsal copy holds no state rows.
  INSERT INTO smarter_private.ca_engine_crash_watch_state (watch_key) VALUES ('drill') ON CONFLICT DO NOTHING;
  UPDATE smarter_private.ca_engine_crash_watch_state
     SET last_ok_at = t, instance_id = 'proof', uptime_s = 1000, release = 'proof000', down_since = NULL, down_failures = 0,
         down_event_id = NULL, down_alert_id = NULL, down_one_path = NULL, down_path_event_key = NULL,
         down_near_prober = NULL, down_far_streak = 0, pending_resolves = '[]', last_result = '{}'
   WHERE watch_key = 'drill';
  PERFORM public.fn_ca_engine_crash_watch_step('drill', bad, t + interval '15 seconds');
  PERFORM public.fn_ca_engine_crash_watch_step('drill', bad, t + interval '30 seconds');
  r := public.fn_ca_engine_crash_watch_step('drill', bad, t + interval '45 seconds');
  IF NOT r ? 'one_path' OR r ? 'outage' THEN RAISE EXCEPTION 'one failed path was not held: %', r; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.operational_alert_events
                  WHERE source = 'engine-crash-alarm' AND alertname = 'EngineProbePathFailed' AND status = 'firing' AND received_at >= t) THEN
    RAISE EXCEPTION 'one failed path raised no warning';
  END IF;
  r := public.fn_ca_engine_crash_watch_step('drill', bad || '{"second_place":{"reached":false}}', t + interval '60 seconds');
  IF NOT r ? 'outage' THEN RAISE EXCEPTION 'two failed places did not declare the outage: %', r; END IF;

  PERFORM smarter_private.ca_engine_probe_path_alert('drill', 'ops-mac', 'firing', 'path:probe:install', 'install probe', t, '{}'::jsonb);
  r := public.fn_ca_engine_second_probe_report(jsonb_build_object('read_at', t, 'reached', true, 'instance_id', 'proof', 'uptime_s', 1), t);
  IF (r->>'reached')::boolean IS NOT TRUE THEN RAISE EXCEPTION 'the second place was not recorded: %', r; END IF;
  PERFORM smarter_private.ca_engine_second_place_silence(t + interval '6 minutes');
  IF NOT EXISTS (SELECT 1 FROM smarter_private.ca_engine_second_place WHERE place = 'ops-mac' AND silent_event_key IS NOT NULL) THEN
    RAISE EXCEPTION 'a silent second place raised no warning';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
