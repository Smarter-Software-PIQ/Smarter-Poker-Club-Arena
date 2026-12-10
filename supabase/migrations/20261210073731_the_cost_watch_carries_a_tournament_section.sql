-- 20261210073731_the_cost_watch_carries_a_tournament_section.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- ============================================================================
-- THE COST WATCH CARRIES A TOURNAMENT SECTION (cost programme, 2026-12-10)
-- ============================================================================
--
-- WHY. The Cost Watch in the daily digest (20261207170249, 20261207192307)
-- covers cash table hours and satellites only. On 2026-12-09 tournaments dealt
-- about 60,700 hands (Free Buy 22,787; retired-series MTTs 16,079; kept paid
-- MTTs 13,588; satellites 6,149; Spins 1,622; SNGs 502) and 97% of them at
-- tables with no person seated. The owner reads one email a day, and the
-- Dec 11 seven-day and Dec 15 extended cost assessments read it too.
--
-- WHAT THIS CHANGES (read-only on game data; no table, no index, NO cron job):
-- 1. public.fn_sp_digest_tournament_day(p_day): the Chicago day's tournament
--    figures per bucket (Free Buy, kept paid MTT, retired-series MTT,
--    satellite, Spin, SNG): hands, hands with a person at the table, players
--    dealt in, hands dealt 3+ seats short of the table size, events started /
--    completed / cancelled, and started events with no person entered.
--    Bucket order: tournament_type SPIN, then SNG, then free_buy, then
--    satellite_target_id, then the schedule's active flag (false = retired
--    series; an MTT with no schedule or an active one = kept).
--    Players dealt in is hand_history.horse_exploit_dealt_count (the engine
--    writes it on every hand; it equals jsonb_array_length(players)), with
--    players read only where it is null, so the TOASTed players column is not
--    read. Measured read-only on production: 0.3 s per day warm; the earlier
--    shape that read players was 18.3 s cold.
-- 2. public.fn_sp_digest_tournament_snapshot(p_day): that, never raising (a
--    failure is stored as {"unavailable": reason}).
-- 3. public.fn_sp_daily_metrics_snapshot (pg_cron sp-daily-metrics-snapshot,
--    00:15 Chicago, already running) stores it under 'tournaments' in the
--    nightly row. One anchored line, inserted exactly once.
-- 4. public.fn_sp_digest_tournament_watch(p_day): ready-to-print rows
--    {label, value, note, worse} from stored nightly rows only (the day, the
--    day before, the same weekday last week). Nothing is read from
--    hand_history at send time.
-- 5. public.fn_sp_digest_cost_watch appends those rows to the Cost Watch it
--    already returns (one anchored line). The 7:01 AM email prints the rows
--    exactly as sent (costWatchRows in the World Hub renderer), so the
--    section reaches the existing email with no new channel and no new code.
--
-- HORSES ARE PLAYERS (CLAUDE.md 10.5): every hand and event is counted
-- whoever sat in it. The only splits are has_human as the engine wrote it and
-- profiles.is_horse for "a person entered". No money, refund, rule or seat
-- reads any of this.
--
-- periodic-work: none added; the figures ride the existing nightly snapshot job (sp-daily-metrics-snapshot) for one bounded, index-backed day.
--
-- UNDO: docs/changelog/2026-12-10-the-cost-watch-carries-a-tournament-section.md
--
-- @live-proof: strpos(pg_get_functiondef('public.fn_sp_digest_cost_watch(date)'::regprocedure), 'public.fn_sp_digest_tournament_watch(p_day)') > 0 AND strpos(pg_get_functiondef('public.fn_sp_daily_metrics_snapshot(date)'::regprocedure), 'public.fn_sp_digest_tournament_snapshot(v_day)') > 0 AND NOT has_function_privilege('anon', 'public.fn_sp_digest_tournament_day(date)', 'EXECUTE') AND has_function_privilege('service_role', 'public.fn_sp_digest_tournament_watch(date)', 'EXECUTE')
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

