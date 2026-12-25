-- @live-proof: to_regprocedure('public.fn_cash_horse_start_unpaced_tables()') IS NOT NULL AND position('fn_cash_horse_start_unpaced_tables()' IN pg_get_functiondef('public.fn_cash_hourly_table_admissions()'::regprocedure)) > 0 AND position('fn_cash_horse_start_unpaced(t.id)' IN pg_get_functiondef('public.fn_cash_hourly_table_admissions()'::regprocedure)) = 0 AND position('fn_cash_cluster_human_demand' IN pg_get_functiondef('public.fn_cash_horse_start_unpaced(uuid,uuid)'::regprocedure)) = 0 AND md5(pg_get_functiondef('public.fn_cash_hourly_table_admissions()'::regprocedure)) = '7a88494c85343fcb454139930ce4819d' AND md5(pg_get_functiondef('public.fn_cash_horse_start_unpaced(uuid,uuid)'::regprocedure)) = '80c5bf9e9f0f79924f56d0b678ac6b25'
-- 20261218212220_horse_start_reads_the_open_floor_in_one_pass.sql
--
-- OWNER RULING (Dan 2026-12-18 11:01 Chicago), verbatim: "When a game is
-- "first started" it can be created with up to 15 horses, the 2-4 minute rule
-- is only in place when a human starts a game, and horses start...  change
-- that law and logic now." Installed by 20261218170931 (#13684, unblocked by
-- #13697). This file changes how fast the rule is read, never what it says.
--
-- WHY: 20261218170931 has the fleet's admissions read
-- (fn_cash_hourly_table_admissions) ask fn_cash_horse_start_unpaced once per
-- open table, and that function reads fn_cash_cluster_human_demand, whose
-- departure dwell scans every table its game ever had (about 20,000 Lightning
-- game tables). Measured on production 2026-12-18 13:20 CST: the admissions
-- read takes 588 ms; the per-table rule adds about 550 ms to it.
--
-- WHAT CHANGES (functions only; no table DDL, no hot lock, no money path):
--   * fn_cash_horse_start_unpaced_tables(): the same rule for the whole open
--     floor in one pass (46 ms on production for 134 tables);
--     fn_cash_hourly_table_admissions joins it instead of asking per table.
--   * fn_cash_horse_start_unpaced(table, horse): same five conditions, the
--     departure dwell read from the game's open tables (where the person who
--     just left sat) instead of every table it ever had.
--   * A probe asserts the one-table and whole-floor answers agree on every
--     open cash table. Probes stay on the open floor (production holds over a
--     million tournament tables) and never abort on wall-clock time.

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

DO $preimage$
BEGIN
  IF md5(pg_get_functiondef('public.fn_cash_hourly_table_admissions()'::regprocedure))
       IS DISTINCT FROM '4117d67aa060f3b3e54bfbebdc757e80' THEN
    RAISE EXCEPTION 'horse_start_floor_read_predecessor_changed:fn_cash_hourly_table_admissions';
  END IF;
  IF md5(pg_get_functiondef('public.fn_cash_horse_start_unpaced(uuid,uuid)'::regprocedure))
       IS DISTINCT FROM '32e95bb40278e66807f50facaa3bff0c' THEN
    RAISE EXCEPTION 'horse_start_floor_read_predecessor_changed:fn_cash_horse_start_unpaced';
  END IF;
END $preimage$;

