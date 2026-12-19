-- @live-proof: md5(pg_get_functiondef('public.fn_lightning_prime_time_state(uuid,timestamp with time zone)'::regprocedure)) = '9bb99950edc2ff42886eab681fc348ae' AND md5(pg_get_functiondef('public.fn_lightning_prime_time_check()'::regprocedure)) = 'c0447cd8c99263b61f2bf06976295fa2' AND md5(pg_get_functiondef('public.fn_lightning_prime_time_running_games(timestamp with time zone,boolean)'::regprocedure)) = 'c8e2df97c1ca133bb1ea83e74aec51fb' AND md5(pg_get_functiondef('public.fn_lightning_prime_time_evening_report(date)'::regprocedure)) = '71d7a7e7909c55568005eba51a5756e8' AND md5(pg_get_functiondef('public.fn_cash_cluster_human_demand(uuid,timestamp with time zone)'::regprocedure)) = '1197c335c5daa479501fd38262f220e5' AND md5(pg_get_functiondef('public.fn_ca_horse_lightning_pool_full(uuid,uuid)'::regprocedure)) = 'c14c432146aab5d08e8133c989f26301' AND position('lightning_bomb_pot' IN pg_get_functiondef('public.fn_lightning_prime_time_check()'::regprocedure)) > 0 AND regexp_replace(pg_get_functiondef('public.fn_lightning_prime_time_state(uuid,timestamp with time zone)'::regprocedure), '--[^\n]*', '', 'g') !~ 'is_horse|horse_id' AND regexp_replace(pg_get_functiondef('public.fn_lightning_prime_time_check()'::regprocedure), '--[^\n]*', '', 'g') !~ 'is_horse|horse_id' AND NOT has_function_privilege('anon', 'public.fn_lightning_prime_time_state(uuid,timestamp with time zone)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_lightning_prime_time_running_games(timestamp with time zone,boolean)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_cash_cluster_human_demand(uuid,timestamp with time zone)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_ca_horse_lightning_pool_full(uuid,uuid)', 'EXECUTE') AND has_function_privilege('service_role', 'public.fn_lightning_prime_time_state(uuid,timestamp with time zone)', 'EXECUTE') AND (NOT EXISTS (SELECT 1 FROM public.cash_games g WHERE g.id IN ('57ca90e4-815e-4081-a5d2-1f10522d95c7'::uuid, 'f26f6efa-2470-49e7-8e96-6128f4d0cdb5'::uuid)) OR ((SELECT count(*) FROM public.cash_lightning_prime_time r WHERE r.enabled AND r.game_id IN ('57ca90e4-815e-4081-a5d2-1f10522d95c7'::uuid, 'f26f6efa-2470-49e7-8e96-6128f4d0cdb5'::uuid) AND r.starts_local = '10:00' AND r.ends_local = '01:00' AND r.min_players = 14 AND r.target_players = 18 AND r.ramp_minutes = 30 AND r.taper_minutes = 60) = 2 AND (SELECT count(*) FROM public.cash_lightning_prime_time) = 2 AND public.fn_lightning_prime_time_target('57ca90e4-815e-4081-a5d2-1f10522d95c7'::uuid, '2026-12-19 09:29:00-06') = 0 AND public.fn_lightning_prime_time_target('57ca90e4-815e-4081-a5d2-1f10522d95c7'::uuid, '2026-12-19 09:30:00-06') = 18 AND public.fn_lightning_prime_time_target('57ca90e4-815e-4081-a5d2-1f10522d95c7'::uuid, '2026-12-19 13:30:00-06') = 18 AND public.fn_lightning_prime_time_target('f26f6efa-2470-49e7-8e96-6128f4d0cdb5'::uuid, '2026-12-20 00:30:00-06') = 18 AND public.fn_lightning_prime_time_target('f26f6efa-2470-49e7-8e96-6128f4d0cdb5'::uuid, '2026-12-20 01:10:00-06') = 15 AND NOT public.fn_lightning_prime_time_active('f26f6efa-2470-49e7-8e96-6128f4d0cdb5'::uuid, '2026-12-20 01:10:00-06') AND public.fn_lightning_prime_time_target('f26f6efa-2470-49e7-8e96-6128f4d0cdb5'::uuid, '2026-12-20 01:30:00-06') = 9 AND public.fn_lightning_prime_time_target('f26f6efa-2470-49e7-8e96-6128f4d0cdb5'::uuid, '2026-12-20 02:00:00-06') = 0)) AND (NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'lightning-prime-time-live-alert-5m') OR EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'lightning-prime-time-live-alert-5m' AND schedule = '*/5 14-17,21-23 * * *' AND active))
-- 20261219193500_lightning_daily_half_one_ten_am_to_one_am.sql
--
-- OWNER RULINGS THIS FILE SERVES (Dan, 2026-12-19, Chicago), BINDING:
--   13:26 "why are there now [no] lightning games going?! lightning games need
--          to be running with 12-18 players in them from stakes .50/1.00 for
--          both holdem and plo4. there should always be at least one table of
--          each game running from 10am to 1am daily. make sure this is the
--          case and there is always at least 1 lightning game running
--          throughout the day every day of the week."
--   14:08 "make sure that both lightning games, start with 12-18 horses from
--          the start, and stay consistently running throughout the day, and
--          they should not just shut down instantly, they slowly close out
--          from 1am-2am with a few horses leaving every few minutes until the
--          game organically closes, if there are humans playing, the game
--          doesn't close... make sure this is ran exactly like this."
--
-- WHAT WAS WRONG (production, read-only, 2026-12-19 13:27 Chicago):
--   * All 9 enabled Lightning games sat dormant at 0 players in must_move.
--   * public.cash_lightning_prime_time only held two Dec 18 placeholder rows
--     (NLH 1/2 563279fc and PLO4 .25/.50 705270cd) scheduled 17:00-23:00
--     America/Chicago (ramp 16:30, taper 23:00-23:30). Neither NLH .50/1.00
--     (57ca90e4) nor PLO4 .50/1.00 (f26f6efa) was ruled at all, and outside
--     16:30-23:30 every Horse-only Lightning game stood down (fn_cash_cluster_
--     human_demand) while the 13:00 Horse-only cap (2 tables) went to the two
--     ruled Classic 1/2 games.
--   * Table constraints on public.cash_lightning_prime_time (ends_local >
--     starts_local, same-day taper <= 24h) and four readers (fn_lightning_
--     prime_time_state, fn_lightning_prime_time_check, fn_lightning_prime_
--     time_running_games, fn_lightning_prime_time_evening_report) assumed a
--     window never crosses midnight, refusing a 10:00-01:00 daily window and
--     mishandling 00:00-01:00 floor checks, ends_at timestamps and reports.
--   * At ends_local (01:00), fn_cash_cluster_human_demand dropped demand to
--     false immediately (so would_turn_off kicked the pool out of Lightning
--     in the very first minute), taper_minutes was 30 (stopping at 12), and
--     fn_ca_horse_lightning_pool_full only capped in_pool (allowing new Horses
--     to refill must_move tables during wind-down instead of letting them
--     organically empty from 1:00 AM to 2:00 AM).
--   * Cron lightning-prime-time-live-alert-5m only ran 21-23 UTC (5 PM CST/
--     CDT), never reaching a 10:00 AM Chicago start.
--
-- WHAT CHANGES (constraints on cash_lightning_prime_time, row update, six
-- functions updated for midnight-crossing windows and 01:00-02:00 organic
-- taper with human-present protection, and one existing cron schedule widened
-- via cron.alter_job; zero live-table DDL, zero lock on cash_games/tables/
-- table_seats, zero money path, zero engine change needed because the serving
-- engine already seeds both .50/1.00 games via LIGHTNING_HORSE_SEEDED, seats
-- 15 Horses unpaced from the start, reads fn_lightning_prime_time_targets()
-- every minute, and spaces discretionary exits via HorseLightningHandoff to
-- at most 1 Horse every 3 minutes):
--   1. OVERNIGHT-SAFE CONSTRAINTS (two-phase NOT VALID + VALIDATE):
--      cash_lightning_prime_time accepts both same-day (ends_local >
--      starts_local) and midnight-crossing (ends_local < starts_local)
--      windows, while enforcing non-empty windows and non-overlapping
--      ramp + window + taper < 24 hours, and keeping the thin-pool peak
--      ceiling (<= 24).
--   2. RULED GAMES (Midway Union, schema-only safe):
--      Replaces the Dec 18 NLH 1/2 + PLO4 .25/.50 evening rows with
--      NLH .50/1.00 Lightning (57ca90e4-815e-4081-a5d2-1f10522d95c7) and
--      PLO4 .50/1.00 Lightning (f26f6efa-2470-49e7-8e96-6128f4d0cdb5):
--      10:00-01:00 America/Chicago daily (every day of the week), 30-min ramp
--      (09:30, starts immediately with 15 unpaced Horses -> 18 target),
--      min_players 14 (inside 12-18, 2 seats above the 6-max OFF line of 12,
--      below the 15-player unpaced start), target_players 18 (3 full 6-max
--      rings), no 22-player peak bloat, 60-min organic taper (01:00-02:00).
--      Closes any stale prime-time alerts on the retired game IDs.
--   3. OVERNIGHT-SAFE STATE CLOCK & 1:00-2:00 AM ORGANIC WIND-DOWN:
--      - fn_lightning_prime_time_state: modular 24-hour clock supporting both
--        same-day and midnight-crossing windows, exposing since_start_s and
--        in_ramp_s alongside every existing key. During taper (01:00-02:00),
--        taper_target steps linearly from target_players (18) down to 1 over
--        the full taper_minutes (60 min, ~1 player every 3.3 min), keeping
--        the game in fn_lightning_prime_time_targets() so HorseLightningHandoff
--        paces departures to at most 1 Horse every 3 minutes and holds exits
--        below the stepping floor.
--      - fn_cash_cluster_human_demand: during taper while taper_target is
--        still above the game's OFF threshold (01:00-~01:20, 18 -> 13), keeps
--        demand = true (while present/prime_time remain false so no brand-new
--        pool turns on during taper), preventing an instant 01:00 shutdown;
--        once taper_target reaches the OFF line (~01:20), a Horse-only pool
--        reverts organically to must_move, while ANY human seated (or within
--        30-min dwell) keeps demand = true forever so the game NEVER closes.
--      - fn_ca_horse_lightning_pool_full: during taper with zero humans
--        (neither seated nor within departure dwell), caps Horse seating at
--        taper_target even in must_move mode so departing Horses are not
--        replaced as the tables wind down 12 -> 0 by 02:00; whenever ANY human
--        is seated or within dwell, uses the full ring x (humans + 2) >= 18
--        target so a human's game stays full and NEVER closes.
--      - fn_lightning_prime_time_check (patched in place, preserving the
--        bomb-pot check and zero Horse flags): reads since_start_s / in_ramp_s
--        from fn_lightning_prime_time_state so 00:00-01:00 floor checks page
--        and close accurately.
--      - fn_lightning_prime_time_running_games: ends_at rolls to the next
--        local date when ends_local <= starts_local and local time >= ends_local.
--      - fn_lightning_prime_time_evening_report: v_to rolls to v_date + 1
--        when ends_local <= starts_local.
--   4. CRON SCHEDULE:
--      lightning-prime-time-live-alert-5m widened via cron.alter_job to
--      '*/5 14-17,21-23 * * *' so it reaches 09:55-10:30 Chicago in both CST
--      and CDT as well as any 17:00 window.
--
-- Pre-images are production's (md5-pinned).

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

