-- @live-proof: to_regclass('public.cash_lightning_prime_time') IS NOT NULL AND to_regclass('public.cash_lightning_prime_time_checks') IS NOT NULL AND to_regprocedure('public.fn_lightning_prime_time_state(uuid,timestamp with time zone)') IS NOT NULL AND to_regprocedure('public.fn_lightning_prime_time_check()') IS NOT NULL AND position('fn_lightning_prime_time_active(p_game_id, p_now)' IN pg_get_functiondef('public.fn_cash_cluster_human_demand(uuid,timestamp with time zone)'::regprocedure)) > 0 AND position('fn_lightning_prime_time_target(p_game_id)' IN pg_get_functiondef('public.fn_ca_horse_lightning_pool_full(uuid,uuid)'::regprocedure)) > 0 AND position('fn_lightning_prime_time_active(cg.id)' IN pg_get_functiondef('public.fn_ca_lightning_pool_needs_ring(uuid,uuid)'::regprocedure)) > 0 AND position('fn_lightning_prime_time_table(c.table_id)' IN pg_get_functiondef('public.fn_cash_hourly_slot_plan()'::regprocedure)) > 0 AND position('A LIGHTNING GAME HAS NO BOMB POTS' IN pg_get_functiondef('public.fn_cash_game_floor_from_template()'::regprocedure)) > 0 AND md5(pg_get_functiondef('public.fn_lightning_horse_admit_paced(uuid,uuid,timestamp with time zone)'::regprocedure)) = 'ba5d6df55992dde8d2dce9a9295816cd' AND NOT has_function_privilege('anon', 'public.fn_lightning_prime_time_state(uuid,timestamp with time zone)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_lightning_prime_time_check()', 'EXECUTE') AND has_function_privilege('service_role', 'public.fn_lightning_prime_time_active(uuid,timestamp with time zone)', 'EXECUTE') AND (SELECT count(*) FROM public.cash_lightning_prime_time WHERE enabled) = 2 AND NOT EXISTS (SELECT 1 FROM public.cash_games g WHERE coalesce(g.lightning_enabled, false) AND g.ruleset_snapshot #>> '{bombs,enabled}' = 'true') AND md5(pg_get_functiondef('public.fn_cash_cluster_human_demand(uuid,timestamp with time zone)'::regprocedure)) = 'a3bc155e00c38c137684114f4b371300' AND md5(pg_get_functiondef('public.fn_ca_horse_lightning_pool_full(uuid,uuid)'::regprocedure)) = '12dc848a38262422f230603c985db1b8' AND md5(pg_get_functiondef('public.fn_ca_lightning_pool_needs_ring(uuid,uuid)'::regprocedure)) = 'f19ec127369f32ee9a83c38c2b1ab8fe' AND md5(pg_get_functiondef('public.fn_cash_hourly_slot_plan()'::regprocedure)) = 'e60b73c8b4d8289c5d939945561c60f4' AND md5(pg_get_functiondef('public.fn_cash_game_floor_from_template()'::regprocedure)) = '4b914d6b34c5235b4ae10e1d2ef9237e'
-- 20261218031113_lightning_prime_time_and_no_lightning_bombs.sql
--
-- TWO OWNER RULINGS, 2026-12-17 (Chicago), BINDING:
--
-- (1) 20:49 "LIGHTNING GAMES FOR HOLDEM AND PLO NEED TO BE RUNNING WITH 15+
--     PLAYERS FROM 5PM CST UNTIL 11PM CST EVERY SINGLE DAY, THEY HAVEN'T BEEN
--     RUNNING AND ABSOLULTY MUST BE WITH MULTIPLE TABLES RUNNING FOR BOTH GAMES.
--     MAKE SURE THAT IS A STANDARD AND FULLY IMPLEMENTED."
-- (2) 20:56 "ALSO LIGHTNING GAMES DO NOT HAVE BOMB POTS, SO REMOVE THIS FROM THE
--     TABLE AND FROM THE GAME FUNCTIONALITY"
--
-- WHAT WAS WRONG (production, read-only, 2026-12-18 02:50 UTC = 20:50 Chicago,
-- inside the window the owner names):
--   * Of 9 enabled Lightning games, 8 were dormant with 0 seated; PLO4 .25/.50
--     held one table of 6 Horses that never converted (would_turn_on false).
--     The owner was at NLH .50/1 with 4 players: "1 More Player Until
--     Lightning Games Start".
--   * The engine is not the gate: HorseUnionCashPlan LIGHTNING_HORSE_SEEDED
--     already lets Horses start NLH .25/.50, .50/1, 1/2 and PLO4 .25/.50, .50/1,
--     1/2 and PLO5 1/2. Three database rules refuse them:
--       a. 20261203195013 A HORSE-ONLY LIGHTNING POOL STANDS DOWN:
--          fn_cash_cluster_human_demand is both the ON gate (would_turn_on needs
--          a person present) and the OFF gate (no demand drains the pool).
--       b. 20261206000259 A LIGHTNING POOL IS SIZED TO ITS PEOPLE: a pool with
--          nobody in it holds 12 (ring x (people + 2)), never 15.
--       c. fn_ca_lightning_pool_needs_ring, the cap bypass every Horse cash door
--          reads (admissions, admit, open-next-table), needs human demand, so
--          a Horse-only Lightning table competes inside the hourly Horse-only
--          table cap (6 at 18:00-21:59 weekdays) and is drained as excess.
--   * Bombs: all 9 enabled Lightning games carried ruleset bombs
--     {enabled:true, trigger:timed_30m, boards:2, ante_bb:3}. The cause is
--     fn_cash_game_floor_from_template (BEFORE trigger on cash_games), which
--     re-stamps `bombs` from fn_cash_template_defaults on every write, and the
--     madness template (the Lightning format) defaults bombs on. The tick's
--     fn_cash_apply_ruleset then projects that onto every table, and the felt
--     showed "Bomb Pot In 24:26" on a Lightning table.
--
-- WHAT CHANGES (functions and two new tables; no live-table DDL, no lock on
-- cash_games, tables or table_seats, no money path):
--   * public.cash_lightning_prime_time: the ruling as data. One row per ruled
--     game: window 17:00-23:00 America/Chicago,
--     a 90-minute ramp before it, min_players 15 (the owner's floor), target_players 18 (three full
--     six-max rings, so the floor holds through ordinary Horse turnover).
--     Seeded with the most played No Limit and PLO Lightning games in the
--     Midway Union (30-day human tables): NLH 1/2 (16) and PLO4 .25/.50 (35).
--     No foreign key to cash_games (CLAUDE.md section 2 rule 7).
--   * fn_lightning_prime_time_state/_active/_target/_table: the clock.
--   * fn_cash_cluster_human_demand: a ruled game inside its window (and ramp)
--     has demand ('present' and 'demand' true; 'people_present' is the raw
--     person read). So it converts at its on_threshold and never drains to
--     must-move inside the window. Outside the window: byte-for-byte the old
--     answer.
--   * fn_ca_horse_lightning_pool_full: the pool is full only at
--     greatest(ring x (people + 2), target_players) inside the window.
--     fn_ca_horse_lightning_pool_room is NOT touched, so 20261206000259's
--     live-proof (target = ring x (people + 2)) still holds.
--   * fn_ca_lightning_pool_needs_ring: a ruled game inside its window needs its
--     rings in must_move and pending_on too, so its first table fills past the
--     Horse-only cap and it opens rings 2 and 3 once it is a pool.
--   * fn_cash_hourly_slot_plan: a ruled game's tables inside the window are
--     not counted against the Horse-only cap (exactly like a table with a
--     person), so they are never ranked past the budget and never drained.
--   * fn_cash_game_floor_from_template: A LIGHTNING GAME HAS NO BOMB POTS.
--     After the template is stamped, a lightning_enabled game's bombs.enabled
--     is false. Every existing Lightning game is re-stamped below and its
--     open tables re-projected through fn_cash_apply_ruleset, the same door
--     the tick uses, so the engine (BombPotScheduler reads the table row each
--     hand) and the felt stop the bomb clock. Classic games and the classic
--     madness_without_lightning profile are untouched.
--   * fn_lightning_prime_time_check + cron lightning-prime-time-check-5m:
--     every five minutes inside each window, record players, people, live
--     tables and mode in cash_lightning_prime_time_checks, and raise a
--     critical lightning alert (fn_lightning_alert_raise) after 15 minutes
--     into the window whenever a ruled game is below 15 players or 2 tables
--     (one open alert per game, deduplicated by fn_lightning_alert_raise).
--   NOT touched: fn_lightning_horse_admit_paced (md5-pinned by the Lightning
--   readiness recognition; Horses still arrive one at a time, 70-90 s apart,
--   and a fresh table takes each Horse 2-4 minutes apart (fn_cash_hourly_table_delay),
--   which is why the ramp starts at 15:30: three rings fill in about 55-65 minutes), fn_ca_horse_roster_seat_guard,
--   fn_cash_hourly_table_admissions/admit (they already read needs_ring and
--   pool_full), the engine, every person's path. Horses are players (10.5).
--
-- Preimages are production's (md5-pinned). Bodies changed by anchored
-- replacement or written in full with the old text kept where unchanged.

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

DO $preimage$
BEGIN
  IF md5(pg_get_functiondef('public.fn_cash_cluster_human_demand(uuid,timestamp with time zone)'::regprocedure))
       IS DISTINCT FROM 'c4f17f4c6116f20e7b4abb4537fd2aaf' THEN
    RAISE EXCEPTION 'lightning_prime_time_predecessor_changed:fn_cash_cluster_human_demand';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_horse_lightning_pool_full(uuid,uuid)'::regprocedure))
       IS DISTINCT FROM '665c3cd9c1f23fd475ba874ad19ec147' THEN
    RAISE EXCEPTION 'lightning_prime_time_predecessor_changed:fn_ca_horse_lightning_pool_full';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_lightning_pool_needs_ring(uuid,uuid)'::regprocedure))
       IS DISTINCT FROM 'b88e12222dba8f73b189bd14b08e0113' THEN
    RAISE EXCEPTION 'lightning_prime_time_predecessor_changed:fn_ca_lightning_pool_needs_ring';
  END IF;
  IF md5(pg_get_functiondef('public.fn_cash_hourly_slot_plan()'::regprocedure))
       IS DISTINCT FROM 'e6a582c90596958220299d85e121ef62' THEN
    RAISE EXCEPTION 'lightning_prime_time_predecessor_changed:fn_cash_hourly_slot_plan';
  END IF;
  IF md5(pg_get_functiondef('public.fn_cash_game_floor_from_template()'::regprocedure))
       IS DISTINCT FROM 'd32560044fda8e65b19a9a8cfd182c72' THEN
    RAISE EXCEPTION 'lightning_prime_time_predecessor_changed:fn_cash_game_floor_from_template';
  END IF;
END $preimage$;

-- ── 1. The ruling, as data ────────────────────────────────────────────────
CREATE TABLE public.cash_lightning_prime_time (
  game_id        uuid PRIMARY KEY,
  label          text NOT NULL,
  tz             text NOT NULL DEFAULT 'America/Chicago',
  starts_local   time NOT NULL DEFAULT '17:00',
  ends_local     time NOT NULL DEFAULT '23:00',
  ramp_minutes   integer NOT NULL DEFAULT 90 CHECK (ramp_minutes BETWEEN 0 AND 180),
  min_players    integer NOT NULL DEFAULT 15 CHECK (min_players >= 2),
  target_players integer NOT NULL DEFAULT 18,
  enabled        boolean NOT NULL DEFAULT true,
  ruled_by       text NOT NULL DEFAULT 'Dan 2026-12-17 20:49 Chicago',
  created_at     timestamptz NOT NULL DEFAULT now(),
  CHECK (target_players >= min_players),
  CHECK (ends_local > starts_local),
  CHECK (starts_local >= time '00:00' + make_interval(mins => ramp_minutes))
);
COMMENT ON TABLE public.cash_lightning_prime_time IS
  'LIGHTNING PRIME TIME (Dan 2026-12-17): each row is a Lightning game that runs with min_players+ on 2+ tables every day between starts_local and ends_local (tz). No foreign key to cash_games on purpose (CLAUDE.md section 2 rule 7).';
ALTER TABLE public.cash_lightning_prime_time ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.cash_lightning_prime_time FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.cash_lightning_prime_time TO service_role;

INSERT INTO public.cash_lightning_prime_time (game_id, label)
SELECT g.id, v.label
  FROM (VALUES ('563279fc-c09a-48a6-b487-c4f34f289095'::uuid, 'NLH 1/2 Lightning (Midway Union)'),
               ('705270cd-03c2-40d9-8749-038f741a295c'::uuid, 'PLO4 .25/.50 Lightning (Midway Union)')) v(id, label)
  JOIN public.cash_games g ON g.id = v.id;

CREATE TABLE public.cash_lightning_prime_time_checks (
  id           bigserial PRIMARY KEY,
  checked_at   timestamptz NOT NULL DEFAULT clock_timestamp(),
  game_id      uuid NOT NULL,
  in_window    boolean NOT NULL,
  cluster_mode text,
  players      integer NOT NULL,
  people       integer NOT NULL,
  live_tables  integer NOT NULL,
  min_players  integer NOT NULL,
  ok           boolean NOT NULL
);
CREATE INDEX cash_lightning_prime_time_checks_game_at
  ON public.cash_lightning_prime_time_checks (game_id, checked_at DESC);
ALTER TABLE public.cash_lightning_prime_time_checks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.cash_lightning_prime_time_checks FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON SEQUENCE public.cash_lightning_prime_time_checks_id_seq FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.cash_lightning_prime_time_checks TO service_role;

-- ── 2. The clock ──────────────────────────────────────────────────────────
CREATE FUNCTION public.fn_lightning_prime_time_state(
  p_game_id uuid, p_at timestamptz DEFAULT clock_timestamp())
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
  -- LIGHTNING PRIME TIME (Dan 2026-12-17, 20261218031113). in_window is the
  -- owner's window; active adds the ramp before it, so the floor is met at
  -- the start. Unknown or unruled game: nothing is active.
  SELECT coalesce((
    SELECT jsonb_build_object(
      'ruled', true,
      'in_window', l.t >= r.starts_local AND l.t < r.ends_local,
      'active', l.t >= r.starts_local - make_interval(mins => r.ramp_minutes) AND l.t < r.ends_local,
      'min_players', r.min_players,
      'target_players', r.target_players,
      'starts_local', r.starts_local, 'ends_local', r.ends_local, 'tz', r.tz)
      FROM public.cash_lightning_prime_time r
      CROSS JOIN LATERAL (SELECT (p_at AT TIME ZONE r.tz)::time AS t) l
     WHERE r.game_id = p_game_id AND r.enabled),
    jsonb_build_object('ruled', false, 'in_window', false, 'active', false));
$function$;

CREATE FUNCTION public.fn_lightning_prime_time_active(
  p_game_id uuid, p_at timestamptz DEFAULT clock_timestamp())
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
  SELECT coalesce((public.fn_lightning_prime_time_state(p_game_id, p_at) ->> 'active')::boolean, false);
$function$;

CREATE FUNCTION public.fn_lightning_prime_time_target(
  p_game_id uuid, p_at timestamptz DEFAULT clock_timestamp())
RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
  SELECT CASE WHEN (x.s ->> 'active')::boolean THEN (x.s ->> 'target_players')::integer ELSE 0 END
    FROM (SELECT public.fn_lightning_prime_time_state(p_game_id, p_at) AS s OFFSET 0) x;
$function$;

CREATE FUNCTION public.fn_lightning_prime_time_table(p_table_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
  SELECT coalesce((SELECT public.fn_lightning_prime_time_active(t.cluster_id)
                     FROM public.tables t
                    WHERE t.id = p_table_id AND t.cluster_id IS NOT NULL
                      AND t.tournament_id IS NULL), false);
$function$;

REVOKE ALL ON FUNCTION public.fn_lightning_prime_time_state(uuid, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_lightning_prime_time_active(uuid, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_lightning_prime_time_target(uuid, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_lightning_prime_time_table(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_lightning_prime_time_state(uuid, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_lightning_prime_time_active(uuid, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_lightning_prime_time_target(uuid, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_lightning_prime_time_table(uuid) TO service_role;

-- ── 3. Demand ─────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.fn_cash_cluster_human_demand(p_game_id uuid, p_now timestamp with time zone DEFAULT clock_timestamp())
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'public'
AS $function$
 -- A HORSE-ONLY LIGHTNING POOL STANDS DOWN (20261203195013). Human presence is
 -- the demand signal for a Lightning pool, as it is for every hourly cash door.
 -- An unknown profile counts as a person (is_horse IS DISTINCT FROM true).
 -- LIGHTNING PRIME TIME (Dan 2026-12-17, 20261218031113): a game ruled in
 -- public.cash_lightning_prime_time has demand through its window and ramp;
 -- people_present is the person read alone.
 WITH seen AS (
  SELECT
   EXISTS (SELECT 1 FROM public.tables t
            WHERE t.cluster_id = p_game_id
              AND (t.lifecycle <> 'closed' OR t.lifecycle IS NULL)
              AND NOT coalesce(t.is_deleted, false)
              AND EXISTS (SELECT 1 FROM public.table_seats s
                           LEFT JOIN public.profiles p ON p.id = s.user_id
                          WHERE s.table_id = t.id AND s.left_at IS NULL
                            AND s.user_id IS NOT NULL
                            AND p.is_horse IS DISTINCT FROM true))
   OR EXISTS (SELECT 1 FROM public.lightning_pool_session ps
               LEFT JOIN public.profiles p ON p.id = ps.player_id
              WHERE ps.cluster_id = p_game_id AND ps.exited_at IS NULL
                AND p.is_horse IS DISTINCT FROM true)
   OR EXISTS (SELECT 1 FROM public.cash_player_session cs
               LEFT JOIN public.profiles p ON p.id = cs.player_id
              WHERE cs.cluster_id = p_game_id AND cs.closed_at IS NULL
                AND p.is_horse IS DISTINCT FROM true) AS present,
   (SELECT max(t.last_human_seen_at) FROM public.tables t WHERE t.cluster_id = p_game_id) AS last_seen,
   public.fn_cash_human_departure_dwell(p_game_id) AS dwell,
   public.fn_lightning_prime_time_active(p_game_id, p_now) AS prime
 )
 SELECT jsonb_build_object(
   'present', s.present OR s.prime,
   'people_present', s.present,
   'prime_time', s.prime,
   'last_human_seen_at', s.last_seen,
   'dwell_minutes', (extract(epoch FROM s.dwell) / 60)::integer,
   'within_dwell', coalesce(s.last_seen > p_now - s.dwell, false),
   'demand', s.prime OR s.present OR coalesce(s.last_seen > p_now - s.dwell, false))
 FROM seen s;
$function$;
REVOKE ALL ON FUNCTION public.fn_cash_cluster_human_demand(uuid, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_cash_cluster_human_demand(uuid, timestamptz) TO service_role;

-- ── 4. Size ───────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.fn_ca_horse_lightning_pool_full(p_game_id uuid, p_exclude uuid DEFAULT NULL::uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
 -- A LIGHTNING POOL IS SIZED TO ITS PEOPLE (20261206000259): true when the
 -- game runs as a pool and already holds its target. False for every other
 -- game, and for an unknown one.
 -- LIGHTNING PRIME TIME (20261218031113): inside a ruled game's window the
 -- target is never below its target_players (18).
 SELECT coalesce((SELECT r.in_pool
                         AND r.players >= greatest(r.target, public.fn_lightning_prime_time_target(p_game_id))
                    FROM public.fn_ca_horse_lightning_pool_room(p_game_id, p_exclude) r), false);
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_horse_lightning_pool_full(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_horse_lightning_pool_full(uuid, uuid) TO service_role;

-- ── 5. The cap bypass ─────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.fn_ca_lightning_pool_needs_ring(p_game_id uuid, p_exclude uuid DEFAULT NULL::uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
 -- A LIGHTNING POOL IS SIZED TO ITS PEOPLE (20261206000259): true when an
 -- enabled active Lightning pool has human demand (seated/pooled person or
 -- departure dwell) and has not yet reached its target (ring x (people + 2)).
 -- LIGHTNING PRIME TIME (20261218031113): a ruled game inside its window
 -- needs its rings in must_move and pending_on too, so its first table fills
 -- past the Horse-only cap and it converts.
 SELECT p_game_id IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM public.cash_games cg
       WHERE cg.id = p_game_id
         AND coalesce(cg.enabled, false)
         AND coalesce(cg.lightning_enabled, false)
         AND (cg.cluster_mode = 'lightning'
              OR (cg.cluster_mode IN ('must_move', 'pending_on')
                  AND public.fn_lightning_prime_time_active(cg.id)))
    )
    AND coalesce((public.fn_cash_cluster_human_demand(p_game_id) ->> 'demand')::boolean, false)
    AND NOT public.fn_ca_horse_lightning_pool_full(p_game_id, p_exclude);
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_lightning_pool_needs_ring(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_lightning_pool_needs_ring(uuid, uuid) TO service_role;

-- ── 6. The hourly plan ────────────────────────────────────────────────────
DO $plan$
DECLARE
  s text;
  anchor constant text := $a$   -- A TABLE WITH A HUMAN NEVER COUNTS (Dan 2026-12-10, 20261210164534).
   WHERE c.humans = 0),$a$;
  repl constant text := $r$   -- A TABLE WITH A HUMAN NEVER COUNTS (Dan 2026-12-10, 20261210164534).
   -- LIGHTNING PRIME TIME (Dan 2026-12-17, 20261218031113): nor does a ruled
   -- Lightning game's table inside its window; it rides on top of the cap.
   WHERE c.humans = 0 AND NOT public.fn_lightning_prime_time_table(c.table_id)),$r$;
BEGIN
  s := pg_get_functiondef('public.fn_cash_hourly_slot_plan()'::regprocedure);
  IF (length(s) - length(replace(s, anchor, ''))) / length(anchor) <> 1 THEN
    RAISE EXCEPTION 'the counted clause of fn_cash_hourly_slot_plan must appear exactly once';
  END IF;
  EXECUTE replace(s, anchor, repl);
END $plan$;
REVOKE ALL ON FUNCTION public.fn_cash_hourly_slot_plan() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_cash_hourly_slot_plan() TO service_role;

-- ── 7. A Lightning game has no bomb pots ──────────────────────────────────
DO $bombs$
DECLARE
  s text;
  anchor constant text := $a$  IF NEW.variant IN ('flh','flo8') THEN
    NEW.ruleset_snapshot := NEW.ruleset_snapshot || jsonb_build_object('max_buyin_bb',NULL);
  END IF;
  RETURN NEW;$a$;
  repl constant text := $r$  IF NEW.variant IN ('flh','flo8') THEN
    NEW.ruleset_snapshot := NEW.ruleset_snapshot || jsonb_build_object('max_buyin_bb',NULL);
  END IF;

  -- A LIGHTNING GAME HAS NO BOMB POTS (Dan 2026-12-17 20:56 Chicago, 20261218031113):
  -- "LIGHTNING GAMES DO NOT HAVE BOMB POTS, SO REMOVE THIS FROM THE TABLE AND
  -- FROM THE GAME FUNCTIONALITY". The madness template is the Lightning format
  -- and stamps bombs on above; a lightning_enabled game keeps the shape and
  -- turns them off, so fn_cash_apply_ruleset and fn_cash_cluster_open_table
  -- project bomb_pot_enabled = false onto every table of the game.
  IF coalesce(NEW.lightning_enabled, false)
     AND jsonb_typeof(NEW.ruleset_snapshot -> 'bombs') = 'object' THEN
    NEW.ruleset_snapshot := jsonb_set(NEW.ruleset_snapshot, '{bombs,enabled}', 'false'::jsonb);
  END IF;
  RETURN NEW;$r$;
BEGIN
  s := pg_get_functiondef('public.fn_cash_game_floor_from_template()'::regprocedure);
  IF (length(s) - length(replace(s, anchor, ''))) / length(anchor) <> 1 THEN
    RAISE EXCEPTION 'the closing of fn_cash_game_floor_from_template must appear exactly once';
  END IF;
  EXECUTE replace(s, anchor, repl);
END $bombs$;

-- ── 8. Proof every five minutes ───────────────────────────────────────────
CREATE FUNCTION public.fn_lightning_prime_time_check()
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
-- LIGHTNING PRIME TIME (20261218031113): records each ruled game inside its
-- window and ramp, and pages (critical lightning alert) from 15 minutes into
-- the window whenever one has fewer than min_players or fewer than 2 live
-- tables. A ruled game that was switched off reads 0 players and pages too.
DECLARE
  r record; v_state jsonb; v_players integer; v_people integer; v_tables integer;
  v_mode text; v_ok boolean; v_out jsonb := '[]'::jsonb; v_key text;
BEGIN
  FOR r IN SELECT * FROM public.cash_lightning_prime_time WHERE enabled ORDER BY game_id LOOP
    v_state := public.fn_lightning_prime_time_state(r.game_id);
    IF NOT coalesce((v_state ->> 'active')::boolean, false) THEN CONTINUE; END IF;
    SELECT cg.cluster_mode INTO v_mode FROM public.cash_games cg WHERE cg.id = r.game_id;
    WITH p AS (
      SELECT s.user_id AS player_id
        FROM public.tables t JOIN public.table_seats s ON s.table_id = t.id
       WHERE t.cluster_id = r.game_id AND NOT coalesce(t.is_deleted, false)
         AND coalesce(t.lifecycle, '') <> 'closed' AND t.tournament_id IS NULL
         AND s.left_at IS NULL AND s.user_id IS NOT NULL
      UNION
      SELECT ps.player_id FROM public.lightning_pool_session ps
       WHERE ps.cluster_id = r.game_id AND ps.exited_at IS NULL)
    SELECT count(*)::integer, (count(*) FILTER (WHERE pr.is_horse IS DISTINCT FROM true))::integer
      INTO v_players, v_people
      FROM p LEFT JOIN public.profiles pr ON pr.id = p.player_id;
    SELECT count(*)::integer INTO v_tables FROM public.tables t
     WHERE t.cluster_id = r.game_id AND NOT coalesce(t.is_deleted, false)
       AND t.lifecycle = 'live' AND t.tournament_id IS NULL
       AND EXISTS (SELECT 1 FROM public.table_seats s WHERE s.table_id = t.id AND s.left_at IS NULL);
    v_ok := NOT (v_state ->> 'in_window')::boolean OR (v_players >= r.min_players AND v_tables >= 2);
    INSERT INTO public.cash_lightning_prime_time_checks
      (game_id, in_window, cluster_mode, players, people, live_tables, min_players, ok)
    VALUES (r.game_id, (v_state ->> 'in_window')::boolean, v_mode, v_players, v_people, v_tables,
            r.min_players, v_ok);
    v_key := 'lightning_prime_time_floor:' || r.game_id;
    IF NOT v_ok AND (clock_timestamp() AT TIME ZONE r.tz)::time >= r.starts_local + interval '15 minutes' THEN
      PERFORM public.fn_lightning_alert_raise('prime_time_floor', r.game_id, v_key, 'critical',
        format('%s is below its prime-time floor: %s players on %s live tables (needs %s+ on 2+ tables)',
               r.label, v_players, v_tables, r.min_players),
        jsonb_build_object('players', v_players, 'people', v_people, 'live_tables', v_tables,
                           'cluster_mode', v_mode, 'min_players', r.min_players));
    END IF;
    v_out := v_out || jsonb_build_object('game_id', r.game_id, 'players', v_players, 'people', v_people,
                                         'live_tables', v_tables, 'mode', v_mode, 'ok', v_ok);
  END LOOP;
  DELETE FROM public.cash_lightning_prime_time_checks
   WHERE checked_at < clock_timestamp() - interval '60 days';
  RETURN v_out;
END
$function$;
REVOKE ALL ON FUNCTION public.fn_lightning_prime_time_check() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_lightning_prime_time_check() TO service_role;

-- periodic-work: the owner ruled a daily 17:00-23:00 Chicago floor (15+ players on 2+ tables); this job is the proof of that ruling and the page when it is missed. It repairs nothing and moves no money: the floor itself is produced by the demand, pool and cap rules above, not by this timer.
SELECT cron.unschedule(j.jobid) FROM cron.job j WHERE j.jobname = 'lightning-prime-time-check-5m';
SELECT cron.schedule('lightning-prime-time-check-5m', '1-56/5 * * * *',
                     $cron$SELECT public.fn_lightning_prime_time_check()$cron$);

-- ── 9. Today's Lightning games lose their bombs ───────────────────────────
-- Re-stamped through the trigger above (a no-op write of the ruleset), then
-- projected onto their open tables through the tick's own door.
UPDATE public.cash_games g
   SET ruleset_snapshot = g.ruleset_snapshot
 WHERE coalesce(g.lightning_enabled, false)
   AND g.ruleset_snapshot #>> '{bombs,enabled}' = 'true';
DO $project$
DECLARE r record;
BEGIN
  FOR r IN SELECT g.id FROM public.cash_games g
            WHERE coalesce(g.lightning_enabled, false)
              AND EXISTS (SELECT 1 FROM public.tables t
                           WHERE t.cluster_id = g.id AND t.tournament_id IS NULL
                             AND coalesce(t.lifecycle, '') <> 'closed' AND NOT coalesce(t.is_deleted, false)
                             AND coalesce(t.bomb_pot_enabled, false))
            ORDER BY g.id LOOP
    PERFORM public.fn_cash_apply_ruleset(r.id);
  END LOOP;
END $project$;

-- @probe-for: public.fn_lightning_prime_time_state
DO $probe$
BEGIN
  IF (public.fn_lightning_prime_time_state(gen_random_uuid()) ->> 'active')::boolean THEN
    RAISE EXCEPTION 'probe_unruled_game_must_not_be_active';
  END IF;
  IF EXISTS (SELECT 1 FROM public.cash_lightning_prime_time r WHERE r.enabled
              AND ((public.fn_lightning_prime_time_state(r.game_id, (date '2026-12-18' + time '15:29') AT TIME ZONE r.tz) ->> 'active')::boolean
                OR NOT (public.fn_lightning_prime_time_state(r.game_id, (date '2026-12-18' + time '15:30') AT TIME ZONE r.tz) ->> 'active')::boolean
                OR (public.fn_lightning_prime_time_state(r.game_id, (date '2026-12-18' + time '16:30') AT TIME ZONE r.tz) ->> 'in_window')::boolean
                OR NOT (public.fn_lightning_prime_time_state(r.game_id, (date '2026-12-18' + time '17:00') AT TIME ZONE r.tz) ->> 'in_window')::boolean
                OR NOT (public.fn_lightning_prime_time_state(r.game_id, (date '2026-12-18' + time '22:59') AT TIME ZONE r.tz) ->> 'in_window')::boolean
                OR (public.fn_lightning_prime_time_state(r.game_id, (date '2026-12-18' + time '23:00') AT TIME ZONE r.tz) ->> 'active')::boolean)) THEN
    RAISE EXCEPTION 'probe_prime_time_window_wrong';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_lightning_prime_time_active
-- @probe-for: public.fn_lightning_prime_time_target
-- @probe-for: public.fn_lightning_prime_time_table
DO $probe$
BEGIN
  IF public.fn_lightning_prime_time_active(gen_random_uuid())
     OR public.fn_lightning_prime_time_target(gen_random_uuid()) <> 0
     OR public.fn_lightning_prime_time_table(gen_random_uuid()) THEN
    RAISE EXCEPTION 'probe_unknown_ids_must_be_inactive';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_cash_cluster_human_demand
-- @probe-for: public.fn_ca_horse_lightning_pool_full
-- @probe-for: public.fn_ca_lightning_pool_needs_ring
DO $probe$
DECLARE v jsonb;
BEGIN
  v := public.fn_cash_cluster_human_demand(gen_random_uuid());
  IF (v ->> 'prime_time')::boolean OR (v ->> 'demand')::boolean THEN
    RAISE EXCEPTION 'probe_unknown_game_has_no_demand:%', v;
  END IF;
  IF public.fn_ca_horse_lightning_pool_full(gen_random_uuid())
     OR public.fn_ca_lightning_pool_needs_ring(gen_random_uuid())
     OR public.fn_ca_lightning_pool_needs_ring(NULL) THEN
    RAISE EXCEPTION 'probe_unknown_game_needs_nothing';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_cash_hourly_slot_plan
DO $probe$
BEGIN
  PERFORM count(*) FROM public.fn_cash_hourly_slot_plan();
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_lightning_prime_time_check
DO $probe$
BEGIN
  PERFORM public.fn_lightning_prime_time_check();
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-exempt: public.fn_cash_game_floor_from_template trigger function cannot be called directly; section 9 above runs it as the real BEFORE trigger on every Lightning game and the @live-proof checks no Lightning game carries an enabled bomb

COMMIT;
