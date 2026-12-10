-- 20261210053624_a_probe_path_reset_is_not_an_engine_outage.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- A PROBE PATH RESET IS NOT AN ENGINE OUTAGE
--
-- WHAT HAPPENED. On 2026-12-09 from 10:34 to 12:15 Chicago (16:34 to 18:15
-- UTC) the outside watcher (fn_ca_engine_crash_watch_tick, run by pg_cron on
-- the database host in AWS us-west-2) paged EngineUnreachable seventeen times
-- (ca_engine_crash_events 52 to 68; incidents 09a9d689, f48fc7d8, f51dd8e5,
-- 6d1dec3e, 9172ef5f, 6ed4c2fa among them). Every failure was
-- "OpenSSL SSL_connect: SSL_ERROR_SYSCALL" after 76 to 98 ms, and every
-- outage ended with the same instance 1-459e1022 (release bc3357af) answering
-- with continuous uptime and fresh table leases. Read from production and
-- from engine-01 (Inspect Engine Restart Evidence runs 48356069520,
-- 48368384882 and 48403941814, 16:15 to 18:20 UTC):
--   * the Caddy unit journal on engine-01 wrote no row at all in the window;
--   * TCP listen overflows and listen drops were 0 throughout, retransmits
--     under 0.5 per second, host CPU busy under 7 percent, load under 1.5;
--   * the local Prometheus scrape of the engine never missed a sample;
--   * the same watcher's healthy reads took about 500 ms, and an OPTIONS that
--     engine-01's Caddy answers itself takes 251 ms from the same host
--     (measured 2026-12-10 05:34 UTC, six reads, 248 to 254 ms), so one round
--     trip from the prober to engine-01 is at least 63 ms;
--   * a reset sent by engine-01 in answer to the TLS ClientHello reaches the
--     prober two round trips after it began to connect, at least 126 ms.
--     The failures completed in 76 to 98 ms, within about 15 ms of the TCP
--     connect. engine-01 could not have sent them: they were produced by the
--     network beside the prober.
--   * at the same time the World Hub's probes (Vercel) failed to reach
--     auth.smarter.poker, which is not on engine-01 at all.
-- The watcher had no way to tell "engine-01 refused me" from "my own network
-- cut me off", so it reported a blind probe as an unreachable engine.
--
-- WHAT THIS CHANGES. The probe reports what it actually observed.
--   1. smarter_private.ca_engine_probe_reset_near_prober(status, error,
--      elapsed_ms, path_rtt_ref_ms): true only for a TLS-phase failure
--      (curl reached SSL_connect, so TCP connected) with no HTTP status that
--      completed in under half of the reference round trip. Connection
--      refused, timeouts, HTTP errors, certificate errors and anything slower
--      stay ordinary failures.
--   2. The tick times, every five minutes after a healthy read, one OPTIONS
--      https://engine.smarter.poker/health that Caddy answers with 204 without
--      touching the engine, and the step keeps the lowest of the hour as the
--      reference (path_rtt_ref_ms). Without a reference read in the last two
--      hours no failure is attributed to the path.
--   3. The step marks each failure sample near_prober true or false. While
--      the episode has a near-prober reset, has never had two unattributed
--      failures in a row, AND the engine's own table leases are fresh (under
--      30 seconds, read on every failed tick), no outage is declared and
--      nothing is paged: the result says probe_path_blind. (A single slow
--      sample does not decide: the first read of four December 9 episodes
--      took 195 to 1136 ms, then every later one 76 to 98 ms.) Two
--      unattributed failures in a row, or a lease older than 30 seconds,
--      declare the outage on that tick from the same down_since, exactly as
--      before. A real engine stop therefore still pages within one tick of
--      its leases going stale, and a refusal or reset at engine-01 pages on
--      its second consecutive failure, as it does today.
--   4. On recovery the blind episode is kept in the append-only
--      smarter_private.ca_engine_probe_path_events with its samples.
--
-- WHAT THIS DOES NOT CHANGE. The page, its text, class, grouping, the restart
-- detection, the recorded outcomes, the player-path record, the thresholds
-- (two failures over 25 seconds), the quiet windows and the schedules. The
-- step is the 20261205210935 body with the additions marked 20261210053624;
-- the tick is the 20261204172049 body with the reference read added.
--
-- @live-proof: (SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'smarter_private' AND table_name = 'ca_engine_crash_watch_state' AND column_name = 'path_rtt_ref_ms') AND to_regclass('smarter_private.ca_engine_probe_path_events') IS NOT NULL AND smarter_private.ca_engine_probe_reset_near_prober(NULL, 'OpenSSL SSL_connect: SSL_ERROR_SYSCALL in connection to engine.smarter.poker:443', 80, 251) AND NOT smarter_private.ca_engine_probe_reset_near_prober(NULL, 'OpenSSL SSL_connect: SSL_ERROR_SYSCALL in connection to engine.smarter.poker:443', 160, 251) AND NOT smarter_private.ca_engine_probe_reset_near_prober(NULL, 'Failed to connect to engine.smarter.poker port 443: Connection refused', 70, 251) AND NOT smarter_private.ca_engine_probe_reset_near_prober(502, NULL, 80, 251) AND NOT smarter_private.ca_engine_probe_reset_near_prober(NULL, 'OpenSSL SSL_connect: SSL_ERROR_SYSCALL in connection to engine.smarter.poker:443', 80, NULL) AND strpos(pg_get_functiondef('public.fn_ca_engine_crash_watch_step(text,jsonb,timestamptz)'::regprocedure), 'probe_path_blind') > 0 AND strpos(pg_get_functiondef('public.fn_ca_engine_crash_watch_step(text,jsonb,timestamptz)'::regprocedure), 'ca_engine_crash_record_outcome') > 0 AND strpos(pg_get_functiondef('public.fn_ca_engine_crash_watch_step(text,jsonb,timestamptz)'::regprocedure), 'same_instance_kept_serving') > 0 AND strpos(pg_get_functiondef('public.fn_ca_engine_crash_watch_tick()'::regprocedure), 'path_rtt_sample_ms') > 0 AND strpos(pg_get_functiondef('public.fn_ca_engine_crash_watch_tick()'::regprocedure), 'CURLOPT_TIMEOUT_MS') > 0 AND NOT has_table_privilege('anon', 'smarter_private.ca_engine_probe_path_events', 'SELECT') AND NOT has_table_privilege('authenticated', 'smarter_private.ca_engine_probe_path_events', 'SELECT') AND NOT has_function_privilege('anon', 'public.fn_ca_engine_crash_watch_step(text,jsonb,timestamptz)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_ca_engine_crash_watch_tick()', 'EXECUTE') AND has_function_privilege('service_role', 'public.fn_ca_engine_crash_watch_tick()', 'EXECUTE'))