DO $preimage$
BEGIN
  IF md5(pg_get_functiondef('public.fn_lightning_prime_time_state(uuid,timestamp with time zone)'::regprocedure))
       IS DISTINCT FROM 'e240f1b799c08d11dc645d601f9348bf' THEN
    RAISE EXCEPTION 'lightning_daily_half_one_predecessor_changed:fn_lightning_prime_time_state';
  END IF;
  IF md5(pg_get_functiondef('public.fn_lightning_prime_time_check()'::regprocedure))
       IS DISTINCT FROM '4ffb9694ee76e089f92be2d21c415629' THEN
    RAISE EXCEPTION 'lightning_daily_half_one_predecessor_changed:fn_lightning_prime_time_check';
  END IF;
  IF md5(pg_get_functiondef('public.fn_lightning_prime_time_running_games(timestamp with time zone,boolean)'::regprocedure))
       IS DISTINCT FROM 'ddc4238e16fd7b15fb65c96fe46485dd' THEN
    RAISE EXCEPTION 'lightning_daily_half_one_predecessor_changed:fn_lightning_prime_time_running_games';
  END IF;
  IF md5(pg_get_functiondef('public.fn_lightning_prime_time_evening_report(date)'::regprocedure))
       IS DISTINCT FROM 'dbd9900452ec8317e620cf26db482445' THEN
    RAISE EXCEPTION 'lightning_daily_half_one_predecessor_changed:fn_lightning_prime_time_evening_report';
  END IF;
  IF md5(pg_get_functiondef('public.fn_cash_cluster_human_demand(uuid,timestamp with time zone)'::regprocedure))
       IS DISTINCT FROM 'a3bc155e00c38c137684114f4b371300' THEN
    RAISE EXCEPTION 'lightning_daily_half_one_predecessor_changed:fn_cash_cluster_human_demand';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_horse_lightning_pool_full(uuid,uuid)'::regprocedure))
       IS DISTINCT FROM '12dc848a38262422f230603c985db1b8' THEN
    RAISE EXCEPTION 'lightning_daily_half_one_predecessor_changed:fn_ca_horse_lightning_pool_full';
  END IF;
