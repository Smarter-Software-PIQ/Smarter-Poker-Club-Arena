-- 20261231164024_a_paused_or_brief_wait_and_a_rebuilt_table_keeps_its_silence.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- A TABLE WAITING ON OTHER TABLES IS PAUSED OR BRIEF, AND A REBUILT TABLE
-- KEEPS ITS SILENCE (owner order, Dan, 2026-12-30 21:26 Chicago: "THIS CAN
-- NEVER EVER EVER HAPPEN AGAIN").
--
-- WHAT WAS TRUE. While the Nightly 35K (8dc7e413) froze on 2026-12-30 from
-- 20:46 to 21:26 Chicago, the ten-second table watch (ca-table-stall-watch-10s,
-- public.fn_ca_table_stall_watch_tick) ran 299 times, every run succeeded, and
-- it raised no "table stopped dealing" alert: public.operational_alert_events
-- holds no ca-stall-watch row for the two hours around it. Table 8 (a485ee6c)
-- recorded no hand from 21:01:38 to 21:11:10 and other tables none for up to
-- 24 minutes.
--
-- WHY, read from the installed functions and the engine source:
--   1. public.fn_ca_table_stall_decide excused any tournament table as
--      'waiting_on_other_tables' for ten minutes whenever one other table of
--      the event was not on the engine's silent list, whether or not the
--      engine said the table was paused on purpose. The event had 83 tables
--      and at least one recorded a hand in 30 of the 40 minutes.
--   2. The silent list cannot hold a large event. The engine sends at most 40
--      per-table lines (PER_TABLE_LIVENESS_SAMPLE_CAP), so with 82 sibling
--      tables "every other table is silent" could never be read, even in the
--      minutes when no table of the event dealt.
--   3. The ten minutes were never reached. The engine measures a table's
--      silence from an in-memory clock that starts again when the table is
--      rebuilt (ServerTableEngineBase.lastProgressAtMs). The event was handed
--      to a new generation at 20:46, 20:50, 20:53, 20:57, 21:04, 21:08, 21:13
--      and 21:22, nine minutes apart at most, and each hand-off rebuilt every
--      table, so no table's reading passed ten minutes although tables had
--      dealt nothing for 24. The watch forgot a table the moment it left the
--      list.
--
-- WHAT THIS CHANGES (one transaction; one new cold table, two functions):
--   - A table that the engine does not mark paused on purpose is excused as
--     waiting on other tables for four minutes, not ten. A table a pause
--     authority holds (hand-for-hand, a table move) keeps the ten minutes.
--   - The watch remembers when a table went silent
--     (smarter_private.ca_table_stall_memory) while the table is unexcused or
--     only waiting on other tables. When the table comes back on the list
--     after a rebuild, its silence is counted from that moment unless a hand
--     that started after it has been recorded. A break, a maintenance window
--     or any other designed pause forgets it. A table not seen for fifteen
--     minutes is forgotten.
--   - The alert's facts say when the engine's list was cut short and what the
--     engine's own reading was.
-- Replayed on the incident (tests/unit/aRebuiltTableKeepsItsSilence.pg.test.ts):
-- the installed functions raise nothing for Table 8 through 21:11:10; these
-- raise one critical TableStoppedDealing at 21:05:40, four minutes after its
-- last hand and five and a half minutes before it dealt again.
--
-- NOT CHANGED HERE. The 40-line cap is the engine's and waits for an engine
-- release: a silent table outside the 40 is still not seen by this watch. No
-- chips, seats, rosters, tournament rows or cron jobs are written.
--
-- @replaces-md5: public.fn_ca_table_stall_decide(jsonb,bigint,timestamptz,boolean,boolean)=02447145ca5c8ca74431585ab56a8ab3
-- @replaces-md5: public.fn_ca_table_stall_watch_ingest(text,timestamptz,bigint)=9a62c16d38f401b157b211083fdbae64
-- @live-proof: strpos(pg_get_functiondef('public.fn_ca_table_stall_decide(jsonb,bigint,timestamptz,boolean,boolean)'::regprocedure), 'A_TABLE_WAITING_ON_OTHERS_IS_PAUSED_OR_BRIEF_20261230') > 0
-- @live-proof: strpos(pg_get_functiondef('public.fn_ca_table_stall_watch_ingest(text,timestamptz,bigint)'::regprocedure), 'A_REBUILT_TABLE_KEEPS_ITS_SILENCE_20261230') > 0
-- @live-proof: public.fn_ca_table_stall_decide('{"tournament_id":"00000000-0000-4000-8000-000000000001","tournament_status":"RUNNING","sibling_tables":82,"sibling_tables_silent":0}'::jsonb, 240000, '2026-12-31 03:05:40+00'::timestamptz, false, false) IS NULL
-- @live-proof: public.fn_ca_table_stall_decide('{"tournament_id":"00000000-0000-4000-8000-000000000001","tournament_status":"RUNNING","sibling_tables":82,"sibling_tables_silent":0}'::jsonb, 240000, '2026-12-31 03:05:40+00'::timestamptz, false, true) = 'waiting_on_other_tables'
-- @live-proof: to_regclass('smarter_private.ca_table_stall_memory') IS NOT NULL
-- @live-proof: NOT has_table_privilege('authenticated', 'smarter_private.ca_table_stall_memory', 'SELECT')

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $pre$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_table_stall_decide(jsonb,bigint,timestamptz,boolean,boolean)'::regprocedure)) IS DISTINCT FROM '02447145ca5c8ca74431585ab56a8ab3' THEN
    RAISE EXCEPTION 'REBUILT_TABLE_SILENCE_20261230: fn_ca_table_stall_decide pre-image drift';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_table_stall_watch_ingest(text,timestamptz,bigint)'::regprocedure)) IS DISTINCT FROM '9a62c16d38f401b157b211083fdbae64' THEN
    RAISE EXCEPTION 'REBUILT_TABLE_SILENCE_20261230: fn_ca_table_stall_watch_ingest pre-image drift';
  END IF;
END
$pre$;

-- When each table the watch is following went silent. A few rows at most
-- (one per table on the engine's silent list), written only by the watch.
CREATE TABLE smarter_private.ca_table_stall_memory (
  table_id uuid PRIMARY KEY,
  silent_since timestamptz NOT NULL,
  last_seen_at timestamptz NOT NULL
);
ALTER TABLE smarter_private.ca_table_stall_memory ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE smarter_private.ca_table_stall_memory FROM PUBLIC, anon, authenticated;
COMMENT ON TABLE smarter_private.ca_table_stall_memory IS
  'When each table on the stall watch went silent, kept across an engine rebuild of the table (20261231164024). Written only by fn_ca_table_stall_watch_ingest; a row not seen for 15 minutes is removed.';

DO $patch$
DECLARE
  v_decide text := pg_get_functiondef('public.fn_ca_table_stall_decide(jsonb,bigint,timestamptz,boolean,boolean)'::regprocedure);
  v_ingest text := pg_get_functiondef('public.fn_ca_table_stall_watch_ingest(text,timestamptz,bigint)'::regprocedure);
  c_bound_old constant text := $a$DECLARE c_pause_bound CONSTANT bigint := 600000; v_week_boundary timestamptz;$a$;
  c_wait_old constant text := $a$    IF COALESCE((p_facts->>'sibling_tables')::int, 0) > COALESCE((p_facts->>'sibling_tables_silent')::int, 0)
       AND p_ms < c_pause_bound THEN RETURN 'waiting_on_other_tables'; END IF;$a$;
  c_purge_old constant text := $a$  v_has_watch_rows := EXISTS (SELECT 1 FROM smarter_private.ca_table_stall_watch);
$a$;
  c_loop_old constant text := $a$    FOR r IN SELECT (e->>'table_id')::uuid AS table_id, (e->>'ms')::bigint AS ms, (e->>'paused')::boolean AS paused FROM jsonb_array_elements(v_stalled_rows) AS e LOOP
      v_facts := public.fn_ca_table_stall_facts(r.table_id, v_silent, p_now) || jsonb_build_object('maintenance_thawed_at', v_last_thaw);
      v_reason := public.fn_ca_table_stall_decide(v_facts, r.ms, p_now, v_maint, r.paused);
      v_people := (v_facts->>'people_waiting')::boolean;
$a$;
  c_raise_old constant text := $a$      IF v_reason IS NULL AND v_alert_id IS NULL THEN v_summary := CASE WHEN$a$;
  -- Each anchor must match exactly once (anchor did not match exactly once).
  a text;
  n integer;
BEGIN
  FOREACH a IN ARRAY ARRAY[c_bound_old, c_wait_old] LOOP
    n := (length(v_decide) - length(replace(v_decide, a, ''))) / length(a);
    IF n <> 1 THEN
      RAISE EXCEPTION 'fn_ca_table_stall_decide: anchor found % times, expected once: %', n, left(btrim(a), 60);
    END IF;
  END LOOP;
  FOREACH a IN ARRAY ARRAY[c_purge_old, c_loop_old, c_raise_old] LOOP
    n := (length(v_ingest) - length(replace(v_ingest, a, ''))) / length(a);
    IF n <> 1 THEN
      RAISE EXCEPTION 'fn_ca_table_stall_watch_ingest: anchor found % times, expected once: %', n, left(btrim(a), 60);
    END IF;
  END LOOP;

  v_decide := replace(v_decide, c_bound_old,
    $n$DECLARE c_pause_bound CONSTANT bigint := 600000; c_unpaused_wait_bound CONSTANT bigint := 240000; v_week_boundary timestamptz;$n$);
  v_decide := replace(v_decide, c_wait_old, $n$    -- A_TABLE_WAITING_ON_OTHERS_IS_PAUSED_OR_BRIEF_20261230. Other tables of
    -- the event still dealing excuses this one for ten minutes only while the
    -- engine says a pause authority is holding it (hand-for-hand, a table
    -- move). A table nothing is holding is excused for four minutes. On
    -- 2026-12-30 unpaused tables of an 83-table event dealt nothing for up to
    -- 24 minutes and this line excused every one of them.
    IF COALESCE((p_facts->>'sibling_tables')::int, 0) > COALESCE((p_facts->>'sibling_tables_silent')::int, 0)
       AND p_ms < (CASE WHEN COALESCE(p_engine_paused, false) THEN c_pause_bound ELSE c_unpaused_wait_bound END)
    THEN RETURN 'waiting_on_other_tables'; END IF;$n$);
  EXECUTE v_decide;

  v_ingest := replace(v_ingest, c_purge_old, c_purge_old || $n$  DELETE FROM smarter_private.ca_table_stall_memory WHERE last_seen_at < p_now - interval '15 minutes';
$n$);
  v_ingest := replace(v_ingest, c_loop_old, $n$    -- A_REBUILT_TABLE_KEEPS_ITS_SILENCE_20261230. The engine counts a table's
    -- silence from a clock that starts again when the table is rebuilt, and
    -- on 2026-12-30 an event was rebuilt eight times in 40 minutes. r.ms is
    -- the longer of the engine's reading and the time since this watch first
    -- saw the table silent, unless a hand that started after that moment has
    -- been recorded. r.engine_ms is the engine's own reading.
    FOR r IN SELECT x.table_id, x.engine_ms, x.paused,
                    GREATEST(x.engine_ms, CASE WHEN m.table_id IS NOT NULL AND NOT EXISTS (
                        SELECT 1 FROM public.hand_history h
                         WHERE h.table_id = x.table_id AND h.created_at > m.silent_since AND h.created_at <= p_now
                           AND h.started_at > m.silent_since)
                      THEN floor(extract(epoch FROM (p_now - m.silent_since)) * 1000)::bigint END) AS ms
               FROM (SELECT (e->>'table_id')::uuid AS table_id, (e->>'ms')::bigint AS engine_ms, (e->>'paused')::boolean AS paused
                       FROM jsonb_array_elements(v_stalled_rows) AS e) x
               LEFT JOIN smarter_private.ca_table_stall_memory m ON m.table_id = x.table_id LOOP
      v_facts := public.fn_ca_table_stall_facts(r.table_id, v_silent, p_now)
              || jsonb_build_object('maintenance_thawed_at', v_last_thaw, 'engine_ms', r.engine_ms, 'sample_truncated', v_stalled_total > v_samples);
      v_reason := public.fn_ca_table_stall_decide(v_facts, r.ms, p_now, v_maint, r.paused);
      v_people := (v_facts->>'people_waiting')::boolean;
      -- Remembered while unexcused or only waiting on other tables; a designed
      -- pause (a break, maintenance, an add-on, a stop) forgets it.
      IF v_reason IS NULL OR v_reason = 'waiting_on_other_tables' THEN
        INSERT INTO smarter_private.ca_table_stall_memory AS m (table_id, silent_since, last_seen_at)
        VALUES (r.table_id, p_now - make_interval(secs => r.ms / 1000.0), p_now)
        ON CONFLICT (table_id) DO UPDATE SET silent_since = EXCLUDED.silent_since, last_seen_at = EXCLUDED.last_seen_at;
      ELSE
        DELETE FROM smarter_private.ca_table_stall_memory WHERE table_id = r.table_id;
      END IF;
$n$);
  v_ingest := replace(v_ingest, c_raise_old, $n$      -- The same silence, seen again after a rebuild put the table back on
      -- the list: its open alert is adopted, never raised a second time.
      IF v_reason IS NULL AND v_alert_id IS NULL AND r.ms > r.engine_ms THEN
        SELECT e.id INTO v_alert_id FROM public.operational_alert_events e
         WHERE e.source = 'ca-stall-watch' AND e.alertname = 'TableStoppedDealing' AND e.status = 'firing'
           AND e.payload->>'table_id' = r.table_id::text
         ORDER BY e.received_at DESC LIMIT 1;
        IF v_alert_id IS NOT NULL THEN
          UPDATE smarter_private.ca_table_stall_watch SET alert_id = v_alert_id, alerted_at = p_now WHERE table_id = r.table_id;
        END IF;
      END IF;
$n$ || c_raise_old);
  EXECUTE v_ingest;
  -- What earlier changes installed in the watch survives this rewrite.
  IF strpos(pg_get_functiondef('public.fn_ca_table_stall_watch_ingest(text,timestamptz,bigint)'::regprocedure),
            'tournament finished; it will not deal again') = 0 THEN
    RAISE EXCEPTION 'REBUILT_TABLE_SILENCE_20261230: the finished-tournament resolution did not survive';
  END IF;
END
$patch$;

-- @probe-for: public.fn_ca_table_stall_decide
-- @probe-for: public.fn_ca_table_stall_watch_ingest
-- The decision is exercised on the incident's facts, and the watch is run once
-- on a synthetic engine reading with one silent table; everything it writes is
-- unwound.
DO $probe$
DECLARE
  c_event constant jsonb := '{"tournament_id":"00000000-0000-4000-8000-0000000f4a01","tournament_status":"RUNNING","started_at":"2026-12-31T01:00:00Z","sibling_tables":82,"sibling_tables_silent":39}';
  c_at constant timestamptz := '2026-12-31 03:05:40+00';
  c_table constant uuid := '00000000-0000-4000-8000-0000000f4a02';
  v_run jsonb;
  v_uptime numeric;
  v_now timestamptz := clock_timestamp();
BEGIN
  IF public.fn_ca_table_stall_decide(c_event, 239000, c_at, false, false) IS DISTINCT FROM 'waiting_on_other_tables'
     OR public.fn_ca_table_stall_decide(c_event, 240000, c_at, false, false) IS NOT NULL
     OR public.fn_ca_table_stall_decide(c_event, 599000, c_at, false, true) IS DISTINCT FROM 'waiting_on_other_tables'
     OR public.fn_ca_table_stall_decide(c_event, 600000, c_at, false, true) IS NOT NULL
     OR public.fn_ca_table_stall_decide(c_event, 900000, c_at, true, false) IS DISTINCT FROM 'maintenance_break'
     OR public.fn_ca_table_stall_decide(c_event || '{"on_break":true,"break_started_at":"2026-12-31T03:03:00Z"}', 900000, c_at, false, false) IS DISTINCT FROM 'tournament_break' THEN
    RAISE EXCEPTION 'fn_ca_table_stall_decide does not hold an unpaused table to four minutes and a paused one to ten';
  END IF;

  SELECT COALESCE(s.last_uptime_s, 0) + 1000 INTO v_uptime FROM smarter_private.ca_table_stall_watch_state s WHERE s.singleton;
  v_run := public.fn_ca_table_stall_watch_ingest(
    format(E'# probe\npoker_uptime_seconds %s\npoker_engine_info{instance_id="probe-20261231164024",pid="1",version="probe"} 1\npoker_active_tables 2\npoker_fleet_tables_stalled 1\npoker_maintenance_break_active 0\npoker_table_ms_since_progress{table_id="%s",paused="0"} 61000\n',
           COALESCE(v_uptime, 1000), c_table),
    v_now, 60000);
  IF v_run ? 'error' THEN
    RAISE EXCEPTION 'the watch refused a well-formed engine reading: %', v_run;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM smarter_private.ca_table_stall_memory m
                  WHERE m.table_id = c_table AND m.last_seen_at = v_now
                    AND m.silent_since = v_now - interval '61 seconds') THEN
    RAISE EXCEPTION 'the watch did not remember when a silent table went silent';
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
    ('public.fn_ca_table_stall_decide(jsonb,bigint,timestamptz,boolean,boolean)', '00081d32d8ac1a47cb9c1adf6e7dba4d'),
    ('public.fn_ca_table_stall_watch_ingest(text,timestamptz,bigint)', 'db9a5e5843c2537eb4da34a2ae02e969')
  ) AS installed(signature, post) LOOP
    IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.post THEN
      RAISE EXCEPTION 'REBUILT_TABLE_SILENCE_20261230: post-image mismatch on %: %', r.signature, md5(pg_get_functiondef(r.signature::regprocedure));
    END IF;
  END LOOP;
END $post$;

COMMIT;
