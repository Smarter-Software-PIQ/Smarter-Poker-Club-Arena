-- @live-proof: public.fn_cash_horse_start_limit() = 15 AND to_regprocedure('public.fn_cash_horse_start_unpaced(uuid,uuid)') IS NOT NULL AND position('unpaced:=public.fn_cash_horse_start_unpaced(p_table_id,p_user_id);' IN pg_get_functiondef('public.fn_cash_hourly_table_admit(uuid,uuid)'::regprocedure)) > 0 AND position('hs.unpaced' IN pg_get_functiondef('public.fn_cash_hourly_table_admissions()'::regprocedure)) > 0 AND position('IF NOT public.fn_cash_horse_start_unpaced(NEW.table_id,NEW.user_id) THEN' IN pg_get_functiondef('public.fn_ca_horse_roster_seat_guard()'::regprocedure)) > 0 AND md5(pg_get_functiondef('public.fn_cash_hourly_table_admit(uuid,uuid)'::regprocedure)) = 'd94245e40d1c48e29a55437a030e84d5' AND md5(pg_get_functiondef('public.fn_cash_hourly_table_admissions()'::regprocedure)) = '4117d67aa060f3b3e54bfbebdc757e80' AND md5(pg_get_functiondef('public.fn_ca_horse_roster_seat_guard()'::regprocedure)) = '4eded0ca95258105ccd1356770ee2062' AND md5(pg_get_functiondef('public.fn_lightning_horse_admit_paced(uuid,uuid,timestamp with time zone)'::regprocedure)) = 'ba5d6df55992dde8d2dce9a9295816cd'
-- 20261218170931_a_game_horses_start_seats_fifteen_at_once.sql
--
-- OWNER RULING (Dan 2026-12-18 11:01 Chicago), BINDING, verbatim:
--   "When a game is "first started" it can be created with up to 15 horses,
--    the 2-4 minute rule is only in place when a human starts a game, and
--    horses start...  change that law and logic now."
--
-- WHAT THE RULE WAS: every new cash table took its Horses one at a time,
-- whoever started it. Three clocks did it, all at the database seat door:
--   * the table clock (fn_cash_hourly_table_admit, cash_hourly_table_starts):
--     2-4 minutes between Horses until the table is full;
--   * the floor clock (cash_hourly_table_pacing scope 'floor'): 2-4 minutes
--     between any two new Horse-only tables on the whole floor;
--   * the Lightning clock (fn_lightning_horse_admit_paced, called from
--     fn_ca_horse_roster_seat_guard): 70-90 seconds between Horses into any
--     Lightning game.
-- and fn_cash_hourly_table_admissions told the fleet "one chair" for every
-- table that was empty or building.
--
-- WHAT IT IS NOW: those clocks are for a game a person is at. A game Horses
-- start (nobody at any of its tables, nobody within the departure dwell or
-- holding a chair) takes its first fifteen Horses with no clock at all;
-- fn_cash_horse_start_unpaced answers, fn_cash_horse_start_limit holds the 15.
-- From the sixteenth Horse, or the moment a person sits, every clock applies
-- exactly as before. NOT touched: the Horse-only table cap and slot plan, the
-- roster and stake policy, pool sizing, a called name's place, the fleet's
-- own one-Horse-at-a-time arrival beside a seated person, and
-- fn_lightning_horse_admit_paced itself (md5-pinned by the Lightning
-- readiness recognition; it is simply not called for an unpaced start).
--
-- The three doors are patched in place against production's bodies
-- (md5-pinned), never retyped.

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

DO $preimage$
BEGIN
  IF md5(pg_get_functiondef('public.fn_cash_hourly_table_admit(uuid,uuid)'::regprocedure))
       IS DISTINCT FROM 'eb270ab19188b426676a64fc7c98c289' THEN
    RAISE EXCEPTION 'horse_start_unpaced_predecessor_changed:fn_cash_hourly_table_admit';
  END IF;
  IF md5(pg_get_functiondef('public.fn_cash_hourly_table_admissions()'::regprocedure))
       IS DISTINCT FROM 'babd41b82c053d2304ecc2a28874146a' THEN
    RAISE EXCEPTION 'horse_start_unpaced_predecessor_changed:fn_cash_hourly_table_admissions';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_horse_roster_seat_guard()'::regprocedure))
       IS DISTINCT FROM 'fe8a0b8f7d2f4014a4738f0596cbbc60' THEN
    RAISE EXCEPTION 'horse_start_unpaced_predecessor_changed:fn_ca_horse_roster_seat_guard';
  END IF;
END $preimage$;