END
$preimage$;

-- ── 1. Overnight-safe constraints on public.cash_lightning_prime_time ─────
ALTER TABLE public.cash_lightning_prime_time
  DROP CONSTRAINT IF EXISTS cash_lightning_prime_time_check1;
ALTER TABLE public.cash_lightning_prime_time
  ADD CONSTRAINT cash_lightning_prime_time_check1 CHECK (
    ends_local <> starts_local
    AND (CASE WHEN ends_local > starts_local
              THEN extract(epoch FROM (ends_local - starts_local))
              ELSE 86400 - extract(epoch FROM (starts_local - ends_local)) END)
        + (ramp_minutes + taper_minutes) * 60 < 86400
  ) NOT VALID;
ALTER TABLE public.cash_lightning_prime_time
  VALIDATE CONSTRAINT cash_lightning_prime_time_check1;

ALTER TABLE public.cash_lightning_prime_time
  DROP CONSTRAINT IF EXISTS cash_lightning_prime_time_taper_check;
ALTER TABLE public.cash_lightning_prime_time
  ADD CONSTRAINT cash_lightning_prime_time_taper_check CHECK (
    taper_minutes BETWEEN 0 AND 60
  ) NOT VALID;
ALTER TABLE public.cash_lightning_prime_time
  VALIDATE CONSTRAINT cash_lightning_prime_time_taper_check;

ALTER TABLE public.cash_lightning_prime_time
  DROP CONSTRAINT IF EXISTS cash_lightning_prime_time_peak_check;
ALTER TABLE public.cash_lightning_prime_time
  ADD CONSTRAINT cash_lightning_prime_time_peak_check CHECK (
    (peak_starts_local IS NULL) = (peak_ends_local IS NULL)
    AND (peak_starts_local IS NULL) = (peak_target_players IS NULL)
    AND (peak_starts_local IS NULL
         OR ((CASE WHEN peak_starts_local >= starts_local
                   THEN extract(epoch FROM (peak_starts_local - starts_local))
                   ELSE 86400 - extract(epoch FROM (starts_local - peak_starts_local)) END)
             < (CASE WHEN peak_ends_local >= starts_local
                     THEN extract(epoch FROM (peak_ends_local - starts_local))
                     ELSE 86400 - extract(epoch FROM (starts_local - peak_ends_local)) END)
             AND (CASE WHEN peak_ends_local >= starts_local
                       THEN extract(epoch FROM (peak_ends_local - starts_local))
                       ELSE 86400 - extract(epoch FROM (starts_local - peak_ends_local)) END)
                 <= (CASE WHEN ends_local > starts_local
                          THEN extract(epoch FROM (ends_local - starts_local))
                          ELSE 86400 - extract(epoch FROM (starts_local - ends_local)) END)
             AND peak_target_players >= target_players
             AND peak_target_players <= 24))
  ) NOT VALID;
