-- @live-proof: (SELECT table_cap FROM public.fn_cash_hourly_table_range(timestamp '2026-12-11 03:45' AT TIME ZONE 'America/Chicago')) = 2 AND (SELECT table_cap FROM public.fn_cash_hourly_table_range(timestamp '2026-12-11 11:05' AT TIME ZONE 'America/Chicago')) = 2 AND (SELECT table_cap FROM public.fn_cash_hourly_table_range(timestamp '2026-12-11 15:05' AT TIME ZONE 'America/Chicago')) = 4 AND (SELECT target_min FROM public.fn_cash_hourly_table_range(timestamp '2026-12-11 15:05' AT TIME ZONE 'America/Chicago')) = 2 AND (SELECT table_cap FROM public.fn_cash_hourly_table_range(timestamp '2026-12-11 19:05' AT TIME ZONE 'America/Chicago')) = 6 AND (SELECT target_min FROM public.fn_cash_hourly_table_range(timestamp '2026-12-11 19:05' AT TIME ZONE 'America/Chicago')) = 5 AND (SELECT table_cap FROM public.fn_cash_hourly_table_range(timestamp '2026-12-11 23:05' AT TIME ZONE 'America/Chicago')) = 4 AND (SELECT table_cap FROM public.fn_cash_hourly_table_range(timestamp '2026-12-13 19:05' AT TIME ZONE 'America/Chicago')) = 6 AND NOT has_function_privilege('anon', 'public.fn_cash_hourly_slot_plan()', 'EXECUTE')
-- 20261210164534_cash_tables_follow_the_owner_hours_and_human_tables_never_co.sql
--
-- CASH TABLES FOLLOW THE OWNER'S HOURS, AND HUMAN TABLES NEVER COUNT
-- (owner order, Dan 2026-12-10 10:40 Chicago).
--
-- Owner order: horse-only cash tables run at most 2 from 03:00 to 13:59, 2 to 4
-- from 14:00 to 17:59 and 5 to 6 from 18:00 to 21:59 Chicago; 22:00 to 02:59 is
-- unchanged at 4. "Any table a human starts only adds to this count, never
-- removes or alters": a human table is added on top and never changes the
-- other tables running, and it keeps running 30 to 60 minutes after its last
-- human leaves (fn_cash_human_departure_dwell, already enforced, unchanged).
--
-- MEASURED (Dec 9, hand_history, cash only): 8,138 cash hands, 956 with a
-- human; 03:00-13:59 dealt about 2,400 hands with no human seated.
--
-- WHAT CHANGES (four functions, zero table DDL, zero money moves):
--   * fn_cash_hourly_table_range: the four hour arrays only.
--       hi/whi 4 4 4 2 2 2 2 2 2 2 2 2 2 2 4 4 4 4 6 6 6 6 4 4
--       lo/wlo 3 3 3 1 1 1 1 1 1 1 1 1 1 1 2 2 2 2 5 5 5 5 3 3
--     The lowest cap stays 2 (the engine floor alarms are tied to it). The
--     quarter-hour step-down, the weekend 20% ceiling and every other line are
--     the live body byte for byte.
--   * fn_cash_hourly_table_capacity_census, fn_cash_hourly_slot_plan and
--     fn_cash_hourly_table_admissions: a table with a human (seated, called,
--     or inside its departure dwell) is never counted against the cap, whoever
--     started it. Before, a Horse-started table a human joined took a slot,
--     which could close another Horse-only table. Nothing else changes.
-- periodic-work: none (no new cron, trigger or loop; the same functions are
-- read by the same callers at the same rate).

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $preimage$
BEGIN
  IF md5(pg_get_functiondef('public.fn_cash_hourly_table_range(timestamp with time zone)'::regprocedure)) IS DISTINCT FROM 'c8aeb328f32e6b9a1ca8e0f6c8f883fd' THEN
    RAISE EXCEPTION 'cash_owner_hours_predecessor_changed: fn_cash_hourly_table_range';
  END IF;
  IF md5(pg_get_functiondef('public.fn_cash_hourly_table_capacity_census()'::regprocedure)) IS DISTINCT FROM '0b27fa0cd4a681aaf004c72eadccc488' THEN
    RAISE EXCEPTION 'cash_owner_hours_predecessor_changed: fn_cash_hourly_table_capacity_census';
  END IF;
  IF md5(pg_get_functiondef('public.fn_cash_hourly_slot_plan()'::regprocedure)) IS DISTINCT FROM '833226c337955438d08873406caf4acf' THEN
    RAISE EXCEPTION 'cash_owner_hours_predecessor_changed: fn_cash_hourly_slot_plan';
  END IF;
  IF md5(pg_get_functiondef('public.fn_cash_hourly_table_admissions()'::regprocedure)) IS DISTINCT FROM '8b2a79f9898b569d59ad393789b24b88' THEN
    RAISE EXCEPTION 'cash_owner_hours_predecessor_changed: fn_cash_hourly_table_admissions';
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
REVOKE ALL ON FUNCTION public.fn_cash_hourly_table_range(timestamp with time zone) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_cash_hourly_table_range(timestamp with time zone) TO service_role;

