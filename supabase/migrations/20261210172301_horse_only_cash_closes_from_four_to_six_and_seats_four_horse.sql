-- @live-proof: (SELECT table_cap FROM public.fn_cash_hourly_table_range(timestamp '2026-12-11 04:10' AT TIME ZONE 'America/Chicago')) = 0 AND (SELECT target_min FROM public.fn_cash_hourly_table_range(timestamp '2026-12-11 04:10' AT TIME ZONE 'America/Chicago')) = 0 AND (SELECT table_cap FROM public.fn_cash_hourly_table_range(timestamp '2026-12-11 04:00' AT TIME ZONE 'America/Chicago')) = 0 AND (SELECT table_cap FROM public.fn_cash_hourly_table_range(timestamp '2026-12-11 05:50' AT TIME ZONE 'America/Chicago')) = 0 AND (SELECT table_cap FROM public.fn_cash_hourly_table_range(timestamp '2026-12-11 06:05' AT TIME ZONE 'America/Chicago')) = 2 AND (SELECT table_cap FROM public.fn_cash_hourly_table_range(timestamp '2026-12-11 03:50' AT TIME ZONE 'America/Chicago')) = 2 AND (SELECT table_cap FROM public.fn_cash_hourly_table_range(timestamp '2026-12-13 04:30' AT TIME ZONE 'America/Chicago')) = 0 AND public.fn_cash_closed_window_horse_limit(timestamp '2026-12-11 04:30' AT TIME ZONE 'America/Chicago') = 4 AND public.fn_cash_closed_window_horse_limit(timestamp '2026-12-11 06:05' AT TIME ZONE 'America/Chicago') IS NULL AND public.fn_cash_closed_window_horse_limit(timestamp '2026-12-11 03:50' AT TIME ZONE 'America/Chicago') IS NULL AND position('cash_hourly_closed_window_horse_limit' IN pg_get_functiondef('public.fn_cash_hourly_table_admit(uuid,uuid)'::regprocedure)) > 0 AND position('fn_cash_closed_window_horse_limit' IN pg_get_functiondef('public.fn_cash_hourly_call_admissible(uuid,uuid)'::regprocedure)) > 0 AND position('fn_cash_closed_window_horse_limit' IN pg_get_functiondef('public.fn_cash_hourly_table_admissions()'::regprocedure)) > 0 AND NOT has_function_privilege('anon', 'public.fn_cash_closed_window_horse_limit(timestamp with time zone)', 'EXECUTE') AND position('cash_hourly_closed_window_horse_limit' IN pg_get_functiondef('public.fn_cash_hourly_table_admit(uuid,uuid)'::regprocedure)) > position('VALUES(p_table_id,true)' IN pg_get_functiondef('public.fn_cash_hourly_table_admit(uuid,uuid)'::regprocedure)) AND position('VALUES(p_table_id,true)' IN pg_get_functiondef('public.fn_cash_hourly_table_admit(uuid,uuid)'::regprocedure)) > 0
-- 20261210172301_horse_only_cash_closes_from_four_to_six_and_seats_four_horse.sql
--
-- HORSE-ONLY CASH CLOSES 04:00-05:59 CHICAGO, AND A TABLE THERE SEATS AT MOST
-- FOUR HORSES (owner order, Dan 2026-12-10; clarification 11:16 Chicago).
--
-- Dan's standing rule: all games are closed 04:00-05:59 Chicago, the daily
-- maintenance window. Measured Dec 9 (hand_history): 334 horse-only cash hands
-- were dealt 04:00-05:59, because fn_cash_hourly_table_range never answered
-- below 2 (the engine floor alarms were tied to 2). The engine half shipped
-- first (DealRateVerifier, Stable Hand and the Prometheus fleet rules read
-- table_cap 0 as a designed closed window, PR feat/cash-closed-window-4-6am);
-- this is the database half, the one source of truth.
--
-- WHAT CHANGES (zero table DDL, zero money moves, no hot-table lock):
--   * fn_cash_hourly_table_range: hours 4 and 5 are 0 in all four arrays
--     (lo, hi, wlo, whi), and the quarter-hour step-down never ramps into a
--     closed hour: the cap is 0 from 04:00:00 sharp and rises to 2 at 06:00.
--     Every other line is the live body (20261210164850) byte for byte.
--   * fn_cash_closed_window_horse_limit(p_at): 4 while the range answers
--     table_cap 0 for Chicago hour 4 or 5, NULL otherwise. No second clock:
--     it reads fn_cash_hourly_table_range's own hour and cap.
--   * fn_cash_hourly_table_admit (the door every seat INSERT or move passes
--     through, zzzzzz_horse_roster_seat_guard on table_seats): a Horse arrival
--     at a table already holding 4 Horses is refused inside the window
--     (cash_hourly_closed_window_horse_limit, classified hourly_cap by the
--     engine). Fleet seating, waitlist calls, funded moves and Lightning pools
--     all pass this door. A person is never refused; a headcount-neutral
--     must-move swap keeps its existing exemption so a person's move is never
--     refused. Horses already seated above 4 at 04:00 are not unseated; they
--     leave at their normal departure points and are not replaced until the
--     table is under 4.
--   * fn_cash_hourly_table_admissions: inside the window a table holding 4
--     Horses is not allowed and max_horses is at most the room left under 4
--     (never below 1: the engine reader refuses a row under 1).
--   * fn_cash_hourly_call_admissible: the waitlist never calls a Horse to a
--     table already holding 4 Horses inside the window.
-- Humans: tables with a human (or inside their 30-60 minute departure dwell)
-- never count against the cap and are never closed by it (unchanged); a human
-- can start a table at any hour and it takes up to 4 Horses in the window.
-- periodic-work: none (no new cron, trigger or loop; the same doors are read
-- by the same callers at the same rate).

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $preimage$
BEGIN
  IF md5(pg_get_functiondef('public.fn_cash_hourly_table_range(timestamp with time zone)'::regprocedure)) IS DISTINCT FROM '43390303d75c1058ac81f8bcd3bf49fe' THEN
    RAISE EXCEPTION 'cash_closed_window_predecessor_changed: fn_cash_hourly_table_range';
  END IF;
  IF md5(pg_get_functiondef('public.fn_cash_hourly_table_admit(uuid,uuid)'::regprocedure)) IS DISTINCT FROM 'eb270ab19188b426676a64fc7c98c289' THEN
    RAISE EXCEPTION 'cash_closed_window_predecessor_changed: fn_cash_hourly_table_admit';
  END IF;
  IF md5(pg_get_functiondef('public.fn_cash_hourly_table_admissions()'::regprocedure)) IS DISTINCT FROM 'babd41b82c053d2304ecc2a28874146a' THEN
    RAISE EXCEPTION 'cash_closed_window_predecessor_changed: fn_cash_hourly_table_admissions';
  END IF;
  IF md5(pg_get_functiondef('public.fn_cash_hourly_call_admissible(uuid,uuid)'::regprocedure)) IS DISTINCT FROM 'ce4f4cc0ea53e23be61ad74bff56421a' THEN
    RAISE EXCEPTION 'cash_closed_window_predecessor_changed: fn_cash_hourly_call_admissible';
  END IF;
