-- @live-proof: (SELECT table_cap FROM public.fn_cash_hourly_table_range(timestamp '2026-12-20 11:05' AT TIME ZONE 'America/Chicago')) = 3 AND (SELECT table_cap FROM public.fn_cash_hourly_table_range(timestamp '2026-12-20 15:05' AT TIME ZONE 'America/Chicago')) = 5 AND (SELECT table_cap FROM public.fn_cash_hourly_table_range(timestamp '2026-12-20 19:05' AT TIME ZONE 'America/Chicago')) = 8 AND (SELECT table_cap FROM public.fn_cash_hourly_table_range(timestamp '2026-12-20 23:05' AT TIME ZONE 'America/Chicago')) = 5 AND (SELECT target_min FROM public.fn_cash_hourly_table_range(timestamp '2026-12-20 19:05' AT TIME ZONE 'America/Chicago')) = 5 AND (SELECT table_cap FROM public.fn_cash_hourly_table_range(timestamp '2026-12-19 19:05' AT TIME ZONE 'America/Chicago')) = 6 AND (SELECT table_cap FROM public.fn_cash_hourly_table_range(timestamp '2026-12-16 15:05' AT TIME ZONE 'America/Chicago')) = 4 AND md5(pg_get_functiondef('public.fn_cash_hourly_table_range(timestamp with time zone)'::regprocedure)) = '3a825f857e8babc62564b6ae2dd322de' AND NOT has_function_privilege('anon', 'public.fn_cash_hourly_table_range(timestamp with time zone)', 'EXECUTE')
-- 20261213203759_sunday_runs_a_quarter_more_cash_tables.sql
--
-- SUNDAY RUNS A QUARTER MORE CASH TABLES (owner order, Dan 2026-12-13 14:33
-- Chicago).
--
-- Owner order, verbatim: "sunday should always have 25% more cash tables at all
-- hours then any other day." Given when he saw one No Limit Hold'em table
-- running at 2 PM on a Sunday and was shown that the December cost programme
-- runs Saturday and Sunday on the weekday numbers.
--
-- MEASURED (production, read-only, 2026-12-13 14:23 Chicago):
--   * fn_cash_hourly_table_range read target_min 2, table_cap 4 for the hour;
--     md5 43390303 (the body 20261210164850 installed).
--   * The floor was at that cap: Horse-only tables dealing were PLO4 x3 and
--     PLO6 x1, plus Classic 1/2 No Limit (the ruled game, started by a person
--     who had left). No Limit Hold'em held one table.
--   * smarter_private.cash_seat_occupancy_history: at 14:00 Chicago the floor
--     held 18-21 tables on every day from 2026-11-18 to 2026-12-03 and 1-7 on
--     every day since, the cost programme's doing and not a fault.
--
-- WHAT CHANGES (one function; zero table DDL, zero money moves, no new cron,
-- trigger or loop):
--   * fn_cash_hourly_table_range: on Sunday in America/Chicago the cap is
--     ceil(weekday cap x 1.25) in every hour and at every quarter hour, rounded
--     up so it is always more than the same weekday moment:
--       weekday 4 4 4 2 2 2 2 2 2 2 2 2 2 2 4 4 4 4 6 6 6 6 4 4   (82)
--       Sunday  5 5 5 3 3 3 3 3 3 3 3 3 3 3 5 5 5 5 8 8 8 8 5 5  (110)
--     It is computed from the weekday number, not a second array, so a later
--     change to the weekday hours carries Sunday with it.
--   * The four hour arrays, Monday to Saturday, the quarter-hour step-down, the
--     live-humans ceiling rule and every other line are the live body byte for
--     byte. Saturday keeps the 2026-12-03 "at most 20%" ceiling; this order
--     replaces it for Sunday only.
--   * target_min is unchanged on Sunday (the weekday minimum). Only the engine
--     alarms read it (DealRateVerifier, StableHand), so no alarm asks for more
--     tables than it did yesterday; the floor fills to table_cap as before.
--   * Sunday into Monday steps down across Monday's first quarters the way
--     every downward hour does, so nothing mass-closes at midnight.
--   * Tables with a human, or inside their 30-60 minute departure dwell, are
--     still added on top and never counted (20261210164850).
-- periodic-work: none (the same function is read by the same callers at the
-- same rate).
--
-- Native proof: scripts/ci/test-sunday-runs-a-quarter-more-postgres.py.

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $preimage$
BEGIN
  IF md5(pg_get_functiondef('public.fn_cash_hourly_table_range(timestamp with time zone)'::regprocedure)) IS DISTINCT FROM '43390303d75c1058ac81f8bcd3bf49fe' THEN
    RAISE EXCEPTION 'sunday_quarter_more_predecessor_changed: fn_cash_hourly_table_range';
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
 -- SUNDAY RUNS A QUARTER MORE (Dan 2026-12-13, 20261213203759): "SUNDAY SHOULD
 -- ALWAYS HAVE 25% MORE CASH TABLES AT ALL HOURS THEN ANY OTHER DAY." On Sunday
 -- in Chicago the cap is ceil(weekday cap x 1.25) in every hour and at every
 -- quarter, so it is always above the same weekday moment: 5 where a weekday
 -- runs 4, 3 where it runs 2, 8 where it runs 6. It is computed from the weekday
 -- number, so a later change to the weekday hours carries Sunday with it. This
 -- replaces the 2026-12-03 20% weekend ceiling for Sunday only; Saturday keeps
 -- it. The minimum the alarms read (target_min) stays the weekday minimum.
 WITH cfg AS (
   SELECT
     ARRAY[3,3,3,1,1,1,1,1,1,1,1,1,1,1,2,2,2,2,5,5,5,5,3,3] AS lo,
     ARRAY[4,4,4,2,2,2,2,2,2,2,2,2,2,2,4,4,4,4,6,6,6,6,4,4] AS hi,
     ARRAY[3,3,3,1,1,1,1,1,1,1,1,1,1,1,2,2,2,2,5,5,5,5,3,3] AS wlo,
     ARRAY[4,4,4,2,2,2,2,2,2,2,2,2,2,2,4,4,4,4,6,6,6,6,4,4] AS whi
 ),
 clocks AS (
   SELECT
     extract(hour FROM p_at AT TIME ZONE 'America/Chicago')::integer AS h,
     extract(isodow FROM p_at AT TIME ZONE 'America/Chicago') IN (6, 7) AS wk,
     extract(isodow FROM p_at AT TIME ZONE 'America/Chicago') = 7 AS sun,
     (floor(extract(minute FROM p_at AT TIME ZONE 'America/Chicago') / 15)::integer + 1) AS step,
     extract(hour FROM (p_at - interval '1 hour') AT TIME ZONE 'America/Chicago')::integer AS ph,
     extract(isodow FROM (p_at - interval '1 hour') AT TIME ZONE 'America/Chicago') IN (6, 7) AS pwk,
     extract(isodow FROM (p_at - interval '1 hour') AT TIME ZONE 'America/Chicago') = 7 AS psun
 ),
 raw AS (
   SELECT
     c.h,
     c.wk,
     c.sun,
     c.step,
     g.lo[c.h + 1] AS wd_cur_min,
     g.hi[c.h + 1] AS wd_cur_cap,
     g.lo[((c.h + 23) % 24) + 1] AS wd_prev_min,
     g.hi[((c.h + 23) % 24) + 1] AS wd_prev_cap,
     CASE WHEN c.wk THEN g.wlo[c.h + 1] ELSE g.lo[c.h + 1] END AS cur_min,
     CASE WHEN c.sun THEN ceil(g.hi[c.h + 1] * 1.25)::integer
          WHEN c.wk THEN g.whi[c.h + 1] ELSE g.hi[c.h + 1] END AS cur_cap,
     CASE WHEN c.pwk THEN g.wlo[c.ph + 1] ELSE g.lo[c.ph + 1] END AS prev_min,
     CASE WHEN c.psun THEN ceil(g.hi[c.ph + 1] * 1.25)::integer
          WHEN c.pwk THEN g.whi[c.ph + 1] ELSE g.hi[c.ph + 1] END AS prev_cap
   FROM clocks c CROSS JOIN cfg g
 ),
 smoothed AS (
   SELECT
     r.h,
     r.wk,
     r.sun,
     CASE WHEN r.wd_cur_cap < r.wd_prev_cap
          THEN r.wd_prev_cap - round(((r.wd_prev_cap - r.wd_cur_cap)::numeric * r.step) / 4.0)::integer
          ELSE r.wd_cur_cap END AS wd_eff_cap,
     CASE WHEN r.wd_cur_min < r.wd_prev_min
          THEN r.wd_prev_min - round(((r.wd_prev_min - r.wd_cur_min)::numeric * r.step) / 4.0)::integer
          ELSE r.wd_cur_min END AS wd_eff_min,
     CASE WHEN r.cur_cap < r.prev_cap
          THEN r.prev_cap - round(((r.prev_cap - r.cur_cap)::numeric * r.step) / 4.0)::integer
          ELSE r.cur_cap END AS raw_cap,
     CASE WHEN r.cur_min < r.prev_min
          THEN r.prev_min - round(((r.prev_min - r.cur_min)::numeric * r.step) / 4.0)::integer
          ELSE r.cur_min END AS raw_min
   FROM raw r
 ),
 enforced AS (
   SELECT
     s.h,
     CASE WHEN s.sun THEN greatest(s.raw_cap, ceil(s.wd_eff_cap * 1.25)::integer)
          WHEN s.wk THEN least(s.raw_cap, floor(s.wd_eff_cap * 1.2)::integer)
          ELSE s.raw_cap END AS eff_cap,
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
REVOKE ALL ON FUNCTION public.fn_cash_hourly_table_range(timestamp with time zone) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_cash_hourly_table_range(timestamp with time zone) TO service_role;

-- The body executes before COMMIT (read-only; any error rolls the file back).
-- @probe-for: public.fn_cash_hourly_table_range
DO $probe$
DECLARE v record; r record; s record; w record; q integer;
BEGIN
  -- Named instants away from the present read the schedule exactly.
  FOR v IN SELECT * FROM (VALUES
    (timestamp '2026-12-16 15:05', 4, 2),  -- Wednesday afternoon, unchanged
    (timestamp '2026-12-16 19:05', 6, 5),  -- Wednesday evening, unchanged
    (timestamp '2026-12-19 19:05', 6, 5),  -- Saturday evening, unchanged
    (timestamp '2026-12-19 23:50', 4, 3),  -- Saturday, last quarter
    (timestamp '2026-12-20 00:05', 5, 3),  -- Sunday begins: a quarter more at once
    (timestamp '2026-12-20 11:05', 3, 1),  -- Sunday morning (weekday 2)
    (timestamp '2026-12-20 15:05', 5, 2),  -- Sunday afternoon (weekday 4)
    (timestamp '2026-12-20 19:05', 8, 5),  -- Sunday evening (weekday 6)
    (timestamp '2026-12-20 23:50', 5, 3),  -- Sunday night (weekday 4)
    (timestamp '2026-12-21 00:50', 4, 3)   -- Monday, settled back on the weekday
  ) x(at_local, cap, lo) LOOP
    SELECT * INTO r FROM public.fn_cash_hourly_table_range(v.at_local AT TIME ZONE 'America/Chicago');
    IF r.table_cap IS DISTINCT FROM v.cap OR r.target_min IS DISTINCT FROM v.lo THEN
      RAISE EXCEPTION 'probe_sunday_quarter_more_wrong:% expected %/% got %/%',
        v.at_local, v.lo, v.cap, r.target_min, r.table_cap;
    END IF;
  END LOOP;
  -- Every Sunday quarter hour is at least a quarter above the same Wednesday
  -- quarter hour, with the same minimum.
  FOR q IN 0..95 LOOP
    SELECT * INTO s FROM public.fn_cash_hourly_table_range(
      (timestamp '2026-12-20 00:05' + make_interval(mins => q * 15)) AT TIME ZONE 'America/Chicago');
    SELECT * INTO w FROM public.fn_cash_hourly_table_range(
      (timestamp '2026-12-16 00:05' + make_interval(mins => q * 15)) AT TIME ZONE 'America/Chicago');
    IF s.table_cap < ceil(w.table_cap * 1.25) OR s.table_cap > 8
       OR s.target_min IS DISTINCT FROM w.target_min THEN
      RAISE EXCEPTION 'probe_sunday_quarter_more_quarter_wrong:% sunday %/% weekday %/%',
        q, s.target_min, s.table_cap, w.target_min, w.table_cap;
    END IF;
  END LOOP;
  -- The present: a well-formed answer inside the week's range.
  SELECT * INTO r FROM public.fn_cash_hourly_table_range();
  IF r.table_cap IS NULL OR r.table_cap < 2 OR r.table_cap > 8
     OR r.target_min IS NULL OR r.target_min < 1 OR r.target_min > r.table_cap THEN
    RAISE EXCEPTION 'probe_sunday_quarter_more_live_wrong:% / %', r.target_min, r.table_cap;
  END IF;
END
$probe$;

DO $postimage$
BEGIN
  IF md5(pg_get_functiondef('public.fn_cash_hourly_table_range(timestamp with time zone)'::regprocedure)) IS DISTINCT FROM '3a825f857e8babc62564b6ae2dd322de' THEN
    RAISE EXCEPTION 'sunday_quarter_more_postimage_wrong: fn_cash_hourly_table_range';
  END IF;
END
$postimage$;

COMMIT;
