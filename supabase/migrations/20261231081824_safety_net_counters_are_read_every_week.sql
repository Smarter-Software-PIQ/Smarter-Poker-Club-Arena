-- 20261231081824_safety_net_counters_are_read_every_week.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- THE SAFETY NET COUNTERS ARE READ EVERY WEEK (owner order, Dan, 2026-12-30
-- 21:26 Chicago: "THIS CAN NEVER EVER EVER HAPPEN AGAIN").
--
-- WHAT WAS TRUE. The fixes for the Nightly 35K freeze added safety nets that
-- cure a fault quietly: a throttled database lane frees itself, a false
-- "slow database" reading is not believed, the stall watchdog hands a
-- tournament on within a budget, a knockout backlog pages. Each one counts
-- its own use, and nobody reads the counts. A safety net used more every
-- week is a fault growing underneath it, and it stays silent until the net
-- is not enough.
--
-- WHAT THIS ADDS (one transaction; two cold tables, two functions, two
-- anchored patches; no new scheduled job and no new call to the engine):
--   1. public.fn_ca_safety_net_counters_ingest reads the engine's own
--      counters out of the /metrics text the ten-second table watch already
--      fetches, once every five minutes, and keeps a total per Chicago day
--      (smarter_private.ca_safety_net_counter_days). An engine restart sets
--      its counters back to zero; the total carries on from the new reading.
--      At most five minutes of counts before a restart can be missed.
--        bulkhead_self_heals      poker_event_db_bulkhead_self_heals_total
--        disbelieved_slow_labels  poker_event_db_bulkhead_disbelieved_slow_labels_total
--        watchdog_handoffs        poker_tournament_watchdog_handoffs_total (all reasons)
--        park_timeouts            poker_event_db_bulkhead_park_timeouts_total
--        lane_starved_seconds     poker_event_db_bulkhead_lane_starved_oldest_seconds,
--                                 counted for the seconds between two readings
--   2. public.fn_ca_table_stall_watch_tick hands that reading over after it
--      has the engine's answer. A failure there is a warning and never stops
--      the table watch.
--   3. public.fn_sp_digest_safety_net_counters(day) compares the seven days
--      ending on a Sunday with the seven before, for those five and for two
--      the database already records in public.financial_alerts (knockout
--      backlog pages; the watchdog running out of restarts). When one is up
--      by at least a fifth and at least one, it returns ONE line for the
--      owner's daily email. Otherwise, and on every other day, it returns
--      nothing. An engine counter is compared only when both weeks have at
--      least five recorded days, so the first weeks say nothing.
--   4. public.fn_sp_digest_attention adds that line to Needs Your Attention.
--
-- No chips, seats, rosters or tournament rows are read for writing or
-- written. Nothing here pages anyone.
--
-- @replaces-md5: public.fn_ca_table_stall_watch_tick(bigint)=fb7edc505b876522e3c3d348076f19b2
-- @replaces-md5: public.fn_sp_digest_attention(date,jsonb)=1df5e94e3c7ab0451074bebd7202e7a1
-- @live-proof: strpos(pg_get_functiondef('public.fn_ca_table_stall_watch_tick(bigint)'::regprocedure), 'SAFETY_NET_COUNTERS_20261231') > 0
-- @live-proof: strpos(pg_get_functiondef('public.fn_sp_digest_attention(date,jsonb)'::regprocedure), 'a := a || public.fn_sp_digest_safety_net_counters(p_day);') > 0
-- @live-proof: public.fn_sp_digest_safety_net_counters('2026-12-30'::date) = '[]'::jsonb
-- @live-proof: NOT has_function_privilege('authenticated', 'public.fn_ca_safety_net_counters_ingest(text,timestamptz)', 'EXECUTE')
-- @live-proof: NOT has_function_privilege('authenticated', 'public.fn_sp_digest_safety_net_counters(date)', 'EXECUTE')
-- @live-proof: NOT has_table_privilege('authenticated', 'smarter_private.ca_safety_net_counter_days', 'SELECT')

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $pre$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_table_stall_watch_tick(bigint)'::regprocedure)) IS DISTINCT FROM 'fb7edc505b876522e3c3d348076f19b2' THEN
    RAISE EXCEPTION 'SAFETY_NET_COUNTERS_20261231: fn_ca_table_stall_watch_tick pre-image drift';
  END IF;
  IF md5(pg_get_functiondef('public.fn_sp_digest_attention(date,jsonb)'::regprocedure)) IS DISTINCT FROM '1df5e94e3c7ab0451074bebd7202e7a1' THEN
    RAISE EXCEPTION 'SAFETY_NET_COUNTERS_20261231: fn_sp_digest_attention pre-image drift';
  END IF;