BEGIN;

SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

ALTER TABLE smarter_private.ca_engine_crash_watch_state
  ADD COLUMN IF NOT EXISTS path_rtt_ref_ms numeric,
  ADD COLUMN IF NOT EXISTS path_rtt_ref_since timestamptz,
  ADD COLUMN IF NOT EXISTS path_rtt_sampled_at timestamptz,
  ADD COLUMN IF NOT EXISTS down_near_prober boolean,
  ADD COLUMN IF NOT EXISTS down_far_streak integer NOT NULL DEFAULT 0;

COMMENT ON COLUMN smarter_private.ca_engine_crash_watch_state.path_rtt_ref_ms IS
  'Lowest elapsed ms of a Caddy-answered OPTIONS to engine.smarter.poker within the hour (DNS, TCP, TLS, one request). A TLS reset faster than half of it cannot come from engine-01 (20261210053624).';
COMMENT ON COLUMN smarter_private.ca_engine_crash_watch_state.down_near_prober IS
  'True while the current episode has at least one near-prober TLS reset and never two unattributed failures in a row (20261210053624).';

-- No foreign key (DDL policy rule 7).
CREATE TABLE IF NOT EXISTS smarter_private.ca_engine_probe_path_events (
  id bigserial PRIMARY KEY,
  watch_key text NOT NULL CHECK (watch_key IN ('live', 'drill')),
  started_at timestamptz NOT NULL,
  ended_at timestamptz NOT NULL,
  failures integer NOT NULL CHECK (failures > 0),
  path_rtt_ref_ms numeric,
  instance_id text,
  recovered_instance text,
  recovered_uptime_s bigint,
  failure_samples jsonb NOT NULL DEFAULT '[]'::jsonb,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE smarter_private.ca_engine_probe_path_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON smarter_private.ca_engine_probe_path_events FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON SEQUENCE smarter_private.ca_engine_probe_path_events_id_seq FROM PUBLIC, anon, authenticated;
GRANT SELECT ON smarter_private.ca_engine_probe_path_events TO service_role;
COMMENT ON TABLE smarter_private.ca_engine_probe_path_events IS
  'Episodes in which the outside engine watch could not observe engine-01 because its own network path reset the TLS handshake faster than engine-01 can answer, while the engine kept its leases. Not an engine outage. Append-only (20261210053624).';

CREATE OR REPLACE FUNCTION smarter_private.ca_engine_probe_path_events_append_only()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'pg_catalog'
AS $function$
BEGIN
  RAISE EXCEPTION 'smarter_private.ca_engine_probe_path_events is append-only';
END
$function$;

DROP TRIGGER IF EXISTS ca_engine_probe_path_events_append_only ON smarter_private.ca_engine_probe_path_events;
CREATE TRIGGER ca_engine_probe_path_events_append_only
  BEFORE UPDATE OR DELETE ON smarter_private.ca_engine_probe_path_events
  FOR EACH ROW EXECUTE FUNCTION smarter_private.ca_engine_probe_path_events_append_only();

-- A reply from engine-01 to anything sent after the TCP connect needs two
-- round trips. The reference read is DNS, TCP, TLS and one request, at least
-- three round trips, so half of it is at most two: a TLS-phase failure faster
-- than that was produced between the prober and engine-01, not by engine-01.
CREATE OR REPLACE FUNCTION smarter_private.ca_engine_probe_reset_near_prober(
  p_http_status integer, p_error text, p_elapsed_ms numeric, p_path_rtt_ref_ms numeric)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path TO 'pg_catalog'
AS $function$
  SELECT coalesce(
    p_http_status IS NULL
    AND strpos(p_error, 'SSL_connect') > 0  -- not LIKE: '_' would match 'SSL connection timeout'
    AND p_error NOT ILIKE '%certificate%'
    AND p_elapsed_ms >= 0
    AND p_path_rtt_ref_ms > 0
    AND p_elapsed_ms < p_path_rtt_ref_ms / 2.0, false)
$function$;

REVOKE ALL ON FUNCTION smarter_private.ca_engine_probe_path_events_append_only() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION smarter_private.ca_engine_probe_reset_near_prober(integer, text, numeric, numeric) FROM PUBLIC, anon, authenticated;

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
      v_cause := jsonb_build_object(
        'kind', CASE WHEN v_same_process THEN 'same_process_reachable' ELSE 'endpoint_reachable' END,
        'headline', CASE WHEN v_same_process THEN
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
    'near_prober', v_near)));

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
        WHEN v_hb >= 0 AND v_hb < 30 THEN
          format('instance %s updated its table leases %s seconds before detection', st.instance_id, round(v_hb))
        WHEN v_status = 200 THEN 'the endpoint returned HTTP 200 without a valid engine health report'
        WHEN v_status IS NOT NULL THEN format('the endpoint returned HTTP %s', v_status)
        ELSE 'the external probe received no HTTP health response' END;
      v_cause := jsonb_build_object(
        'kind', 'health_probe_failed',
        'headline', 'the external health check failed. The failing component has not been identified',
        'evidence', v_diag);
      INSERT INTO smarter_private.ca_engine_crash_events
        (watch_key, kind, detected_at, stopped_at, crashed_instance, release, cause, snapshot, probe)
      VALUES (p_key, 'outage', p_now, st.down_since, st.instance_id, st.release, v_cause, st.snapshot,
              jsonb_strip_nulls(jsonb_build_object('http_status', v_status, 'error', left(p_probe->>'error', 300),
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
    'path_rtt_sample_ms', v_rtt_ms));
END
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_engine_crash_watch_step(text, jsonb, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_engine_crash_watch_step(text, jsonb, timestamptz) TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_engine_crash_watch_tick() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_engine_crash_watch_tick() TO service_role;

-- The tick is not executed here: one run sends two live HTTPS requests to
-- engine.smarter.poker and writes the live watch row, which a probe must not do.
-- Its new statements are the reference read (exercised through the step probe
-- below with a path_rtt_sample_ms reading) and one SELECT of the live row.
-- @probe-exempt: public.fn_ca_engine_crash_watch_tick runs live HTTPS requests to engine-01 and writes the live watch state; the step it feeds is probed below

-- The probes below run on the drill row and roll back: no alert is emitted,
-- no event or episode row survives.
-- @probe-for: smarter_private.ca_engine_probe_reset_near_prober
DO $probe$
DECLARE
  e text := 'OpenSSL SSL_connect: SSL_ERROR_SYSCALL in connection to engine.smarter.poker:443';
BEGIN
  IF NOT smarter_private.ca_engine_probe_reset_near_prober(NULL, e, 80, 251)
     OR smarter_private.ca_engine_probe_reset_near_prober(NULL, e, 126, 251)
     OR smarter_private.ca_engine_probe_reset_near_prober(NULL, e, 80, NULL)
     OR smarter_private.ca_engine_probe_reset_near_prober(NULL, e, NULL, 251)
     OR smarter_private.ca_engine_probe_reset_near_prober(502, e, 80, 251)
     OR smarter_private.ca_engine_probe_reset_near_prober(NULL, 'Failed to connect to engine.smarter.poker port 443: Connection refused', 70, 251)
     OR smarter_private.ca_engine_probe_reset_near_prober(NULL, 'SSL connection timeout', 80, 251)
     OR smarter_private.ca_engine_probe_reset_near_prober(NULL, 'SSL certificate problem: certificate has expired (SSL_connect)', 80, 251) THEN
    RAISE EXCEPTION 'near-prober attribution is wrong';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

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

COMMIT;
