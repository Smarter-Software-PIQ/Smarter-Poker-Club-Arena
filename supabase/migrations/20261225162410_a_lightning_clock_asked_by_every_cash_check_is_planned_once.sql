-- 20261225162410_a_lightning_clock_asked_by_every_cash_check_is_planned_once.sql
--
-- Two questions asked all day cost the database far more than their answers (measured 2026-12-25).
--
-- 1. The Lightning clock. fn_lightning_prime_time_state is one long LANGUAGE sql query, and Postgres plans every query of
--    such a function again on every call that comes from inside another function: about 11 ms to plan, well under 1 ms to
--    run. "Does a person want this game" asks it three times (57 ms a game). "May a Horse sit at each table" asks it
--    several times a table (3.3 s for 158 tables), and the cash floor's own pass asks it for every Lightning game. In the
--    evening of December 24 those two calls held 1.8 s and 1.5 s at the median and ran every few seconds.
--    The clock and the seven functions around it become plpgsql with the same query, which keeps its plan for the session.
-- 2. The Horse fleet reading, once a minute (2.8 s at the median that evening). It asked the shared fee plan about every
--    fee of every running event, and only then dropped the fees already marked captured: all of them. It reads the mark first.
--
-- Same arguments, same answers, same owner, search path, volatility and privileges. No table or row changes.
-- @replaces-md5: public.fn_lightning_prime_time_state(uuid,timestamptz)=980587d54735294e924dd269b1410741
-- @replaces-md5: public.fn_lightning_prime_time_active(uuid,timestamptz)=7d626cff60a099d3fccbfc704ae611e8
-- @replaces-md5: public.fn_lightning_prime_time_target(uuid,timestamptz)=c36e7aed072b4e475e04fdc97bad43ce
-- @replaces-md5: public.fn_lightning_prime_time_table(uuid)=b63ea8194e5faff8c4e6e0c22b7c5053
-- @replaces-md5: public.fn_cash_cluster_human_demand(uuid,timestamptz)=bfd2b3beb94c3f5dd97c61afcc4cf7bc
-- @replaces-md5: public.fn_ca_horse_lightning_pool_room(uuid,uuid)=22a89594d968e4d33e776cde8e8bdf80
-- @replaces-md5: public.fn_ca_horse_lightning_pool_full(uuid,uuid)=c14c432146aab5d08e8133c989f26301
-- @replaces-md5: public.fn_ca_lightning_pool_needs_ring(uuid,uuid)=3204b34e79bf071884799a365a011ad3
-- @replaces-md5: public.fn_ca_horse_fleet_metrics(integer)=daea3ae668c3ff7115ea1dfa225d2715
-- @live-proof: (SELECT count(*) = 8 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_language l ON l.oid = p.prolang WHERE l.lanname = 'plpgsql' AND p.oid IN ('public.fn_lightning_prime_time_state(uuid,timestamptz)'::regprocedure, 'public.fn_lightning_prime_time_active(uuid,timestamptz)'::regprocedure, 'public.fn_lightning_prime_time_target(uuid,timestamptz)'::regprocedure, 'public.fn_lightning_prime_time_table(uuid)'::regprocedure, 'public.fn_cash_cluster_human_demand(uuid,timestamptz)'::regprocedure, 'public.fn_ca_horse_lightning_pool_room(uuid,uuid)'::regprocedure, 'public.fn_ca_horse_lightning_pool_full(uuid,uuid)'::regprocedure, 'public.fn_ca_lightning_pool_needs_ring(uuid,uuid)'::regprocedure))
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