END
$pre$;

CREATE TABLE smarter_private.ca_safety_net_counter_days (
  day date NOT NULL,
  counter text NOT NULL,
  total numeric NOT NULL DEFAULT 0,
  samples integer NOT NULL DEFAULT 0,
  PRIMARY KEY (day, counter)
);
CREATE TABLE smarter_private.ca_safety_net_counter_last (
  counter text PRIMARY KEY,
  instance text,
  value numeric NOT NULL DEFAULT 0,
  sampled_at timestamptz NOT NULL
);
ALTER TABLE smarter_private.ca_safety_net_counter_days ENABLE ROW LEVEL SECURITY;
ALTER TABLE smarter_private.ca_safety_net_counter_last ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE smarter_private.ca_safety_net_counter_days FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE smarter_private.ca_safety_net_counter_last FROM PUBLIC, anon, authenticated;
COMMENT ON TABLE smarter_private.ca_safety_net_counter_days IS
  'How often each tournament safety net was used, per Chicago day, read from the engine''s own counters every five minutes (20261231081824).';
COMMENT ON TABLE smarter_private.ca_safety_net_counter_last IS
  'The last engine reading of each safety net counter, so the next reading adds only what is new (20261231081824).';

-- The alert this change can raise has a reliability class of its own, so it
-- never waits in "unclassified".
INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT v.priority, v.source_pattern, v.alertname_pattern, v.severity_pattern, v.incident_class,
       v.default_severity, v.escalate_immediately, v.is_incident, v.note
  FROM (VALUES
    (150, '%', 'DailyDigest.safety_net_counters_rising', '%', 'tournament_lifecycle', 'warning', false, true,
     'public.fn_sp_digest_safety_net_counters: a tournament safety net was used more this week than last (20261231081824)')
  ) AS v(priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
         default_severity, escalate_immediately, is_incident, note)
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes c
    WHERE c.source_pattern = v.source_pattern AND c.alertname_pattern = v.alertname_pattern
      AND c.severity_pattern = v.severity_pattern);

CREATE OR REPLACE FUNCTION public.fn_ca_safety_net_counters_ingest(p_body text, p_now timestamp with time zone DEFAULT clock_timestamp())
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_day date := (p_now AT TIME ZONE 'America/Chicago')::date;
  v_instance text := (regexp_match(p_body, E'\npoker_engine_info\\{instance_id="([^"]+)"'))[1];
  v_read jsonb := '{}'::jsonb;
  v_last smarter_private.ca_safety_net_counter_last%ROWTYPE;
  v_delta numeric;
  r record;