CREATE OR REPLACE FUNCTION public.fn_sp_digest_tournament_day(p_day date)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $function$
  WITH d AS (
    SELECT (p_day::timestamp AT TIME ZONE 'America/Chicago') AS t0,
           ((p_day + 1)::timestamp AT TIME ZONE 'America/Chicago') AS t1
  ),
  -- The day's tournament hands, grouped by event and by how many were dealt in.
  dealt AS MATERIALIZED (
    SELECT h.tournament_id,
           COALESCE(h.horse_exploit_dealt_count::integer, jsonb_array_length(h.players)) AS n,
           count(*) AS hands,
           count(*) FILTER (WHERE h.has_human) AS hands_person
      FROM d JOIN public.hand_history h
        ON h.tournament_id IS NOT NULL AND h.created_at >= d.t0 AND h.created_at < d.t1
     GROUP BY 1, 2
  ),
  -- Every event that dealt, started, completed or was cancelled in the day.
  ev AS MATERIALIZED (
    SELECT t.id FROM d JOIN public.tournaments t ON t.started_at >= d.t0 AND t.started_at < d.t1
    UNION
    SELECT t.id FROM d JOIN public.tournaments t
      ON t.status IN ('COMPLETED', 'CANCELLED') AND t.ended_at >= d.t0 AND t.ended_at < d.t1
    UNION
    SELECT x.tournament_id FROM dealt x
  ),
  kind AS MATERIALIZED (
    SELECT ev.id, t.started_at, t.ended_at, t.status, t.seats,
           CASE WHEN upper(t.tournament_type) = 'SPIN' THEN 'spin'
                WHEN upper(t.tournament_type) = 'SNG' THEN 'sng'
                WHEN COALESCE(t.free_buy, false) THEN 'free_buy'
                WHEN t.satellite_target_id IS NOT NULL THEN 'satellite'
                WHEN t.schedule_active IS FALSE THEN 'retired_series'
                ELSE 'kept_mtt' END AS bucket
      FROM ev
      CROSS JOIN LATERAL (
        SELECT x.started_at, x.ended_at, x.status, COALESCE(x.table_size, 9) AS seats,
               x.tournament_type, x.free_buy, x.satellite_target_id,
               (SELECT s.active FROM public.tournament_schedules s WHERE s.id = x.schedule_id) AS schedule_active
          FROM public.tournaments x WHERE x.id = ev.id
         LIMIT 1   -- keeps this a primary-key lookup per event (no join pull-up into a scan)
      ) t
  ),
  hb AS (
    SELECT k.bucket, sum(x.hands) AS hands, sum(x.hands_person) AS hands_person,
           sum(x.hands * x.n) AS dealt_in,
           COALESCE(sum(x.hands) FILTER (WHERE k.seats - x.n >= 3), 0) AS short3
      FROM dealt x JOIN kind k ON k.id = x.tournament_id
     GROUP BY 1
  ),
  eb AS (
    SELECT k.bucket,
           count(*) FILTER (WHERE k.started_at >= d.t0 AND k.started_at < d.t1) AS started,
           count(*) FILTER (WHERE k.status = 'COMPLETED' AND k.ended_at >= d.t0 AND k.ended_at < d.t1) AS completed,
           count(*) FILTER (WHERE k.status = 'CANCELLED' AND k.ended_at >= d.t0 AND k.ended_at < d.t1) AS cancelled,
           count(*) FILTER (WHERE k.started_at >= d.t0 AND k.started_at < d.t1 AND NOT EXISTS (
             SELECT 1 FROM public.tournament_players tp JOIN public.profiles p ON p.id = tp.user_id
              WHERE tp.tournament_id = k.id AND NOT COALESCE(p.is_horse, false))) AS no_person_entered
      FROM kind k, d
     GROUP BY 1
  ),
  b AS (
    SELECT v.bucket, v.ord,
           jsonb_build_object(
             'hands', COALESCE(hb.hands, 0),
             'hands_person', COALESCE(hb.hands_person, 0),
             'dealt_in', COALESCE(hb.dealt_in, 0),
             'short3', COALESCE(hb.short3, 0),
             'started', COALESCE(eb.started, 0),
             'completed', COALESCE(eb.completed, 0),
             'cancelled', COALESCE(eb.cancelled, 0),
             'no_person_entered', COALESCE(eb.no_person_entered, 0)) AS j,
           COALESCE(hb.hands, 0) AS hands, COALESCE(hb.hands_person, 0) AS hands_person,
           COALESCE(eb.no_person_entered, 0) AS no_person_entered
      FROM (VALUES ('free_buy', 1), ('kept_mtt', 2), ('retired_series', 3), ('satellite', 4), ('spin', 5), ('sng', 6)) v(bucket, ord)
      LEFT JOIN hb ON hb.bucket = v.bucket
      LEFT JOIN eb ON eb.bucket = v.bucket
  )
  SELECT jsonb_build_object(
    'day', p_day,
    'hands', sum(b.hands),
    'hands_person', sum(b.hands_person),
    'no_person_entered', sum(b.no_person_entered),
    'buckets', jsonb_object_agg(b.bucket, b.j ORDER BY b.ord))
    FROM b;