ALTER TABLE public.cash_lightning_prime_time
  VALIDATE CONSTRAINT cash_lightning_prime_time_peak_check;

-- ── 2. Overnight-safe state clock with organic 1:00-2:00 AM taper ─────────
CREATE OR REPLACE FUNCTION public.fn_lightning_prime_time_state(p_game_id uuid, p_at timestamp with time zone DEFAULT clock_timestamp())
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
  -- LIGHTNING DAILY SCHEDULE (Dan 2026-12-17, 20261218031113; peak, ramp and
  -- taper 20261219005135; overnight 10:00-01:00 daily + 01:00-02:00 organic
  -- taper 20261219193500).
  -- The one reading of public.cash_lightning_prime_time, using modular
  -- seconds-from-starts_local so both same-day (17:00-23:00) and overnight
  -- (10:00-01:00) windows work identically without duplicating clock math.
  --   in_window  inside [starts_local, ends_local) on the 24-hour clock.
  --   active     the ramp before starts_local plus the window: demand, ON
  --              line, rings and the floor check.
  --   in_peak    inside the window and [peak_starts_local, peak_ends_local).
  --   tapering   taper_minutes after ends_local: target steps linearly from
  --              target_players down to 1 so Horses leave a few every few
  --              minutes until the game organically closes (never instant).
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
      'taper_minutes', r.taper_minutes,
      'since_start_s', CASE WHEN w.in_window THEN m.since_start ELSE NULL END,
      'in_ramp_s', CASE WHEN w.active AND NOT w.in_window THEN c.ramp_sec - (86400.0 - m.since_start) ELSE NULL END)
      FROM public.cash_lightning_prime_time r
      CROSS JOIN LATERAL (
        SELECT extract(epoch FROM (p_at AT TIME ZONE r.tz)::time) AS t_sec,
               extract(epoch FROM r.starts_local) AS s_sec,
               extract(epoch FROM r.ends_local) AS e_sec,
               r.ramp_minutes * 60.0 AS ramp_sec,
               r.taper_minutes * 60.0 AS taper_sec) c
      CROSS JOIN LATERAL (
        SELECT CASE WHEN c.e_sec > c.s_sec THEN c.e_sec - c.s_sec ELSE 86400.0 - c.s_sec + c.e_sec END AS win_sec,
               CASE WHEN c.t_sec >= c.s_sec THEN c.t_sec - c.s_sec ELSE 86400.0 - c.s_sec + c.t_sec END AS since_start,
               CASE WHEN r.peak_starts_local IS NULL THEN NULL
                    WHEN extract(epoch FROM r.peak_starts_local) >= c.s_sec
                    THEN extract(epoch FROM r.peak_starts_local) - c.s_sec
                    ELSE 86400.0 - c.s_sec + extract(epoch FROM r.peak_starts_local) END AS ps_off,
               CASE WHEN r.peak_ends_local IS NULL THEN NULL
                    WHEN extract(epoch FROM r.peak_ends_local) >= c.s_sec
                    THEN extract(epoch FROM r.peak_ends_local) - c.s_sec
                    ELSE 86400.0 - c.s_sec + extract(epoch FROM r.peak_ends_local) END AS pe_off) m
      -- two rings of the game's own table size, never above the window target
      CROSS JOIN LATERAL (
        SELECT least(r.target_players, 2 * greatest(2, coalesce(
                 (SELECT cg.handedness FROM public.cash_games cg WHERE cg.id = r.game_id), 6))) AS rings) g
      CROSS JOIN LATERAL (
        SELECT m.since_start < m.win_sec AS in_window,
               m.since_start < m.win_sec
                 OR (c.ramp_sec > 0 AND (86400.0 - m.since_start) <= c.ramp_sec) AS active,
               r.peak_starts_local IS NOT NULL
                 AND m.since_start < m.win_sec
                 AND m.since_start >= m.ps_off AND m.since_start < m.pe_off AS in_peak,
               r.taper_minutes > 0
                 AND m.since_start >= m.win_sec
                 AND (m.since_start - m.win_sec) < c.taper_sec AS tapering,
               greatest(1,
                 r.target_players - floor(r.target_players
                   * greatest(m.since_start - m.win_sec, 0.0)
                   / greatest(c.taper_sec, 1.0))::integer) AS taper_target) w
     WHERE r.game_id = p_game_id AND r.enabled),
    jsonb_build_object('ruled', false, 'in_window', false, 'active', false,
                       'in_peak', false, 'tapering', false));
$function$;
REVOKE ALL ON FUNCTION public.fn_lightning_prime_time_state(uuid, timestamp with time zone) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_lightning_prime_time_state(uuid, timestamp with time zone) TO service_role;