END
$preimage$;

CREATE OR REPLACE FUNCTION public.fn_cash_hourly_table_range(p_at timestamp with time zone DEFAULT clock_timestamp())
 RETURNS TABLE(local_hour integer, target_min integer, table_cap integer)
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'public'
AS $function$
 -- CASH TABLES FOLLOW HUMAN PLAY (Dan 2026-12-03, 20261203194215): the weekday
 -- caps are sized from 30 days of measured human cash play, then cut a further
 -- third on Dan's order. They limit horse-only tables; humans always get a table.
 -- Saturday and Sunday in Chicago run AT MOST 20% more tables than the same weekday
 -- hour, rounded down (Dan 2026-12-03, 20261204021701; replaces the 2026-11-29 third).
 -- Weekday 05:00-08:59 run 2 tables, not 3: across 30 days a second simultaneous
 -- human cash table appeared in under 5% of those hours' 5-minute buckets (Dan
 -- 2026-12-05, 20261205234624).
 -- ROUND 3 (owner cost order 2026-12-06, 20261207045821): 04:00-08:59 run 2,
 -- every other hour runs 4 (86 weekday table-hours, was 108). Measured
 -- 2026-12-04..06: hours with no human still dealt 136-702 horse-only cash
 -- hands. At these sizes floor(weekday x 1.2) equals the weekday number, so
 -- Saturday and Sunday run the weekday schedule; the 20% ceiling stays enforced.
 -- Downward hour transitions step smoothly across four 15-minute quarters so
 -- top-of-hour cliffs never mass-evict newly opened tables (20261202174000).
 -- THE OWNER'S CASH HOURS (Dan 2026-12-10, 20261210164534): horse-only cash
 -- tables run 2 from 03:00 to 13:59, 2-4 from 14:00 to 17:59, 5-6 from 18:00
 -- to 21:59 and 4 from 22:00 to 02:59 Chicago, every day. Tables with a human
 -- (or inside their 30-60 minute departure dwell) are added on top.
 -- THE DAILY CLOSED WINDOW (Dan 2026-12-10, 20261210172301): all games close
 -- 04:00-05:59 Chicago, so horse-only cash runs 0 tables in hours 4 and 5
 -- (cap and minimum), from 04:00:00 sharp with no quarter-hour step-down into
 -- the closed hours; at 06:00 it rises to 2. Human tables are added on top.
 WITH cfg AS (
   SELECT
     ARRAY[3,3,3,1,0,0,1,1,1,1,1,1,1,1,2,2,2,2,5,5,5,5,3,3] AS lo,
     ARRAY[4,4,4,2,0,0,2,2,2,2,2,2,2,2,4,4,4,4,6,6,6,6,4,4] AS hi,
     ARRAY[3,3,3,1,0,0,1,1,1,1,1,1,1,1,2,2,2,2,5,5,5,5,3,3] AS wlo,
     ARRAY[4,4,4,2,0,0,2,2,2,2,2,2,2,2,4,4,4,4,6,6,6,6,4,4] AS whi
 ),
 clocks AS (
   SELECT
     extract(hour FROM p_at AT TIME ZONE 'America/Chicago')::integer AS h,
     extract(isodow FROM p_at AT TIME ZONE 'America/Chicago') IN (6, 7) AS wk,
     (floor(extract(minute FROM p_at AT TIME ZONE 'America/Chicago') / 15)::integer + 1) AS step,
     extract(hour FROM (p_at - interval '1 hour') AT TIME ZONE 'America/Chicago')::integer AS ph,
     extract(isodow FROM (p_at - interval '1 hour') AT TIME ZONE 'America/Chicago') IN (6, 7) AS pwk
 ),
 raw AS (
   SELECT
     c.h,
     c.wk,
     c.step,
     g.lo[c.h + 1] AS wd_cur_min,
     g.hi[c.h + 1] AS wd_cur_cap,
     g.lo[((c.h + 23) % 24) + 1] AS wd_prev_min,
     g.hi[((c.h + 23) % 24) + 1] AS wd_prev_cap,
     CASE WHEN c.wk THEN g.wlo[c.h + 1] ELSE g.lo[c.h + 1] END AS cur_min,
     CASE WHEN c.wk THEN g.whi[c.h + 1] ELSE g.hi[c.h + 1] END AS cur_cap,
     CASE WHEN c.pwk THEN g.wlo[c.ph + 1] ELSE g.lo[c.ph + 1] END AS prev_min,
     CASE WHEN c.pwk THEN g.whi[c.ph + 1] ELSE g.hi[c.ph + 1] END AS prev_cap
   FROM clocks c CROSS JOIN cfg g
 ),
 smoothed AS (
   SELECT
     r.h,
     r.wk,
     CASE WHEN r.wd_cur_cap = 0 THEN 0
          WHEN r.wd_cur_cap < r.wd_prev_cap
          THEN r.wd_prev_cap - round(((r.wd_prev_cap - r.wd_cur_cap)::numeric * r.step) / 4.0)::integer
          ELSE r.wd_cur_cap END AS wd_eff_cap,
     CASE WHEN r.wd_cur_cap = 0 THEN 0
          WHEN r.wd_cur_min < r.wd_prev_min
          THEN r.wd_prev_min - round(((r.wd_prev_min - r.wd_cur_min)::numeric * r.step) / 4.0)::integer
          ELSE r.wd_cur_min END AS wd_eff_min,
     CASE WHEN r.cur_cap = 0 THEN 0
          WHEN r.cur_cap < r.prev_cap
          THEN r.prev_cap - round(((r.prev_cap - r.cur_cap)::numeric * r.step) / 4.0)::integer
          ELSE r.cur_cap END AS raw_cap,
     CASE WHEN r.cur_cap = 0 THEN 0
          WHEN r.cur_min < r.prev_min
          THEN r.prev_min - round(((r.prev_min - r.cur_min)::numeric * r.step) / 4.0)::integer
          ELSE r.cur_min END AS raw_min
   FROM raw r
 ),
 enforced AS (
   SELECT
     s.h,
     CASE WHEN s.wk THEN least(s.raw_cap, floor(s.wd_eff_cap * 1.2)::integer) ELSE s.raw_cap END AS eff_cap,
     CASE WHEN s.wk THEN least(s.raw_min, floor(s.wd_eff_min * 1.2)::integer) ELSE s.raw_min END AS eff_min
   FROM smoothed s
 ),
 -- THE CASH FLOOR FOLLOWS LIVE HUMANS (20261207164110): everything above is the
 -- fixed schedule, unchanged, and is now the CEILING. fn_cash_floor_live_cap
 -- lowers it to the quiet level while nobody is on the cash floor and returns it
 -- unchanged when its switch is off, when the ceiling is already the quiet
 -- level, or when p_at is not the present moment. The minimum the alarms read
 -- follows the live number down at once and back up only after 15 minutes.
 live AS (
   SELECT e.h, e.eff_min, e.eff_cap, l.live_cap, l.floor_basis
     FROM enforced e
     CROSS JOIN LATERAL public.fn_cash_floor_live_cap(e.eff_cap, p_at) l
 )
 SELECT v.h,
        least(CASE WHEN v.floor_basis < v.eff_cap THEN least(v.eff_min, v.floor_basis - 1) ELSE v.eff_min END, v.live_cap),
        v.live_cap
   FROM live v;