$function$;

REVOKE ALL ON FUNCTION public.fn_sp_digest_tournament_day(date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_sp_digest_tournament_day(date) TO service_role;

CREATE OR REPLACE FUNCTION public.fn_sp_digest_tournament_snapshot(p_day date)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $function$
BEGIN
  RETURN public.fn_sp_digest_tournament_day(p_day);
EXCEPTION WHEN OTHERS THEN
  -- OTHERS does not catch a cancelled statement, so a timeout still stops the job.
  RETURN jsonb_build_object('unavailable', left(SQLERRM, 300));
END
$function$;

REVOKE ALL ON FUNCTION public.fn_sp_digest_tournament_snapshot(date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_sp_digest_tournament_snapshot(date) TO service_role;

-- "up 8%" / "down 3%" / "no change" / "up from none"; NULL when there is no base.
CREATE OR REPLACE FUNCTION public.fn_sp_digest_pct_change(p_cur numeric, p_base numeric)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path TO 'pg_catalog', 'public'
AS $function$
  SELECT CASE
    WHEN p_cur IS NULL OR p_base IS NULL THEN NULL
    WHEN p_base = 0 THEN CASE WHEN p_cur = 0 THEN 'no change' ELSE 'up from none' END
    WHEN round(100.0 * (p_cur - p_base) / p_base, 0) > 0 THEN 'up ' || to_char(round(100.0 * (p_cur - p_base) / p_base, 0), 'FM999,999,990') || '%'
    WHEN round(100.0 * (p_cur - p_base) / p_base, 0) < 0 THEN 'down ' || to_char(-round(100.0 * (p_cur - p_base) / p_base, 0), 'FM999,999,990') || '%'
    ELSE 'no change' END;
$function$;

REVOKE ALL ON FUNCTION public.fn_sp_digest_pct_change(numeric, numeric) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_sp_digest_pct_change(numeric, numeric) TO service_role;

CREATE OR REPLACE FUNCTION public.fn_sp_digest_tournament_watch(p_day date)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  m jsonb; p jsonb; w jsonb;          -- the day, the day before, the same weekday last week
  v_rows jsonb := '[]'::jsonb;
  r record;
  c jsonb; cp jsonb; cw jsonb;        -- one bucket on each of the three days
  v_note text; v_cmp text; v_worse boolean; v_against text; v_base jsonb;
  v_hands numeric; v_np numeric; v_base_np numeric;
  v_short numeric; v_base_short numeric;
  v_share numeric; v_base_share numeric;
  v_none text;
  fi constant text := 'FM999,999,999,990';
  f1 constant text := 'FM999,990.0';
BEGIN
  SELECT metrics -> 'tournaments' INTO m FROM public.sp_daily_metrics WHERE day = p_day;
  SELECT metrics -> 'tournaments' INTO p FROM public.sp_daily_metrics WHERE day = p_day - 1;
  SELECT metrics -> 'tournaments' INTO w FROM public.sp_daily_metrics WHERE day = p_day - 7;
  IF p ? 'unavailable' THEN p := NULL; END IF;
  IF w ? 'unavailable' THEN w := NULL; END IF;

  IF m IS NULL THEN
    RETURN jsonb_build_array(jsonb_build_object('label', 'Tournament Figures', 'value', 'Not Recorded Yet',
      'note', 'stored by the nightly snapshot from the first night after it was added', 'worse', false));
  END IF;
  IF m ? 'unavailable' THEN
    RETURN jsonb_build_array(jsonb_build_object('label', 'Tournament Figures', 'value', 'Unavailable',
      'note', 'the nightly tournament read failed: ' || left(m ->> 'unavailable', 160), 'worse', true));
  END IF;

  -- 1. Share of all tournament hands dealt with a person at the table.
  v_hands := (m ->> 'hands')::numeric;
  v_share := CASE WHEN v_hands > 0 THEN 100.0 * (m ->> 'hands_person')::numeric / v_hands END;
  v_note := to_char((m ->> 'hands_person')::numeric, fi) || ' of ' || to_char(v_hands, fi)
            || ' tournament hands; ' || to_char(v_hands - (m ->> 'hands_person')::numeric, fi) || ' with no person';
  v_worse := false;
  FOR v_against, v_base IN SELECT * FROM (VALUES ('day before', p), ('same day last week', w)) x(a, b) LOOP
    IF v_base IS NULL THEN
      v_note := v_note || '; ' || v_against || ' not recorded';
      CONTINUE;
    END IF;
    v_base_share := CASE WHEN (v_base ->> 'hands')::numeric > 0
                         THEN 100.0 * (v_base ->> 'hands_person')::numeric / (v_base ->> 'hands')::numeric END;
    v_note := v_note || '; ' || v_against || ' '
      || COALESCE(to_char(v_base_share, f1) || '%', 'no hands') || ' of '
      || to_char((v_base ->> 'hands')::numeric, fi);
    -- Worse: a smaller share of the hands had a person in them (more than 15% relative).
    IF v_share IS NOT NULL AND v_base_share > 0 AND v_share < v_base_share * 0.85 THEN v_worse := true; END IF;
  END LOOP;
  v_rows := v_rows || jsonb_build_object('label', 'Tournament Hands With A Person At The Table',
    'value', COALESCE(to_char(v_share, f1) || '%', 'No Hands'), 'note', v_note, 'worse', v_worse);

  -- 2. One row per bucket.
  FOR r IN
    SELECT * FROM (VALUES
      (1, 'free_buy', 'Free Buy'), (2, 'kept_mtt', 'Kept Paid MTT'),
      (3, 'retired_series', 'Retired Series MTT'), (4, 'satellite', 'Satellite'),
      (5, 'spin', 'Spin'), (6, 'sng', 'Sit And Go')) b(ord, key, name)
    ORDER BY ord
  LOOP
    c := m #> ARRAY['buckets', r.key];
    IF c IS NULL THEN CONTINUE; END IF;
    v_hands := (c ->> 'hands')::numeric;
    v_np := v_hands - (c ->> 'hands_person')::numeric;
    v_short := CASE WHEN v_hands > 0 THEN 100.0 * (c ->> 'short3')::numeric / v_hands END;
    v_note := CASE WHEN v_hands > 0 THEN
                'a person at the table in ' || to_char(100.0 * (c ->> 'hands_person')::numeric / v_hands, f1) || '%; '
                || to_char((c ->> 'dealt_in')::numeric / v_hands, f1) || ' dealt in per hand; 3+ seats short in '
                || to_char(v_short, f1) || '%; '
              ELSE '' END
      || 'events started ' || to_char((c ->> 'started')::numeric, fi)
      || ', completed ' || to_char((c ->> 'completed')::numeric, fi)
      || ', cancelled ' || to_char((c ->> 'cancelled')::numeric, fi)
      || ', with no person entered ' || to_char((c ->> 'no_person_entered')::numeric, fi);
    v_worse := false;
    FOR v_against, v_base IN SELECT * FROM (VALUES ('day before', p), ('same day last week', w)) x(a, b) LOOP
      cp := v_base #> ARRAY['buckets', r.key];
      IF cp IS NULL THEN
        v_note := v_note || '; ' || v_against || ' not recorded';
        CONTINUE;
      END IF;
      v_cmp := v_against || ' ' || to_char((cp ->> 'hands')::numeric, fi) || ' hands ('
               || fn_sp_digest_pct_change(v_hands, (cp ->> 'hands')::numeric) || ')';
      IF (cp ->> 'hands')::numeric > 0 THEN
        v_base_short := 100.0 * (cp ->> 'short3')::numeric / (cp ->> 'hands')::numeric;
        v_cmp := v_cmp || ', ' || to_char((cp ->> 'dealt_in')::numeric / (cp ->> 'hands')::numeric, f1)
                 || ' dealt in, 3+ short ' || to_char(v_base_short, f1) || '%';
      ELSE
        v_base_short := NULL;
      END IF;
      v_note := v_note || '; ' || v_cmp;
      -- Worse: more hands dealt for nobody (over 15%), or tables 3+ short in
      -- at least 5 more of every 100 hands.
      v_base_np := (cp ->> 'hands')::numeric - (cp ->> 'hands_person')::numeric;
      IF (v_base_np = 0 AND v_np > 0) OR (v_base_np > 0 AND v_np > v_base_np * 1.15) THEN v_worse := true; END IF;
      IF v_short IS NOT NULL AND v_base_short IS NOT NULL AND v_short >= v_base_short + 5 THEN v_worse := true; END IF;
    END LOOP;
    v_rows := v_rows || jsonb_build_object('label', 'Tournaments: ' || r.name,
      'value', to_char(v_hands, fi) || ' Hands', 'note', v_note, 'worse', v_worse);
  END LOOP;

  -- 3. Events that started with no person entered.
  SELECT string_agg(b.name || ' ' || to_char((m #>> ARRAY['buckets', b.key, 'no_person_entered'])::numeric, fi), ', ' ORDER BY b.ord)
    INTO v_none
    FROM (VALUES (1, 'free_buy', 'Free Buy'), (2, 'kept_mtt', 'Kept Paid MTT'),
                 (3, 'retired_series', 'Retired Series MTT'), (4, 'satellite', 'Satellite'),
                 (5, 'spin', 'Spin'), (6, 'sng', 'Sit And Go')) b(ord, key, name)
   WHERE (m #>> ARRAY['buckets', b.key, 'no_person_entered'])::numeric > 0;
  v_note := COALESCE(v_none, 'none in any bucket');
  v_worse := false;
  FOR v_against, v_base IN SELECT * FROM (VALUES ('day before', p), ('same day last week', w)) x(a, b) LOOP
    IF v_base IS NULL OR NOT v_base ? 'no_person_entered' THEN
      v_note := v_note || '; ' || v_against || ' not recorded';
      CONTINUE;
    END IF;
    v_note := v_note || '; ' || v_against || ' ' || to_char((v_base ->> 'no_person_entered')::numeric, fi)
      || ' (' || fn_sp_digest_pct_change((m ->> 'no_person_entered')::numeric, (v_base ->> 'no_person_entered')::numeric) || ')';
    IF ((v_base ->> 'no_person_entered')::numeric = 0 AND (m ->> 'no_person_entered')::numeric > 0)
       OR ((v_base ->> 'no_person_entered')::numeric > 0
           AND (m ->> 'no_person_entered')::numeric > (v_base ->> 'no_person_entered')::numeric * 1.15) THEN
      v_worse := true;
    END IF;
  END LOOP;
  v_rows := v_rows || jsonb_build_object('label', 'Tournaments Started With No Person Entered',
    'value', to_char((m ->> 'no_person_entered')::numeric, fi), 'note', v_note, 'worse', v_worse);

  RETURN v_rows;
END
$function$;

REVOKE ALL ON FUNCTION public.fn_sp_digest_tournament_watch(date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_sp_digest_tournament_watch(date) TO service_role;

-- The job that already writes the nightly row stores the tournament figures in it.
DO $snapshot$
DECLARE
  v_def text := pg_get_functiondef('public.fn_sp_daily_metrics_snapshot(date)'::regprocedure);
  c_old constant text := E'  v_m := v_m || jsonb_build_object(''cost'', public.fn_sp_digest_cost_snapshot(v_day));\n';
  c_new constant text := E'  v_m := v_m || jsonb_build_object(''cost'', public.fn_sp_digest_cost_snapshot(v_day));\n  v_m := v_m || jsonb_build_object(''tournaments'', public.fn_sp_digest_tournament_snapshot(v_day));\n';
BEGIN
  IF strpos(v_def, 'fn_sp_digest_tournament_snapshot') > 0 THEN
    RAISE EXCEPTION 'TOURNAMENT_WATCH_SNAPSHOT_ALREADY: fn_sp_daily_metrics_snapshot already stores the tournament figures';
  END IF;
  IF (length(v_def) - length(replace(v_def, c_old, ''))) / length(c_old) <> 1 THEN
    RAISE EXCEPTION 'TOURNAMENT_WATCH_SNAPSHOT_ANCHOR: the cost line of fn_sp_daily_metrics_snapshot did not match exactly once';
  END IF;
  EXECUTE replace(v_def, c_old, c_new);
END
$snapshot$;

-- The Cost Watch the digest already returns carries the tournament rows.
DO $watch$
DECLARE
  v_def text := pg_get_functiondef('public.fn_sp_digest_cost_watch(date)'::regprocedure);
  c_old constant text := E'    ''rows'', v_rows,\n';
  c_new constant text := E'    ''rows'', v_rows || public.fn_sp_digest_tournament_watch(p_day),\n';
BEGIN
  IF strpos(v_def, 'fn_sp_digest_tournament_watch') > 0 THEN
    RAISE EXCEPTION 'TOURNAMENT_WATCH_COST_WATCH_ALREADY: fn_sp_digest_cost_watch already carries the tournament rows';
  END IF;
  IF (length(v_def) - length(replace(v_def, c_old, ''))) / length(c_old) <> 1 THEN
    RAISE EXCEPTION 'TOURNAMENT_WATCH_COST_WATCH_ANCHOR: the rows line of fn_sp_digest_cost_watch did not match exactly once';
  END IF;
  EXECUTE replace(v_def, c_old, c_new);
END
$watch$;

-- @probe-for: public.fn_sp_digest_tournament_day
-- @probe-for: public.fn_sp_digest_tournament_snapshot
-- @probe-for: public.fn_sp_digest_tournament_watch
-- @probe-for: public.fn_sp_digest_pct_change
-- @probe-for: public.fn_sp_digest_cost_watch
-- @probe-exempt: public.fn_sp_daily_metrics_snapshot the anchored edit adds one line that calls fn_sp_digest_tournament_snapshot, which is probed below and cannot raise; a full snapshot run takes 20 to 40 seconds and rewrites the nightly row, longer than this install transaction
DO $probe$
DECLARE
  v_day date := (clock_timestamp() AT TIME ZONE 'America/Chicago')::date - 1;
  v jsonb;
  v_rows jsonb;
BEGIN
  v := public.fn_sp_digest_tournament_snapshot(v_day);
  IF v IS NULL OR v ? 'unavailable' OR NOT v ?& ARRAY['day', 'hands', 'hands_person', 'no_person_entered', 'buckets']
     OR NOT (v -> 'buckets') ?& ARRAY['free_buy', 'kept_mtt', 'retired_series', 'satellite', 'spin', 'sng']
     OR (v ->> 'hands_person')::numeric > (v ->> 'hands')::numeric THEN
    RAISE EXCEPTION 'TOURNAMENT_WATCH_PROBE: the day''s tournament figures have the wrong shape (%)', v;
  END IF;
  IF public.fn_sp_digest_pct_change(108, 100) <> 'up 8%' OR public.fn_sp_digest_pct_change(97, 100) <> 'down 3%'
     OR public.fn_sp_digest_pct_change(5, 0) <> 'up from none' OR public.fn_sp_digest_pct_change(0, 0) <> 'no change'
     OR public.fn_sp_digest_pct_change(1, NULL) IS NOT NULL THEN
    RAISE EXCEPTION 'TOURNAMENT_WATCH_PROBE: the change wording is wrong';
  END IF;
  v_rows := public.fn_sp_digest_tournament_watch(v_day);
  IF v_rows IS NULL OR jsonb_typeof(v_rows) <> 'array' OR jsonb_array_length(v_rows) NOT IN (1, 8)
     OR NOT (v_rows -> 0) ?& ARRAY['label', 'value', 'note', 'worse'] THEN
    RAISE EXCEPTION 'TOURNAMENT_WATCH_PROBE: the tournament rows have the wrong shape (%)', v_rows;
  END IF;
  v := public.fn_sp_digest_cost_watch(v_day);
  IF (v ->> 'recorded')::boolean
     AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v -> 'rows') e WHERE e ->> 'label' LIKE 'Tournament%Figures'
                                                                          OR e ->> 'label' LIKE 'Tournament Hands With A Person%') THEN
    RAISE EXCEPTION 'TOURNAMENT_WATCH_PROBE: the Cost Watch does not carry the tournament rows (%)', v;
  END IF;
  IF strpos(pg_get_functiondef('public.fn_sp_daily_metrics_snapshot(date)'::regprocedure),
            'public.fn_sp_digest_tournament_snapshot(v_day)') = 0 THEN
    RAISE EXCEPTION 'TOURNAMENT_WATCH_PROBE: fn_sp_daily_metrics_snapshot does not store the tournament figures';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