BEGIN
  IF p_body IS NULL OR v_instance IS NULL THEN
    RETURN jsonb_build_object('skipped', 'no engine reading');
  END IF;
  FOR r IN
    SELECT c.counter, c.kind, c.value
      FROM (VALUES
        ('bulkhead_self_heals', 'counter',
          (regexp_match(p_body, E'\npoker_event_db_bulkhead_self_heals_total ([0-9]+)(\n|$)'))[1]::numeric),
        ('disbelieved_slow_labels', 'counter',
          (regexp_match(p_body, E'\npoker_event_db_bulkhead_disbelieved_slow_labels_total ([0-9]+)(\n|$)'))[1]::numeric),
        ('watchdog_handoffs', 'counter',
          (SELECT sum(m[1]::numeric) FROM regexp_matches(p_body, E'\npoker_tournament_watchdog_handoffs_total\\{[^}]*\\} ([0-9]+)', 'g') m)),
        ('park_timeouts', 'counter',
          (regexp_match(p_body, E'\npoker_event_db_bulkhead_park_timeouts_total ([0-9]+)(\n|$)'))[1]::numeric),
        ('lane_starved_seconds', 'gauge',
          (regexp_match(p_body, E'\npoker_event_db_bulkhead_lane_starved_oldest_seconds ([0-9]+)(\n|$)'))[1]::numeric)
      ) AS c(counter, kind, value)
     WHERE c.value IS NOT NULL
  LOOP
    SELECT * INTO v_last FROM smarter_private.ca_safety_net_counter_last l WHERE l.counter = r.counter;
    v_delta := CASE
      -- The first reading ever is where counting starts.
      WHEN NOT FOUND THEN 0
      -- A gauge of seconds: the part of it that falls between two readings.
      WHEN r.kind = 'gauge' THEN LEAST(r.value, GREATEST(0, floor(extract(epoch FROM (p_now - v_last.sampled_at)))), 600)
      -- The same engine process, counting on.
      WHEN v_last.instance IS NOT DISTINCT FROM v_instance AND r.value >= v_last.value THEN r.value - v_last.value
      -- A new engine process starts again from zero.
      ELSE r.value END;
    INSERT INTO smarter_private.ca_safety_net_counter_days AS d (day, counter, total, samples)
    VALUES (v_day, r.counter, v_delta, 1)
    ON CONFLICT (day, counter) DO UPDATE SET total = d.total + EXCLUDED.total, samples = d.samples + 1;
    INSERT INTO smarter_private.ca_safety_net_counter_last AS l (counter, instance, value, sampled_at)
    VALUES (r.counter, v_instance, r.value, p_now)
    ON CONFLICT (counter) DO UPDATE SET instance = EXCLUDED.instance, value = EXCLUDED.value, sampled_at = EXCLUDED.sampled_at;
    v_read := v_read || jsonb_build_object(r.counter, v_delta);
  END LOOP;
  -- The reading itself, so the next one waits five minutes even when the
  -- serving engine carries none of the counters yet.
  INSERT INTO smarter_private.ca_safety_net_counter_last AS l (counter, instance, value, sampled_at)
  VALUES ('_reading', v_instance, 0, p_now)
  ON CONFLICT (counter) DO UPDATE SET instance = EXCLUDED.instance, sampled_at = EXCLUDED.sampled_at;
  RETURN jsonb_build_object('day', v_day, 'instance', v_instance, 'added', v_read);
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_safety_net_counters_ingest(text, timestamp with time zone) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.fn_sp_digest_safety_net_counters(p_day date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  c_min_days CONSTANT integer := 5;
  v_this_lo timestamptz := ((p_day - 6)::timestamp AT TIME ZONE 'America/Chicago');
  v_this_hi timestamptz := ((p_day + 1)::timestamp AT TIME ZONE 'America/Chicago');
  v_prev_lo timestamptz := ((p_day - 13)::timestamp AT TIME ZONE 'America/Chicago');
  v_rising text;
  v_all jsonb;
BEGIN
  -- Once a week: the seven days that end on a Sunday, on Monday's email.
  IF p_day IS NULL OR extract(isodow FROM p_day) <> 7 THEN
    RETURN '[]'::jsonb;
  END IF;
  WITH labels(counter, label, o) AS (VALUES
    ('watchdog_handoffs', 'tournaments restarted by the stall watchdog', 1),
    ('watchdog_budget_exhausted', 'times the watchdog ran out of restarts', 2),
    ('knockout_backlog_pages', 'knockout backlog alerts', 3),
    ('lane_starved_seconds', 'seconds a tournament waited in the engine''s own queue', 4),
    ('park_timeouts', 'database calls that timed out in the queue', 5),
    ('bulkhead_self_heals', 'database lanes that freed themselves', 6),
    ('disbelieved_slow_labels', 'false slow-database readings ignored', 7)
  ), engine AS (
    SELECT d.counter,
           COALESCE(sum(d.total) FILTER (WHERE d.day > p_day - 7), 0) AS cur,
           COALESCE(sum(d.total) FILTER (WHERE d.day <= p_day - 7), 0) AS prev,
           count(*) FILTER (WHERE d.day > p_day - 7 AND d.samples > 0) >= c_min_days
             AND count(*) FILTER (WHERE d.day <= p_day - 7 AND d.samples > 0) >= c_min_days AS comparable
      FROM smarter_private.ca_safety_net_counter_days d
     WHERE d.day > p_day - 14 AND d.day <= p_day AND d.counter <> '_reading'
     GROUP BY d.counter
  ), recorded AS (
    SELECT s.counter,
           (SELECT count(*) FROM public.financial_alerts fa
             WHERE fa.source = ANY (s.sources) AND fa.created_at >= v_this_lo AND fa.created_at < v_this_hi)::numeric AS cur,
           (SELECT count(*) FROM public.financial_alerts fa
             WHERE fa.source = ANY (s.sources) AND fa.created_at >= v_prev_lo AND fa.created_at < v_this_lo)::numeric AS prev,
           true AS comparable
      FROM (VALUES
        ('knockout_backlog_pages', ARRAY['fn_ca_bust_backlog_page']),
        ('watchdog_budget_exhausted', ARRAY['GameServer.stuck_tournament_handoff_budget_exhausted',
                                             'GameServer.stalled_elimination_handoff_budget_exhausted'])
      ) AS s(counter, sources)
  ), counts AS (
    SELECT l.counter, l.label, l.o, c.cur, c.prev, c.comparable,
           -- Rising: up by at least a fifth of last week and by at least one.
           COALESCE(c.comparable AND c.cur - c.prev >= GREATEST(1, ceil(c.prev * 0.2)), false) AS rising
      FROM labels l
      LEFT JOIN (SELECT * FROM engine UNION ALL SELECT * FROM recorded) c ON c.counter = l.counter
  )
  SELECT string_agg(format('%s %s (%s the week before)', k.label,
                           to_char(k.cur, 'FM999,999,999,990'), to_char(k.prev, 'FM999,999,999,990')), '; ' ORDER BY k.o)
           FILTER (WHERE k.rising),
         jsonb_agg(jsonb_build_object('counter', k.counter, 'this_week', k.cur, 'week_before', k.prev,
                                      'comparable', COALESCE(k.comparable, false), 'rising', k.rising) ORDER BY k.o)
    INTO v_rising, v_all
    FROM counts k;
  IF v_rising IS NULL THEN
    RETURN '[]'::jsonb;
  END IF;
  RETURN jsonb_build_array(jsonb_build_object(
    'rule', 'safety_net_counters_rising',
    'severity', 'warning',
    'title', format('Tournament safety nets were used more this week than last: %s.', v_rising),
    'detail', jsonb_build_object('week_ending', p_day, 'counters', v_all),
    'key', p_day::text));
EXCEPTION WHEN OTHERS THEN
  IF SQLSTATE IN ('40P01', '40001', '55P03', '57014', '53300') THEN
    RAISE;
  END IF;
  -- The daily email never fails for this line.
  RAISE WARNING 'fn_sp_digest_safety_net_counters failed for %: %', p_day, SQLERRM;
  RETURN '[]'::jsonb;
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_sp_digest_safety_net_counters(date) FROM PUBLIC, anon, authenticated;

DO $patch$
DECLARE
  v_tick text := pg_get_functiondef('public.fn_ca_table_stall_watch_tick(bigint)'::regprocedure);
  v_attention text := pg_get_functiondef('public.fn_sp_digest_attention(date,jsonb)'::regprocedure);
  c_tick_old constant text := $a$  RETURN public.fn_ca_table_stall_watch_ingest(v_body, v_now, p_threshold_ms);
$a$;
  c_attention_old constant text := $a$  -- Failed production verification checks (2026-12-17): first in Needs Your Attention.
$a$;
  n integer;
BEGIN
  n := (length(v_tick) - length(replace(v_tick, c_tick_old, ''))) / length(c_tick_old);
  IF n <> 1 THEN
    RAISE EXCEPTION 'fn_ca_table_stall_watch_tick: anchor found % times, expected once', n;
  END IF;
  n := (length(v_attention) - length(replace(v_attention, c_attention_old, ''))) / length(c_attention_old);
  IF n <> 1 THEN
    RAISE EXCEPTION 'fn_sp_digest_attention: anchor found % times, expected once', n;
  END IF;

  EXECUTE replace(v_tick, c_tick_old, $n$  -- SAFETY_NET_COUNTERS_20261231. The same engine reading, once every five
  -- minutes, also feeds the weekly read of how often each tournament safety
  -- net was used. A failure there is a warning and never stops this watch.
  IF NOT EXISTS (SELECT 1 FROM smarter_private.ca_safety_net_counter_last l
                  WHERE l.counter = '_reading' AND l.sampled_at > v_now - interval '5 minutes') THEN
    BEGIN
      PERFORM public.fn_ca_safety_net_counters_ingest(v_body, v_now);
    EXCEPTION WHEN OTHERS THEN
      IF SQLSTATE IN ('40P01', '40001', '55P03', '57014', '53300') THEN
        RAISE;
      END IF;
      RAISE WARNING 'safety net counters were not read: %', SQLERRM;
    END;
  END IF;
$n$ || c_tick_old);

  EXECUTE replace(v_attention, c_attention_old, $n$  -- SAFETY_NET_COUNTERS_20261231 (owner order 2026-12-30). On the Monday
  -- email only, and only when a tournament safety net was used more than the
  -- week before: one line. Otherwise nothing.
  a := a || public.fn_sp_digest_safety_net_counters(p_day);

$n$ || c_attention_old);

  -- What earlier changes installed survives: the table watch still resolves a
  -- finished tournament's table ('tournament finished; it will not deal
  -- again', untouched here), and the daily email still carries the Horse
  -- fleet's stuck run (max_degraded_run).
  IF strpos(pg_get_functiondef('public.fn_ca_table_stall_watch_ingest(text,timestamptz,bigint)'::regprocedure),
            'tournament finished; it will not deal again') = 0 THEN
    RAISE EXCEPTION 'SAFETY_NET_COUNTERS_20261231: the finished-tournament resolution is not installed';
  END IF;
  IF strpos(pg_get_functiondef('public.fn_sp_digest_attention(date,jsonb)'::regprocedure), 'max_degraded_run') = 0 THEN
    RAISE EXCEPTION 'SAFETY_NET_COUNTERS_20261231: the Horse fleet stuck run did not survive';
  END IF;
END
$patch$;

-- @probe-for: public.fn_ca_safety_net_counters_ingest
-- @probe-for: public.fn_sp_digest_safety_net_counters
-- @probe-exempt: public.fn_ca_table_stall_watch_tick calls the engine over HTTP and is run by its own ten-second job; the probe below exercises the reading it now hands over
-- @probe-exempt: public.fn_sp_digest_attention builds the whole daily email section from a day's metrics; the probe below exercises the one function it now also calls
-- Two engine readings, a restart between them, and a rising week; everything
-- is unwound.
DO $probe$
DECLARE
  c_sunday constant date := '2026-12-27';
  v_out jsonb;
  v_line jsonb;
BEGIN
  -- Both tables were created above and are empty.
  PERFORM public.fn_ca_safety_net_counters_ingest(
    E'# probe\npoker_engine_info{instance_id="probe-a",pid="1",version="probe"} 1\npoker_tournament_watchdog_handoffs_total{reason="stuck_table"} 2\npoker_tournament_watchdog_handoffs_total{reason="stalled_bust_stage"} 1\npoker_event_db_bulkhead_park_timeouts_total 7\n',
    '2026-12-27 18:00:00+00');
  PERFORM public.fn_ca_safety_net_counters_ingest(
    E'# probe\npoker_engine_info{instance_id="probe-a",pid="1",version="probe"} 1\npoker_tournament_watchdog_handoffs_total{reason="stuck_table"} 4\npoker_tournament_watchdog_handoffs_total{reason="stalled_bust_stage"} 1\npoker_event_db_bulkhead_park_timeouts_total 7\n',
    '2026-12-27 18:05:00+00');
  v_out := public.fn_ca_safety_net_counters_ingest(
    E'# probe\npoker_engine_info{instance_id="probe-b",pid="1",version="probe"} 1\npoker_tournament_watchdog_handoffs_total{reason="stuck_table"} 3\npoker_event_db_bulkhead_park_timeouts_total 0\n',
    '2026-12-27 18:10:00+00');
  IF (SELECT d.total FROM smarter_private.ca_safety_net_counter_days d WHERE d.day = c_sunday AND d.counter = 'watchdog_handoffs') IS DISTINCT FROM 5
     OR (SELECT d.total FROM smarter_private.ca_safety_net_counter_days d WHERE d.day = c_sunday AND d.counter = 'park_timeouts') IS DISTINCT FROM 0
     OR v_out->'added'->>'watchdog_handoffs' IS DISTINCT FROM '3' THEN
    RAISE EXCEPTION 'the counters do not add only what is new across an engine restart: %', v_out;
  END IF;
  -- Not comparable until both weeks have five recorded days.
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(public.fn_sp_digest_safety_net_counters(c_sunday)) i
              WHERE i->>'title' LIKE '%stall watchdog%') THEN
    RAISE EXCEPTION 'a counter with one recorded day was compared week over week';
  END IF;
  INSERT INTO smarter_private.ca_safety_net_counter_days (day, counter, total, samples)
  SELECT c_sunday - g, 'watchdog_handoffs', CASE WHEN g BETWEEN 1 AND 6 THEN 1 ELSE 0 END, 288
    FROM generate_series(1, 13) g;
  v_line := public.fn_sp_digest_safety_net_counters(c_sunday)->0;
  IF v_line->>'rule' IS DISTINCT FROM 'safety_net_counters_rising'
     OR strpos(v_line->>'title', 'tournaments restarted by the stall watchdog 11 (0 the week before)') = 0 THEN
    RAISE EXCEPTION 'a rising week did not produce the one line: %', v_line;
  END IF;
  IF public.fn_sp_digest_safety_net_counters(c_sunday - 1) <> '[]'::jsonb THEN
    RAISE EXCEPTION 'the weekly line was produced on a day that is not a Sunday';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- The images this change leaves installed (computed on PostgreSQL 17 from the
-- images read from production 2026-12-31, with the same replacements).
DO $post$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.fn_ca_table_stall_watch_tick(bigint)', 'c93fe942eb6a38deb1c4092ae18a664a'),
    ('public.fn_sp_digest_attention(date,jsonb)', '0ab3066ca99e982ca165276bccb46921')
  ) AS installed(signature, post) LOOP
    IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.post THEN
      RAISE EXCEPTION 'SAFETY_NET_COUNTERS_20261231: post-image mismatch on %: %', r.signature, md5(pg_get_functiondef(r.signature::regprocedure));
    END IF;
  END LOOP;
END $post$;

COMMIT;