CREATE OR REPLACE FUNCTION public.fn_lightning_prime_time_state(p_game_id uuid, p_at timestamp with time zone DEFAULT clock_timestamp())
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
 RETURN (
  -- LIGHTNING DAILY SCHEDULE (Wave 3 unified UTC clock 20261222061318):
  -- Drives in_window, in_ramp, and tapering from the exact same DST-safe
  -- UTC instants (start_ts, end_ts, next_start_ts, next_end_ts) so DST
  -- Fall-Back + weekend_ends_local never skips taper and exposes authoritative
  -- window_starts_at / window_ends_at to all downstream readers. Law 10.5 clean.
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
      'starts_local', r.starts_local,
      'ends_local', CASE WHEN w.in_ramp THEN nx.next_ends_local ELSE c.eff_ends_local END,
      'tz', r.tz,
      'weekend_extended', CASE WHEN w.in_ramp THEN nx.next_is_weekend_ext ELSE c.is_weekend_ext END,
      'window_starts_at', CASE WHEN w.in_ramp THEN d.next_start_ts ELSE d.start_ts END,
      'window_ends_at', CASE WHEN w.in_ramp THEN d.next_end_ts ELSE d.end_ts END,
      'ramp_starts_local', r.starts_local - make_interval(mins => r.ramp_minutes),
      'peak_starts_local', r.peak_starts_local, 'peak_ends_local', r.peak_ends_local,
      'taper_minutes', r.taper_minutes,
      'taper_s', CASE WHEN w.tapering THEN round(ts.taper_s, 1) ELSE NULL END,
      'since_taper_end_s', CASE WHEN NOT w.active AND NOT w.tapering AND ts.taper_s >= c.taper_sec
                                THEN round(ts.taper_s - c.taper_sec, 1) ELSE NULL END,
      'since_start_s', CASE WHEN w.in_window THEN ts.since_start_real ELSE NULL END,
      'in_ramp_s', CASE WHEN w.in_ramp THEN round(c.ramp_sec - ts.to_next_start_s, 1) ELSE NULL END)
      FROM public.cash_lightning_prime_time r
      CROSS JOIN LATERAL (
        SELECT (p_at AT TIME ZONE r.tz)::date AS local_d,
               (p_at AT TIME ZONE r.tz)::time AS local_t,
               CASE WHEN (p_at AT TIME ZONE r.tz)::time >= r.starts_local
                    THEN (p_at AT TIME ZONE r.tz)::date
                    ELSE (p_at AT TIME ZONE r.tz)::date - 1 END AS start_d) sd
      CROSS JOIN LATERAL (
        SELECT (r.weekend_ends_local IS NOT NULL AND extract(dow FROM sd.start_d) IN (5, 6)) AS is_weekend_ext,
               CASE WHEN r.weekend_ends_local IS NOT NULL AND extract(dow FROM sd.start_d) IN (5, 6)
                    THEN r.weekend_ends_local ELSE r.ends_local END AS eff_ends_local) we
      CROSS JOIN LATERAL (
        SELECT (r.weekend_ends_local IS NOT NULL AND extract(dow FROM (sd.start_d + 1)) IN (5, 6)) AS next_is_weekend_ext,
               CASE WHEN r.weekend_ends_local IS NOT NULL AND extract(dow FROM (sd.start_d + 1)) IN (5, 6)
                    THEN r.weekend_ends_local ELSE r.ends_local END AS next_ends_local) nx
      CROSS JOIN LATERAL (
        SELECT sd.local_d,
               sd.local_t,
               sd.start_d,
               we.is_weekend_ext,
               we.eff_ends_local,
               extract(epoch FROM r.starts_local) AS s_sec,
               extract(epoch FROM we.eff_ends_local) AS e_sec,
               extract(epoch FROM nx.next_ends_local) AS ne_sec,
               r.ramp_minutes * 60.0 AS ramp_sec,
               r.taper_minutes * 60.0 AS taper_sec) c
      CROSS JOIN LATERAL (
        SELECT CASE WHEN c.e_sec > c.s_sec THEN c.e_sec - c.s_sec ELSE 86400.0 - c.s_sec + c.e_sec END AS win_sec,
               CASE WHEN c.ne_sec > c.s_sec THEN c.ne_sec - c.s_sec ELSE 86400.0 - c.s_sec + c.ne_sec END AS next_win_sec,
               CASE WHEN r.peak_starts_local IS NULL THEN NULL
                    WHEN extract(epoch FROM r.peak_starts_local) >= c.s_sec
                    THEN extract(epoch FROM r.peak_starts_local) - c.s_sec
                    ELSE 86400.0 - c.s_sec + extract(epoch FROM r.peak_starts_local) END AS ps_off,
               CASE WHEN r.peak_ends_local IS NULL THEN NULL
                    WHEN extract(epoch FROM r.peak_ends_local) >= c.s_sec
                    THEN extract(epoch FROM r.peak_ends_local) - c.s_sec
                    ELSE 86400.0 - c.s_sec + extract(epoch FROM r.peak_ends_local) END AS pe_off) m
      CROSS JOIN LATERAL (
        SELECT (c.start_d + r.starts_local) AT TIME ZONE r.tz AS start_ts,
               ((c.start_d + 1) + r.starts_local) AT TIME ZONE r.tz AS next_start_ts) d0
      CROSS JOIN LATERAL (
        SELECT d0.start_ts,
               LEAST(
                 ((c.start_d + CASE WHEN c.eff_ends_local <= r.starts_local THEN 1 ELSE 0 END) + c.eff_ends_local) AT TIME ZONE r.tz,
                 d0.start_ts + make_interval(secs => m.win_sec)
               ) AS end_ts,
               d0.next_start_ts,
               LEAST(
                 (((c.start_d + 1) + CASE WHEN nx.next_ends_local <= r.starts_local THEN 1 ELSE 0 END) + nx.next_ends_local) AT TIME ZONE r.tz,
                 d0.next_start_ts + make_interval(secs => m.next_win_sec)
               ) AS next_end_ts) d
      CROSS JOIN LATERAL (
        SELECT extract(epoch FROM (p_at - d.start_ts)) AS since_start_real,
               extract(epoch FROM (p_at - d.end_ts)) AS taper_s,
               extract(epoch FROM (d.next_start_ts - p_at)) AS to_next_start_s) ts
      CROSS JOIN LATERAL (
        SELECT least(r.target_players, 2 * greatest(2, coalesce(
                 (SELECT cg.handedness FROM public.cash_games cg WHERE cg.id = r.game_id), 6))) AS rings) g
      CROSS JOIN LATERAL (
        SELECT (p_at >= d.start_ts AND p_at < d.end_ts) AS in_window,
               (c.ramp_sec > 0 AND p_at >= d.end_ts AND ts.to_next_start_s > 0.0 AND ts.to_next_start_s <= c.ramp_sec) AS in_ramp,
               ((p_at >= d.start_ts AND p_at < d.end_ts)
                 OR (c.ramp_sec > 0 AND p_at >= d.end_ts AND ts.to_next_start_s > 0.0 AND ts.to_next_start_s <= c.ramp_sec)) AS active,
               (r.peak_starts_local IS NOT NULL
                 AND p_at >= d.start_ts AND p_at < d.end_ts
                 AND ts.since_start_real >= m.ps_off AND ts.since_start_real < m.pe_off) AS in_peak,
               (r.taper_minutes > 0
                 AND p_at >= d.end_ts
                 AND ts.taper_s >= 0.0
                 AND ts.taper_s < c.taper_sec
                 AND NOT (c.ramp_sec > 0 AND ts.to_next_start_s > 0.0 AND ts.to_next_start_s <= c.ramp_sec)) AS tapering,
               greatest(1,
                 r.target_players - floor(r.target_players
                   * least(1.0, greatest(0.0, ts.taper_s) / nullif(c.taper_sec, 0)))::integer
               ) AS taper_target) w
     WHERE r.game_id = p_game_id AND r.enabled
  ), jsonb_build_object('ruled', false, 'in_window', false, 'active', false,
                        'in_peak', false, 'tapering', false))
 );
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_lightning_prime_time_active(
  p_game_id uuid, p_at timestamptz DEFAULT clock_timestamp())
RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
 RETURN (
  SELECT coalesce((public.fn_lightning_prime_time_state(p_game_id, p_at) ->> 'active')::boolean, false)
 );
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_lightning_prime_time_target(p_game_id uuid, p_at timestamp with time zone DEFAULT clock_timestamp())
 RETURNS integer
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
 RETURN (
  -- The pool this ruled game must hold now (fn_lightning_prime_time_state):
  -- the peak target in the peak, the stepped target while tapering, 0 outside.
  SELECT CASE WHEN coalesce((x.s ->> 'active')::boolean, false)
                OR coalesce((x.s ->> 'tapering')::boolean, false)
              THEN (x.s ->> 'target_players')::integer ELSE 0 END
    FROM (SELECT public.fn_lightning_prime_time_state(p_game_id, p_at) AS s OFFSET 0) x
 );
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_lightning_prime_time_table(p_table_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
 RETURN (
  -- A ruled Lightning game's cash table rides on top of the Horse-only cap in
  -- its ramp and window, and through its taper (20261219005135), so none of
  -- its tables is chosen to yield while the evening's last hands run.
  SELECT coalesce((SELECT coalesce((x.s ->> 'active')::boolean, false)
                          OR coalesce((x.s ->> 'tapering')::boolean, false)
                     FROM public.tables t
                     CROSS JOIN LATERAL (SELECT public.fn_lightning_prime_time_state(t.cluster_id) AS s OFFSET 0) x
                    WHERE t.id = p_table_id AND t.cluster_id IS NOT NULL
                      AND t.tournament_id IS NULL), false)
 );
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_cash_cluster_human_demand(p_game_id uuid, p_now timestamp with time zone DEFAULT clock_timestamp())
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'pg_catalog', 'public'
AS $function$
BEGIN
 RETURN (
 -- WAVE 4 ACTIVE HUMAN DEMAND GUARD (20261222204500): a playing human (or one
 -- actively in an open non-sat-out non-disconnected lightning_pool_session with
 -- a non-sitting-out anchor seat, or within departure dwell) keeps demand true
 -- indefinitely; a human parked sitting out or disconnected does not hold a
 -- Horse pool open past 01:00 AM. Missing profile counts as a person (Law 10.5).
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
                            AND NOT coalesce(s.is_sitting_out, false)
                            AND p.is_horse IS DISTINCT FROM true))
   OR EXISTS (SELECT 1 FROM public.lightning_pool_session ps
               LEFT JOIN public.profiles p ON p.id = ps.player_id
               LEFT JOIN public.table_seats ts ON ts.id = ps.anchor_seat_id
              WHERE ps.cluster_id = p_game_id
                AND ps.exited_at IS NULL
                AND ps.state NOT IN ('sit_out', 'disconnected', 'leaving', 'closed')
                AND (ts.id IS NULL OR (ts.left_at IS NULL AND NOT coalesce(ts.is_sitting_out, false)))
                AND p.is_horse IS DISTINCT FROM true)
   OR EXISTS (SELECT 1 FROM public.cash_player_session cs
               LEFT JOIN public.profiles p ON p.id = cs.player_id
              WHERE cs.cluster_id = p_game_id AND cs.closed_at IS NULL
                AND p.is_horse IS DISTINCT FROM true
                AND NOT EXISTS (
                  SELECT 1 FROM public.table_seats s
                   WHERE s.table_id = cs.table_id
                     AND s.user_id = cs.player_id
                     AND s.left_at IS NULL
                     AND coalesce(s.is_sitting_out, false) IS TRUE)) AS present,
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
 FROM seen s
 );
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_horse_lightning_pool_room(p_game_id uuid, p_exclude uuid DEFAULT NULL::uuid)
 RETURNS TABLE(in_pool boolean, players integer, humans integer, target integer)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