-- ── 1. The rule, in one place ──────────────────────────────────────────────
CREATE FUNCTION public.fn_cash_horse_start_limit()
 RETURNS integer
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'pg_catalog'
AS $function$
  -- Dan 2026-12-18 11:01 Chicago: "IT CAN BE CREATED WITH UP TO 15 HORSES".
  SELECT 15;
$function$;
REVOKE ALL ON FUNCTION public.fn_cash_horse_start_limit() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_cash_horse_start_limit() TO service_role;

CREATE FUNCTION public.fn_cash_horse_start_unpaced(p_table_id uuid, p_exclude uuid DEFAULT NULL::uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
 -- A GAME HORSES START SEATS ITS FIRST FIFTEEN AT ONCE (Dan 2026-12-18 11:01
 -- Chicago): "When a game is 'first started' it can be created with up to 15
 -- horses, the 2-4 minute rule is only in place when a human starts a game,
 -- and horses start..."
 -- True for a cash table whose game (every open table of its cluster, or the
 -- table alone outside a cluster) has no person at it, none within the
 -- departure dwell or holding a chair, and fewer than fifteen Horses seated
 -- (p_exclude, the Horse being seated, is not counted). Then no arrival clock
 -- applies: not the 2-4 minute table clock, not the floor start clock, not the
 -- 70-90 second Lightning clock. With a person at the game, or from the
 -- sixteenth Horse, every clock applies exactly as before. The table cap, the
 -- roster, bankroll, schedules and pool sizing are not touched.
 SELECT coalesce((
   SELECT x.people = 0
      AND x.horses < public.fn_cash_horse_start_limit()
      AND NOT public.fn_cash_table_holds_its_human(t.id, clock_timestamp())
      AND (t.cluster_id IS NULL
           OR NOT coalesce((d.j ->> 'people_present')::boolean, false)
              AND NOT coalesce((d.j ->> 'within_dwell')::boolean, false))
     FROM public.tables t
     LEFT JOIN LATERAL (
       SELECT public.fn_cash_cluster_human_demand(t.cluster_id) AS j
        WHERE t.cluster_id IS NOT NULL OFFSET 0) d ON true
     CROSS JOIN LATERAL (
       SELECT count(*) FILTER (WHERE pr.is_horse IS DISTINCT FROM true) AS people,
              count(*) FILTER (WHERE pr.is_horse IS TRUE) AS horses
         FROM public.tables g
         JOIN public.table_seats s ON s.table_id = g.id
         LEFT JOIN public.profiles pr ON pr.id = s.user_id
        WHERE (g.id = t.id OR (t.cluster_id IS NOT NULL AND g.cluster_id = t.cluster_id))
          AND NOT coalesce(g.is_deleted, false) AND coalesce(g.lifecycle, '') <> 'closed'
          AND g.tournament_id IS NULL
          AND s.left_at IS NULL AND s.user_id IS NOT NULL
          AND s.user_id IS DISTINCT FROM p_exclude) x
    WHERE t.id = p_table_id AND t.tournament_id IS NULL
      AND NOT coalesce(t.is_spins, false)), false);
$function$;
REVOKE ALL ON FUNCTION public.fn_cash_horse_start_unpaced(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_cash_horse_start_unpaced(uuid, uuid) TO service_role;

-- ── 2. The seat door: no table clock and no floor clock for such a start ───
DO $admit$
DECLARE
  s text := pg_get_functiondef('public.fn_cash_hourly_table_admit(uuid,uuid)'::regprocedure);
  a1 constant text := $q$ called boolean; own_seating boolean; reserved integer:=0;$q$;
  b1 constant text := $q$ called boolean; own_seating boolean; reserved integer:=0; unpaced boolean;$q$;
  a2 constant text := $q$ own_seating:=coalesce(funded_move,false) OR called;$q$;
  b2 constant text := $q$ own_seating:=coalesce(funded_move,false) OR called;
 -- A GAME HORSES START SEATS ITS FIRST FIFTEEN AT ONCE (Dan 2026-12-18,
 -- 20261218170931): the 2-4 minute rule is only in place when a person
 -- starts a game. See fn_cash_horse_start_unpaced.
 unpaced:=public.fn_cash_horse_start_unpaced(p_table_id,p_user_id);$q$;
  a3 constant text := $q$   IF NOT (own_seating AND t.cluster_id IS NOT NULL AND t.role='feeder')$q$;
  b3 constant text := $q$   IF NOT unpaced AND NOT (own_seating AND t.cluster_id IS NOT NULL AND t.role='feeder')$q$;
  a4 constant text := $q$    WHERE scope='floor';$q$;
  b4 constant text := $q$    WHERE scope='floor' AND NOT unpaced;$q$;
  a5 constant text := $q$ IF empty OR NOT EXISTS(SELECT 1 FROM public.table_seats s JOIN public.profiles p ON p.id=s.user_id$q$;
  b5 constant text := $q$ IF NOT unpaced AND (empty OR NOT EXISTS(SELECT 1 FROM public.table_seats s JOIN public.profiles p ON p.id=s.user_id$q$;
  a6 constant text := $q$                        WHERE s.table_id=p_table_id AND s.left_at IS NULL AND p.is_horse) THEN
  INSERT INTO public.cash_hourly_table_starts$q$;
  b6 constant text := $q$                        WHERE s.table_id=p_table_id AND s.left_at IS NULL AND p.is_horse)) THEN
  INSERT INTO public.cash_hourly_table_starts$q$;
  a7 constant text := $q$ IF FOUND THEN
  IF pace.next_horse_at>now_at AND NOT own_seating THEN$q$;
  b7 constant text := $q$ IF FOUND AND NOT unpaced THEN
  IF pace.next_horse_at>now_at AND NOT own_seating THEN$q$;
  x text;
BEGIN
  FOREACH x IN ARRAY ARRAY[a1, a2, a3, a4, a5, a6, a7] LOOP
    IF (length(s) - length(replace(s, x, ''))) / length(x) <> 1 THEN
      RAISE EXCEPTION 'the seat door: a patch anchor was not found exactly once: %', left(x, 60);
    END IF;
  END LOOP;
  s := replace(replace(replace(replace(replace(replace(replace(s, a1, b1), a2, b2), a3, b3), a4, b4), a5, b5), a6, b6), a7, b7);
  EXECUTE s;
END $admit$;

-- ── 3. What the fleet is told: the whole table, not one chair ──────────────
DO $admissions$
DECLARE
  s text := pg_get_functiondef('public.fn_cash_hourly_table_admissions()'::regprocedure);
  a1 constant text := $q$ AND (p.table_id IS NULL OR p.next_horse_at<=clock_timestamp())))$q$;
  b1 constant text := $q$ AND (p.table_id IS NULL OR p.next_horse_at<=clock_timestamp() OR hs.unpaced)))$q$;
  a2 constant text := $q$ AND (f.table_id IS NOT NULL OR public.fn_ca_lightning_pool_needs_ring(t.cluster_id) OR NOT EXISTS(SELECT 1 FROM public.cash_hourly_table_pacing$q$;
  b2 constant text := $q$ AND (f.table_id IS NOT NULL OR public.fn_ca_lightning_pool_needs_ring(t.cluster_id) OR hs.unpaced OR NOT EXISTS(SELECT 1 FROM public.cash_hourly_table_pacing$q$;
  a3 constant text := $q$ CASE WHEN p.table_id IS NOT NULL OR f.table_id IS NULL OR NOT EXISTS($q$;
  b3 constant text := $q$ -- A GAME HORSES START SEATS ITS FIRST FIFTEEN AT ONCE (20261218170931).
 CASE WHEN hs.unpaced THEN t.max_players WHEN p.table_id IS NOT NULL OR f.table_id IS NULL OR NOT EXISTS($q$;
  a4 constant text := $q$ LEFT JOIN plan pl ON pl.table_id=t.id LEFT JOIN public.cash_hourly_table_starts p ON p.table_id=t.id$q$;
  b4 constant text := $q$ LEFT JOIN plan pl ON pl.table_id=t.id LEFT JOIN public.cash_hourly_table_starts p ON p.table_id=t.id
 LEFT JOIN LATERAL (SELECT public.fn_cash_horse_start_unpaced(t.id) AS unpaced OFFSET 0) hs ON true$q$;
  x text;
BEGIN
  FOREACH x IN ARRAY ARRAY[a1, a2, a3, a4] LOOP
    IF (length(s) - length(replace(s, x, ''))) / length(x) <> 1 THEN
      RAISE EXCEPTION 'the admissions read: a patch anchor was not found exactly once: %', left(x, 60);
    END IF;
  END LOOP;
  s := replace(replace(replace(replace(s, a1, b1), a2, b2), a3, b3), a4, b4);
  EXECUTE s;
END $admissions$;

-- ── 4. The Lightning arrival clock is for a pool a person is in ────────────
DO $guard$
DECLARE
  s text := pg_get_functiondef('public.fn_ca_horse_roster_seat_guard()'::regprocedure);
  a1 constant text := $q$    PERFORM public.fn_lightning_horse_admit_paced(NEW.table_id,NEW.user_id,clock_timestamp());$q$;
  b1 constant text := $q$    -- A GAME HORSES START SEATS ITS FIRST FIFTEEN AT ONCE (20261218170931):
    -- the one-at-a-time clock starts with a person, or at the sixteenth Horse.
    IF NOT public.fn_cash_horse_start_unpaced(NEW.table_id,NEW.user_id) THEN
      PERFORM public.fn_lightning_horse_admit_paced(NEW.table_id,NEW.user_id,clock_timestamp());
    END IF;$q$;
BEGIN
  IF (length(s) - length(replace(s, a1, ''))) / length(a1) <> 1 THEN
    RAISE EXCEPTION 'the roster seat guard: the Lightning pace call was not found exactly once';
  END IF;
  EXECUTE replace(s, a1, b1);
END $guard$;

DO $kept$
DECLARE s text;
BEGIN
  -- Patched, never retyped: the doors keep what earlier rulings put in them.
  s := pg_get_functiondef('public.fn_cash_hourly_table_admit(uuid,uuid)'::regprocedure);
  IF position('cash_hourly_table_cap_reached' IN s) = 0 OR position('cash_hourly_horse_arrival_paced' IN s) = 0
     OR position('cash_hourly_table_start_paced' IN s) = 0 OR position('fn_lightning_pool_prefers_another_table' IN s) = 0 THEN
    RAISE EXCEPTION 'the patched seat door lost one of its earlier rules';
  END IF;
  s := pg_get_functiondef('public.fn_ca_horse_roster_seat_guard()'::regprocedure);
  IF position('fn_lightning_horse_admit_paced' IN s) = 0 OR position('fn_ca_horse_lightning_pool_full' IN s) = 0
     OR position('horse_not_on_cash_roster' IN s) = 0 THEN
    RAISE EXCEPTION 'the patched roster guard lost one of its earlier rules';
  END IF;
  IF has_function_privilege('anon', 'public.fn_cash_hourly_table_admit(uuid,uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.fn_cash_hourly_table_admissions()', 'EXECUTE') THEN
    RAISE EXCEPTION 'a cash door became callable from the browser';
  END IF;
END $kept$;

-- @probe-for: public.fn_cash_horse_start_limit
-- @probe-for: public.fn_cash_horse_start_unpaced
-- @probe-for: public.fn_cash_hourly_table_admissions
DO $probe$
DECLARE r record;
BEGIN
  IF public.fn_cash_horse_start_limit() <> 15 THEN
    RAISE EXCEPTION 'probe_the_start_limit_is_fifteen';
  END IF;
  IF public.fn_cash_horse_start_unpaced(gen_random_uuid()) OR public.fn_cash_horse_start_unpaced(NULL) THEN
    RAISE EXCEPTION 'probe_unknown_table_is_never_unpaced';
  END IF;
  -- A table with a person seated is never unpaced; a tournament table never.
  IF EXISTS (SELECT 1 FROM public.table_seats s JOIN public.profiles p ON p.id = s.user_id
              WHERE s.left_at IS NULL AND p.is_horse IS DISTINCT FROM true
                AND public.fn_cash_horse_start_unpaced(s.table_id)) THEN
    RAISE EXCEPTION 'probe_a_table_with_a_person_was_unpaced';
  END IF;
  -- Twenty tournament tables, not every one: production holds 1,125,958, the
  -- answer is false for each, so the unbounded EXISTS never found a row to stop
  -- at and timed the install out twice (2026-12-18 13:16 and 13:17 Chicago).
  IF EXISTS (SELECT 1 FROM (SELECT x.id FROM public.tables x WHERE x.tournament_id IS NOT NULL LIMIT 20) t
              WHERE public.fn_cash_horse_start_unpaced(t.id)) THEN
    RAISE EXCEPTION 'probe_a_tournament_table_was_unpaced';
  END IF;
  -- The fleet's read still answers for every open cash table, and offers the
  -- whole table only where the start is unpaced.
  FOR r IN SELECT a.table_id, a.max_horses FROM public.fn_cash_hourly_table_admissions() a LOOP
    IF r.max_horses IS NULL OR r.max_horses < 1 THEN
      RAISE EXCEPTION 'probe_admissions_offers_no_chair:%', r.table_id;
    END IF;
  END LOOP;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-exempt: public.fn_cash_hourly_table_admit raises its admission refusals by design and is exercised only through the seat guard trigger on a real seat insert, which a migration must not make; the $kept$ block above re-reads the installed body, and the body is compiled when it is created
-- @probe-exempt: public.fn_ca_horse_roster_seat_guard trigger function cannot be called directly; the $kept$ block above re-reads the installed body

COMMIT;
