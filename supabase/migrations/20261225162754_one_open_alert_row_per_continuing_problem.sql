-- ONE OPEN ROW PER CONTINUING PROBLEM.
--
-- HostEnvCredentialRejected stood at 15 firing rows and
-- ProviderAccountWatchCoverageGap at 12 on 2026-12-25, for one refused key and
-- one refused token. Each producer put the day in its event key, so the store
-- saw a new event every morning. The store also kept the first severity of a
-- firing row whatever later deliveries said, so a problem that got worse stayed
-- a warning, and it dropped every later payload.
--
-- A producer now names the problem in payload.problem_key. While that problem
-- is open, each delivery updates its one row: last_received_at, delivery_count,
-- the highest severity seen, and every distinct payload in evidence_history.
-- Recovery closes that row. The next firing after a recovery opens a new row.
-- smarter_private.operational_alert_conditions holds the current row of each
-- problem; its primary key is what makes a second open row impossible. A
-- payload without problem_key is stored as before, except that a repeat
-- delivery may now raise a firing row's severity (never lower it).
--
-- A resolved host-heartbeat row used to close every firing row of its alert
-- name, so one accepted key or one mounted drive closed the warnings of the
-- others. A row that names its problem closes only itself.
--
-- The rows already open are linked, not deleted: the oldest row of each problem
-- becomes its open row, carries the summed deliveries and lists the others in
-- merged_events; each of the others keeps its payload and notes and names it.
--
-- @replaces-md5: public.fn_record_operational_alert(text,text,text,text,text,jsonb)=3ebe2e112990d38012f1e41c8e01bc3c
-- @replaces-md5: smarter_private.host_heartbeat_check()=e990058d66225cd386c0ebe159e3630f
-- @live-proof: position('ONE OPEN ROW PER PROBLEM (20261225)' in pg_get_functiondef('public.fn_record_operational_alert(text,text,text,text,text,jsonb)'::regprocedure)) > 0
-- @live-proof: NOT EXISTS (SELECT 1 FROM public.operational_alert_events e WHERE e.status = 'firing' AND e.payload ? 'problem_key' GROUP BY e.source, e.payload->>'problem_key' HAVING count(*) > 1)
BEGIN;
SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '10s';

CREATE TABLE IF NOT EXISTS smarter_private.operational_alert_conditions (
  source      text        NOT NULL,
  problem_key text        NOT NULL,
  event_id    bigint,
  episodes    integer     NOT NULL DEFAULT 0,
  opened_at   timestamptz,
  PRIMARY KEY (source, problem_key)
);
ALTER TABLE smarter_private.operational_alert_conditions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON smarter_private.operational_alert_conditions FROM PUBLIC, anon, authenticated;
GRANT SELECT ON smarter_private.operational_alert_conditions TO service_role;

CREATE OR REPLACE FUNCTION smarter_private.fn_record_operational_condition(
  p_source text, p_problem_key text, p_alertname text, p_status text, p_severity text, p_payload jsonb)
 RETURNS bigint
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  -- What the store adds to a payload; never part of the producer's evidence.
  c_added constant text[] := ARRAY['target_task_id', 'problem_key', 'evidence_history', 'evidence_dropped',
                                   'merged_events'];
  v_key text := CASE WHEN length(p_problem_key) > 400
                     THEN left(p_problem_key, 360) || ':' || md5(p_problem_key) ELSE p_problem_key END;
  v_now timestamptz := clock_timestamp();
  v_new jsonb := p_payload - c_added;
  v_last jsonb;
  v_history jsonb;
  v_dropped integer;
  v_payload jsonb;
  v_worse boolean;
  k smarter_private.operational_alert_conditions;
  r public.operational_alert_events;
  v_id bigint;