#variable_conflict use_column
BEGIN
 RETURN QUERY
 -- WAVE 4 POOL SIZING GUARD (20261222204500): counts only active non-sitting-out
 -- non-disconnected humans so an AFK/disconnected human does not inflate the
 -- pool target by an extra six-max ring.
 WITH g AS (
  SELECT cg.id,
         (cg.cluster_mode IN ('lightning', 'pending_off') AND coalesce(cg.lightning_enabled, false)) AS in_pool,
         greatest(2, coalesce(cg.handedness, 6)) AS ring
    FROM public.cash_games cg
   WHERE cg.id = p_game_id
 ), seated AS (
  SELECT s.user_id,
         bool_or(coalesce(p.is_horse, false)) AS horse,
         bool_or(
           NOT coalesce(s.is_sitting_out, false)
           OR EXISTS (SELECT 1 FROM public.lightning_pool_session ps
                       WHERE ps.cluster_id = g.id
                         AND ps.player_id = s.user_id
                         AND ps.exited_at IS NULL
                         AND ps.state NOT IN ('sit_out', 'disconnected', 'leaving', 'closed')
                         AND NOT coalesce(s.is_sitting_out, false))
         ) AS active_seat
    FROM g
    JOIN public.tables t ON t.cluster_id = g.id
    JOIN public.table_seats s ON s.table_id = t.id
    LEFT JOIN public.profiles p ON p.id = s.user_id
   WHERE NOT coalesce(t.is_deleted, false) AND coalesce(t.lifecycle, '') <> 'closed'
     AND t.tournament_id IS NULL
     AND s.left_at IS NULL AND s.user_id IS NOT NULL
     AND NOT coalesce(s.leave_pending, false)
     AND s.user_id IS DISTINCT FROM p_exclude
   GROUP BY s.user_id
 )
 SELECT g.in_pool,
        (SELECT count(*) FROM seated)::integer,
        (SELECT count(*) FROM seated WHERE NOT horse AND active_seat)::integer,
        (g.ring * ((SELECT count(*) FROM seated WHERE NOT horse AND active_seat) + 2))::integer
   FROM g;
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_horse_lightning_pool_full(p_game_id uuid, p_exclude uuid DEFAULT NULL::uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
 RETURN (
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
     FROM public.fn_ca_horse_lightning_pool_room(p_game_id, p_exclude) r), false)
 );
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_lightning_pool_needs_ring(p_game_id uuid, p_exclude uuid DEFAULT NULL::uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
 RETURN (
 -- A LIGHTNING POOL IS SIZED TO ITS PEOPLE (20261206000259), PRIME TIME
 -- (20261218031113, 20261218142726), AND ON-DEMAND / MID-TAPER HUMAN RE-BOOST
 -- (20261221125000): admits Rings 2-3 while in lightning, OR in must_move /
 -- pending_on during prime time (bounded by target + one ring), OR whenever an
 -- active playing human sits in any enabled Lightning game below its
 -- ring * (humans + 2) target (both mid-taper re-boost and on-demand seeding
 -- of dormant Lightning stakes).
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
                        + greatest(2, coalesce(cg.handedness, 6)))
              OR (cg.cluster_mode IN ('must_move', 'pending_on')
                  AND coalesce((SELECT r.humans > 0 AND r.players < r.target
                                  FROM public.fn_ca_horse_lightning_pool_room(p_game_id, p_exclude) r), false)))
    )
    AND coalesce((public.fn_cash_cluster_human_demand(p_game_id) ->> 'demand')::boolean, false)
    AND NOT public.fn_ca_horse_lightning_pool_full(p_game_id, p_exclude)
 );
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_horse_fleet_metrics(p_decided_minutes integer DEFAULT 10)
 RETURNS TABLE(running integer, decided integer, decided_over_minutes integer, oldest_decided_minutes integer, horses_seated integer, horses_in_decided integer, unbatched_fee_running integer, lane_g_waiters integer, lane_f_waiters integer, lane_b_waiters integer, lane_waiters_oldest_ms integer, deadlocks_total bigint)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_minutes integer := LEAST(1440, GREATEST(1, COALESCE(p_decided_minutes, 10)));