$function$;

CREATE OR REPLACE FUNCTION public.fn_cash_closed_window_horse_limit(p_at timestamp with time zone DEFAULT clock_timestamp())
 RETURNS integer
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'public'
AS $function$
 -- THE CLOSED WINDOW SEATS AT MOST FOUR HORSES A TABLE (Dan 2026-12-10,
 -- 20261210172301): 4 while fn_cash_hourly_table_range answers table_cap 0 for
 -- Chicago hour 4 or 5 (its own hour, no second clock), NULL at every other
 -- moment (no limit beyond the existing rules).
 SELECT CASE WHEN r.table_cap = 0 AND r.local_hour IN (4, 5) THEN 4 END
   FROM public.fn_cash_hourly_table_range(p_at) r;
$function$;
REVOKE ALL ON FUNCTION public.fn_cash_closed_window_horse_limit(timestamp with time zone) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_cash_closed_window_horse_limit(timestamp with time zone) TO service_role;

-- The seat door: every Horse seat INSERT or move passes through here.
DO $admit$
DECLARE
  s text;
  anchor constant text := $a$ -- Origin follows actual first seating across cold starts/older rollbacks;$a$;
  repl constant text := $r$ -- THE CLOSED WINDOW SEATS AT MOST FOUR HORSES A TABLE (20261210172301):
 -- inside 04:00-05:59 Chicago a Horse never joins a table already holding 4
 -- Horses, through any door (fleet, waitlist call, move, Lightning). Horses
 -- seated above 4 are never unseated here; they leave at their own departure.
 IF public.fn_cash_closed_window_horse_limit() IS NOT NULL
    AND (SELECT count(*) FROM public.table_seats hs JOIN public.profiles hhp ON hhp.id=hs.user_id
          WHERE hs.table_id=p_table_id AND hs.left_at IS NULL AND hhp.is_horse
            AND hs.user_id<>p_user_id) >= public.fn_cash_closed_window_horse_limit() THEN
  RAISE EXCEPTION 'cash_hourly_closed_window_horse_limit:%', public.fn_cash_closed_window_horse_limit()
   USING ERRCODE='42501'; END IF;
 -- Origin follows actual first seating across cold starts/older rollbacks;$r$;