CREATE FUNCTION public.fn_cash_horse_start_unpaced_tables()
 RETURNS TABLE(table_id uuid)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
 -- A GAME HORSES START SEATS ITS FIRST FIFTEEN AT ONCE (Dan 2026-12-18 11:01
 -- Chicago): "When a game is "first started" it can be created with up to 15
 -- horses, the 2-4 minute rule is only in place when a human starts a game,
 -- and horses start..."
 -- Every open cash table whose game (all open tables of its cluster, or the
 -- table alone outside a cluster) has no person seated, no person in its
 -- Lightning pool or cash session, no person who left one of its open tables
 -- within that table's departure dwell, no chair held for a person, and fewer
 -- than fifteen Horses seated. For those, no arrival clock applies. One pass
 -- over the open floor (status waiting, running or active), because the
 -- fleet's admissions read asks for every open table at once.
 WITH open_t AS MATERIALIZED (
   SELECT t.id, coalesce(t.cluster_id, t.id) AS gk, t.last_human_seen_at
     FROM public.tables t
    WHERE t.tournament_id IS NULL AND NOT coalesce(t.is_spins, false)
      AND NOT coalesce(t.is_deleted, false) AND coalesce(t.lifecycle, '') <> 'closed'
      AND t.status IN ('waiting', 'running', 'active')),
 seated AS MATERIALIZED (
   SELECT o.gk,
          count(*) FILTER (WHERE pr.is_horse IS DISTINCT FROM true) AS people,
          count(*) FILTER (WHERE pr.is_horse IS TRUE) AS horses
     FROM open_t o
     JOIN public.table_seats s ON s.table_id = o.id AND s.left_at IS NULL AND s.user_id IS NOT NULL
     LEFT JOIN public.profiles pr ON pr.id = s.user_id
    GROUP BY o.gk),
 elsewhere AS MATERIALIZED (
   SELECT ps.cluster_id AS gk FROM public.lightning_pool_session ps
     LEFT JOIN public.profiles p ON p.id = ps.player_id
    WHERE ps.exited_at IS NULL AND p.is_horse IS DISTINCT FROM true
   UNION
   SELECT cs.cluster_id FROM public.cash_player_session cs
     LEFT JOIN public.profiles p ON p.id = cs.player_id
    WHERE cs.closed_at IS NULL AND p.is_horse IS DISTINCT FROM true),
 dwell AS MATERIALIZED (
   SELECT DISTINCT o.gk FROM open_t o
    WHERE o.last_human_seen_at > clock_timestamp() - public.fn_cash_human_departure_dwell(o.id))
 SELECT o.id
   FROM open_t o LEFT JOIN seated x ON x.gk = o.gk
  WHERE coalesce(x.people, 0) = 0
    AND coalesce(x.horses, 0) < public.fn_cash_horse_start_limit()
    AND NOT EXISTS (SELECT 1 FROM elsewhere e WHERE e.gk = o.gk)
    AND NOT EXISTS (SELECT 1 FROM dwell d WHERE d.gk = o.gk)
    AND NOT public.fn_cash_table_holds_its_human(o.id, clock_timestamp());
$function$;
REVOKE ALL ON FUNCTION public.fn_cash_horse_start_unpaced_tables() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_cash_horse_start_unpaced_tables() TO service_role;

CREATE OR REPLACE FUNCTION public.fn_cash_horse_start_unpaced(p_table_id uuid, p_exclude uuid DEFAULT NULL::uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
 -- The rule of fn_cash_horse_start_unpaced_tables for one table, at the seat
 -- door; p_exclude (the Horse being seated) is not counted. With a person at
 -- the game, or from the sixteenth Horse, every arrival clock applies as before.
 WITH me AS (
   SELECT t.id, t.cluster_id, coalesce(t.cluster_id, t.id) AS gk FROM public.tables t
    WHERE t.id = p_table_id AND t.tournament_id IS NULL AND NOT coalesce(t.is_spins, false)),
 game AS (
   SELECT g.id, g.last_human_seen_at FROM public.tables g, me
    WHERE (g.id = me.id OR (me.cluster_id IS NOT NULL AND g.cluster_id = me.cluster_id))
      AND g.tournament_id IS NULL AND NOT coalesce(g.is_spins, false)
      AND NOT coalesce(g.is_deleted, false) AND coalesce(g.lifecycle, '') <> 'closed'
      AND g.status IN ('waiting', 'running', 'active'))
 SELECT coalesce((
   SELECT (SELECT count(*) FROM game JOIN public.table_seats s ON s.table_id = game.id
             LEFT JOIN public.profiles pr ON pr.id = s.user_id
            WHERE s.left_at IS NULL AND s.user_id IS NOT NULL AND s.user_id IS DISTINCT FROM p_exclude
              AND pr.is_horse IS DISTINCT FROM true) = 0
      AND (SELECT count(*) FROM game JOIN public.table_seats s ON s.table_id = game.id
             JOIN public.profiles pr ON pr.id = s.user_id AND pr.is_horse IS TRUE
            WHERE s.left_at IS NULL AND s.user_id IS DISTINCT FROM p_exclude)
          < public.fn_cash_horse_start_limit()
      AND NOT EXISTS (SELECT 1 FROM public.lightning_pool_session ps
                        LEFT JOIN public.profiles p ON p.id = ps.player_id
                       WHERE ps.cluster_id = me.gk AND ps.exited_at IS NULL AND p.is_horse IS DISTINCT FROM true)
      AND NOT EXISTS (SELECT 1 FROM public.cash_player_session cs
                        LEFT JOIN public.profiles p ON p.id = cs.player_id
                       WHERE cs.cluster_id = me.gk AND cs.closed_at IS NULL AND p.is_horse IS DISTINCT FROM true)
      AND NOT EXISTS (SELECT 1 FROM game
                       WHERE game.last_human_seen_at > clock_timestamp() - public.fn_cash_human_departure_dwell(game.id))
      AND NOT public.fn_cash_table_holds_its_human(me.id, clock_timestamp())
     FROM me), false);
$function$;
REVOKE ALL ON FUNCTION public.fn_cash_horse_start_unpaced(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_cash_horse_start_unpaced(uuid, uuid) TO service_role;


-- The admissions read asks the floor once.
DO $admissions$
DECLARE
  s text := pg_get_functiondef('public.fn_cash_hourly_table_admissions()'::regprocedure);
  a1 constant text := $q$ LEFT JOIN LATERAL (SELECT public.fn_cash_horse_start_unpaced(t.id) AS unpaced OFFSET 0) hs ON true$q$;
  b1 constant text := $q$ LEFT JOIN (SELECT u.table_id, true AS unpaced FROM public.fn_cash_horse_start_unpaced_tables() u) hs ON hs.table_id=t.id$q$;
  a2 constant text := $q$OR hs.unpaced)))$q$;
  b2 constant text := $q$OR coalesce(hs.unpaced,false))))$q$;
  a3 constant text := $q$OR hs.unpaced OR NOT EXISTS$q$;
  b3 constant text := $q$OR coalesce(hs.unpaced,false) OR NOT EXISTS$q$;
  a4 constant text := $q$CASE WHEN hs.unpaced THEN$q$;
  b4 constant text := $q$CASE WHEN coalesce(hs.unpaced,false) THEN$q$;
  x text;