BEGIN
  RETURN QUERY
  WITH decided AS (
    -- A RUNNING tournament with at most one player still 'playing' has been
    -- decided by the cards; everything after that is settlement, and a horse
    -- seated there is committed to a game nothing can happen in.
    SELECT t.id, t.updated_at
      FROM public.tournaments t
     WHERE t.status = 'RUNNING'
       AND (SELECT count(*) FROM public.tournament_players tp
             WHERE tp.tournament_id = t.id AND tp.status = 'playing') <= 1
  ),
  lanes AS (
    SELECT l.classid, l.objid, l.pid
      FROM pg_catalog.pg_locks l
     WHERE l.locktype = 'advisory' AND NOT l.granted
       -- The three settlement lanes by their advisory key pair. The keys are
       -- given as numbers, not as their source strings: fn_ca_settlement_lane_
       -- doctrine() holds that the finish lane is NAMED only by the three
       -- helpers that take it, and an observer that spelled the key in a
       -- comment would read as a fourth. G is the platform-wide settlement
       -- lane, F the finish lane, B the hand-settlement barrier.
       AND ((l.classid = 4265093629 AND l.objid = 1253463894)   -- G
         OR (l.classid = 1162513398 AND l.objid = 3172327781)   -- F
         OR (l.classid = 880566413 AND l.objid = 1926503905))   -- B
  ),
  uncaptured AS MATERIALIZED (
    SELECT rr.id, rr.tournament_id
      FROM public.rake_records rr
      JOIN public.tournaments t ON t.id = rr.tournament_id AND t.status = 'RUNNING'
      LEFT JOIN public.accounting_tournament_fee_batches b ON b.rake_record_id = rr.id
     WHERE rr.is_tournament AND rr.rake_amount > 0
       AND b.status IS DISTINCT FROM 'captured'
  )
  SELECT
    (SELECT count(*) FROM public.tournaments t WHERE t.status = 'RUNNING')::int,
    (SELECT count(*) FROM decided)::int,
    (SELECT count(*) FROM decided d WHERE d.updated_at < statement_timestamp() - make_interval(mins => v_minutes))::int,
    COALESCE((SELECT floor(extract(epoch FROM (statement_timestamp() - min(d.updated_at))) / 60) FROM decided d), 0)::int,
    (SELECT count(*) FROM public.table_seats s WHERE s.left_at IS NULL AND s.horse_id IS NOT NULL)::int,
    (SELECT count(*) FROM public.table_seats s
       JOIN public.tables tb ON tb.id = s.table_id
      WHERE s.left_at IS NULL AND s.horse_id IS NOT NULL
        AND tb.tournament_id IN (SELECT d.id FROM decided d))::int,
    -- Count uncaptured fees unless the original close can validate every
    -- immutable charge and historical earning term through its shared plan.
    -- A label or incident window alone never proves capture eligibility.
    -- Only a fee that is not captured is asked (20261225): the capture mark is
    -- one index read, the shared plan is about a millisecond a fee, and an
    -- evening's running events hold thousands of captured fees.
    (SELECT count(DISTINCT f.tournament_id) FROM uncaptured f
      WHERE NOT smarter_private.owner_direct_fee_close_ready(f.id))::int,
    (SELECT count(*) FROM lanes l WHERE l.classid = 4265093629)::int,
    (SELECT count(*) FROM lanes l WHERE l.classid = 1162513398)::int,
    (SELECT count(*) FROM lanes l WHERE l.classid = 880566413)::int,
    COALESCE((SELECT max(floor(extract(epoch FROM (clock_timestamp() - a.query_start)) * 1000))
                FROM lanes l JOIN pg_catalog.pg_stat_activity a ON a.pid = l.pid), 0)::int,
    (SELECT d.deadlocks FROM pg_catalog.pg_stat_database d WHERE d.datname = current_database());
