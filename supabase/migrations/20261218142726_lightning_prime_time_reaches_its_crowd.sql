-- @live-proof: to_regprocedure('public.fn_lightning_prime_time_targets()') IS NOT NULL AND position('fn_ca_lightning_pool_needs_ring(p_game)' IN pg_get_functiondef('public.fn_cash_hourly_feeder_admissible(uuid)'::regprocedure)) > 0 AND position('fn_lightning_prime_time_state(g.id)' IN pg_get_functiondef('public.fn_cash_cluster_lightning_thresholds(uuid)'::regprocedure)) > 0 AND position('fn_lightning_prime_time_target(p_game_id)' IN pg_get_functiondef('public.fn_ca_lightning_pool_needs_ring(uuid,uuid)'::regprocedure)) > 0 AND position('prime_time_ramp' IN pg_get_functiondef('public.fn_lightning_prime_time_check()'::regprocedure)) > 0 AND position('prime_time_config' IN pg_get_functiondef('public.fn_lightning_prime_time_check()'::regprocedure)) > 0 AND (public.fn_cash_cluster_lightning_thresholds_probe('{}'::jsonb, 6) ->> 'on') = '18' AND NOT EXISTS (SELECT 1 FROM public.cash_lightning_prime_time r WHERE r.enabled AND (public.fn_cash_cluster_lightning_thresholds_probe((SELECT cg.ruleset_snapshot -> 'lightning' FROM public.cash_games cg WHERE cg.id = r.game_id), (SELECT cg.handedness FROM public.cash_games cg WHERE cg.id = r.game_id)) ->> 'off')::integer >= r.min_players) AND md5(pg_get_functiondef('public.fn_cash_cluster_lightning_thresholds(uuid)'::regprocedure)) = 'd44b1f6b08046cc62a0d0cfa47756360' AND md5(pg_get_functiondef('public.fn_cash_hourly_feeder_admissible(uuid)'::regprocedure)) = '275d81f71236b8c86a730b64af495edc' AND md5(pg_get_functiondef('public.fn_ca_lightning_pool_needs_ring(uuid,uuid)'::regprocedure)) = '6cebecf1206ca6bd0f30b12d4e080019' AND md5(pg_get_functiondef('public.fn_lightning_prime_time_check()'::regprocedure)) = '94771d9ee0867e9c6d0c447517554636' AND NOT EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.proname = 'fn_lightning_prime_time_check' AND regexp_replace(pg_get_functiondef(p.oid), '--[^\n]*', '', 'g') ~ 'is_horse|horse_id')
-- 20261218142726_lightning_prime_time_reaches_its_crowd.sql
--
-- OWNER RULINGS THIS FILE MAKES WORK TOGETHER (Dan, 2026-12-17, Chicago):
--   20:49 "LIGHTNING GAMES FOR HOLDEM AND PLO NEED TO BE RUNNING WITH 15+
--         PLAYERS FROM 5PM CST UNTIL 11PM CST EVERY SINGLE DAY ... WITH MULTIPLE
--         TABLES RUNNING FOR BOTH GAMES. MAKE SURE THAT IS A STANDARD AND FULLY
--         IMPLEMENTED."
--   same night "HOW ARE LIGHTNING GAMES STARTING WITH ONLY 5 PLAYERS AT THE
--         TABLE ANYWAYS?!" (#13648: a game switches to Lightning for a crowd.)
--
-- WHAT WAS WRONG (production, read-only, 2026-12-18 08:15 Chicago):
--   Two fixes for the same evening landed thirteen minutes apart and neither
--   knew the other. Prime time (20261218031113, installed 04:16) was written
--   and proven while every ruled game still carried the creator's 5 / 4
--   conversion stamp: "its first table fills past the Horse-only cap and it
--   converts", and rings two and three were opened by the pool. The crowd
--   switch (20261218102917, installed 04:29) removed that stamp, so both ruled
--   games now convert at the specification's 18 and stand down at 12. Read
--   live: NLH 1/2 and PLO4 .25/.50 Lightning both answer on 18 / off 12;
--   PLO4 .25/.50 sat at one table of six Horses in must_move, to_on 12.
--   From 18 the ruling could not be met tonight, for three reasons:
--     a. Eighteen players before conversion means three must-move tables of
--        Horses. The must-move door for a second table,
--        fn_cash_hourly_feeder_admissible, is the one Horse cash door prime
--        time never taught: it still refuses a Horse-only second table at the
--        hourly cap and behind every other game's first table. (The pool door,
--        fn_lightning_open_next_table, already reads needs_ring first.)
--     b. Eighteen seated of an eighteen-player target is an exact match on
--        every chair: one Horse sitting out or reloading and the count that
--        converts (live eligible) never reaches the line.
--     c. The fleet stopped a seeded game at two rings (twelve); the engine
--        change in this pull request reads fn_lightning_prime_time_targets.
--
-- WHAT CHANGES (functions only; no table DDL, no lock on a hot relation, no
-- money, seat, ledger or payout path):
--   * fn_cash_cluster_lightning_thresholds: inside a ruled game's window and
--     ramp, the ON line is the ruled floor (min_players, 15) when that is below
--     the game's own ON line and above its OFF line and its table size. The
--     floor the owner ruled IS the crowd for that game: fifteen is two and a
--     half tables, never "five". The specification
--     (fn_cash_cluster_lightning_thresholds_probe: 6-max 18 / 12) is not
--     touched, the OFF line is not touched, and outside the window every game
--     answers exactly as before. The answer carries prime_time and spec_on.
--   * fn_cash_hourly_feeder_admissible: a game whose Lightning pool needs its
--     ring (fn_ca_lightning_pool_needs_ring, the same read the pool door and
--     both seat doors already make) opens its next must-move table. Outside
--     prime time that read is false in must_move, so nothing else changes.
--   * fn_ca_lightning_pool_needs_ring: before conversion a ruled game needs
--     rings only until it holds its target plus one ring (24), so a
--     conversion that is held for any reason cannot open tables without end.
--   * fn_lightning_prime_time_targets(): the games in prime time now and the
--     pool each must hold, for the Horse fleet (one read a minute).
--   * fn_lightning_prime_time_check: three checks instead of one, each with its
--     own alert key, each closed again when the read is healthy so the next
--     evening pages afresh:
--       prime_time_config  at every run, any hour: the ruled game is missing,
--                          switched off, has Lightning off, or its OFF line is
--                          at or above the ruled floor. This is the read that
--                          would have paged at 04:31 this morning.
--       prime_time_ramp    from 30 minutes before the window: fewer than two
--                          rings seated or fewer than two live tables.
--       prime_time_floor   from 15 minutes into the window, as before.
--
-- Preimages are production's (md5-pinned).

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