BEGIN
  FOREACH x IN ARRAY ARRAY[a1, a2, a3, a4] LOOP
    IF (length(s) - length(replace(s, x, ''))) / length(x) <> 1 THEN
      RAISE EXCEPTION 'the admissions read: a patch anchor was not found exactly once: %', left(x, 60);
    END IF;
  END LOOP;
  EXECUTE replace(replace(replace(replace(s, a1, b1), a2, b2), a3, b3), a4, b4);
  s := pg_get_functiondef('public.fn_cash_hourly_table_admissions()'::regprocedure);
  IF position('fn_lightning_pool_prefers_another_table' IN s) = 0 OR position('fn_ca_horse_lightning_pool_full' IN s) = 0
     OR position('fn_cash_hourly_slot_plan' IN s) = 0 THEN
    RAISE EXCEPTION 'the patched admissions read lost one of its earlier rules';
  END IF;
END $admissions$;
REVOKE ALL ON FUNCTION public.fn_cash_hourly_table_admissions() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_cash_hourly_table_admissions() TO service_role;

-- @probe-for: public.fn_cash_horse_start_unpaced
-- @probe-for: public.fn_cash_horse_start_unpaced_tables
-- @probe-for: public.fn_cash_hourly_table_admissions
-- Bounded by the open floor; production holds over a million tournament tables.
-- The whole-floor answer is read ONCE and every table is compared with it. Read
-- inside the loop it was one pass per open table: 45 ms each on production for
-- 113 tables at 19:40 CST on 2026-12-18, 5 to 8 s of this file's 8 s limit.
DO $probe$
DECLARE
  r record;
  v_floor uuid[] := ARRAY(SELECT u.table_id FROM public.fn_cash_horse_start_unpaced_tables() u);
BEGIN
  IF public.fn_cash_horse_start_unpaced(gen_random_uuid()) OR public.fn_cash_horse_start_unpaced(NULL) THEN
    RAISE EXCEPTION 'probe_unknown_table_is_never_unpaced';
  END IF;
  IF public.fn_cash_horse_start_unpaced((SELECT t.id FROM public.tables t WHERE t.tournament_id IS NOT NULL LIMIT 1)) THEN
    RAISE EXCEPTION 'probe_a_tournament_table_was_unpaced';
  END IF;
  FOR r IN SELECT t.id FROM public.tables t
            WHERE t.tournament_id IS NULL AND NOT coalesce(t.is_spins, false)
              AND NOT coalesce(t.is_deleted, false) AND coalesce(t.lifecycle, '') <> 'closed'
              AND t.status IN ('waiting', 'running', 'active') LOOP
    IF public.fn_cash_horse_start_unpaced(r.id)
       IS DISTINCT FROM (r.id = ANY (v_floor)) THEN
      RAISE EXCEPTION 'probe_table_and_floor_answers_differ:%', r.id;
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM public.tables t JOIN public.table_seats s ON s.table_id = t.id
               JOIN public.profiles p ON p.id = s.user_id
              WHERE t.tournament_id IS NULL AND NOT coalesce(t.is_deleted, false)
                AND coalesce(t.lifecycle, '') <> 'closed'
                AND s.left_at IS NULL AND p.is_horse IS DISTINCT FROM true
                AND public.fn_cash_horse_start_unpaced(t.id)) THEN
    RAISE EXCEPTION 'probe_a_table_with_a_person_was_unpaced';
  END IF;
  FOR r IN SELECT a.table_id, a.max_horses FROM public.fn_cash_hourly_table_admissions() a LOOP
    IF r.max_horses IS NULL OR r.max_horses < 1 THEN
      RAISE EXCEPTION 'probe_admissions_offers_no_chair:%', r.table_id;
    END IF;
  END LOOP;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