END;
$function$;

-- Already closed to browsers; stated again so this file says who may ask.
REVOKE ALL ON FUNCTION public.fn_lightning_prime_time_state(uuid,timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_lightning_prime_time_state(uuid,timestamptz) TO service_role;
REVOKE ALL ON FUNCTION public.fn_lightning_prime_time_active(uuid,timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_lightning_prime_time_active(uuid,timestamptz) TO service_role;
REVOKE ALL ON FUNCTION public.fn_lightning_prime_time_target(uuid,timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_lightning_prime_time_target(uuid,timestamptz) TO service_role;
REVOKE ALL ON FUNCTION public.fn_lightning_prime_time_table(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_lightning_prime_time_table(uuid) TO service_role;
REVOKE ALL ON FUNCTION public.fn_cash_cluster_human_demand(uuid,timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_cash_cluster_human_demand(uuid,timestamptz) TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_horse_lightning_pool_room(uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_horse_lightning_pool_room(uuid,uuid) TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_horse_lightning_pool_full(uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_horse_lightning_pool_full(uuid,uuid) TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_lightning_pool_needs_ring(uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_lightning_pool_needs_ring(uuid,uuid) TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_horse_fleet_metrics(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_horse_fleet_metrics(integer) TO service_role;

-- @probe-for: public.fn_lightning_prime_time_state
-- @probe-for: public.fn_lightning_prime_time_active
-- @probe-for: public.fn_lightning_prime_time_target
-- @probe-for: public.fn_lightning_prime_time_table
-- @probe-for: public.fn_cash_cluster_human_demand
-- @probe-for: public.fn_ca_horse_lightning_pool_room
-- @probe-for: public.fn_ca_horse_lightning_pool_full
-- @probe-for: public.fn_ca_lightning_pool_needs_ring
-- @probe-for: public.fn_ca_horse_fleet_metrics
DO $probe$
DECLARE
  v_nobody uuid := gen_random_uuid();
  v_fleet record;
BEGIN
  IF (public.fn_lightning_prime_time_state(v_nobody) ->> 'ruled')::boolean
     OR public.fn_lightning_prime_time_active(v_nobody)
     OR public.fn_lightning_prime_time_target(v_nobody) <> 0
     OR public.fn_lightning_prime_time_table(v_nobody)
     OR (public.fn_cash_cluster_human_demand(v_nobody) ->> 'demand')::boolean
     OR EXISTS (SELECT 1 FROM public.fn_ca_horse_lightning_pool_room(v_nobody))
     OR public.fn_ca_horse_lightning_pool_full(v_nobody)
     OR public.fn_ca_lightning_pool_needs_ring(v_nobody) THEN
    RAISE EXCEPTION 'a Lightning question answers differently for an unknown game';
  END IF;
  SELECT * INTO STRICT v_fleet FROM public.fn_ca_horse_fleet_metrics(10);
  IF v_fleet.running IS NULL OR v_fleet.unbatched_fee_running IS NULL
     OR v_fleet.unbatched_fee_running > v_fleet.running THEN
    RAISE EXCEPTION 'the Horse fleet reading does not answer';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
COMMIT;