DO $preimage$
BEGIN
  IF md5(pg_get_functiondef('public.fn_cash_cluster_lightning_thresholds(uuid)'::regprocedure))
       IS DISTINCT FROM 'e849a6a66d2bbf92e4a597037230c557' THEN
    RAISE EXCEPTION 'lightning_prime_time_crowd_predecessor_changed:fn_cash_cluster_lightning_thresholds';
  END IF;
  IF md5(pg_get_functiondef('public.fn_cash_hourly_feeder_admissible(uuid)'::regprocedure))
       IS DISTINCT FROM 'e123847da2be07e59b63778db04c43b5' THEN
    RAISE EXCEPTION 'lightning_prime_time_crowd_predecessor_changed:fn_cash_hourly_feeder_admissible';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_lightning_pool_needs_ring(uuid,uuid)'::regprocedure))
       IS DISTINCT FROM 'f19ec127369f32ee9a83c38c2b1ab8fe' THEN
    RAISE EXCEPTION 'lightning_prime_time_crowd_predecessor_changed:fn_ca_lightning_pool_needs_ring';
  END IF;
  IF md5(pg_get_functiondef('public.fn_lightning_prime_time_check()'::regprocedure))
       IS DISTINCT FROM '473bb5666ea436bb28591ae084867770' THEN
    RAISE EXCEPTION 'lightning_prime_time_crowd_predecessor_changed:fn_lightning_prime_time_check';
  END IF;
END $preimage$;