BEGIN
  INSERT INTO smarter_private.operational_alert_conditions (source, problem_key)
  VALUES (p_source, v_key) ON CONFLICT DO NOTHING;
  -- Held to the end of the transaction: two deliveries of one problem queue here.
  SELECT * INTO STRICT k FROM smarter_private.operational_alert_conditions
   WHERE source = p_source AND problem_key = v_key FOR UPDATE;
  SELECT * INTO r FROM public.operational_alert_events
   WHERE id = k.event_id AND status = 'firing' FOR UPDATE;

  IF p_status = 'resolved' THEN
    IF r.id IS NOT NULL THEN
      UPDATE public.operational_alert_events
         SET status = 'resolved',
             payload = r.payload || jsonb_build_object(
               'resolved_at', coalesce(p_payload->'resolved_at', to_jsonb(v_now)), 'recovery', v_new)
       WHERE id = r.id;
      RETURN r.id;
    ELSIF k.event_id IS NOT NULL THEN
      RETURN k.event_id;
    END IF;
  ELSIF r.id IS NOT NULL THEN
    -- Still true. The first payload stays as it was; a different one is added.
    v_payload := r.payload - 'evidence_history';
    v_history := coalesce(r.payload->'evidence_history', '[]'::jsonb);
    v_dropped := coalesce((r.payload->>'evidence_dropped')::integer, 0);
    v_last := coalesce(v_history #> '{-1,payload}', r.payload - c_added);
    -- An unranked severity ('error') is passed only by critical.
    v_worse := public.fn_operational_alert_severity_rank(p_severity)
               > public.fn_operational_alert_severity_rank(r.severity)
               AND (public.fn_operational_alert_severity_rank(r.severity) > 0 OR p_severity = 'critical');
    IF v_new IS DISTINCT FROM v_last OR v_worse THEN
      v_history := v_history || jsonb_build_array(
        jsonb_build_object('at', v_now, 'severity', p_severity, 'payload', v_new));
      -- The column holds 256 KB. The oldest additions go first, and are counted.
      WHILE jsonb_array_length(v_history) > 1
        AND (jsonb_array_length(v_history) > 200
             OR octet_length(v_payload::text) + octet_length(v_history::text) > 240000) LOOP
        v_history := v_history - 0;
        v_dropped := v_dropped + 1;
      END LOOP;
    END IF;
    IF v_history <> '[]'::jsonb THEN
      v_payload := v_payload || jsonb_build_object('evidence_history', v_history);
    END IF;
    IF v_dropped > 0 THEN
      v_payload := v_payload || jsonb_build_object('evidence_dropped', v_dropped);
    END IF;
    IF octet_length(v_payload::text) > 260000 THEN
      -- One payload too large to sit beside the first: say so, never fail the alert.
      v_payload := r.payload || jsonb_build_object('evidence_dropped', v_dropped + 1);
    END IF;
    UPDATE public.operational_alert_events
       SET last_received_at = v_now,
           delivery_count = r.delivery_count + 1,
           severity = CASE WHEN v_worse THEN p_severity ELSE r.severity END,
           -- Worse than anyone has read, or true after somebody closed it: unread again.
           investigation_status = CASE WHEN v_worse OR r.investigation_status IN ('verified_fixed', 'historical')
                                       THEN 'new' ELSE r.investigation_status END,
           payload = v_payload
     WHERE id = r.id;
    RETURN r.id;
  END IF;

  INSERT INTO public.operational_alert_events
         (source, event_key, alertname, status, severity, payload, investigation_status)
  VALUES (p_source,
          v_key || ':episode:' || to_char(v_now AT TIME ZONE 'UTC', 'YYYYMMDD"T"HH24MISSUS'),
          p_alertname, p_status, p_severity,
          p_payload || jsonb_build_object('problem_key', v_key),
          CASE WHEN p_status = 'firing' THEN 'new' ELSE 'informational' END)
  RETURNING id INTO v_id;
  UPDATE smarter_private.operational_alert_conditions
     SET event_id = v_id, episodes = episodes + (p_status = 'firing')::integer, opened_at = v_now
   WHERE source = p_source AND problem_key = v_key;
  RETURN v_id;
END
$function$;
REVOKE ALL ON FUNCTION smarter_private.fn_record_operational_condition(text, text, text, text, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION smarter_private.fn_record_operational_condition(text, text, text, text, text, jsonb) TO service_role;

DO $edit$
DECLARE
  v_def text := pg_get_functiondef('public.fn_record_operational_alert(text,text,text,text,text,jsonb)'::regprocedure);
  v_start constant text := $o$DECLARE
  v_id bigint;
BEGIN
$o$;
  v_severity constant text := $o$        WHEN operational_alert_events.status = 'firing' AND EXCLUDED.status = 'firing'
          THEN operational_alert_events.severity
$o$;
BEGIN
  -- 3ebe2e11 is live: World Hub's 20261221202350 replaced the body this
  -- repository last installed (42d7a1af, 20261015183650). The anchors below and
  -- the post-image after the edit admit only the live one.
  IF md5(v_def) NOT IN ('3ebe2e112990d38012f1e41c8e01bc3c', '42d7a1af30b4f8e83c40ad9dd21de11c') THEN
    RAISE EXCEPTION 'one-row-per-problem-20261225: writer pre-image drift: got %', md5(v_def);
  END IF;
  IF (length(v_def) - length(replace(v_def, v_start, ''))) / length(v_start) <> 1
     OR (length(v_def) - length(replace(v_def, v_severity, ''))) / length(v_severity) <> 1 THEN
    RAISE EXCEPTION 'one-row-per-problem-20261225: a writer anchor is not unique';
  END IF;
  v_def := replace(v_def, v_start, v_start || $n$  -- ONE OPEN ROW PER PROBLEM (20261225). A producer that names its problem
  -- updates that problem's one open row; the event key is not used.
  IF p_status IN ('firing', 'resolved') AND jsonb_typeof(p_payload) = 'object'
     AND nullif(btrim(p_payload->>'problem_key'), '') IS NOT NULL THEN
    RETURN smarter_private.fn_record_operational_condition(
      p_source, btrim(p_payload->>'problem_key'), p_alertname, p_status, p_severity, p_payload);
  END IF;

$n$);
  v_def := replace(v_def, v_severity, $n$        WHEN operational_alert_events.status = 'firing' AND EXCLUDED.status = 'firing'
          -- A repeat may raise the severity, never lower it (20261225).
          THEN CASE WHEN public.fn_operational_alert_severity_rank(EXCLUDED.severity)
                         > public.fn_operational_alert_severity_rank(operational_alert_events.severity)
                         AND (public.fn_operational_alert_severity_rank(operational_alert_events.severity) > 0
                              OR EXCLUDED.severity = 'critical')
                    THEN EXCLUDED.severity ELSE operational_alert_events.severity END
$n$);
  EXECUTE v_def;

  v_def := pg_get_functiondef('smarter_private.host_heartbeat_check()'::regprocedure);
  IF md5(v_def) IS DISTINCT FROM 'e990058d66225cd386c0ebe159e3630f' THEN
    RAISE EXCEPTION 'one-row-per-problem-20261225: heartbeat pre-image drift: got %', md5(v_def);
  END IF;
  IF position($o$ || ':' || to_char(n AT TIME ZONE 'America/Chicago', 'YYYYMMDD'),$o$ in v_def) = 0
     OR position($o$        'volume', d.volume,
$o$ in v_def) = 0 THEN
    RAISE EXCEPTION 'one-row-per-problem-20261225: a heartbeat anchor is missing';
  END IF;
  v_def := replace(v_def, $o$ || ':' || to_char(n AT TIME ZONE 'America/Chicago', 'YYYYMMDD'),$o$, $n$ || ':open',$n$);
  v_def := replace(v_def, $o$        'volume', d.volume,
$o$, $n$        'volume', d.volume,
        'problem_key', 'disk:' || d.host || ':' || d.volume,
$n$);
  EXECUTE v_def;
END
$edit$;

CREATE OR REPLACE TRIGGER b_operational_alert_resolved_twin_closes_firing
AFTER INSERT OR UPDATE OF status, delivery_count, payload ON public.operational_alert_events
FOR EACH ROW
WHEN (new.status = 'resolved' AND new.event_key NOT LIKE '%:firing'
  AND NOT (new.payload ? 'problem_key')
  AND (new.source = ANY (ARRAY['financial-alerts-backfill', 'financial-alerts-updates', 'drift-incidents-backfill',
         'drift-incidents-updates', 'drift-incident-events-backfill', 'engine-alerts-backfill', 'engine-alerts-updates',
         'alertmanager', 'club-arena.post-deploy-e2e', 'club-arena.deploy-monitoring', 'workers.deploy-error-poll',
         'worldhub.deploy-monitor', 'engine-crash-alarm', 'workers.scraper-watchdog', 'horse-exposure-watch',
         'host-heartbeat'])
       OR jsonb_typeof(new.payload -> 'resolves_event_ids') = 'array'
       OR jsonb_typeof(new.payload -> 'resolves') = 'string'
       OR new.event_key LIKE '%:resolved'))
EXECUTE FUNCTION public.fn_operational_alert_resolved_twin_closes_firing();

-- The rows open today. Only rows nobody has closed; the key is the one each
-- producer now sends, so its next delivery lands on the row kept here.
DO $link$
DECLARE
  g record;
  v_keep bigint;
BEGIN
  -- A linked row is not a recovery: it must not close the row that is kept.
  PERFORM set_config('app.in_operational_alert_twin_close', '1', true);
  FOR g IN
    WITH open_rows AS (
      SELECT e.id, e.source, e.received_at, e.last_received_at, e.delivery_count, e.severity, e.event_key,
             CASE WHEN e.payload ? 'problem_key' THEN btrim(e.payload->>'problem_key') ELSE CASE e.alertname
               WHEN 'HostEnvCredentialRejected' THEN 'env-credential-rejected:' || (e.payload->>'host') || ':' || (e.payload->>'variable')
               WHEN 'HostVolumeNotMounted' THEN 'volume-not-mounted:' || (e.payload->>'host') || ':' || (e.payload->>'volume')
               WHEN 'HostDiskNearlyFull' THEN 'disk:' || (e.payload->>'host') || ':' || (e.payload->>'volume')
               WHEN 'Git Maintenance Not Keeping Up' THEN 'pack-backlog:' || (e.payload->>'repo')
               WHEN 'CspViolationSpike' THEN 'csp:' || (e.payload->>'directive') || ':' || (e.payload->>'blocked')
               WHEN 'ProviderAccountWatchCoverageGap' THEN
                 'coverage-gap:' || (e.payload->>'provider') || ':' || (e.payload->>'http_status') || ':'
                 || encode(sha256(convert_to((SELECT string_agg(x, ',' ORDER BY x COLLATE "C")
                      FROM jsonb_array_elements_text(e.payload->'endpoints') x), 'UTF8')), 'hex')
             END END AS problem_key
        FROM public.operational_alert_events e
       WHERE e.status = 'firing'
         -- World Hub already names its problems (live since 11:49 on 2026-12-25):
         -- those rows are taken under the key they carry.
         AND (nullif(btrim(e.payload->>'problem_key'), '') IS NOT NULL
           OR e.investigation_status IN ('new', 'investigating', 'blocked') AND (e.source, e.alertname) IN (
           ('host-heartbeat', 'HostEnvCredentialRejected'), ('host-heartbeat', 'HostVolumeNotMounted'),
           ('host-heartbeat', 'HostDiskNearlyFull'), ('mac-studio-git-maintenance', 'Git Maintenance Not Keeping Up'),
           ('worldhub.csp-report', 'CspViolationSpike'),
           ('worldhub.provider-account-watch', 'ProviderAccountWatchCoverageGap'))))
    SELECT o.source, o.problem_key, min(o.id) AS keep, sum(o.delivery_count) AS deliveries,
           max(o.last_received_at) AS last_at,
           max(public.fn_operational_alert_severity_rank(o.severity)) AS worst,
           coalesce(jsonb_agg(jsonb_build_object('id', o.id, 'event_key', o.event_key, 'received_at', o.received_at,
             'last_received_at', o.last_received_at, 'delivery_count', o.delivery_count, 'severity', o.severity)
             ORDER BY o.id), '[]'::jsonb) AS members,
           array_agg(o.id ORDER BY o.id) AS ids
      FROM open_rows o WHERE o.problem_key IS NOT NULL
     GROUP BY o.source, o.problem_key
  LOOP
    v_keep := g.keep;
    INSERT INTO smarter_private.operational_alert_conditions (source, problem_key, event_id, episodes, opened_at)
    SELECT g.source, g.problem_key, v_keep, 1, e.received_at FROM public.operational_alert_events e WHERE e.id = v_keep
    ON CONFLICT (source, problem_key) DO NOTHING;
    CONTINUE WHEN NOT FOUND;
    -- The kept row first: its delivery reaches the reliability controller as
    -- still firing before the others leave, so the incident does not close.
    UPDATE public.operational_alert_events e
       SET delivery_count = greatest(g.deliveries, e.delivery_count + 1),
           last_received_at = g.last_at,
           severity = CASE WHEN public.fn_operational_alert_severity_rank(e.severity) < g.worst
                           THEN CASE g.worst WHEN 3 THEN 'critical' WHEN 2 THEN 'warning' ELSE e.severity END
                           ELSE e.severity END,
           payload = e.payload || jsonb_build_object('problem_key', g.problem_key)
                     || CASE WHEN cardinality(g.ids) > 1 THEN jsonb_build_object('merged_events', g.members) ELSE '{}'::jsonb END
     WHERE e.id = v_keep;
    UPDATE public.operational_alert_events e
       SET status = 'resolved',
           investigation_status = 'historical',
           payload = e.payload || jsonb_build_object('merged_into', v_keep, 'resolution',
             'the same problem as event ' || v_keep || ', which stays open; this row is a repeat of it, not a recovery'),
           investigation = coalesce(e.investigation, '{}'::jsonb) || jsonb_build_object('linked_20261225',
             jsonb_build_object('duplicate_of', v_keep, 'root_cause_verified', false, 'evidence',
               'One continuing problem was written as a new row each time; the oldest row carries it.'))
     WHERE e.id = ANY (g.ids) AND e.id <> v_keep;
  END LOOP;
  PERFORM set_config('app.in_operational_alert_twin_close', '', true);
END
$link$;
DO $post$ BEGIN
  IF md5(pg_get_functiondef('public.fn_record_operational_alert(text,text,text,text,text,jsonb)'::regprocedure)) IS DISTINCT FROM 'c0a77cce37f8a05acc9facc335ac646e' THEN
    RAISE EXCEPTION 'post-image drift: public.fn_record_operational_alert';
  END IF;
END $post$;

DO $post$ BEGIN
  IF md5(pg_get_functiondef('smarter_private.host_heartbeat_check()'::regprocedure)) IS DISTINCT FROM '676c5446c56e163cfa5aaf1f97c65c86' THEN
    RAISE EXCEPTION 'post-image drift: smarter_private.host_heartbeat_check';
  END IF;
END $post$;

-- Runs the body installed above once and undoes it.
-- @probe-for: smarter_private.fn_record_operational_condition
DO $probe$
DECLARE
  a bigint;
  b bigint;
BEGIN
  a := smarter_private.fn_record_operational_condition('probe-20261225', 'probe', 'Probe', 'firing', 'info', '{"n":1}');
  b := smarter_private.fn_record_operational_condition('probe-20261225', 'probe', 'Probe', 'firing', 'info', '{"n":2}');
  IF a IS DISTINCT FROM b THEN RAISE EXCEPTION 'one-row-per-problem-20261225: a repeat opened a second row'; END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- Runs the body installed above once and undoes it.
-- @probe-for: public.fn_record_operational_alert
DO $probe$
DECLARE
  a bigint;
  b bigint;
BEGIN
  a := public.fn_record_operational_alert('host-heartbeat', 'day1', 'Probe', 'firing', 'info', '{"problem_key":"p","n":1}');
  b := public.fn_record_operational_alert('host-heartbeat', 'day2', 'Probe', 'firing', 'info', '{"problem_key":"p","n":2}');
  IF a IS NULL OR a IS DISTINCT FROM b THEN RAISE EXCEPTION 'one-row-per-problem-20261225: the store did not use the problem key'; END IF;
  a := public.fn_record_operational_alert('host-heartbeat', 'plain', 'Probe', 'firing', 'info', '{"n":1}');
  IF a IS NULL OR a = b THEN RAISE EXCEPTION 'one-row-per-problem-20261225: an alert without a problem key was not stored'; END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- Runs the body installed above once and undoes it.
-- @probe-for: smarter_private.host_heartbeat_check
DO $probe$
BEGIN
  PERFORM smarter_private.host_heartbeat_check();
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