-- ── 3. Demand & pool cap during 1:00-2:00 AM organic wind-down ────────────
CREATE OR REPLACE FUNCTION public.fn_cash_cluster_human_demand(p_game_id uuid, p_now timestamp with time zone DEFAULT clock_timestamp())
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'public'
AS $function$
 -- A HORSE-ONLY LIGHTNING POOL STANDS DOWN (20261203195013). Human presence is
 -- the demand signal for a Lightning pool, as it is for every hourly cash door.
 -- An unknown profile counts as a person (is_horse IS DISTINCT FROM true).
 -- LIGHTNING PRIME TIME (Dan 2026-12-17, 20261218031113; organic 01:00-02:00
 -- taper 20261219193500): a ruled game has demand through its window and ramp,
 -- and holds demand during the early taper while taper_target stays above its
 -- OFF line so it winds down organically instead of shutting off at 01:00:01;
 -- present / prime_time remain active-only (no new pool starts during taper),
 -- and any human seated (or within dwell) keeps demand true indefinitely.
 WITH st AS (
  SELECT public.fn_lightning_prime_time_state(p_game_id, p_now) AS j OFFSET 0
 ), seen AS (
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
   public.fn_lightning_prime_time_active(p_game_id, p_now) AS prime,
   coalesce((SELECT (st.j ->> 'tapering')::boolean FROM st), false) AS tapering,
   coalesce((SELECT (st.j ->> 'tapering')::boolean
                AND coalesce((st.j ->> 'target_players')::integer, 0)
                    > coalesce((SELECT (public.fn_cash_cluster_lightning_thresholds_probe(cg.ruleset_snapshot -> 'lightning', cg.handedness) ->> 'off')::integer
                                  FROM public.cash_games cg WHERE cg.id = p_game_id), 12)
               FROM st), false) AS taper_hold
 )
 SELECT jsonb_build_object(
   'present', s.present OR s.prime,
   'people_present', s.present,
   'prime_time', s.prime,
   'tapering', s.tapering,
   'last_human_seen_at', s.last_seen,
   'dwell_minutes', (extract(epoch FROM s.dwell) / 60)::integer,
   'within_dwell', coalesce(s.last_seen > p_now - s.dwell, false),
   'demand', s.prime OR s.taper_hold OR s.present OR coalesce(s.last_seen > p_now - s.dwell, false))
 FROM seen s;
$function$;
REVOKE ALL ON FUNCTION public.fn_cash_cluster_human_demand(uuid, timestamp with time zone) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_cash_cluster_human_demand(uuid, timestamp with time zone) TO service_role;