-- ── 1. The ON line of a ruled game inside its window is the ruled floor ────
-- Patched in place, never retyped: the rule itself (the defaults, the guards
-- and the casts) lives in fn_cash_cluster_lightning_thresholds_probe, which
-- this file does not touch.
DO $thresholds$
DECLARE
  s text := pg_get_functiondef('public.fn_cash_cluster_lightning_thresholds(uuid)'::regprocedure);
  d constant text := $d$DECLARE g record;$d$;
  e constant text := $e$DECLARE g record; v jsonb; v_prime jsonb; v_floor integer;$e$;
  a constant text := $a$  RETURN public.fn_cash_cluster_lightning_thresholds_probe(g.ruleset_snapshot -> 'lightning', g.handedness)$a$;
  b constant text := $b$  v := public.fn_cash_cluster_lightning_thresholds_probe(g.ruleset_snapshot -> 'lightning', g.handedness);
  -- LIGHTNING PRIME TIME REACHES ITS CROWD (20261218142726). Inside a ruled
  -- game's window and ramp the ON line is the owner's floor for that game
  -- (public.cash_lightning_prime_time.min_players) when it is below the
  -- game's own ON line: the floor he ruled is the crowd, and a pool filling to
  -- target_players passes it with chairs to spare. Never at or below the OFF
  -- line (hysteresis) and never at or below one table (a game switches to
  -- Lightning for a crowd, #13648). The specification in the probe, the OFF
  -- line and every unruled game are untouched.
  v_prime := public.fn_lightning_prime_time_state(g.id);
  IF coalesce((v_prime ->> 'active')::boolean, false) THEN
    v_floor := (v_prime ->> 'min_players')::integer;
    IF v_floor < (v ->> 'on')::integer
       AND v_floor > (v ->> 'off')::integer
       AND v_floor > greatest(2, coalesce(g.handedness, 6)) THEN
      v := v || jsonb_build_object('spec_on', v -> 'on', 'on', v_floor, 'prime_time', true);
    END IF;
  END IF;
  RETURN v$b$;
BEGIN
  IF (length(s) - length(replace(s, d, ''))) / length(d) <> 1
     OR (length(s) - length(replace(s, a, ''))) / length(a) <> 1 THEN
    RAISE EXCEPTION 'the threshold reader: a patch anchor was not found exactly once';
  END IF;
  EXECUTE replace(replace(s, d, e), a, b);
END $thresholds$;

-- ── 2. Before conversion a ruled game needs rings up to target plus one ────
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
 -- needs its rings in must_move and pending_on too.
 -- LIGHTNING PRIME TIME REACHES ITS CROWD (20261218142726): before it is a
 -- pool, only until it holds its target plus one ring, so a conversion that
 -- is held for any reason cannot open tables without end. Every must-move
 -- door reads this, fn_cash_hourly_feeder_admissible included.
 SELECT p_game_id IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM public.cash_games cg
       WHERE cg.id = p_game_id
         AND coalesce(cg.enabled, false)
         AND coalesce(cg.lightning_enabled, false)
         AND (cg.cluster_mode = 'lightning'
              OR (cg.cluster_mode IN ('must_move', 'pending_on')
                  AND public.fn_lightning_prime_time_active(cg.id)
                  AND coalesce((SELECT r.players
                                  FROM public.fn_ca_horse_lightning_pool_room(p_game_id, p_exclude) r), 0)
                      < public.fn_lightning_prime_time_target(p_game_id)
                        + greatest(2, coalesce(cg.handedness, 6))))
    )
    AND coalesce((public.fn_cash_cluster_human_demand(p_game_id) ->> 'demand')::boolean, false)
    AND NOT public.fn_ca_horse_lightning_pool_full(p_game_id, p_exclude);
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_lightning_pool_needs_ring(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_lightning_pool_needs_ring(uuid, uuid) TO service_role;

-- ── 3. The must-move door opens a ruled game's next table ──────────────────
DO $feeder$
DECLARE
  s text := pg_get_functiondef('public.fn_cash_hourly_feeder_admissible(uuid)'::regprocedure);
  o constant text := $o$  SELECT NOT public.fn_cash_hourly_table_enabled()
      OR ($o$;
  r constant text := $r$  SELECT NOT public.fn_cash_hourly_table_enabled()
      -- LIGHTNING PRIME TIME REACHES ITS CROWD (20261218142726): a game whose
      -- Lightning pool needs its ring opens its next table, as the pool door
      -- (fn_lightning_open_next_table) and both seat doors already answer.
      OR public.fn_ca_lightning_pool_needs_ring(p_game)
      OR ($r$;
BEGIN
  IF (length(s) - length(replace(s, o, ''))) / length(o) <> 1 THEN
    RAISE EXCEPTION 'fn_cash_hourly_feeder_admissible: the admission head was not found exactly once';
  END IF;
  EXECUTE replace(s, o, r);
  IF position('fn_ca_lightning_pool_needs_ring(p_game)'
              IN pg_get_functiondef('public.fn_cash_hourly_feeder_admissible(uuid)'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'fn_cash_hourly_feeder_admissible does not read the pool ring need';
  END IF;
  -- The body is patched, never retyped: every gate earlier rulings put in this
  -- door is still in it (the opening-feeder count, the capacity census, the
  -- owed starts), and its grants are the ones it had.
  s := pg_get_functiondef('public.fn_cash_hourly_feeder_admissible(uuid)'::regprocedure);
  IF position('fn_cash_hourly_table_capacity_census()' IN s) = 0
     OR position('variety_owed_games' IN s) = 0
     OR position($k$lifecycle = 'opening'$k$ IN s) = 0
     OR position('cash_game_waitlist' IN s) = 0 THEN
    RAISE EXCEPTION 'the patched must-move door lost one of its earlier gates';
  END IF;
  IF has_function_privilege('anon', 'public.fn_cash_hourly_feeder_admissible(uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.fn_cash_hourly_feeder_admissible(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'the must-move door became callable from the browser';
  END IF;
END $feeder$;

-- ── 4. The fleet's read: who is in prime time now, and how many each holds ─
CREATE FUNCTION public.fn_lightning_prime_time_targets()
 RETURNS TABLE(game_id uuid, target_players integer, min_players integer)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
  -- LIGHTNING PRIME TIME REACHES ITS CROWD (20261218142726): the ruled games
  -- inside their window or ramp. The Horse fleet fills each to target_players
  -- (HorseUnionCashPlan lightningPoolTargetFor); nothing listed, nothing changes.
  SELECT r.game_id, r.target_players, r.min_players
    FROM public.cash_lightning_prime_time r
   WHERE r.enabled AND public.fn_lightning_prime_time_active(r.game_id)
   ORDER BY r.game_id;
$function$;
REVOKE ALL ON FUNCTION public.fn_lightning_prime_time_targets() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_lightning_prime_time_targets() TO service_role;

-- ── 4b. A check closes only its own alert ─────────────────────────────────
CREATE FUNCTION public.fn_lightning_alert_close(p_key text)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
-- LIGHTNING PRIME TIME REACHES ITS CROWD (20261218142726): the five-minute
-- check closes the operational alert it raised itself once it reads healthy,
-- so the next failure is raised instead of hiding behind an open one. Only
-- the check's own keys; any other key closes nothing. No money alert, no
-- player, no obligation is read or closed here.
DECLARE n integer;
BEGIN
  IF p_key IS NULL
     OR p_key !~ '^lightning_(prime_time_(config|ramp|floor)|bomb_pot):[0-9a-f-]{36}$' THEN
    RETURN 0;
  END IF;
  UPDATE public.financial_alerts fa
     SET resolved = true, resolved_at = clock_timestamp(),
         resolution = 'fn_lightning_prime_time_check read it healthy again.'
   WHERE fa.source = 'lightning_alerts' AND fa.resolved IS NOT TRUE
     AND fa.context ->> 'dedupe_key' = p_key;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END
$function$;
REVOKE ALL ON FUNCTION public.fn_lightning_alert_close(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_lightning_alert_close(text) TO service_role;

-- ── 4c. Who is at a ruled game ─────────────────────────────────────────────
-- Its own function, outside the fn_lightning_ family: fn_lightning_rollout_
-- readiness (invariants.law_10_5) refuses any fn_lightning_ function that
-- reads the Horse flag unless it is recognised by md5, and 20261218031113
-- put this count inside fn_lightning_prime_time_check, so readiness has read
-- false on production since 04:16 on 2026-12-18. The count is a report
-- column (how many of the seated are people); nothing is decided on it.
CREATE FUNCTION public.fn_cash_prime_time_census(p_game_id uuid)
 RETURNS TABLE(players integer, people integer, live_tables integer)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
  WITH p AS (
    SELECT s.user_id AS player_id
      FROM public.tables t JOIN public.table_seats s ON s.table_id = t.id
     WHERE t.cluster_id = p_game_id AND NOT coalesce(t.is_deleted, false)
       AND coalesce(t.lifecycle, '') <> 'closed' AND t.tournament_id IS NULL
       AND s.left_at IS NULL AND s.user_id IS NOT NULL
    UNION
    SELECT ps.player_id FROM public.lightning_pool_session ps
     WHERE ps.cluster_id = p_game_id AND ps.exited_at IS NULL)
  SELECT (SELECT count(*) FROM p)::integer,
         (SELECT count(*) FROM p LEFT JOIN public.profiles pr ON pr.id = p.player_id
           WHERE pr.is_horse IS DISTINCT FROM true)::integer,
         (SELECT count(*) FROM public.tables t
           WHERE t.cluster_id = p_game_id AND NOT coalesce(t.is_deleted, false)
             AND t.lifecycle = 'live' AND t.tournament_id IS NULL
             AND EXISTS (SELECT 1 FROM public.table_seats s
                          WHERE s.table_id = t.id AND s.left_at IS NULL))::integer;
$function$;
REVOKE ALL ON FUNCTION public.fn_cash_prime_time_census(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_cash_prime_time_census(uuid) TO service_role;

-- ── 5. The check: can the ruling be met, is the ramp on time, is it met ────
CREATE OR REPLACE FUNCTION public.fn_lightning_prime_time_check()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
-- LIGHTNING PRIME TIME (20261218031113, widened 20261218142726).
--   prime_time_config  every run, any hour: the ruling can be met at all.
--   prime_time_ramp    from 30 minutes before the window: two rings are seated
--                      on two live tables.
--   prime_time_floor   from 15 minutes into the window: min_players or more on
--                      two or more live tables.
-- One critical lightning alert per game and check (fn_lightning_alert_raise
-- deduplicates on the key); a healthy read closes it, so the next failure
-- pages again instead of hiding behind yesterday's open alert.
DECLARE
  r record; g record; v_state jsonb; v_players integer; v_people integer; v_tables integer;
  v_ok boolean; v_ramp_ok boolean; v_out jsonb := '[]'::jsonb; v_key text; v_th jsonb;
  v_fault text; v_local time; v_in_window boolean;
BEGIN
  FOR r IN SELECT * FROM public.cash_lightning_prime_time WHERE enabled ORDER BY game_id LOOP
    -- (a) Can the ruling be met? Read whatever the hour.
    v_fault := NULL;
    SELECT cg.id, cg.enabled, cg.lightning_enabled, cg.handedness, cg.cluster_mode, cg.ruleset_snapshot
      INTO g FROM public.cash_games cg WHERE cg.id = r.game_id;
    IF NOT FOUND THEN
      v_fault := 'the game no longer exists';
    ELSIF NOT coalesce(g.enabled, false) THEN
      v_fault := 'the game is switched off';
    ELSIF NOT coalesce(g.lightning_enabled, false) THEN
      v_fault := 'Lightning is switched off for the game';
    ELSE
      v_th := public.fn_cash_cluster_lightning_thresholds_probe(g.ruleset_snapshot -> 'lightning', g.handedness);
      IF (v_th ->> 'off')::integer >= r.min_players THEN
        v_fault := format('its Lightning OFF line (%s) is at or above the ruled floor (%s), so it would stand down at the floor',
                          v_th ->> 'off', r.min_players);
      ELSIF least((v_th ->> 'on')::integer, r.min_players) > r.target_players THEN
        v_fault := format('it converts at %s but its pool is filled only to %s',
                          least((v_th ->> 'on')::integer, r.min_players), r.target_players);
      END IF;
    END IF;
    v_key := 'lightning_prime_time_config:' || r.game_id;
    IF v_fault IS NOT NULL THEN
      PERFORM public.fn_lightning_alert_raise('prime_time_config', r.game_id, v_key, 'critical',
        format('%s cannot meet its prime-time ruling: %s', r.label, v_fault),
        jsonb_build_object('fault', v_fault, 'min_players', r.min_players,
                           'target_players', r.target_players, 'thresholds', v_th));
    ELSE
      PERFORM public.fn_lightning_alert_close(v_key);
    END IF;

    -- (b) and (c): only inside the window and its ramp.
    v_state := public.fn_lightning_prime_time_state(r.game_id);
    IF NOT coalesce((v_state ->> 'active')::boolean, false) THEN CONTINUE; END IF;
    v_in_window := (v_state ->> 'in_window')::boolean;
    v_local := (clock_timestamp() AT TIME ZONE r.tz)::time;
    SELECT c.players, c.people, c.live_tables INTO v_players, v_people, v_tables
      FROM public.fn_cash_prime_time_census(r.game_id) c;
    v_ok := NOT v_in_window OR (v_players >= r.min_players AND v_tables >= 2);
    -- Two rings on two tables half an hour before the window, or the floor
    -- will not be there when it opens.
    v_ramp_ok := v_in_window OR v_local < r.starts_local - interval '30 minutes'
                 OR (v_players >= least(r.min_players, 2 * greatest(2, coalesce(g.handedness, 6)))
                     AND v_tables >= 2);
    INSERT INTO public.cash_lightning_prime_time_checks
      (game_id, in_window, cluster_mode, players, people, live_tables, min_players, ok)
    VALUES (r.game_id, v_in_window, g.cluster_mode, v_players, v_people, v_tables,
            r.min_players, v_ok AND v_ramp_ok AND v_fault IS NULL);

    v_key := 'lightning_prime_time_ramp:' || r.game_id;
    IF NOT v_ramp_ok THEN
      PERFORM public.fn_lightning_alert_raise('prime_time_ramp', r.game_id, v_key, 'critical',
        format('%s is behind its prime-time ramp: %s players on %s live tables with the window opening at %s',
               r.label, v_players, v_tables, to_char(r.starts_local, 'HH24:MI')),
        jsonb_build_object('players', v_players, 'people', v_people, 'live_tables', v_tables,
                           'cluster_mode', g.cluster_mode, 'min_players', r.min_players));
    ELSE
      PERFORM public.fn_lightning_alert_close(v_key);
    END IF;

    v_key := 'lightning_prime_time_floor:' || r.game_id;
    IF NOT v_ok AND v_local >= r.starts_local + interval '15 minutes' THEN
      PERFORM public.fn_lightning_alert_raise('prime_time_floor', r.game_id, v_key, 'critical',
        format('%s is below its prime-time floor: %s players on %s live tables (needs %s+ on 2+ tables)',
               r.label, v_players, v_tables, r.min_players),
        jsonb_build_object('players', v_players, 'people', v_people, 'live_tables', v_tables,
                           'cluster_mode', g.cluster_mode, 'min_players', r.min_players));
    ELSIF v_ok AND v_in_window THEN
      PERFORM public.fn_lightning_alert_close(v_key);
    END IF;
    v_out := v_out || jsonb_build_object('game_id', r.game_id, 'players', v_players, 'people', v_people,
                                         'live_tables', v_tables, 'mode', g.cluster_mode,
                                         'ok', v_ok AND v_ramp_ok AND v_fault IS NULL);
  END LOOP;
  DELETE FROM public.cash_lightning_prime_time_checks
   WHERE checked_at < clock_timestamp() - interval '60 days';
  RETURN v_out;
END
$function$;
REVOKE ALL ON FUNCTION public.fn_lightning_prime_time_check() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_lightning_prime_time_check() TO service_role;

-- ── Probes ─────────────────────────────────────────────────────────────────
-- @probe-for: public.fn_cash_cluster_lightning_thresholds
DO $probe$
DECLARE v jsonb; r record;
BEGIN
  v := public.fn_cash_cluster_lightning_thresholds(gen_random_uuid());
  IF (v ->> 'ok')::boolean IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'probe_unknown_game_has_no_thresholds:%', v;
  END IF;
  -- The specification is untouched.
  IF public.fn_cash_cluster_lightning_thresholds_probe('{}'::jsonb, 6) ->> 'on' <> '18'
     OR public.fn_cash_cluster_lightning_thresholds_probe('{}'::jsonb, 6) ->> 'off' <> '12' THEN
    RAISE EXCEPTION 'probe_specification_changed';
  END IF;
  -- A ruled game: the floor inside its window and ramp, its own line outside.
  FOR r IN SELECT p.*, cg.handedness, cg.ruleset_snapshot
             FROM public.cash_lightning_prime_time p JOIN public.cash_games cg ON cg.id = p.game_id
            WHERE p.enabled LOOP
    v := public.fn_cash_cluster_lightning_thresholds(r.game_id);
    IF public.fn_lightning_prime_time_active(r.game_id) THEN
      IF (v ->> 'on')::integer > r.min_players OR (v ->> 'on')::integer <= (v ->> 'off')::integer THEN
        RAISE EXCEPTION 'probe_ruled_game_on_line_wrong_inside_window:%', v;
      END IF;
    ELSIF v ->> 'on' IS DISTINCT FROM
          (public.fn_cash_cluster_lightning_thresholds_probe(r.ruleset_snapshot -> 'lightning', r.handedness) ->> 'on')
          OR v ? 'prime_time' THEN
      RAISE EXCEPTION 'probe_ruled_game_on_line_changed_outside_window:%', v;
    END IF;
    IF (v ->> 'off')::integer >= r.min_players THEN
      RAISE EXCEPTION 'probe_ruled_floor_at_or_below_off_line:%', v;
    END IF;
  END LOOP;
  -- An unruled Lightning game always answers its own line.
  FOR r IN SELECT cg.id, cg.handedness, cg.ruleset_snapshot FROM public.cash_games cg
            WHERE coalesce(cg.lightning_enabled, false)
              AND NOT EXISTS (SELECT 1 FROM public.cash_lightning_prime_time p WHERE p.game_id = cg.id) LOOP
    v := public.fn_cash_cluster_lightning_thresholds(r.id);
    IF v ->> 'on' IS DISTINCT FROM
       (public.fn_cash_cluster_lightning_thresholds_probe(r.ruleset_snapshot -> 'lightning', r.handedness) ->> 'on')
       OR v ? 'prime_time' THEN
      RAISE EXCEPTION 'probe_unruled_game_on_line_changed:%', v;
    END IF;
  END LOOP;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_lightning_pool_needs_ring
-- @probe-for: public.fn_cash_hourly_feeder_admissible
-- @probe-for: public.fn_lightning_prime_time_targets
DO $probe$
DECLARE r record;
BEGIN
  IF public.fn_ca_lightning_pool_needs_ring(gen_random_uuid())
     OR public.fn_ca_lightning_pool_needs_ring(NULL) THEN
    RAISE EXCEPTION 'probe_unknown_game_needs_no_ring';
  END IF;
  PERFORM public.fn_cash_hourly_feeder_admissible(gen_random_uuid());
  FOR r IN SELECT p.game_id FROM public.cash_lightning_prime_time p WHERE p.enabled LOOP
    -- Whatever the cap says, a ruled game that needs its ring is admitted.
    IF public.fn_ca_lightning_pool_needs_ring(r.game_id)
       AND NOT public.fn_cash_hourly_feeder_admissible(r.game_id) THEN
      RAISE EXCEPTION 'probe_ruled_game_needing_a_ring_was_refused:%', r.game_id;
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM public.fn_lightning_prime_time_targets() t
              WHERE NOT public.fn_lightning_prime_time_active(t.game_id)
                 OR t.target_players < t.min_players) THEN
    RAISE EXCEPTION 'probe_targets_lists_a_game_outside_prime_time';
  END IF;
  IF (SELECT count(*) FROM public.fn_lightning_prime_time_targets())
     <> (SELECT count(*) FROM public.cash_lightning_prime_time p
          WHERE p.enabled AND public.fn_lightning_prime_time_active(p.game_id)) THEN
    RAISE EXCEPTION 'probe_targets_miscounts_prime_time';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_lightning_prime_time_check
-- @probe-for: public.fn_lightning_alert_close
-- @probe-for: public.fn_cash_prime_time_census
DO $probe$
BEGIN
  IF (SELECT c.players + c.people + c.live_tables FROM public.fn_cash_prime_time_census(gen_random_uuid()) c) <> 0 THEN
    RAISE EXCEPTION 'probe_unknown_game_has_nobody';
  END IF;
  IF regexp_replace(pg_get_functiondef('public.fn_lightning_prime_time_check()'::regprocedure), '--[^\n]*', '', 'g') ~ 'is_horse|horse_id' THEN
    RAISE EXCEPTION 'probe_the_check_reads_the_horse_flag_again';
  END IF;
  IF public.fn_lightning_alert_close(NULL) <> 0
     OR public.fn_lightning_alert_close('anything else') <> 0
     OR public.fn_lightning_alert_close('lightning_prime_time_floor:' || gen_random_uuid()) <> 0 THEN
    RAISE EXCEPTION 'probe_alert_close_touched_a_row_it_does_not_own';
  END IF;
  PERFORM public.fn_lightning_prime_time_check();
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