CREATE OR REPLACE FUNCTION public.fn_cash_hourly_table_capacity_census()
 RETURNS TABLE(table_id uuid, occupied bigint, humans bigint, opened_at timestamp with time zone)
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
 SELECT c.* FROM public.fn_cash_hourly_table_census() c
 LEFT JOIN public.cash_hourly_table_origins o USING(table_id)
 -- A TABLE WITH A HUMAN NEVER COUNTS (Dan 2026-12-10, 20261210164534): whoever
 -- started it, a table with a human seated or inside its 30-60 minute departure
 -- dwell is added on top of the cap and never takes a Horse-only table's slot.
 WHERE c.humans=0;
$function$;
REVOKE ALL ON FUNCTION public.fn_cash_hourly_table_capacity_census() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_cash_hourly_table_capacity_census() TO service_role;

CREATE OR REPLACE FUNCTION public.fn_cash_hourly_slot_plan()
 RETURNS TABLE(table_id uuid, game_id uuid, occupied boolean, n bigint, budget bigint, yields boolean, deep boolean, played bigint, last_played numeric, ordinal bigint, settled boolean)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
 -- THE RULED 1/2 GAMES ALWAYS RUN (Dan 2026-11-05, 20261207060332): outside
 -- 04:00-08:59 Chicago the first table of each game fn_cash_hourly_ruled_games
 -- names (Classic 1/2 No Limit Hold'em, Classic 1/2 PLO) is tier 0. It ranks
 -- ahead of every other Horse-only table, its empty table always yields, and
 -- the budget never drops below the ruled tables that are running, so neither
 -- is ever past the budget. The slots left are handed out as before.
 -- EVERY PLAYED GAME GETS A TABLE BEFORE ANY GAME GETS TWO (Dan 2026-12-05,
 -- 20261205145812). Tables rank by TIER first: ordinal within the game when
 -- humans played it in 30 days, ordinal + 1000 when not. deep = tier > 1.
 -- THE MOST PLAYED GAMES GET THE TABLES (20261129225316, hardened 20261202174000):
 -- within a tier, 7-day human play, then 30-day, then recency, then fuller
 -- seated count first. Worst is chosen from SETTLED Horse-only tables. At most
 -- the top 3 ranked dormant candidates (plus any already-opening feeder) per
 -- host receive yields = true.
 WITH census AS MATERIALIZED (
  SELECT c.table_id, c.occupied AS seated, c.humans, c.opened_at
    FROM public.fn_cash_hourly_table_census() c),
 counted AS MATERIALIZED (
  SELECT c.table_id, c.humans FROM census c
    LEFT JOIN public.cash_hourly_table_origins o USING (table_id)
   -- A TABLE WITH A HUMAN NEVER COUNTS (Dan 2026-12-10, 20261210164534).
   WHERE c.humans = 0),
 opening AS MATERIALIZED (
  SELECT tb.id, tb.cluster_id FROM public.tables tb
   WHERE tb.cluster_id IS NOT NULL AND tb.role = 'feeder' AND tb.lifecycle = 'opening'
     AND tb.status IN ('waiting', 'running', 'active') AND NOT coalesce(tb.is_deleted, false)
     AND tb.tournament_id IS NULL AND NOT coalesce(tb.is_spins, false)
     AND NOT EXISTS (SELECT 1 FROM public.table_seats ts WHERE ts.table_id = tb.id AND ts.left_at IS NULL)),
 pop AS MATERIALIZED (SELECT * FROM public.fn_cash_game_popularity_ranked()),
 ruled AS MATERIALIZED (SELECT rg.game_id FROM public.fn_cash_hourly_ruled_games() rg),
 room AS MATERIALIZED (
  SELECT r.table_cap AS cap,
         (SELECT count(*) FROM counted) AS occupied,
         (SELECT count(*) FROM opening) AS reserved,
         greatest(0, r.table_cap - (SELECT count(*) FROM counted WHERE humans > 0))::bigint AS budget
    FROM public.fn_cash_hourly_table_range() r),
 live AS MATERIALIZED (
  SELECT c.table_id, t.cluster_id AS game_id, c.seated, c.humans, c.opened_at,
         row_number() OVER (PARTITION BY coalesce(t.cluster_id, c.table_id)
                            ORDER BY (c.humans > 0) DESC, c.opened_at NULLS LAST, c.table_id) AS ordinal
    FROM census c JOIN public.tables t ON t.id = c.table_id),
 ranked AS MATERIALIZED (
  SELECT l.table_id, l.game_id, l.ordinal, l.seated, l.opened_at,
         CASE WHEN l.ordinal = 1 AND EXISTS (SELECT 1 FROM ruled rg WHERE rg.game_id = l.game_id) THEN 0
              WHEN coalesce(p.human_tables_30d, 0) > 0 THEN l.ordinal
              ELSE l.ordinal + 1000 END AS tier,
         coalesce(p.human_tables_7d, 0)::bigint AS played,
         coalesce(p.human_tables_30d, 0)::bigint AS played_30d,
         coalesce(extract(epoch FROM p.last_human_at), 0)::numeric AS last_played,
         coalesce(l.opened_at <= clock_timestamp() - public.fn_cash_hourly_table_settle(), true) AS settled
    FROM live l LEFT JOIN pop p ON p.game_id = l.game_id
   WHERE l.humans = 0 AND EXISTS (SELECT 1 FROM counted k WHERE k.table_id = l.table_id)),
 numbered AS MATERIALIZED (
  SELECT r.*, r.tier > 1 AS deep,
         row_number() OVER (ORDER BY r.tier, r.played DESC, r.played_30d DESC,
                                     r.last_played DESC, r.seated DESC,
                                     r.opened_at NULLS LAST, r.table_id) AS n
    FROM ranked r),
 worst AS MATERIALIZED (
  SELECT nb.* FROM numbered nb WHERE nb.settled ORDER BY nb.n DESC LIMIT 1),
 kept AS MATERIALIZED (
  -- The budget every door reads: never below the ruled first tables running.
  SELECT greatest(rm.budget, (SELECT count(*) FROM numbered nb WHERE nb.tier = 0))::bigint AS budget
    FROM room rm),
 candidates_raw AS MATERIALIZED (
  SELECT e.table_id, e.game_id, e.host_id, e.is_opening, e.ordinal,
         CASE WHEN e.ordinal = 1 AND EXISTS (SELECT 1 FROM ruled rg WHERE rg.game_id = e.game_id) THEN 0
              WHEN coalesce(p.human_tables_30d, 0) > 0 THEN e.ordinal
              ELSE e.ordinal + 1000 END AS tier,
         coalesce(p.human_tables_7d, 0)::bigint AS played,
         coalesce(p.human_tables_30d, 0)::bigint AS played_30d,
         coalesce(extract(epoch FROM p.last_human_at), 0)::numeric AS last_played
    FROM (SELECT tb.id AS table_id, tb.cluster_id AS game_id,
                 coalesce(cg.union_id, cg.club_id) AS host_id,
                 EXISTS (SELECT 1 FROM opening o WHERE o.id = tb.id) AS is_opening,
                 (SELECT count(*) FROM live l WHERE l.game_id = tb.cluster_id)
                 + (SELECT count(*) FROM opening o WHERE o.cluster_id = tb.cluster_id AND o.id <> tb.id)
                 + 1 AS ordinal
            FROM public.tables tb
            JOIN public.cash_games cg ON cg.id = tb.cluster_id AND coalesce(cg.enabled, false)
           WHERE tb.cluster_id IS NOT NULL AND tb.tournament_id IS NULL
             AND NOT coalesce(tb.is_spins, false) AND NOT coalesce(tb.is_template, false)
             AND NOT coalesce(tb.is_deleted, false) AND tb.status IN ('waiting', 'running')
             AND coalesce(tb.lifecycle, '') NOT IN ('closed', 'breaking')
             AND NOT EXISTS (SELECT 1 FROM census c WHERE c.table_id = tb.id)) e
    LEFT JOIN pop p ON p.game_id = e.game_id),
 candidates AS MATERIALIZED (
  SELECT cd.*, cd.tier > 1 AS deep,
         cd.tier = 0
         OR EXISTS (SELECT 1 FROM worst wt
                  WHERE ROW(wt.tier, -wt.played, -wt.played_30d, -wt.last_played)
                      > ROW(cd.tier, -cd.played, -cd.played_30d, -cd.last_played)) AS beats_worst
    FROM candidates_raw cd),
 ranked_candidates AS MATERIALIZED (
  SELECT cd.*,
         CASE WHEN cd.beats_worst THEN
           dense_rank() OVER (PARTITION BY cd.beats_worst, cd.host_id
                              ORDER BY cd.tier, cd.played DESC, cd.played_30d DESC,
                                       cd.last_played DESC, cd.ordinal, cd.game_id)
         END AS cand_rank
    FROM candidates cd)
 SELECT nb.table_id, nb.game_id, true, nb.n, kp.budget, false,
        nb.deep, nb.played, nb.last_played, nb.ordinal, nb.settled
   FROM numbered nb CROSS JOIN kept kp
 UNION ALL
 SELECT rc.table_id, rc.game_id, false, NULL::bigint, kp.budget,
        (rc.tier = 0
         OR rm.occupied + rm.reserved - CASE WHEN rc.is_opening THEN 1 ELSE 0 END <= rm.cap)
        AND rc.beats_worst
        AND (rc.is_opening OR rc.cand_rank <= 3),
        rc.deep, rc.played, rc.last_played, rc.ordinal, NULL::boolean
   FROM ranked_candidates rc CROSS JOIN room rm CROSS JOIN kept kp;
$function$;
REVOKE ALL ON FUNCTION public.fn_cash_hourly_slot_plan() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_cash_hourly_slot_plan() TO service_role;

CREATE OR REPLACE FUNCTION public.fn_cash_hourly_table_admissions()
 RETURNS TABLE(table_id uuid, allowed boolean, max_horses integer, starts_game boolean)
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
 -- Reuse materialized `floor` for `counted` instead of scanning `census` twice (incident 1e532243).
 WITH floor AS MATERIALIZED(SELECT * FROM public.fn_cash_hourly_table_census()),
 counted AS MATERIALIZED(
  SELECT c.* FROM floor c
  LEFT JOIN public.cash_hourly_table_origins o USING(table_id)
  -- A TABLE WITH A HUMAN NEVER COUNTS (Dan 2026-12-10, 20261210164534).
  WHERE c.humans=0
 ),
 -- AN OPENING FEEDER HOLDS ITS SLOT (20261123013241), as the admission counts it.
 opening AS MATERIALIZED(SELECT tb.id FROM public.tables tb
    WHERE tb.cluster_id IS NOT NULL AND tb.role='feeder' AND tb.lifecycle='opening'
      AND tb.status IN('waiting','running','active') AND NOT coalesce(tb.is_deleted,false)
      AND tb.tournament_id IS NULL AND NOT coalesce(tb.is_spins,false)
      AND NOT EXISTS(SELECT 1 FROM public.table_seats ts WHERE ts.table_id=tb.id AND ts.left_at IS NULL)),
 budget AS(SELECT table_cap cap,(SELECT count(*) FROM counted) occupied,(SELECT count(*) FROM opening) reserved,
 greatest(0,table_cap-(SELECT count(*) FROM counted WHERE humans>0)) retained
 FROM public.fn_cash_hourly_table_range()),
 -- THE MOST PLAYED GAMES GET THE TABLES (20261129225316): kept by rank, and an
 -- empty table that outranks the worst kept one may take its slot.
 plan AS MATERIALIZED(SELECT * FROM public.fn_cash_hourly_slot_plan())
 SELECT t.id,
 (NOT public.fn_cash_hourly_table_enabled() OR ((coalesce(f.humans,0)>0 OR public.fn_ca_lightning_pool_needs_ring(t.cluster_id) OR CASE WHEN f.table_id IS NULL
  THEN b.occupied+b.reserved-CASE WHEN EXISTS(SELECT 1 FROM opening o WHERE o.id=t.id) THEN 1 ELSE 0 END<b.cap
       OR coalesce(pl.yields,false)
  -- THE RULED 1/2 GAMES ALWAYS RUN (20261207060332): the plan's budget never
  -- drops below the ruled first tables running, so they keep taking Horses.
  ELSE coalesce(pl.n,0)<=greatest(b.retained,coalesce(pl.budget,0)) END)
 AND (f.table_id IS NOT NULL OR public.fn_ca_lightning_pool_needs_ring(t.cluster_id) OR NOT EXISTS(SELECT 1 FROM public.cash_hourly_table_pacing
  WHERE scope='floor' AND next_open_at>clock_timestamp()))
 AND (p.table_id IS NULL OR p.next_horse_at<=clock_timestamp())))
 -- A LIGHTNING POOL FILLS ITS FULLEST TABLE FIRST (20261201153659).
 AND NOT public.fn_lightning_pool_prefers_another_table(t.id)
 -- A LIGHTNING POOL IS SIZED TO ITS PEOPLE (20261206000259).
 AND NOT public.fn_ca_horse_lightning_pool_full(t.cluster_id),
 CASE WHEN p.table_id IS NOT NULL OR f.table_id IS NULL OR NOT EXISTS(
  SELECT 1 FROM public.table_seats s JOIN public.profiles hp ON hp.id=s.user_id
  WHERE s.table_id=t.id AND s.left_at IS NULL AND hp.is_horse) THEN 1 ELSE t.max_players END,
 f.table_id IS NULL
 FROM public.tables t CROSS JOIN budget b LEFT JOIN floor f ON f.table_id=t.id
 LEFT JOIN plan pl ON pl.table_id=t.id LEFT JOIN public.cash_hourly_table_starts p ON p.table_id=t.id
 WHERE t.tournament_id IS NULL AND NOT coalesce(t.is_spins,false)
 AND NOT coalesce(t.is_template,false) AND NOT coalesce(t.is_deleted,false)
 AND t.status IN('waiting','running') AND coalesce(t.lifecycle,'') NOT IN('closed','breaking');
$function$;
REVOKE ALL ON FUNCTION public.fn_cash_hourly_table_admissions() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_cash_hourly_table_admissions() TO service_role;

-- @probe-for: public.fn_cash_hourly_table_range
DO $probe$
BEGIN
  IF (SELECT table_cap FROM public.fn_cash_hourly_table_range(timestamp '2026-12-11 19:05' AT TIME ZONE 'America/Chicago')) <> 6
     OR (SELECT table_cap FROM public.fn_cash_hourly_table_range(timestamp '2026-12-11 11:05' AT TIME ZONE 'America/Chicago')) <> 2
     OR (SELECT table_cap FROM public.fn_cash_hourly_table_range(timestamp '2026-12-11 15:05' AT TIME ZONE 'America/Chicago')) <> 4 THEN
    RAISE EXCEPTION 'cash_owner_hours_probe_failed';
  END IF;
END
$probe$;

-- @probe-for: public.fn_cash_hourly_table_capacity_census
DO $probe$
BEGIN
  IF EXISTS (SELECT 1 FROM public.fn_cash_hourly_table_capacity_census() c WHERE c.humans > 0) THEN
    RAISE EXCEPTION 'cash_owner_hours_census_counts_a_human_table';
  END IF;
END
$probe$;

-- @probe-for: public.fn_cash_hourly_slot_plan
DO $probe$
BEGIN
  PERFORM count(*) FROM public.fn_cash_hourly_slot_plan();
END
$probe$;

-- @probe-for: public.fn_cash_hourly_table_admissions
DO $probe$
BEGIN
  PERFORM count(*) FROM public.fn_cash_hourly_table_admissions();
END
$probe$;

COMMIT;