BEGIN
  s := pg_get_functiondef('public.fn_cash_hourly_table_admit(uuid,uuid)'::regprocedure);
  IF (length(s) - length(replace(s, anchor, ''))) / length(anchor) <> 1 THEN
    RAISE EXCEPTION 'the origin comment of fn_cash_hourly_table_admit must appear exactly once';
  END IF;
  EXECUTE replace(s, anchor, repl);
END $admit$;

-- The fleet's projection: no Horse offered to a table holding 4 in the window.
DO $admissions$
DECLARE
  s text;
  anchor_allowed constant text := $a$ AND NOT public.fn_ca_horse_lightning_pool_full(t.cluster_id),
 CASE WHEN p.table_id IS NOT NULL OR f.table_id IS NULL OR NOT EXISTS($a$;
  repl_allowed constant text := $r$ AND NOT public.fn_ca_horse_lightning_pool_full(t.cluster_id)
 -- THE CLOSED WINDOW SEATS AT MOST FOUR HORSES A TABLE (20261210172301).
 AND (wl.lim IS NULL OR hz.n < wl.lim),
 least(CASE WHEN p.table_id IS NOT NULL OR f.table_id IS NULL OR NOT EXISTS($r$;
  anchor_from constant text := $a$THEN 1 ELSE t.max_players END,
 f.table_id IS NULL
 FROM public.tables t CROSS JOIN budget b LEFT JOIN floor f ON f.table_id=t.id$a$;
  repl_from constant text := $r$THEN 1 ELSE t.max_players END,
  CASE WHEN wl.lim IS NULL THEN 2147483647 ELSE greatest(1, wl.lim - hz.n) END),
 f.table_id IS NULL
 FROM public.tables t CROSS JOIN budget b LEFT JOIN floor f ON f.table_id=t.id
 CROSS JOIN (SELECT public.fn_cash_closed_window_horse_limit() AS lim) wl
 CROSS JOIN LATERAL (SELECT count(*)::integer AS n FROM public.table_seats hs
   JOIN public.profiles hhp ON hhp.id=hs.user_id
  WHERE hs.table_id=t.id AND hs.left_at IS NULL AND hhp.is_horse) hz$r$;
BEGIN
  s := pg_get_functiondef('public.fn_cash_hourly_table_admissions()'::regprocedure);
  IF (length(s) - length(replace(s, anchor_allowed, ''))) / length(anchor_allowed) <> 1 THEN
    RAISE EXCEPTION 'the allowed column of fn_cash_hourly_table_admissions must appear exactly once';
  END IF;
  s := replace(s, anchor_allowed, repl_allowed);
  IF (length(s) - length(replace(s, anchor_from, ''))) / length(anchor_from) <> 1 THEN
    RAISE EXCEPTION 'the FROM clause of fn_cash_hourly_table_admissions must appear exactly once';
  END IF;
  EXECUTE replace(s, anchor_from, repl_from);
END $admissions$;

-- The seat-call door: the list never calls a Horse to a table holding 4.
DO $call$
DECLARE
  s text;
  anchor constant text := $a$  WHEN NOT EXISTS(SELECT 1 FROM public.profiles WHERE id=p_user_id AND is_horse) THEN true
$a$;
  repl constant text := $r$  WHEN NOT EXISTS(SELECT 1 FROM public.profiles WHERE id=p_user_id AND is_horse) THEN true
  -- THE CLOSED WINDOW SEATS AT MOST FOUR HORSES A TABLE (20261210172301).
  WHEN public.fn_cash_closed_window_horse_limit() IS NOT NULL
   AND (SELECT count(*) FROM public.table_seats hs JOIN public.profiles hhp ON hhp.id=hs.user_id
         WHERE hs.table_id=p_table_id AND hs.left_at IS NULL AND hhp.is_horse
           AND hs.user_id<>p_user_id) >= public.fn_cash_closed_window_horse_limit() THEN false
$r$;
BEGIN
  s := pg_get_functiondef('public.fn_cash_hourly_call_admissible(uuid,uuid)'::regprocedure);
  IF (length(s) - length(replace(s, anchor, ''))) / length(anchor) <> 1 THEN
    RAISE EXCEPTION 'the human branch of fn_cash_hourly_call_admissible must appear exactly once';
  END IF;
  EXECUTE replace(s, anchor, repl);
END $call$;

-- @probe-for: public.fn_cash_hourly_table_range
DO $probe$
BEGIN
  IF (SELECT table_cap FROM public.fn_cash_hourly_table_range(timestamp '2026-12-11 04:00' AT TIME ZONE 'America/Chicago')) <> 0
     OR (SELECT target_min FROM public.fn_cash_hourly_table_range(timestamp '2026-12-11 04:10' AT TIME ZONE 'America/Chicago')) <> 0
     OR (SELECT table_cap FROM public.fn_cash_hourly_table_range(timestamp '2026-12-11 05:50' AT TIME ZONE 'America/Chicago')) <> 0
     OR (SELECT table_cap FROM public.fn_cash_hourly_table_range(timestamp '2026-12-11 06:05' AT TIME ZONE 'America/Chicago')) <> 2
     OR (SELECT table_cap FROM public.fn_cash_hourly_table_range(timestamp '2026-12-11 03:50' AT TIME ZONE 'America/Chicago')) <> 2
     OR (SELECT table_cap FROM public.fn_cash_hourly_table_range(timestamp '2026-12-11 19:05' AT TIME ZONE 'America/Chicago')) <> 6
     OR (SELECT table_cap FROM public.fn_cash_hourly_table_range(timestamp '2026-12-13 04:30' AT TIME ZONE 'America/Chicago')) <> 0
     OR EXISTS (SELECT 1 FROM generate_series(0, 23) h
                 CROSS JOIN LATERAL public.fn_cash_hourly_table_range((('2026-12-11 ' || lpad(h::text, 2, '0') || ':05')::timestamp) AT TIME ZONE 'America/Chicago') r
                WHERE (r.table_cap = 0) IS DISTINCT FROM (h IN (4, 5))) THEN
    RAISE EXCEPTION 'cash_closed_window_probe_failed';
  END IF;
END
$probe$;

-- @probe-for: public.fn_cash_closed_window_horse_limit
DO $probe$
BEGIN
  IF public.fn_cash_closed_window_horse_limit(timestamp '2026-12-11 04:30' AT TIME ZONE 'America/Chicago') IS DISTINCT FROM 4
     OR public.fn_cash_closed_window_horse_limit(timestamp '2026-12-11 06:05' AT TIME ZONE 'America/Chicago') IS NOT NULL
     OR public.fn_cash_closed_window_horse_limit(timestamp '2026-12-11 03:59' AT TIME ZONE 'America/Chicago') IS NOT NULL THEN
    RAISE EXCEPTION 'cash_closed_window_horse_limit_probe_failed';
  END IF;
END
$probe$;

-- @probe-for: public.fn_cash_hourly_table_admit
DO $probe$
BEGIN
  PERFORM public.fn_cash_hourly_table_admit(gen_random_uuid(), gen_random_uuid());
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_cash_hourly_table_admissions
DO $probe$
BEGIN
  IF EXISTS (SELECT 1 FROM public.fn_cash_hourly_table_admissions() a WHERE a.max_horses < 1) THEN
    RAISE EXCEPTION 'cash_closed_window_admissions_row_under_one';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_cash_hourly_call_admissible
DO $probe$
BEGIN
  PERFORM public.fn_cash_hourly_call_admissible(gen_random_uuid(), gen_random_uuid());
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