CREATE OR REPLACE FUNCTION public.fn_ca_horse_lightning_pool_full(p_game_id uuid, p_exclude uuid DEFAULT NULL::uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
 -- A LIGHTNING POOL IS SIZED TO ITS PEOPLE (20261206000259): true when the
 -- game runs as a pool and already holds its target. False for every other
 -- game, and for an unknown one.
 -- LIGHTNING PRIME TIME (20261218031113; organic 01:00-02:00 taper
 -- 20261219193500): inside a ruled game's window the target is never below
 -- fn_lightning_prime_time_target; during taper (01:00-02:00) with ZERO humans
 -- seated or within dwell, stops refilling Horses above taper_target even
 -- after reverting to must_move so the game organically winds down to 0 by
 -- 02:00. Whenever ANY human is playing or within dwell, full ring x (humans
 -- + 2) >= 18 applies so the game NEVER closes on a human.
 WITH st AS (
  SELECT public.fn_lightning_prime_time_state(p_game_id) AS j OFFSET 0
 ), dem AS (
  SELECT public.fn_cash_cluster_human_demand(p_game_id) AS d
   WHERE coalesce((SELECT (st.j ->> 'tapering')::boolean FROM st), false) OFFSET 0
 )
 SELECT coalesce((
   SELECT CASE
            WHEN coalesce((SELECT (st.j ->> 'tapering')::boolean FROM st), false)
                 AND r.humans = 0
                 AND NOT coalesce((SELECT (dem.d ->> 'people_present')::boolean FROM dem), false)
                 AND NOT coalesce((SELECT (dem.d ->> 'within_dwell')::boolean FROM dem), false)
            THEN r.players >= coalesce((SELECT (st.j ->> 'target_players')::integer FROM st), 0)
            ELSE r.in_pool
                 AND r.players >= greatest(r.target, public.fn_lightning_prime_time_target(p_game_id))
          END
     FROM public.fn_ca_horse_lightning_pool_room(p_game_id, p_exclude) r), false);
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_horse_lightning_pool_full(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_horse_lightning_pool_full(uuid, uuid) TO service_role;

-- ── 4. Patch fn_lightning_prime_time_check in place for overnight elapsed ─
DO $check_overnight$
DECLARE
  s text := pg_get_functiondef('public.fn_lightning_prime_time_check()'::regprocedure);
  o_ramp constant text := $o$    v_ramp_ok := v_in_window
                 OR v_local < r.starts_local - make_interval(mins => r.ramp_minutes) + interval '15 minutes'
                 OR (v_players >= least(r.min_players, 2 * greatest(2, coalesce(g.handedness, 6)))
                     AND v_tables >= 2);$o$;
  n_ramp constant text := $n$    v_ramp_ok := v_in_window
                 OR coalesce((v_state ->> 'in_ramp_s')::numeric, 0) < 900
                 OR (v_players >= least(r.min_players, 2 * greatest(2, coalesce(g.handedness, 6)))
                     AND v_tables >= 2);$n$;
  o_floor constant text := $o$    IF NOT v_ok AND v_local >= r.starts_local + interval '15 minutes' THEN$o$;
  n_floor constant text := $n$    IF NOT v_ok AND coalesce((v_state ->> 'since_start_s')::numeric, 0) >= 900 THEN$n$;
BEGIN
  IF (length(s) - length(replace(s, o_ramp, ''))) / length(o_ramp) <> 1 THEN
    RAISE EXCEPTION 'fn_lightning_prime_time_check: the ramp anchor was not found exactly once';
  END IF;
  IF (length(s) - length(replace(s, o_floor, ''))) / length(o_floor) <> 1 THEN
    RAISE EXCEPTION 'fn_lightning_prime_time_check: the floor anchor was not found exactly once';
  END IF;
  EXECUTE replace(replace(s, o_ramp, n_ramp), o_floor, n_floor);
  IF position('lightning_bomb_pot' IN pg_get_functiondef('public.fn_lightning_prime_time_check()'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'fn_lightning_prime_time_check lost its Lightning bomb-pot check';
  END IF;
END $check_overnight$;

-- ── 5. Overnight-safe running games ends_at & evening report v_to ─────────
CREATE OR REPLACE FUNCTION public.fn_lightning_prime_time_running_games(p_at timestamp with time zone DEFAULT clock_timestamp(), p_in_window boolean DEFAULT false)
 RETURNS TABLE(game_id uuid, union_id uuid, label text, players integer, live_tables integer, ends_at timestamp with time zone)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
  -- A ruled game the floor has not reached (still classic, no live table,
  -- switched off, Lightning off) is not running and is never announced.
  -- players counts everyone at the game, the figure the lobby already shows.
  -- Overnight windows (ends_local <= starts_local): ends_at falls on the next
  -- local date until local midnight passes (20261219193500).
  SELECT r.game_id, g.union_id,
         btrim(regexp_replace(r.label, '\s*\([^)]*\)\s*$', '')),
         c.players, c.live_tables,
         ((((p_at AT TIME ZONE r.tz)::date
            + CASE WHEN r.ends_local <= r.starts_local
                        AND (p_at AT TIME ZONE r.tz)::time >= r.ends_local
                   THEN 1 ELSE 0 END)
           + r.ends_local) AT TIME ZONE r.tz)
    FROM public.cash_lightning_prime_time r
    JOIN public.cash_games g ON g.id = r.game_id
    CROSS JOIN LATERAL public.fn_cash_prime_time_census(r.game_id) c
   WHERE r.enabled
     AND CASE WHEN p_in_window
              THEN coalesce((public.fn_lightning_prime_time_state(r.game_id, p_at) ->> 'in_window')::boolean, false)
              ELSE public.fn_lightning_prime_time_active(r.game_id, p_at) END
     AND coalesce(g.enabled, false)
     AND coalesce(g.lightning_enabled, false)
     AND g.state = 'live'
     AND g.closed_at IS NULL
     AND g.cluster_mode = 'lightning'
     AND c.live_tables > 0
   ORDER BY r.label;
$function$;
REVOKE ALL ON FUNCTION public.fn_lightning_prime_time_running_games(timestamp with time zone, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_lightning_prime_time_running_games(timestamp with time zone, boolean) TO service_role;

DO $report_overnight$
DECLARE
  s text := pg_get_functiondef('public.fn_lightning_prime_time_evening_report(date)'::regprocedure);
  o constant text := $o$    v_from := (v_date + r.starts_local) AT TIME ZONE r.tz;
    v_to := (v_date + r.ends_local) AT TIME ZONE r.tz;$o$;
  n constant text := $n$    v_from := (v_date + r.starts_local) AT TIME ZONE r.tz;
    v_to := ((v_date + CASE WHEN r.ends_local <= r.starts_local THEN 1 ELSE 0 END) + r.ends_local) AT TIME ZONE r.tz;$n$;
BEGIN
  IF (length(s) - length(replace(s, o, ''))) / length(o) <> 1 THEN
    RAISE EXCEPTION 'fn_lightning_prime_time_evening_report: v_to anchor was not found exactly once';
  END IF;
  EXECUTE replace(s, o, n);
END $report_overnight$;

-- ── 6. The owner's daily .50/1.00 Hold'em & PLO4 ruling (10:00-01:00 CST) ─
DO $rows$
DECLARE v_n integer := 0;
BEGIN
  IF EXISTS (SELECT 1 FROM public.cash_games WHERE id = '57ca90e4-815e-4081-a5d2-1f10522d95c7'::uuid)
     AND EXISTS (SELECT 1 FROM public.cash_games WHERE id = 'f26f6efa-2470-49e7-8e96-6128f4d0cdb5'::uuid) THEN
    DELETE FROM public.cash_lightning_prime_time
     WHERE game_id IN ('563279fc-c09a-48a6-b487-c4f34f289095'::uuid,
                       '705270cd-03c2-40d9-8749-038f741a295c'::uuid);

    PERFORM public.fn_lightning_alert_close('lightning_prime_time_config:563279fc-c09a-48a6-b487-c4f34f289095');
    PERFORM public.fn_lightning_alert_close('lightning_prime_time_ramp:563279fc-c09a-48a6-b487-c4f34f289095');
    PERFORM public.fn_lightning_alert_close('lightning_prime_time_floor:563279fc-c09a-48a6-b487-c4f34f289095');
    PERFORM public.fn_lightning_alert_close('lightning_prime_time_config:705270cd-03c2-40d9-8749-038f741a295c');
    PERFORM public.fn_lightning_alert_close('lightning_prime_time_ramp:705270cd-03c2-40d9-8749-038f741a295c');
    PERFORM public.fn_lightning_alert_close('lightning_prime_time_floor:705270cd-03c2-40d9-8749-038f741a295c');

    INSERT INTO public.cash_lightning_prime_time
      (game_id, label, tz, starts_local, ends_local, ramp_minutes,
       min_players, target_players, peak_starts_local, peak_ends_local,
       peak_target_players, taper_minutes, enabled, ruled_by)
    VALUES
      ('57ca90e4-815e-4081-a5d2-1f10522d95c7'::uuid,
       'NLH .50/1 Lightning (Midway Union)', 'America/Chicago',
       '10:00', '01:00', 30, 14, 18, NULL, NULL, NULL, 60, true,
       'Dan 2026-12-19 13:26/14:08 Chicago'),
      ('f26f6efa-2470-49e7-8e96-6128f4d0cdb5'::uuid,
       'PLO4 .50/1 Lightning (Midway Union)', 'America/Chicago',
       '10:00', '01:00', 30, 14, 18, NULL, NULL, NULL, 60, true,
       'Dan 2026-12-19 13:26/14:08 Chicago')
    ON CONFLICT (game_id) DO UPDATE
       SET label = EXCLUDED.label,
           tz = EXCLUDED.tz,
           starts_local = EXCLUDED.starts_local,
           ends_local = EXCLUDED.ends_local,
           ramp_minutes = EXCLUDED.ramp_minutes,
           min_players = EXCLUDED.min_players,
           target_players = EXCLUDED.target_players,
           peak_starts_local = EXCLUDED.peak_starts_local,
           peak_ends_local = EXCLUDED.peak_ends_local,
           peak_target_players = EXCLUDED.peak_target_players,
           taper_minutes = EXCLUDED.taper_minutes,
           enabled = EXCLUDED.enabled,
           ruled_by = EXCLUDED.ruled_by;
    GET DIAGNOSTICS v_n = ROW_COUNT;
  END IF;
  RAISE NOTICE 'lightning daily .50/1 (10:00-01:00 Chicago, 01:00-02:00 taper): % ruled row(s) set', v_n;
END $rows$;

-- ── 7. Widen existing player-alert cron to reach 09:55-10:30 CST & CDT ────
DO $cron$
DECLARE v_jobid bigint;
BEGIN
  IF to_regclass('cron.job') IS NOT NULL
     AND to_regprocedure('cron.alter_job(bigint,text,text,text,text,boolean)') IS NOT NULL THEN
    SELECT jobid INTO v_jobid
      FROM cron.job
     WHERE jobname = 'lightning-prime-time-live-alert-5m'
     LIMIT 1;
    IF v_jobid IS NOT NULL THEN
      PERFORM cron.alter_job(v_jobid, schedule := '*/5 14-17,21-23 * * *');
    END IF;
  END IF;
END $cron$;

-- ── 8. Probes before COMMIT (always rolled back) ──────────────────────────
-- @probe-for: public.fn_lightning_prime_time_state
-- @probe-for: public.fn_lightning_prime_time_check
-- @probe-for: public.fn_lightning_prime_time_running_games
-- @probe-for: public.fn_lightning_prime_time_evening_report
-- @probe-for: public.fn_cash_cluster_human_demand
-- @probe-for: public.fn_ca_horse_lightning_pool_full
DO $probe$
DECLARE
  v_s jsonb;
  v_d jsonb;
  v_gid uuid := gen_random_uuid();
BEGIN
  INSERT INTO public.cash_lightning_prime_time
    (game_id, label, tz, starts_local, ends_local, ramp_minutes,
     min_players, target_players, peak_starts_local, peak_ends_local,
     peak_target_players, taper_minutes, enabled, ruled_by)
  VALUES
    (v_gid, 'Probe Overnight Lightning', 'America/Chicago',
     '10:00', '01:00', 30, 14, 18, NULL, NULL, NULL, 60, true, 'probe');

  -- 09:29: before ramp -> inactive
  v_s := public.fn_lightning_prime_time_state(v_gid, '2026-12-19 09:29:00-06');
  IF (v_s ->> 'active')::boolean OR (v_s ->> 'tapering')::boolean THEN
    RAISE EXCEPTION 'probe_09_29_should_be_inactive: %', v_s;
  END IF;

  -- 09:30: ramp opens -> active, not in_window, in_ramp_s = 0, target 18
  v_s := public.fn_lightning_prime_time_state(v_gid, '2026-12-19 09:30:00-06');
  IF NOT (v_s ->> 'active')::boolean OR (v_s ->> 'in_window')::boolean
     OR v_s ->> 'phase' IS DISTINCT FROM 'ramp'
     OR (v_s ->> 'target_players')::integer <> 18
     OR (v_s ->> 'in_ramp_s')::numeric <> 0 THEN
    RAISE EXCEPTION 'probe_09_30_ramp_wrong: %', v_s;
  END IF;

  -- 10:00: window opens -> in_window, since_start_s = 0
  v_s := public.fn_lightning_prime_time_state(v_gid, '2026-12-19 10:00:00-06');
  IF NOT (v_s ->> 'in_window')::boolean OR v_s ->> 'phase' IS DISTINCT FROM 'window'
     OR (v_s ->> 'since_start_s')::numeric <> 0 THEN
    RAISE EXCEPTION 'probe_10_00_window_wrong: %', v_s;
  END IF;

  -- 13:30: midday -> in_window, target 18, floor 14
  v_s := public.fn_lightning_prime_time_state(v_gid, '2026-12-19 13:30:00-06');
  IF NOT (v_s ->> 'in_window')::boolean OR (v_s ->> 'min_players')::integer <> 14
     OR (v_s ->> 'target_players')::integer <> 18 THEN
    RAISE EXCEPTION 'probe_13_30_midday_wrong: %', v_s;
  END IF;

  -- 00:30 next morning: crosses midnight -> STILL in_window, since_start_s = 52200 >= 900
  v_s := public.fn_lightning_prime_time_state(v_gid, '2026-12-20 00:30:00-06');
  IF NOT (v_s ->> 'in_window')::boolean OR NOT (v_s ->> 'active')::boolean
     OR (v_s ->> 'since_start_s')::numeric <> 52200 THEN
    RAISE EXCEPTION 'probe_00_30_overnight_wrong: %', v_s;
  END IF;

  -- 01:10: early taper -> not active, tapering, target 15 (> 12 OFF), demand holds true (no instant shutdown!)
  v_s := public.fn_lightning_prime_time_state(v_gid, '2026-12-20 01:10:00-06');
  IF (v_s ->> 'active')::boolean OR NOT (v_s ->> 'tapering')::boolean
     OR v_s ->> 'phase' IS DISTINCT FROM 'taper'
     OR (v_s ->> 'target_players')::integer <> 15 THEN
    RAISE EXCEPTION 'probe_01_10_taper_wrong: %', v_s;
  END IF;
  v_d := public.fn_cash_cluster_human_demand(v_gid, '2026-12-20 01:10:00-06');
  IF NOT (v_d ->> 'demand')::boolean OR (v_d ->> 'present')::boolean OR NOT (v_d ->> 'tapering')::boolean THEN
    RAISE EXCEPTION 'probe_01_10_taper_demand_wrong: %', v_d;
  END IF;

  -- 01:30: mid taper -> target 9 (<= 12 OFF), demand drops false when no humans -> organic wind-down
  v_s := public.fn_lightning_prime_time_state(v_gid, '2026-12-20 01:30:00-06');
  IF NOT (v_s ->> 'tapering')::boolean OR (v_s ->> 'target_players')::integer <> 9
     OR (v_s ->> 'min_players')::integer <> 9 THEN
    RAISE EXCEPTION 'probe_01_30_mid_taper_wrong: %', v_s;
  END IF;
  v_d := public.fn_cash_cluster_human_demand(v_gid, '2026-12-20 01:30:00-06');
  IF (v_d ->> 'demand')::boolean THEN
    RAISE EXCEPTION 'probe_01_30_mid_taper_should_not_hold_demand_with_zero_humans: %', v_d;
  END IF;

  -- 01:55: late taper -> target 2, floor 2
  v_s := public.fn_lightning_prime_time_state(v_gid, '2026-12-20 01:55:00-06');
  IF NOT (v_s ->> 'tapering')::boolean OR (v_s ->> 'target_players')::integer <> 2 THEN
    RAISE EXCEPTION 'probe_01_55_late_taper_wrong: %', v_s;
  END IF;

  -- 02:00: after 60-min taper -> fully off
  v_s := public.fn_lightning_prime_time_state(v_gid, '2026-12-20 02:00:00-06');
  IF (v_s ->> 'active')::boolean OR (v_s ->> 'tapering')::boolean THEN
    RAISE EXCEPTION 'probe_02_00_should_be_off: %', v_s;
  END IF;

  -- Same-day peak row still behaves identically (17:00-23:00, peak 19:00-22:00 at 22, taper 30m)
  UPDATE public.cash_lightning_prime_time
     SET starts_local = '17:00', ends_local = '23:00', taper_minutes = 30,
         peak_starts_local = '19:00', peak_ends_local = '22:00', peak_target_players = 22
   WHERE game_id = v_gid;
  v_s := public.fn_lightning_prime_time_state(v_gid, '2026-12-19 20:00:00-06');
  IF v_s ->> 'phase' IS DISTINCT FROM 'peak' OR (v_s ->> 'target_players')::integer <> 22 THEN
    RAISE EXCEPTION 'probe_same_day_peak_regressed: %', v_s;
  END IF;

  -- Exercise every redefined function once and confirm no Horse flag crept into fn_lightning_*.
  PERFORM public.fn_ca_horse_lightning_pool_full(v_gid);
  PERFORM * FROM public.fn_lightning_prime_time_running_games('2026-12-19 13:30:00-06', true);
  PERFORM public.fn_lightning_prime_time_evening_report('2026-12-19');
  PERFORM public.fn_lightning_prime_time_check();
  IF position('is_horse' IN regexp_replace(pg_get_functiondef('public.fn_lightning_prime_time_check()'::regprocedure), '--[^\n]*', '', 'g')) > 0
     OR position('horse_id' IN regexp_replace(pg_get_functiondef('public.fn_lightning_prime_time_check()'::regprocedure), '--[^\n]*', '', 'g')) > 0
     OR position('is_horse' IN regexp_replace(pg_get_functiondef('public.fn_lightning_prime_time_state(uuid,timestamp with time zone)'::regprocedure), '--[^\n]*', '', 'g')) > 0
     OR position('is_horse' IN regexp_replace(pg_get_functiondef('public.fn_lightning_prime_time_running_games(timestamp with time zone,boolean)'::regprocedure), '--[^\n]*', '', 'g')) > 0
     OR position('is_horse' IN regexp_replace(pg_get_functiondef('public.fn_lightning_prime_time_evening_report(date)'::regprocedure), '--[^\n]*', '', 'g')) > 0 THEN
    RAISE EXCEPTION 'probe_a_lightning_function_read_the_horse_flag';
  END IF;

  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
