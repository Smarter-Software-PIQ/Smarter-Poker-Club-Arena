-- @live-proof: md5(pg_get_functiondef('public.fn_lightning_prime_time_state(uuid,timestamp with time zone)'::regprocedure)) = 'e240f1b799c08d11dc645d601f9348bf' AND md5(pg_get_functiondef('public.fn_lightning_prime_time_target(uuid,timestamp with time zone)'::regprocedure)) = 'c36e7aed072b4e475e04fdc97bad43ce' AND md5(pg_get_functiondef('public.fn_lightning_prime_time_targets()'::regprocedure)) = 'f44f8b22dc6a8b0ccf0865c083e7c90b' AND md5(pg_get_functiondef('public.fn_lightning_prime_time_table(uuid)'::regprocedure)) = 'b63ea8194e5faff8c4e6e0c22b7c5053' AND md5(pg_get_functiondef('public.fn_lightning_prime_time_check()'::regprocedure)) = '4ffb9694ee76e089f92be2d21c415629' AND position('lightning_bomb_pot' IN pg_get_functiondef('public.fn_lightning_prime_time_check()'::regprocedure)) > 0 AND (SELECT count(*) FROM public.cash_lightning_prime_time r WHERE r.enabled AND r.ramp_minutes = 30 AND r.taper_minutes = 30 AND r.peak_target_players = 22 AND r.peak_starts_local = '19:00' AND r.peak_ends_local = '22:00') = 2 AND public.fn_lightning_prime_time_target('563279fc-c09a-48a6-b487-c4f34f289095', '2026-12-19 16:29:00-06') = 0 AND (NOT EXISTS (SELECT 1 FROM public.cash_lightning_prime_time r WHERE r.game_id = '563279fc-c09a-48a6-b487-c4f34f289095'::uuid AND r.enabled) OR (public.fn_lightning_prime_time_target('563279fc-c09a-48a6-b487-c4f34f289095', '2026-12-19 16:30:00-06') = 18 AND public.fn_lightning_prime_time_target('563279fc-c09a-48a6-b487-c4f34f289095', '2026-12-19 20:00:00-06') = 22)) AND (NOT EXISTS (SELECT 1 FROM public.cash_lightning_prime_time r WHERE r.game_id = '705270cd-03c2-40d9-8749-038f741a295c'::uuid AND r.enabled) OR public.fn_lightning_prime_time_target('705270cd-03c2-40d9-8749-038f741a295c', '2026-12-19 23:10:00-06') = 16) AND NOT public.fn_lightning_prime_time_active('705270cd-03c2-40d9-8749-038f741a295c', '2026-12-19 23:10:00-06') AND public.fn_lightning_prime_time_target('705270cd-03c2-40d9-8749-038f741a295c', '2026-12-19 23:30:00-06') = 0
-- 20261219005135_lightning_prime_time_peak_ramp_and_taper.sql
--
-- OWNER RULING THIS FILE SERVES (Dan 2026-12-17 20:49 Chicago): "LIGHTNING
-- GAMES FOR HOLDEM AND PLO NEED TO BE RUNNING WITH 15+ PLAYERS FROM 5PM CST
-- UNTIL 11PM CST EVERY SINGLE DAY ... WITH MULTIPLE TABLES RUNNING FOR BOTH
-- GAMES." Owner 2026-12-18 18:21 CST to this lane: decide, build, test, harden.
--
-- MEASURED ON PRODUCTION (read-only, 2026-12-18, Chicago time):
--   * Waits. idle_to_match p95 (alert ceiling 5 s), median of the per-minute
--     values: NLH 1/2 6.5-8.5 s at 16-18 players, PLO4 .25/.50 4.8-5.0 s at
--     15-17; the 5 s line was crossed in 24-52 of 60 minutes an hour. The
--     NLH half is mostly a matcher stall fixed in the engine (a horse's top-up
--     asked while it is already in its next hand; PR "a horse tops up only at
--     its own boundary"). The rest is pool size: the pool sat at 15-17 of its
--     18, and below 18 a folder waits for four others to come free. More
--     players in the busiest hours shortens that wait directly (recorded on
--     705270cd: 4.6 s with 17 in the pool, 2.6 s with 41).
--   * Ramp. The 90-minute ramp opened at 15:30. NLH 1/2 went 1 -> 8 players
--     15:31-16:11 one paced Horse at a time, then 8 -> 17 in five minutes once
--     20261218170931 (a Horse-started game seats without the door's arrival
--     clocks) was installed at 16:10, with the engine WITHOUT #13695 serving
--     (7f6294f9). So the remaining fill takes minutes whichever engine serves:
--     a 30-minute ramp from 16:30 is enough, and 15:30-16:30 no longer spends
--     an hour of Horses on an empty evening.
--   * Close. At 23:00 a ruled game dropped out of prime time all at once:
--     its tables went back under the hourly Horse-only cap (a yielding table),
--     every exit the refill lane holds during prime time was released in the
--     same minute, and its pool target fell from 18 to 12.
--
-- WHAT CHANGES. One source of truth stays one: public.cash_lightning_prime_time
-- holds every number, fn_lightning_prime_time_state turns it into the answer
-- for a moment, and every reader (the Horse fleet through
-- fn_lightning_prime_time_targets, the seat doors through
-- fn_lightning_prime_time_target, the cap through fn_lightning_prime_time_table,
-- the five-minute check) reads that answer. No second constant anywhere.
--   1. PEAK. New columns peak_starts_local / peak_ends_local /
--      peak_target_players. The two ruled games hold 22 from 19:00 to 22:00
--      (18 the rest of the window). Never above 24: the matcher deals a
--      four-handed table only while the pool is at most 24 (thin pool, 20261110).
--   2. RAMP 16:30. ramp_minutes 90 -> 30. The ramp alert now fires from 15
--      minutes into the ramp (16:45) instead of a fixed 30 minutes before the
--      window, so it can never page at the very minute the ramp opens.
--   3. TAPER 23:00-23:30. New column taper_minutes (30). For half an hour
--      after the window the game is listed as TAPERING: its pool target and
--      floor step down from the window's 18 towards two rings (12 for 6-max)
--      one player a step, its tables stay off the Horse-only cap (so none is
--      chosen to yield while hands are running), the refill lane's held exits
--      are let go a step at a time, and nobody is ever removed: the fleet
--      only raises seat targets and a Horse leaves between hands. 'active'
--      (ramp + window) keeps its meaning, so the conversion line, demand and
--      the floor check return to normal at 23:00 exactly as before.
--
-- NOT CHANGED: min_players (15), target_players (18), the window 17:00-23:00,
-- the thresholds, the doors, any seat, money or departure path. No is_horse
-- read. Every function is patched in place under an md5 pin of production's
-- body; the post-images are declared on the live-proof line.

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

DO $preimage$
BEGIN
  IF md5(pg_get_functiondef('public.fn_lightning_prime_time_state(uuid,timestamp with time zone)'::regprocedure))
       IS DISTINCT FROM '88db1a184bab85cb1260096d55dbd010' THEN
    RAISE EXCEPTION 'lightning_prime_time_peak_predecessor_changed:fn_lightning_prime_time_state';
  END IF;
  IF md5(pg_get_functiondef('public.fn_lightning_prime_time_target(uuid,timestamp with time zone)'::regprocedure))
       IS DISTINCT FROM '81f7ac126e8a1892e518d5ccd61c6a74' THEN
    RAISE EXCEPTION 'lightning_prime_time_peak_predecessor_changed:fn_lightning_prime_time_target';
  END IF;
  IF md5(pg_get_functiondef('public.fn_lightning_prime_time_targets()'::regprocedure))
       IS DISTINCT FROM 'c047c8e26992b6a407e73931cdf0c1ec' THEN
    RAISE EXCEPTION 'lightning_prime_time_peak_predecessor_changed:fn_lightning_prime_time_targets';
  END IF;
  IF md5(pg_get_functiondef('public.fn_lightning_prime_time_table(uuid)'::regprocedure))
       IS DISTINCT FROM 'f68a0076a961eb602699bf71ffa68746' THEN
    RAISE EXCEPTION 'lightning_prime_time_peak_predecessor_changed:fn_lightning_prime_time_table';
  END IF;
  IF md5(pg_get_functiondef('public.fn_lightning_prime_time_check()'::regprocedure))
       IS DISTINCT FROM '51e5ebccd6a71c7921d85b384df7e300' THEN
    RAISE EXCEPTION 'lightning_prime_time_peak_predecessor_changed:fn_lightning_prime_time_check';
  END IF;
END
$preimage$;

-- 1 + 3. The numbers, on the ruling's own row.
ALTER TABLE public.cash_lightning_prime_time
  ADD COLUMN IF NOT EXISTS peak_starts_local time,
  ADD COLUMN IF NOT EXISTS peak_ends_local time,
  ADD COLUMN IF NOT EXISTS peak_target_players integer,
  ADD COLUMN IF NOT EXISTS taper_minutes integer NOT NULL DEFAULT 0;

ALTER TABLE public.cash_lightning_prime_time
  DROP CONSTRAINT IF EXISTS cash_lightning_prime_time_peak_check;
ALTER TABLE public.cash_lightning_prime_time
  ADD CONSTRAINT cash_lightning_prime_time_peak_check CHECK (
    (peak_starts_local IS NULL) = (peak_ends_local IS NULL)
    AND (peak_starts_local IS NULL) = (peak_target_players IS NULL)
    AND (peak_starts_local IS NULL
         OR (peak_starts_local >= starts_local AND peak_ends_local <= ends_local
             AND peak_ends_local > peak_starts_local
             -- a peak only raises the pool, and never past the thin-pool line
             -- (the matcher deals four-handed only while the pool is at most 24)
             AND peak_target_players >= target_players AND peak_target_players <= 24))) NOT VALID;
ALTER TABLE public.cash_lightning_prime_time
  VALIDATE CONSTRAINT cash_lightning_prime_time_peak_check;

ALTER TABLE public.cash_lightning_prime_time
  DROP CONSTRAINT IF EXISTS cash_lightning_prime_time_taper_check;
ALTER TABLE public.cash_lightning_prime_time
  ADD CONSTRAINT cash_lightning_prime_time_taper_check CHECK (
    taper_minutes BETWEEN 0 AND 60
    -- the taper ends by midnight, so one local day holds the whole evening
    AND (ends_local - '00:00:00'::time) + make_interval(mins => taper_minutes) <= interval '24 hours') NOT VALID;
ALTER TABLE public.cash_lightning_prime_time
  VALIDATE CONSTRAINT cash_lightning_prime_time_taper_check;

COMMENT ON COLUMN public.cash_lightning_prime_time.peak_target_players IS
  'Pool target between peak_starts_local and peak_ends_local (inside the window); target_players the rest of it. 20261219005135.';
COMMENT ON COLUMN public.cash_lightning_prime_time.taper_minutes IS
  'Minutes after ends_local in which the pool target and floor step down to two rings and the tables stay off the Horse-only cap. 20261219005135.';

DO $rows$
DECLARE v_n integer;
BEGIN
  UPDATE public.cash_lightning_prime_time
     SET ramp_minutes = 30,
         peak_starts_local = '19:00', peak_ends_local = '22:00', peak_target_players = 22,
         taper_minutes = 30
   WHERE game_id IN ('563279fc-c09a-48a6-b487-c4f34f289095'::uuid,
                     '705270cd-03c2-40d9-8749-038f741a295c'::uuid);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  -- A database without the ruled rows (a fresh or partial copy) keeps its
  -- defaults: no peak, no taper, its own ramp. Production holds both.
  RAISE NOTICE 'lightning prime time peak/ramp/taper: % ruled row(s) set', v_n;
END
$rows$;

CREATE OR REPLACE FUNCTION public.fn_lightning_prime_time_state(p_game_id uuid, p_at timestamp with time zone DEFAULT clock_timestamp())
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
  -- LIGHTNING PRIME TIME (Dan 2026-12-17, 20261218031113; peak, ramp and
  -- taper 20261219005135). The one reading of public.cash_lightning_prime_time.
  --   in_window  the owner's window (17:00-23:00).
  --   active     the ramp before it plus the window: demand, the conversion
  --              line, rings and the floor check.
  --   in_peak    inside the window, peak_starts_local-peak_ends_local: the pool
  --              target is peak_target_players.
  --   tapering   taper_minutes after the window: the target and the floor step
  --              down from target_players to two rings, one player a step, and
  --              the tables stay off the Horse-only cap. Not active.
  -- target_players / min_players are the values for this moment; the row's
  -- own figures are window_target_players and the row itself. Unknown or
  -- unruled game: nothing is active.
  SELECT coalesce((
    SELECT jsonb_build_object(
      'ruled', true,
      'in_window', w.in_window,
      'active', w.active,
      'in_peak', w.in_peak,
      'tapering', w.tapering,
      'phase', CASE WHEN w.in_peak THEN 'peak' WHEN w.in_window THEN 'window'
                    WHEN w.active THEN 'ramp' WHEN w.tapering THEN 'taper' END,
      'min_players', CASE WHEN w.tapering THEN least(r.min_players, w.taper_target) ELSE r.min_players END,
      'target_players', CASE WHEN w.tapering THEN w.taper_target
                             WHEN w.in_peak THEN r.peak_target_players
                             ELSE r.target_players END,
      'window_target_players', r.target_players,
      'peak_target_players', r.peak_target_players,
      'ring_players', g.rings,
      'starts_local', r.starts_local, 'ends_local', r.ends_local, 'tz', r.tz,
      'ramp_starts_local', r.starts_local - make_interval(mins => r.ramp_minutes),
      'peak_starts_local', r.peak_starts_local, 'peak_ends_local', r.peak_ends_local,
      'taper_minutes', r.taper_minutes)
      FROM public.cash_lightning_prime_time r
      CROSS JOIN LATERAL (SELECT (p_at AT TIME ZONE r.tz)::time AS t) l
      -- two rings of the game's own table size, never above the window target
      CROSS JOIN LATERAL (
        SELECT least(r.target_players, 2 * greatest(2, coalesce(
                 (SELECT cg.handedness FROM public.cash_games cg WHERE cg.id = r.game_id), 6))) AS rings) g
      CROSS JOIN LATERAL (
        SELECT l.t >= r.starts_local AND l.t < r.ends_local AS in_window,
               l.t >= r.starts_local - make_interval(mins => r.ramp_minutes) AND l.t < r.ends_local AS active,
               r.peak_starts_local IS NOT NULL AND l.t >= r.peak_starts_local AND l.t < r.peak_ends_local
                 AND l.t >= r.starts_local AND l.t < r.ends_local AS in_peak,
               r.taper_minutes > 0 AND l.t >= r.ends_local
                 AND l.t - r.ends_local < make_interval(mins => r.taper_minutes) AS tapering,
               r.target_players - floor((r.target_players - g.rings)
                 * extract(epoch FROM greatest(l.t - r.ends_local, interval '0'))
                 / (60 * greatest(r.taper_minutes, 1)))::integer AS taper_target) w
     WHERE r.game_id = p_game_id AND r.enabled),
    jsonb_build_object('ruled', false, 'in_window', false, 'active', false,
                       'in_peak', false, 'tapering', false));
$function$;
-- Its grants are the ones it had (production: postgres, service_role).
REVOKE ALL ON FUNCTION public.fn_lightning_prime_time_state(uuid, timestamp with time zone) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_lightning_prime_time_state(uuid, timestamp with time zone) TO service_role;

CREATE OR REPLACE FUNCTION public.fn_lightning_prime_time_target(p_game_id uuid, p_at timestamp with time zone DEFAULT clock_timestamp())
 RETURNS integer
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
  -- The pool this ruled game must hold now (fn_lightning_prime_time_state):
  -- the peak target in the peak, the stepped target while tapering, 0 outside.
  SELECT CASE WHEN coalesce((x.s ->> 'active')::boolean, false)
                OR coalesce((x.s ->> 'tapering')::boolean, false)
              THEN (x.s ->> 'target_players')::integer ELSE 0 END
    FROM (SELECT public.fn_lightning_prime_time_state(p_game_id, p_at) AS s OFFSET 0) x;
$function$;
-- Its grants are the ones it had (production: postgres, service_role).
REVOKE ALL ON FUNCTION public.fn_lightning_prime_time_target(uuid, timestamp with time zone) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_lightning_prime_time_target(uuid, timestamp with time zone) TO service_role;

CREATE OR REPLACE FUNCTION public.fn_lightning_prime_time_targets()
 RETURNS TABLE(game_id uuid, target_players integer, min_players integer)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
  -- LIGHTNING PRIME TIME REACHES ITS CROWD (20261218142726; peak and taper
  -- 20261219005135): the ruled games in their ramp, window or taper, with the
  -- pool each must hold NOW and its floor, both from fn_lightning_prime_time_state.
  -- The Horse fleet fills each to target_players (HorseUnionCashPlan
  -- lightningPoolTargetFor); nothing listed, nothing changes.
  SELECT r.game_id, (x.s ->> 'target_players')::integer, (x.s ->> 'min_players')::integer
    FROM public.cash_lightning_prime_time r
    CROSS JOIN LATERAL (SELECT public.fn_lightning_prime_time_state(r.game_id) AS s OFFSET 0) x
   WHERE r.enabled
     AND (coalesce((x.s ->> 'active')::boolean, false) OR coalesce((x.s ->> 'tapering')::boolean, false))
   ORDER BY r.game_id;
$function$;
-- Its grants are the ones it had (production: postgres, service_role).
REVOKE ALL ON FUNCTION public.fn_lightning_prime_time_targets() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_lightning_prime_time_targets() TO service_role;

CREATE OR REPLACE FUNCTION public.fn_lightning_prime_time_table(p_table_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
  -- A ruled Lightning game's cash table rides on top of the Horse-only cap in
  -- its ramp and window, and through its taper (20261219005135), so none of
  -- its tables is chosen to yield while the evening's last hands run.
  SELECT coalesce((SELECT coalesce((x.s ->> 'active')::boolean, false)
                          OR coalesce((x.s ->> 'tapering')::boolean, false)
                     FROM public.tables t
                     CROSS JOIN LATERAL (SELECT public.fn_lightning_prime_time_state(t.cluster_id) AS s OFFSET 0) x
                    WHERE t.id = p_table_id AND t.cluster_id IS NOT NULL
                      AND t.tournament_id IS NULL), false);
$function$;
-- Its grants are the ones it had (production: postgres, service_role).
REVOKE ALL ON FUNCTION public.fn_lightning_prime_time_table(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_lightning_prime_time_table(uuid) TO service_role;

-- Patched in place on top of 20261218151736 (51e5ebccd6a71c7921d85b384df7e300)
-- so the Lightning bomb-pot table check added by 20261218151736 stays intact.
DO $check_ramp$
DECLARE
  s text := pg_get_functiondef('public.fn_lightning_prime_time_check()'::regprocedure);
  o constant text := $o$    -- Two rings on two tables half an hour before the window, or the floor
    -- will not be there when it opens.
    v_ramp_ok := v_in_window OR v_local < r.starts_local - interval '30 minutes'
                 OR (v_players >= least(r.min_players, 2 * greatest(2, coalesce(g.handedness, 6)))
                     AND v_tables >= 2);$o$;
  n constant text := $n$    -- Two rings on two tables fifteen minutes into the ramp, or the floor will
    -- not be there when the window opens. The ramp's start is the row's
    -- (ramp_minutes), never a second constant: a ramp moved on the row moves
    -- this check with it (20261219005135; it was "30 minutes before the
    -- window", which a 30-minute ramp would have paged at its first minute).
    v_ramp_ok := v_in_window
                 OR v_local < r.starts_local - make_interval(mins => r.ramp_minutes) + interval '15 minutes'
                 OR (v_players >= least(r.min_players, 2 * greatest(2, coalesce(g.handedness, 6)))
                     AND v_tables >= 2);$n$;
BEGIN
  IF (length(s) - length(replace(s, o, ''))) / length(o) <> 1 THEN
    RAISE EXCEPTION 'fn_lightning_prime_time_check: the ramp anchor was not found exactly once';
  END IF;
  EXECUTE replace(s, o, n);
  IF position('lightning_bomb_pot' IN pg_get_functiondef('public.fn_lightning_prime_time_check()'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'fn_lightning_prime_time_check lost its Lightning bomb-pot check';
  END IF;
END $check_ramp$;

-- Every redefined function runs once before COMMIT, inside a subtransaction
-- that is always undone (scripts/ci/templates/function-probe.sql). Fixed
-- instants only; the check runs against whatever the database holds.
-- @probe-for: public.fn_lightning_prime_time_state
-- @probe-for: public.fn_lightning_prime_time_target
-- @probe-for: public.fn_lightning_prime_time_targets
-- @probe-for: public.fn_lightning_prime_time_table
-- @probe-for: public.fn_lightning_prime_time_check
DO $probe$
DECLARE v_s jsonb;
BEGIN
  v_s := public.fn_lightning_prime_time_state(gen_random_uuid(), '2026-12-19 20:00:00-06');
  IF (v_s ->> 'ruled')::boolean OR (v_s ->> 'active')::boolean OR (v_s ->> 'tapering')::boolean THEN
    RAISE EXCEPTION 'probe_an_unruled_game_is_never_in_prime_time';
  END IF;
  IF public.fn_lightning_prime_time_target(gen_random_uuid(), '2026-12-19 23:10:00-06') <> 0 THEN
    RAISE EXCEPTION 'probe_an_unruled_game_has_no_target';
  END IF;
  IF public.fn_lightning_prime_time_table(gen_random_uuid()) THEN
    RAISE EXCEPTION 'probe_an_unknown_table_is_not_a_prime_time_table';
  END IF;
  -- On a database that holds the ruled rows (production): the evening's shape.
  IF EXISTS (SELECT 1 FROM public.cash_lightning_prime_time r
              WHERE r.game_id = '563279fc-c09a-48a6-b487-c4f34f289095'::uuid AND r.enabled) THEN
    v_s := public.fn_lightning_prime_time_state('563279fc-c09a-48a6-b487-c4f34f289095'::uuid, '2026-12-19 20:00:00-06');
    IF v_s ->> 'phase' IS DISTINCT FROM 'peak' OR (v_s ->> 'target_players')::integer <> 22 THEN
      RAISE EXCEPTION 'probe_the_peak_is_not_22_at_20_00: %', v_s;
    END IF;
    v_s := public.fn_lightning_prime_time_state('563279fc-c09a-48a6-b487-c4f34f289095'::uuid, '2026-12-19 23:10:00-06');
    IF v_s ->> 'phase' IS DISTINCT FROM 'taper' OR (v_s ->> 'active')::boolean THEN
      RAISE EXCEPTION 'probe_23_10_is_a_taper_and_not_active: %', v_s;
    END IF;
    IF public.fn_lightning_prime_time_target('563279fc-c09a-48a6-b487-c4f34f289095'::uuid, '2026-12-19 16:29:00-06') <> 0
       OR public.fn_lightning_prime_time_target('563279fc-c09a-48a6-b487-c4f34f289095'::uuid, '2026-12-19 16:30:00-06') <> 18 THEN
      RAISE EXCEPTION 'probe_the_ramp_does_not_open_at_16_30';
    END IF;
  END IF;
  PERFORM count(*) FROM public.fn_lightning_prime_time_targets();
  IF position('is_horse' IN pg_get_functiondef('public.fn_lightning_prime_time_check()'::regprocedure)) > 0
     OR position('horse_id' IN pg_get_functiondef('public.fn_lightning_prime_time_check()'::regprocedure)) > 0 THEN
    RAISE EXCEPTION 'probe_the_check_reads_the_horse_flag';
  END IF;
  PERFORM public.fn_lightning_prime_time_check();
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
