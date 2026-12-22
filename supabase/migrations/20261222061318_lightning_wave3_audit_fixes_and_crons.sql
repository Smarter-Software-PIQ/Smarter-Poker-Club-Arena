-- @live-proof: md5(pg_get_functiondef('public.fn_lightning_prime_time_state(uuid,timestamp with time zone)'::regprocedure)) = '980587d54735294e924dd269b1410741' AND md5(pg_get_functiondef('public.fn_lightning_prime_time_running_games(timestamp with time zone,boolean)'::regprocedure)) = '89869d0d0a68862d423c37ec0d98ce38' AND md5(pg_get_functiondef('public.fn_lightning_prime_time_lobby_read(uuid,uuid,timestamp with time zone)'::regprocedure)) = 'e7ef392d277581894400d09d3d019878' AND md5(pg_get_functiondef('public.fn_set_lightning_prime_time_evening_alerts(boolean)'::regprocedure)) = '90b6f5e277fd3c02eab341870dadc907' AND md5(pg_get_functiondef('public.fn_cash_lightning_taper_health(uuid,text,jsonb,timestamp with time zone)'::regprocedure)) = '704ab190de2a7ba7041980164796b91e' AND md5(pg_get_functiondef('public.fn_lightning_prime_time_check()'::regprocedure)) = 'ffa6dbf65fe0f0cc399d8812653be59b' AND md5(pg_get_functiondef('public.fn_ca_lightning_reap_orphaned_sessions(text,timestamp with time zone,integer)'::regprocedure)) = '1dc4d3b122db83f54d925d1be0b0b63c' AND md5(pg_get_functiondef('public.fn_cash_lightning_dormant_demand(integer)'::regprocedure)) = 'dee38d6b67d0f5f741e96c4c19ef6c59' AND md5(pg_get_functiondef('public.fn_lightning_prime_time_evening_report(date)'::regprocedure)) = '20e2d5e07606bdaf728b390dbf9ffff0' AND md5(pg_get_functiondef('public.fn_lightning_prime_time_alert_send(timestamp with time zone)'::regprocedure)) = '137da52965126b8535b1f64640d62f8f' AND regexp_replace(pg_get_functiondef('public.fn_lightning_prime_time_state(uuid,timestamp with time zone)'::regprocedure), '--[^\n]*', '', 'g') !~ 'is_horse|horse_id' AND regexp_replace(pg_get_functiondef('public.fn_lightning_prime_time_check()'::regprocedure), '--[^\n]*', '', 'g') !~ 'is_horse|horse_id' AND regexp_replace(pg_get_functiondef('public.fn_lightning_prime_time_evening_report(date)'::regprocedure), '--[^\n]*', '', 'g') !~ 'is_horse|horse_id' AND position('lightning_bomb_pot' IN pg_get_functiondef('public.fn_lightning_prime_time_check()'::regprocedure)) > 0 AND (NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'lightning-orphan-session-reap-15m') OR EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'lightning-orphan-session-reap-15m' AND schedule = '4,19,34,49 * * * *' AND active)) AND (NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'lightning-morning-digest-daily') OR EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'lightning-morning-digest-daily' AND schedule = '18 14 * * *' AND active))
-- 20261222061318_lightning_wave3_audit_fixes_and_crons.sql
-- Wave 3 Lightning DB & Cron Audit Hardening (2026-12-22):
--   1. fn_lightning_prime_time_state: unify in_window/tapering/ramp on one
--      DST-safe UTC boundary (fixes DST Fall-Back Saturday + weekend_ends_local
--      skipping taper) and expose window_starts_at / window_ends_at.
--   2. fn_lightning_prime_time_running_games: read window_ends_at from
--      fn_lightning_prime_time_state (fixes weekend_ends_local & DST ends_at).
--   3. fn_lightning_prime_time_lobby_read: anchor hands_today to session
--      window_starts_at in r.tz (no 00:00 CST mid-session reset), use strict
--      60-minute window (>), and allow union members from non-host clubs
--      while preserving strict cross-union isolation (T9).
--   4. fn_set_lightning_prime_time_evening_alerts: stop silently enabling
--      10 AM morning alerts for non-Lightning users who only toggle 5 PM peak.
--   5. fn_cash_lightning_taper_health: cover full 01:01-01:45 collapse window
--      and unbounded post-taper stranded-Horses window (>= 15 min after taper
--      end until next active window) with zero premature auto-close.
--   6. fn_lightning_prime_time_check (patched in place): close stale
--      prime_time_ramp and prime_time_floor alerts when active flips false.
--   7. fn_ca_lightning_reap_orphaned_sessions: exclude closed tables on active
--      seat check, emit pool_player_left forensic event, include reaped alias,
--      and schedule off-minute 15m pg_cron lightning-orphan-session-reap-15m.
--   8. fn_cash_lightning_dormant_demand: include cash_player_session must_move
--      human demand, exclude Horses/closed/tournament/sat-out from live_seated,
--      and use LEFT JOIN profiles.
--   9. fn_lightning_prime_time_evening_report: honor weekend_ends_local + DST
--      v_to and extend alert scan through v_taper_to + 1h for prime_time_taper.
--  10. fn_lightning_prime_time_alert_send: deduplicate no_game_running audit
--      rows per (alert_date, alert_slot).
--  11. Schedule daily off-minute pg_cron lightning-morning-digest-daily.
--
-- Fixed in place 2026-12-22 (install refused twice, apply runs 51031794014 and
-- 51065985360, ERROR 57014 inside the 8 s budget; it also held
-- 20261222081500 behind it): fn_cash_lightning_dormant_demand read
-- clock_timestamp() inside every row filter and ran its session-overlap check
-- across the whole Horse session history, over two minutes on production. It
-- now reads the clock once and narrows to people inside the window before
-- comparing sessions: 1.6 s on production, same output. No other statement
-- in this file changed.

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

DO $preimage$
BEGIN
  IF md5(pg_get_functiondef('public.fn_lightning_prime_time_state(uuid,timestamp with time zone)'::regprocedure))
       IS DISTINCT FROM '3cb86a453fcee2ba888f649a681efd3b' THEN
    RAISE EXCEPTION 'lightning_wave3_predecessor_changed:fn_lightning_prime_time_state';
  END IF;
  IF md5(pg_get_functiondef('public.fn_lightning_prime_time_running_games(timestamp with time zone,boolean)'::regprocedure))
       IS DISTINCT FROM 'c8e2df97c1ca133bb1ea83e74aec51fb' THEN
    RAISE EXCEPTION 'lightning_wave3_predecessor_changed:fn_lightning_prime_time_running_games';
  END IF;
  IF md5(pg_get_functiondef('public.fn_lightning_prime_time_lobby_read(uuid,uuid,timestamp with time zone)'::regprocedure))
       IS DISTINCT FROM 'aa706569864fa42ceb69a4473e69d597' THEN
    RAISE EXCEPTION 'lightning_wave3_predecessor_changed:fn_lightning_prime_time_lobby_read';
  END IF;
  IF md5(pg_get_functiondef('public.fn_set_lightning_prime_time_evening_alerts(boolean)'::regprocedure))
       IS DISTINCT FROM '560dfb52a990c5a6de5c34b54aa9e5c6' THEN
    RAISE EXCEPTION 'lightning_wave3_predecessor_changed:fn_set_lightning_prime_time_evening_alerts';
  END IF;
  IF md5(pg_get_functiondef('public.fn_cash_lightning_taper_health(uuid,text,jsonb,timestamp with time zone)'::regprocedure))
       IS DISTINCT FROM 'd3c5d0adc953932062b88a3360af39c2' THEN
    RAISE EXCEPTION 'lightning_wave3_predecessor_changed:fn_cash_lightning_taper_health';
  END IF;
  IF md5(pg_get_functiondef('public.fn_lightning_prime_time_check()'::regprocedure))
       IS DISTINCT FROM '7597a6627a881408955c2d6b5f96ad58' THEN
    RAISE EXCEPTION 'lightning_wave3_predecessor_changed:fn_lightning_prime_time_check';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_lightning_reap_orphaned_sessions(text,timestamp with time zone,integer)'::regprocedure))
       IS DISTINCT FROM 'c3d4cf6e5f5377d45f5ca799734a82b9' THEN
    RAISE EXCEPTION 'lightning_wave3_predecessor_changed:fn_ca_lightning_reap_orphaned_sessions';
  END IF;
  IF md5(pg_get_functiondef('public.fn_cash_lightning_dormant_demand(integer)'::regprocedure))
       IS DISTINCT FROM '212361f173a6c729fe29fee35b6fc1a8' THEN
    RAISE EXCEPTION 'lightning_wave3_predecessor_changed:fn_cash_lightning_dormant_demand';
  END IF;
  IF md5(pg_get_functiondef('public.fn_lightning_prime_time_evening_report(date)'::regprocedure))
       IS DISTINCT FROM '8276a9209d5f3ca3f2f5548040d35944' THEN
    RAISE EXCEPTION 'lightning_wave3_predecessor_changed:fn_lightning_prime_time_evening_report';
  END IF;
  IF md5(pg_get_functiondef('public.fn_lightning_prime_time_alert_send(timestamp with time zone)'::regprocedure))
       IS DISTINCT FROM '55b3bb0015fb7fba0e4e9b9952e167cd' THEN
    RAISE EXCEPTION 'lightning_wave3_predecessor_changed:fn_lightning_prime_time_alert_send';
  END IF;
END
$preimage$;

-- ── 1. Unified DST-safe & weekend-aware prime-time state clock ────────────
CREATE OR REPLACE FUNCTION public.fn_lightning_prime_time_state(p_game_id uuid, p_at timestamp with time zone DEFAULT clock_timestamp())
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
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
                        'in_peak', false, 'tapering', false));
$function$;
REVOKE ALL ON FUNCTION public.fn_lightning_prime_time_state(uuid, timestamp with time zone) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_lightning_prime_time_state(uuid, timestamp with time zone) TO service_role;

-- ── 2. Weekend & DST-safe running_games ends_at from state clock ──────────
CREATE OR REPLACE FUNCTION public.fn_lightning_prime_time_running_games(p_at timestamp with time zone DEFAULT clock_timestamp(), p_in_window boolean DEFAULT false)
 RETURNS TABLE(game_id uuid, union_id uuid, label text, players integer, live_tables integer, ends_at timestamp with time zone)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
  -- Wave 3 fix (20261222061318): reads window_ends_at directly from
  -- fn_lightning_prime_time_state so weekend_ends_local and DST transitions
  -- always return the exact authoritative session end instant. Law 10.5 clean.
  SELECT r.game_id, g.union_id,
         btrim(regexp_replace(r.label, '\s*\([^)]*\)\s*$', '')),
         c.players, c.live_tables,
         (st.j ->> 'window_ends_at')::timestamptz
    FROM public.cash_lightning_prime_time r
    JOIN public.cash_games g ON g.id = r.game_id
    CROSS JOIN LATERAL (SELECT public.fn_lightning_prime_time_state(r.game_id, p_at) AS j OFFSET 0) st
    CROSS JOIN LATERAL public.fn_cash_prime_time_census(r.game_id) c
   WHERE r.enabled
     AND CASE WHEN p_in_window
              THEN coalesce((st.j ->> 'in_window')::boolean, false)
              ELSE coalesce((st.j ->> 'active')::boolean, false) END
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

-- ── 3. Lobby read: session-anchored hands_today, strict 60m, union member ─
CREATE OR REPLACE FUNCTION public.fn_lightning_prime_time_lobby_read(p_user uuid, p_club_id uuid, p_at timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_union uuid;
  v_games jsonb;
  v_ends timestamptz;
  v_next timestamptz;
  v_alerts boolean;
  v_evening_alerts boolean;
  v_total_hands_today integer := 0;
  v_minute_at timestamptz := date_trunc('minute', p_at);
BEGIN
  IF p_user IS NULL OR p_club_id IS NULL OR p_at IS NULL THEN
    RETURN jsonb_build_object('in_window', false, 'games', '[]'::jsonb,
                              'total_hands_today', 0,
                              'alerts', false, 'evening_alerts', false, 'server_now', p_at);
  END IF;

  SELECT coalesce(c.union_id, CASE WHEN coalesce(c.is_union, false) THEN c.id END)
    INTO v_union FROM public.clubs c WHERE c.id = p_club_id;

  -- Admit active members of p_club_id OR any active club inside the same union
  -- (so TablePage/LightningEntryPage passing cash_games.club_id works for all
  -- sibling clubs in the union while preserving strict cross-union isolation).
  IF NOT EXISTS (
       SELECT 1
         FROM public.club_members cm
         JOIN public.clubs mc ON mc.id = cm.club_id
        WHERE cm.user_id = p_user
          AND cm.status IN ('active', 'approved')
          AND cm.departed_at IS NULL
          AND (
            cm.club_id = p_club_id
            OR (v_union IS NOT NULL
                AND coalesce(mc.union_id, CASE WHEN coalesce(mc.is_union, false) THEN mc.id END) = v_union)
          )) THEN
    RETURN jsonb_build_object('in_window', false, 'games', '[]'::jsonb,
                              'total_hands_today', 0,
                              'alerts', false, 'evening_alerts', false, 'server_now', p_at);
  END IF;

  WITH running AS (
    SELECT g.game_id, g.label, g.players, g.live_tables, g.ends_at,
           coalesce((
             SELECT sum(m.hands)::integer
               FROM public.cash_lightning_game_minute m
              WHERE m.game_id = g.game_id
                AND m.minute >= coalesce(
                      (public.fn_lightning_prime_time_state(g.game_id, p_at) ->> 'window_starts_at')::timestamptz,
                      ((p_at AT TIME ZONE 'America/Chicago')::date + time '00:00') AT TIME ZONE 'America/Chicago'
                    )
                AND m.minute <= v_minute_at
           ), 0) AS hands_today,
           coalesce((
             SELECT sum(m.hands)::integer
               FROM public.cash_lightning_game_minute m
              WHERE m.game_id = g.game_id
                AND m.minute > v_minute_at - interval '60 minutes'
                AND m.minute <= v_minute_at
           ), 0) AS hands_per_hour,
           (
             SELECT (percentile_cont(0.5) WITHIN GROUP (ORDER BY ph.waited_ms))::integer
               FROM public.cash_lightning_person_hand ph
              WHERE ph.game_id = g.game_id
                AND ph.formed_at >= p_at - interval '6 hours' AND ph.formed_at <= p_at
                AND ph.waited_ms IS NOT NULL
           ) AS median_wait_ms
      FROM public.fn_lightning_prime_time_running_games(p_at, true) g
     WHERE v_union IS NOT NULL AND g.union_id = v_union
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'game_id', r.game_id,
           'label', r.label,
           'players', r.players,
           'live_tables', r.live_tables,
           'hands_today', r.hands_today,
           'hands_per_hour', r.hands_per_hour,
           'median_wait_ms', r.median_wait_ms) ORDER BY r.label), '[]'::jsonb),
         min(r.ends_at),
         coalesce(sum(r.hands_today)::integer, 0)
    INTO v_games, v_ends, v_total_hands_today
    FROM running r;

  SELECT min(CASE WHEN (p_at AT TIME ZONE r.tz)::time < r.starts_local
                  THEN ((p_at AT TIME ZONE r.tz)::date + r.starts_local) AT TIME ZONE r.tz
                  ELSE ((p_at AT TIME ZONE r.tz)::date + 1 + r.starts_local) AT TIME ZONE r.tz END)
    INTO v_next
    FROM public.cash_lightning_prime_time r
    JOIN public.cash_games g ON g.id = r.game_id
   WHERE r.enabled AND v_union IS NOT NULL AND g.union_id = v_union;

  SELECT coalesce(ap.enabled,
                  p_user IN (SELECT s.player_id FROM public.lightning_pool_session s)),
         coalesce(ap.evening_enabled, false)
    INTO v_alerts, v_evening_alerts
    FROM (SELECT 1) one
    LEFT JOIN public.lightning_prime_time_alert_prefs ap ON ap.user_id = p_user;

  RETURN jsonb_build_object(
    'in_window', jsonb_array_length(v_games) > 0,
    'games', v_games,
    'total_hands_today', coalesce(v_total_hands_today, 0),
    'ends_at', v_ends,
    'next_starts_at', v_next,
    'alerts', coalesce(v_alerts, false),
    'evening_alerts', coalesce(v_evening_alerts, false),
    'server_now', p_at);
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_lightning_prime_time_lobby_read(uuid, uuid, timestamp with time zone) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_lightning_prime_time_lobby_read(uuid, uuid, timestamp with time zone) TO service_role;

-- ── 4. Stop silently opting users into morning alerts on 5 PM toggle ──────
CREATE OR REPLACE FUNCTION public.fn_set_lightning_prime_time_evening_alerts(p_enabled boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'not_signed_in' USING ERRCODE = '28000'; END IF;
  IF p_enabled IS NULL THEN RAISE EXCEPTION 'p_enabled is required' USING ERRCODE = '22004'; END IF;
  INSERT INTO public.lightning_prime_time_alert_prefs(user_id, enabled, evening_enabled, updated_at)
  VALUES (
    v_uid,
    coalesce(
      (SELECT ap.enabled FROM public.lightning_prime_time_alert_prefs ap WHERE ap.user_id = v_uid),
      EXISTS (SELECT 1 FROM public.lightning_pool_session s WHERE s.player_id = v_uid)
    ),
    p_enabled,
    now()
  )
  ON CONFLICT (user_id) DO UPDATE SET evening_enabled = EXCLUDED.evening_enabled, updated_at = now();
  RETURN jsonb_build_object('evening_alerts', p_enabled);
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_set_lightning_prime_time_evening_alerts(boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_set_lightning_prime_time_evening_alerts(boolean) TO authenticated, service_role;

-- ── 5. Taper health: full collapse window & unbounded post-taper check ────
CREATE OR REPLACE FUNCTION public.fn_cash_lightning_taper_health(
  p_game_id uuid,
  p_label text,
  p_state jsonb,
  p_at timestamp with time zone DEFAULT clock_timestamp()
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
-- WAVE 3 TAPER HEALTH GUARD (20261222061318): read-only alert audit covering
-- the full early/mid taper (taper_s 60..2700s, while target >= 4) AND the
-- unbounded post-taper window (since_taper_end_s >= 900s until next active
-- window), so neither collapse nor stranded Horses auto-close while broken.
DECLARE
  v_key text := 'lightning_prime_time_taper:' || p_game_id;
  v_tapering boolean := coalesce((p_state ->> 'tapering')::boolean, false);
  v_active boolean := coalesce((p_state ->> 'active')::boolean, false);
  v_taper_s numeric := (p_state ->> 'taper_s')::numeric;
  v_since_end_s numeric := (p_state ->> 'since_taper_end_s')::numeric;
  v_players integer := 0;
  v_people integer := 0;
  v_tables integer := 0;
  v_dem jsonb;
  v_fault text := NULL;
BEGIN
  IF v_active THEN
    PERFORM public.fn_lightning_alert_close(v_key);
    RETURN jsonb_build_object('status', 'active_skip');
  END IF;

  SELECT c.players, c.people, c.live_tables
    INTO v_players, v_people, v_tables
    FROM public.fn_cash_prime_time_census(p_game_id) c;

  IF v_tapering AND v_taper_s IS NOT NULL AND v_taper_s >= 60 AND v_taper_s <= 2700 THEN
    IF coalesce(v_players, 0) = 0 AND coalesce(v_people, 0) = 0 THEN
      v_fault := format('%s collapsed to 0 players %s s into its organic taper (expected gradual wind-down)',
                        p_label, round(v_taper_s));
    END IF;
  ELSIF NOT v_tapering AND v_since_end_s IS NOT NULL AND v_since_end_s >= 900 THEN
    v_dem := public.fn_cash_cluster_human_demand(p_game_id, p_at);
    IF coalesce(v_people, 0) = 0
       AND NOT coalesce((v_dem ->> 'people_present')::boolean, false)
       AND NOT coalesce((v_dem ->> 'within_dwell')::boolean, false)
       AND coalesce(v_players, 0) > 2 THEN
      v_fault := format('%s still has %s players seated %s min after taper ended with 0 humans',
                        p_label, v_players, round(v_since_end_s / 60.0));
    END IF;
  END IF;

  IF v_fault IS NOT NULL THEN
    PERFORM public.fn_lightning_alert_raise('prime_time_taper', p_game_id, v_key, 'warning', v_fault,
      jsonb_build_object('players', v_players, 'people', v_people, 'live_tables', v_tables,
                         'tapering', v_tapering, 'taper_s', v_taper_s, 'since_taper_end_s', v_since_end_s));
    RETURN jsonb_build_object('status', 'raised', 'fault', v_fault);
  END IF;

  PERFORM public.fn_lightning_alert_close(v_key);
  RETURN jsonb_build_object('status', 'ok', 'players', v_players, 'people', v_people);
END
$function$;
REVOKE ALL ON FUNCTION public.fn_cash_lightning_taper_health(uuid, text, jsonb, timestamp with time zone) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_cash_lightning_taper_health(uuid, text, jsonb, timestamp with time zone) TO service_role;

-- ── 6. Patch fn_lightning_prime_time_check in place to close stale alerts ─
DO $patch_pt_check$
DECLARE
  s text := pg_get_functiondef('public.fn_lightning_prime_time_check()'::regprocedure);
  o constant text := $o$IF NOT coalesce((v_state ->> 'active')::boolean, false) THEN PERFORM public.fn_cash_lightning_taper_health(r.game_id, r.label, v_state); CONTINUE; END IF;$o$;
  n constant text := $n$IF NOT coalesce((v_state ->> 'active')::boolean, false) THEN PERFORM public.fn_lightning_alert_close('lightning_prime_time_ramp:' || r.game_id); PERFORM public.fn_lightning_alert_close('lightning_prime_time_floor:' || r.game_id); PERFORM public.fn_cash_lightning_taper_health(r.game_id, r.label, v_state); CONTINUE; END IF;$n$;
BEGIN
  IF (length(s) - length(replace(s, o, ''))) / length(o) <> 1 THEN
    RAISE EXCEPTION 'patch_pt_check_wave3_anchor_not_unique';
  END IF;
  EXECUTE replace(s, o, n);
  IF position('lightning_bomb_pot' IN pg_get_functiondef('public.fn_lightning_prime_time_check()'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'fn_lightning_prime_time_check lost lightning_bomb_pot';
  END IF;
  IF regexp_replace(pg_get_functiondef('public.fn_lightning_prime_time_check()'::regprocedure), '--[^\n]*', '', 'g') ~ 'is_horse|horse_id' THEN
    RAISE EXCEPTION 'fn_lightning_prime_time_check violated law 10.5';
  END IF;
END
$patch_pt_check$;

-- ── 7. Orphan session reaper: closed-table filter, pool_player_left, cron ─
CREATE OR REPLACE FUNCTION public.fn_ca_lightning_reap_orphaned_sessions(
  p_reason text DEFAULT 'engine_restart',
  p_now timestamp with time zone DEFAULT clock_timestamp(),
  p_limit integer DEFAULT 200
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
-- WAVE 3 ORPHAN SESSION CLEANUP (20261222061318): excludes closed tables from
-- active-seat check, emits standard pool_player_left forensic event on every
-- closed orphan, returns both closed and reaped counts, and runs on 15m cron.
DECLARE
  s record;
  v_closed integer := 0;
  v_ids jsonb := '[]'::jsonb;
  v_reason text := coalesce(nullif(trim(p_reason), ''), 'engine_restart');
  v_at timestamptz := least(coalesce(p_now, clock_timestamp()), clock_timestamp());
  v_stack numeric;
  v_table_id uuid;
BEGIN
  FOR s IN
    SELECT ps.id, ps.cluster_id, ps.player_id, ps.entered_at, ps.anchor_seat_id, ps.cluster_epoch
      FROM public.lightning_pool_session ps
     WHERE ps.exited_at IS NULL
       AND ps.entered_at <= v_at - interval '30 seconds'
       AND NOT EXISTS (
         SELECT 1 FROM public.cash_games fz
          WHERE fz.id = ps.cluster_id AND fz.cluster_mode = 'frozen'
       )
       AND NOT EXISTS (
         SELECT 1
           FROM public.table_seats ts
           JOIN public.tables t ON t.id = ts.table_id
          WHERE ts.id = ps.anchor_seat_id
            AND ts.left_at IS NULL
            AND NOT coalesce(t.is_deleted, false)
            AND coalesce(t.lifecycle, '') <> 'closed'
       )
       AND NOT EXISTS (
         SELECT 1
           FROM public.table_seats ts2
           JOIN public.tables t2 ON t2.id = ts2.table_id
          WHERE ts2.user_id = ps.player_id
            AND ts2.left_at IS NULL
            AND t2.cluster_id = ps.cluster_id
            AND NOT coalesce(t2.is_deleted, false)
            AND coalesce(t2.lifecycle, '') <> 'closed'
       )
       AND public.fn_lightning_player_live_hand(ps.player_id, ps.cluster_id) IS NULL
       AND NOT EXISTS (
         SELECT 1 FROM public.lightning_reservation r
          WHERE r.cluster_id = ps.cluster_id
            AND r.player_id = ps.player_id
            AND r.state IN ('pending', 'committed')
       )
     ORDER BY ps.entered_at ASC, ps.id ASC
     LIMIT least(greatest(1, coalesce(p_limit, 200)), 500)
       FOR UPDATE OF ps SKIP LOCKED
  LOOP
    UPDATE public.lightning_pool_session ps
       SET exited_at = greatest(v_at, ps.entered_at),
           exit_reason = v_reason,
           state = 'closed',
           ending_stack = coalesce(ps.ending_stack, public.fn_lightning_pool_stack(ps.id)),
           updated_at = v_at
     WHERE ps.id = s.id AND ps.exited_at IS NULL
    RETURNING ps.ending_stack INTO v_stack;

    IF FOUND THEN
      UPDATE public.lightning_pool_slot sl
         SET closed_at = greatest(v_at, sl.opened_at),
             close_reason = 'pool_session_exited',
             updated_at = v_at
       WHERE sl.pool_session_id = s.id AND sl.closed_at IS NULL;

      SELECT ts.table_id INTO v_table_id
        FROM public.table_seats ts
       WHERE ts.id = s.anchor_seat_id;

      INSERT INTO public.cash_cluster_events (game_id, table_id, kind, payload, cluster_epoch)
      VALUES (
        s.cluster_id,
        v_table_id,
        'pool_player_left',
        jsonb_build_object(
          'cluster_id', s.cluster_id,
          'cluster_epoch', s.cluster_epoch,
          'player_id', s.player_id,
          'pool_session_id', s.id,
          'anchor_seat_id', s.anchor_seat_id,
          'reason', v_reason,
          'ending_stack', v_stack,
          'at', v_at
        ),
        s.cluster_epoch
      );

      v_closed := v_closed + 1;
      v_ids := v_ids || to_jsonb(s.id);
    END IF;
  END LOOP;

  RETURN jsonb_build_object(
    'ok', true,
    'closed', v_closed,
    'reaped', v_closed,
    'session_ids', v_ids,
    'reason', v_reason
  );
END
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_lightning_reap_orphaned_sessions(text, timestamp with time zone, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_lightning_reap_orphaned_sessions(text, timestamp with time zone, integer) TO service_role;

-- ── 8. Dormant demand: include must_move cash_player_session & real humans ─
CREATE OR REPLACE FUNCTION public.fn_cash_lightning_dormant_demand(p_days integer DEFAULT 14)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
-- WAVE 3 DORMANT STAKE DEMAND TRACKER (20261222061318): measures real human
-- demand across BOTH lightning_pool_session and must_move cash_player_session,
-- counts only active non-sat-out humans in live_seated, and uses LEFT JOIN
-- profiles (Law 10.5: missing profile counts as a person).
  WITH win AS MATERIALIZED (
    -- One clock read for the whole report. Reading clock_timestamp() inside
    -- each row filter (the first Wave 3 shape) made every bound volatile and
    -- ran the session overlap check across the whole Horse session history:
    -- over two minutes on production, refused by the 8 s install budget
    -- (apply runs 51031794014 and 51065985360).
    SELECT d.days,
           t.at,
           t.at - make_interval(days => d.days) AS since
      FROM (SELECT least(greatest(coalesce(p_days, 14), 1), 90) AS days) d
      CROSS JOIN (SELECT clock_timestamp() AS at) t
  ),
  dormant AS (
    SELECT cg.id AS game_id, cg.name, cg.cluster_mode, cg.handedness,
           (SELECT count(DISTINCT s.user_id)::integer
              FROM public.table_seats s
              JOIN public.tables t ON t.id = s.table_id
              LEFT JOIN public.profiles pr ON pr.id = s.user_id
             WHERE t.cluster_id = cg.id
               AND s.left_at IS NULL
               AND s.user_id IS NOT NULL
               AND coalesce(s.is_sitting_out, false) = false
               AND NOT coalesce(t.is_deleted, false)
               AND coalesce(t.lifecycle, '') <> 'closed'
               AND t.tournament_id IS NULL
               AND pr.is_horse IS DISTINCT FROM true) AS live_seated
      FROM public.cash_games cg
     WHERE coalesce(cg.enabled, false)
       AND coalesce(cg.lightning_enabled, false)
       AND NOT EXISTS (
         SELECT 1 FROM public.cash_lightning_prime_time p
          WHERE p.game_id = cg.id AND p.enabled
       )
  ),
  human_pool AS MATERIALIZED (
    -- People only, narrowed to the window (plus the one-minute overlap
    -- margin) before anything is compared. A missing profile still counts as
    -- a person (Law 10.5): only a profile marked is_horse is left out.
    SELECT ps.cluster_id, ps.player_id, ps.entered_at,
           coalesce(ps.hands, 0)::integer AS hands
      FROM public.lightning_pool_session ps
      CROSS JOIN win
     WHERE ps.entered_at >= win.since - interval '1 minute'
       AND NOT EXISTS (
         SELECT 1 FROM public.profiles pr
          WHERE pr.id = ps.player_id AND pr.is_horse
       )
  ),
  human_must_move AS MATERIALIZED (
    SELECT cs.cluster_id, cs.player_id, cs.opened_at, cs.closed_at,
           coalesce(cs.hr_hands_played, 0)::integer AS hands
      FROM public.cash_player_session cs
      CROSS JOIN win
     WHERE cs.cluster_id IS NOT NULL
       AND cs.opened_at >= win.since
       AND NOT EXISTS (
         SELECT 1 FROM public.profiles pr
          WHERE pr.id = cs.player_id AND pr.is_horse
       )
  ),
  all_human_sessions AS (
    SELECT hp.cluster_id AS game_id,
           hp.player_id,
           hp.entered_at AS started_at,
           hp.hands
      FROM human_pool hp
      CROSS JOIN win
     WHERE hp.entered_at >= win.since
    UNION ALL
    SELECT mm.cluster_id AS game_id,
           mm.player_id,
           mm.opened_at AS started_at,
           mm.hands
      FROM human_must_move mm
      CROSS JOIN win
     WHERE NOT EXISTS (
         SELECT 1 FROM human_pool hp
          WHERE hp.cluster_id = mm.cluster_id
            AND hp.player_id = mm.player_id
            AND hp.entered_at >= mm.opened_at - interval '1 minute'
            AND hp.entered_at <= coalesce(mm.closed_at, win.at) + interval '1 minute'
       )
  ),
  stats AS (
    SELECT hs.game_id,
           count(*)::integer AS human_sessions,
           count(DISTINCT hs.player_id)::integer AS unique_humans,
           coalesce(sum(hs.hands), 0)::integer AS human_hands,
           max(hs.started_at) AS last_human_at
      FROM all_human_sessions hs
     GROUP BY hs.game_id
  )
  SELECT jsonb_build_object(
    'window_days', (SELECT days FROM win),
    'generated_at', to_char(clock_timestamp() AT TIME ZONE 'America/Chicago', 'YYYY-MM-DD HH24:MI') || ' Chicago',
    'stakes', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
               'game_id', d.game_id,
               'name', d.name,
               'cluster_mode', d.cluster_mode,
               'live_seated', d.live_seated,
               'human_sessions', coalesce(st.human_sessions, 0),
               'unique_humans', coalesce(st.unique_humans, 0),
               'human_hands', coalesce(st.human_hands, 0),
               'last_human_at', st.last_human_at,
               'recommended_promote',
                 (coalesce(st.unique_humans, 0) >= 6 AND (coalesce(st.human_hands, 0) >= 200 OR coalesce(st.human_sessions, 0) >= 12))
             ) ORDER BY coalesce(st.unique_humans, 0) DESC, d.live_seated DESC, d.name)
        FROM dormant d
        LEFT JOIN stats st ON st.game_id = d.game_id
    ), '[]'::jsonb)
  );
$function$;
REVOKE ALL ON FUNCTION public.fn_cash_lightning_dormant_demand(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_cash_lightning_dormant_demand(integer) TO service_role;

-- ── 9. Evening report: weekend_ends_local, DST v_to, taper alerts window ──
CREATE OR REPLACE FUNCTION public.fn_lightning_prime_time_evening_report(p_date date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
-- A LIGHTNING EVENING IS MEASURED BY ITS PEOPLE (Wave 3: honors Fri/Sat
-- weekend_ends_local, DST-safe v_to, and includes taper + post-taper alerts
-- through v_taper_to + 1h). Reads no Horse flag (Law 10.5).
DECLARE
  r record; v_date date; v_eff_ends time; v_win_sec numeric;
  v_from timestamptz; v_to timestamptz; v_taper_to timestamptz; v_upto timestamptz;
  v_hours numeric; v_games jsonb := '[]'::jsonb; v_checks jsonb; v_hands jsonb; v_people jsonb;
  v_alerts jsonb; v_hourly jsonb; v_taper jsonb; v_score jsonb; v_ops jsonb;
  v_met boolean := true; v_game_met boolean; v_srv_alerts integer := 0;
BEGIN
  FOR r IN SELECT p.* FROM public.cash_lightning_prime_time p WHERE p.enabled ORDER BY p.label LOOP
    v_date := coalesce(p_date, (clock_timestamp() AT TIME ZONE r.tz)::date);
    v_eff_ends := CASE WHEN r.weekend_ends_local IS NOT NULL AND extract(dow FROM v_date) IN (5, 6)
                       THEN r.weekend_ends_local ELSE r.ends_local END;
    v_win_sec := CASE WHEN v_eff_ends > r.starts_local
                      THEN extract(epoch FROM (v_eff_ends - r.starts_local))
                      ELSE 86400.0 - extract(epoch FROM (r.starts_local - v_eff_ends)) END;
    v_from := (v_date + r.starts_local) AT TIME ZONE r.tz;
    v_to := LEAST(
      ((v_date + CASE WHEN v_eff_ends <= r.starts_local THEN 1 ELSE 0 END) + v_eff_ends) AT TIME ZONE r.tz,
      v_from + make_interval(secs => v_win_sec)
    );
    v_taper_to := v_to + make_interval(mins => coalesce(r.taper_minutes, 0));
    v_upto := least(v_to, clock_timestamp());
    v_hours := greatest(extract(epoch FROM (v_upto - v_from)) / 3600.0, 0);

    SELECT jsonb_build_object(
             'checks', count(*),
             'minutes_covered', count(*) * 5,
             'minutes_at_floor', count(*) FILTER (WHERE c.players >= r.min_players AND c.live_tables >= 2) * 5,
             'minutes_below_floor', count(*) FILTER (WHERE NOT (c.players >= r.min_players AND c.live_tables >= 2)) * 5,
             'players_min', min(c.players), 'players_avg', round(avg(c.players), 1), 'players_max', max(c.players),
             'tables_min', min(c.live_tables), 'tables_avg', round(avg(c.live_tables), 1), 'tables_max', max(c.live_tables),
             'people_max', max(c.people),
             'first_below_floor', min(c.checked_at AT TIME ZONE r.tz)
                                    FILTER (WHERE NOT (c.players >= r.min_players AND c.live_tables >= 2))),
           count(*) > 0 AND bool_and(c.players >= r.min_players AND c.live_tables >= 2)
      INTO v_checks, v_game_met
      FROM public.cash_lightning_prime_time_checks c
     WHERE c.game_id = r.game_id AND c.in_window
       AND c.checked_at >= v_from AND c.checked_at < v_to;

    SELECT jsonb_build_object(
             'hands', coalesce(sum(m.hands), 0),
             'hands_per_hour', CASE WHEN v_hours > 0 THEN round(coalesce(sum(m.hands), 0) / v_hours, 1) END,
             'seats_dealt', coalesce(sum(m.seats_dealt), 0),
             'person_hands', coalesce(sum(m.person_hands), 0),
             'wagered', coalesce(sum(m.wagered), 0),
             'rake', coalesce(sum(m.rake), 0),
             'person_rake', coalesce(sum(m.person_rake), 0),
             'minutes_with_hands', count(*) FILTER (WHERE m.hands > 0),
             'measured_from', min(m.minute AT TIME ZONE r.tz))
      INTO v_hands
      FROM public.cash_lightning_game_minute m
     WHERE m.game_id = r.game_id AND m.minute >= v_from AND m.minute < v_to;

    SELECT coalesce(jsonb_agg(jsonb_build_object(
             'hour', to_char(x.h AT TIME ZONE r.tz, 'HH24:MI'), 'hands', x.hands,
             'wagered', x.wagered, 'person_hands', x.person_hands,
             'players_avg', x.players_avg, 'tables_avg', x.tables_avg) ORDER BY x.h), '[]'::jsonb)
      INTO v_hourly
      FROM (SELECT gs.h,
                   (SELECT coalesce(sum(m.hands), 0) FROM public.cash_lightning_game_minute m
                     WHERE m.game_id = r.game_id AND m.minute >= gs.h AND m.minute < gs.h + interval '1 hour') AS hands,
                   (SELECT coalesce(sum(m.wagered), 0) FROM public.cash_lightning_game_minute m
                     WHERE m.game_id = r.game_id AND m.minute >= gs.h AND m.minute < gs.h + interval '1 hour') AS wagered,
                   (SELECT coalesce(sum(m.person_hands), 0) FROM public.cash_lightning_game_minute m
                     WHERE m.game_id = r.game_id AND m.minute >= gs.h AND m.minute < gs.h + interval '1 hour') AS person_hands,
                   (SELECT round(avg(c.players), 1) FROM public.cash_lightning_prime_time_checks c
                     WHERE c.game_id = r.game_id AND c.in_window AND c.checked_at >= gs.h AND c.checked_at < gs.h + interval '1 hour') AS players_avg,
                   (SELECT round(avg(c.live_tables), 1) FROM public.cash_lightning_prime_time_checks c
                     WHERE c.game_id = r.game_id AND c.in_window AND c.checked_at >= gs.h AND c.checked_at < gs.h + interval '1 hour') AS tables_avg
              FROM generate_series(v_from, v_to - interval '1 hour', interval '1 hour') gs(h)) x;

    SELECT jsonb_build_object(
             'window', CASE WHEN coalesce(r.taper_minutes, 0) > 0
                            THEN format('%s-%s %s', to_char(v_to AT TIME ZONE r.tz, 'HH24:MI'),
                                        to_char(v_taper_to AT TIME ZONE r.tz, 'HH24:MI'), r.tz)
                            ELSE NULL END,
             'taper_minutes', coalesce(r.taper_minutes, 0),
             'hands', coalesce((SELECT sum(m.hands) FROM public.cash_lightning_game_minute m
                                 WHERE m.game_id = r.game_id AND m.minute >= v_to AND m.minute < v_taper_to), 0),
             'minutes_with_hands', coalesce((SELECT count(*) FILTER (WHERE m.hands > 0)
                                               FROM public.cash_lightning_game_minute m
                                              WHERE m.game_id = r.game_id AND m.minute >= v_to AND m.minute < v_taper_to), 0),
             'buckets_10m', CASE WHEN coalesce(r.taper_minutes, 0) > 0 THEN
               coalesce((
                 SELECT jsonb_agg(jsonb_build_object(
                          'bucket', to_char(b.h AT TIME ZONE r.tz, 'HH24:MI'),
                          'hands', coalesce((SELECT sum(m.hands) FROM public.cash_lightning_game_minute m
                                              WHERE m.game_id = r.game_id AND m.minute >= b.h AND m.minute < b.h + interval '10 minutes'), 0))
                          ORDER BY b.h)
                   FROM generate_series(v_to, v_taper_to - interval '10 minutes', interval '10 minutes') b(h)), '[]'::jsonb)
               ELSE '[]'::jsonb END)
      INTO v_taper;

    SELECT jsonb_build_object(
             'persons', count(DISTINCT ps.player_id),
             'sessions', count(*),
             'dealt_in', count(*) FILTER (WHERE ps.first_hand_at IS NOT NULL),
             'never_dealt', count(*) FILTER (WHERE ps.first_hand_at IS NULL AND ps.exited_at IS NOT NULL),
             'join_to_first_hand_s_p50', round((percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM (ps.first_hand_at - ps.entered_at))))::numeric, 1),
             'join_to_first_hand_s_p95', round((percentile_cont(0.95) WITHIN GROUP (ORDER BY extract(epoch FROM (ps.first_hand_at - ps.entered_at))))::numeric, 1),
             'join_to_first_hand_s_max', round(max(extract(epoch FROM (ps.first_hand_at - ps.entered_at)))::numeric, 1),
             'early_leaves', count(*) FILTER (WHERE ps.exited_at IS NOT NULL AND ps.exited_at - ps.entered_at < interval '5 minutes'
                                                AND ps.exit_reason IS DISTINCT FROM 'lightning_off'),
             'session_hands', coalesce(sum(ps.hands), 0))
      INTO v_people
      FROM public.cash_lightning_person_session ps
     WHERE ps.game_id = r.game_id AND ps.entered_at < v_to
       AND ps.entered_at >= v_from - interval '24 hours'
       AND coalesce(ps.exited_at, 'infinity'::timestamptz) > v_from;

    v_people := v_people || (
      SELECT jsonb_build_object(
               'wait_ms_p50', (percentile_cont(0.5) WITHIN GROUP (ORDER BY ph.waited_ms))::numeric(12,0),
               'wait_ms_p95', (percentile_cont(0.95) WITHIN GROUP (ORDER BY ph.waited_ms))::numeric(12,0),
               'wait_ms_max', max(ph.waited_ms),
               'waits_measured', count(ph.waited_ms))
        FROM public.cash_lightning_person_hand ph
       WHERE ph.game_id = r.game_id AND ph.formed_at >= v_from AND ph.formed_at < v_to);

    -- Extend alert window through v_taper_to + 1h so prime_time_taper collapse
    -- and post-taper stranded-Horses alerts are surfaced in the morning report.
    WITH a AS (
      SELECT fa.severity, fa.message, fa.created_at, fa.resolved, fa.resolved_at,
             fa.context ->> 'check' AS chk, fa.context ->> 'leg' AS leg
        FROM public.financial_alerts fa
       WHERE fa.source = 'lightning_alerts'
         AND fa.created_at >= v_from - make_interval(mins => r.ramp_minutes)
         AND fa.created_at < v_taper_to + interval '1 hour'
         AND fa.context ->> 'cluster_id' = r.game_id::text)
    SELECT jsonb_build_object(
             'raised', (SELECT count(*) FROM a),
             'closed', (SELECT count(*) FROM a WHERE a.resolved),
             'open', (SELECT count(*) FROM a WHERE a.resolved IS NOT TRUE),
             'by_check', (SELECT coalesce(jsonb_object_agg(z.chk, z.n), '{}'::jsonb)
                            FROM (SELECT a.chk, count(*) AS n FROM a WHERE a.chk IS NOT NULL GROUP BY a.chk) z),
             'list', (SELECT coalesce(jsonb_agg(jsonb_build_object(
                        'check', a.chk, 'severity', a.severity,
                        'raised', to_char(a.created_at AT TIME ZONE r.tz, 'HH24:MI'),
                        'closed', to_char(a.resolved_at AT TIME ZONE r.tz, 'HH24:MI'),
                        'message', left(a.message, 300)) ORDER BY a.created_at), '[]'::jsonb) FROM a)),
           coalesce((SELECT count(*)::integer FROM a
                      WHERE a.chk IS DISTINCT FROM 'latency_regression'
                         OR a.leg NOT IN ('idle_to_match', 'fast_fold_to_next_hand',
                                          'normal_fold_to_next_hand', 'fold_watch_to_next_hand')), 0)
      INTO v_alerts, v_srv_alerts;

    v_score := jsonb_build_object(
      'floor_pct', CASE WHEN coalesce((v_checks ->> 'checks')::numeric, 0) > 0
                        THEN round(100.0 * coalesce((v_checks ->> 'minutes_at_floor')::numeric, 0)
                                   / nullif((v_checks ->> 'minutes_covered')::numeric, 0), 1)
                        ELSE NULL END,
      'human_sessions', coalesce((v_people ->> 'sessions')::integer, 0),
      'human_hands_avg', CASE WHEN coalesce((v_people ->> 'sessions')::numeric, 0) > 0
                              THEN round(coalesce((v_people ->> 'session_hands')::numeric, 0)
                                         / (v_people ->> 'sessions')::numeric, 1)
                              ELSE 0 END,
      'human_wait_p50_ms', (v_people -> 'wait_ms_p50'),
      'human_wait_p95_ms', (v_people -> 'wait_ms_p95'),
      'person_rake', coalesce((v_hands ->> 'person_rake')::numeric, 0),
      'total_rake', coalesce((v_hands ->> 'rake')::numeric, 0),
      'taper_hands', coalesce((v_taper ->> 'hands')::integer, 0),
      'server_leg_alerts', v_srv_alerts);

    v_game_met := coalesce(v_game_met, false);
    v_met := v_met AND v_game_met;
    v_games := v_games || jsonb_build_object(
      'game_id', r.game_id, 'label', r.label, 'date', v_date,
      'window', format('%s-%s %s', to_char(r.starts_local, 'HH24:MI'), to_char(v_eff_ends, 'HH24:MI'), r.tz),
      'window_complete', clock_timestamp() >= v_to,
      'min_players', r.min_players, 'target_players', r.target_players,
      'peak_target_players', r.peak_target_players,
      'floor_met_every_check', v_game_met,
      'scoreboard', v_score,
      'floor', v_checks, 'play', v_hands, 'hourly', v_hourly, 'taper', v_taper, 'people', v_people, 'alerts', v_alerts);
  END LOOP;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'check', fa.context ->> 'check', 'severity', fa.severity,
           'raised', to_char(fa.created_at AT TIME ZONE 'America/Chicago', 'HH24:MI'),
           'closed', to_char(fa.resolved_at AT TIME ZONE 'America/Chicago', 'HH24:MI'),
           'message', left(fa.message, 300)) ORDER BY fa.created_at), '[]'::jsonb)
    INTO v_ops
    FROM public.financial_alerts fa
   WHERE fa.source = 'lightning_alerts'
     AND fa.context ->> 'check' IN ('evening_rehearsal', 'backup_certification')
     AND fa.created_at >= (coalesce(p_date, (clock_timestamp() AT TIME ZONE 'America/Chicago')::date)
                           + time '00:00') AT TIME ZONE 'America/Chicago'
     AND fa.created_at < (coalesce(p_date, (clock_timestamp() AT TIME ZONE 'America/Chicago')::date)
                          + 1 + time '00:00') AT TIME ZONE 'America/Chicago';

  RETURN jsonb_build_object(
    'generated_at', to_char(clock_timestamp() AT TIME ZONE 'America/Chicago', 'YYYY-MM-DD HH24:MI') || ' Chicago',
    'date', coalesce(p_date, (clock_timestamp() AT TIME ZONE 'America/Chicago')::date),
    'all_games_met_floor', v_met AND jsonb_array_length(v_games) > 0,
    'games', v_games, 'ops_notices', v_ops,
    'runbook', 'docs/runbooks/lightning-prime-time.md');
END
$function$;
REVOKE ALL ON FUNCTION public.fn_lightning_prime_time_evening_report(date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_lightning_prime_time_evening_report(date) TO service_role;

-- ── 10. Deduplicate no_game_running audit rows in alert_send ──────────────
CREATE OR REPLACE FUNCTION public.fn_lightning_prime_time_alert_send(p_at timestamp with time zone DEFAULT clock_timestamp())
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_due jsonb;
  v_date date;
  v_slot text;
  v_games jsonb;
  v_unions uuid[];
  v_message text;
  v_title text;
  v_single_game_id text;
  v_sent integer := 0;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'service role required';
  END IF;

  v_due := public.fn_lightning_prime_time_alert_due(p_at);
  IF NOT coalesce((v_due ->> 'due')::boolean, false) THEN
    RETURN jsonb_build_object('outcome', 'not_due', 'sent', 0);
  END IF;
  v_date := (v_due ->> 'alert_date')::date;
  v_slot := coalesce(v_due ->> 'slot', 'morning');

  IF NOT pg_try_advisory_xact_lock(
       hashtextextended('lightning-prime-time-alert:' || v_date::text || ':' || v_slot, 0)) THEN
    INSERT INTO public.lightning_prime_time_alert_runs(alert_date, alert_slot, outcome)
    VALUES (v_date, v_slot, 'busy');
    RETURN jsonb_build_object('outcome', 'busy', 'sent', 0, 'alert_date', v_date, 'slot', v_slot);
  END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'game_id', g.game_id, 'label', g.label, 'players', g.players,
           'live_tables', g.live_tables) ORDER BY g.label), '[]'::jsonb),
         coalesce(array_agg(DISTINCT g.union_id) FILTER (WHERE g.union_id IS NOT NULL), '{}'),
         string_agg(g.label || ': ' || g.players || ' Playing On ' || g.live_tables
                    || CASE WHEN g.live_tables = 1 THEN ' Table' ELSE ' Tables' END,
                    '. ' ORDER BY g.label)
    INTO v_games, v_unions, v_message
    FROM public.fn_lightning_prime_time_running_games(p_at, false) g;

  IF jsonb_array_length(v_games) = 0 OR cardinality(v_unions) = 0 THEN
    -- Wave 3 fix: log no_game_running once per (alert_date, alert_slot) instead of 7x.
    IF NOT EXISTS (
         SELECT 1 FROM public.lightning_prime_time_alert_runs ar
          WHERE ar.alert_date = v_date
            AND ar.alert_slot = v_slot
            AND ar.outcome = 'no_game_running') THEN
      INSERT INTO public.lightning_prime_time_alert_runs(alert_date, alert_slot, outcome, games)
      VALUES (v_date, v_slot, 'no_game_running', v_games);
    END IF;
    RETURN jsonb_build_object('outcome', 'no_game_running', 'sent', 0, 'alert_date', v_date, 'slot', v_slot);
  END IF;

  v_title := CASE WHEN v_slot = 'evening' THEN 'Lightning Peak Is Live' ELSE 'Lightning Prime Time Is Live' END;
  v_single_game_id := CASE WHEN jsonb_array_length(v_games) = 1 THEN v_games -> 0 ->> 'game_id' ELSE NULL END;

  WITH called AS (
    INSERT INTO public.lightning_prime_time_alerts(user_id, alert_date, alert_slot, club_id)
    SELECT r.user_id, v_date, v_slot, r.club_id
      FROM public.fn_lightning_prime_time_alert_recipients_for_slot(v_date, v_unions, v_slot) r
    ON CONFLICT (user_id, alert_date, alert_slot) DO NOTHING
    RETURNING user_id, club_id
  ), noticed AS (
    INSERT INTO public.notifications(user_id, type, title, message, link, action_url,
                                     read, is_read, data)
    SELECT c.user_id, 'venue_alert', v_title,
           v_message || '. Tap To Join.',
           CASE WHEN v_single_game_id IS NOT NULL
                THEN '/hub/club-arena/lightning/' || v_single_game_id || '?join=1'
                ELSE '/hub/club-arena/clubs/' || c.club_id::text || '?lightning=1' END,
           CASE WHEN v_single_game_id IS NOT NULL
                THEN '/hub/club-arena/lightning/' || v_single_game_id || '?join=1'
                ELSE '/hub/club-arena/clubs/' || c.club_id::text || '?lightning=1' END,
           false, false,
           jsonb_build_object('source', 'lightning_prime_time',
                              'alert_date', v_date::text,
                              'alert_slot', v_slot,
                              'club_id', c.club_id,
                              'games', v_games)
      FROM called c
    RETURNING 1
  )
  SELECT count(*) INTO v_sent FROM called;

  IF v_sent = 0 AND EXISTS (
       SELECT 1 FROM public.lightning_prime_time_alert_runs ar
        WHERE ar.alert_date = v_date
          AND ar.alert_slot = v_slot
          AND ar.outcome = 'sent') THEN
    RETURN jsonb_build_object('outcome', 'already_sent', 'sent', 0,
                              'alert_date', v_date, 'slot', v_slot, 'games', v_games);
  END IF;

  INSERT INTO public.lightning_prime_time_alert_runs(alert_date, alert_slot, outcome, sent, games)
  VALUES (v_date, v_slot, 'sent', v_sent, v_games);
  RETURN jsonb_build_object('outcome', 'sent', 'sent', v_sent,
                            'alert_date', v_date, 'slot', v_slot, 'games', v_games);
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_lightning_prime_time_alert_send(timestamp with time zone) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_lightning_prime_time_alert_send(timestamp with time zone) TO service_role;

-- ── 11. Schedule off-minute crons for orphan reaper & morning digest ──────
-- periodic-work: lightning-orphan-session-reap-15m closes ghost open
-- lightning_pool_session rows whose anchor seat is already gone (no live hand,
-- no active reservation, never touching frozen clusters) every 15 minutes on
-- empty off-minutes :04/:19/:34/:49; lightning-morning-digest-daily computes
-- yesterday's read-only Lightning digest at 14:18 UTC (08:18 CST / 09:18 CDT).
DO $crons$
BEGIN
  IF to_regclass('cron.job') IS NOT NULL
     AND EXISTS (
       SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'cron' AND p.proname = 'schedule'
     ) THEN
    PERFORM cron.unschedule(j.jobid)
      FROM cron.job j
     WHERE j.jobname IN ('lightning-orphan-session-reap-15m', 'lightning-morning-digest-daily');

    PERFORM cron.schedule(
      'lightning-orphan-session-reap-15m',
      '4,19,34,49 * * * *',
      $cron$DO $job$ BEGIN IF pg_try_advisory_lock(hashtext('lightning-orphan-session-reap-15m:cron')) THEN BEGIN SET statement_timeout = '15s'; PERFORM public.fn_ca_lightning_reap_orphaned_sessions('cron_reap'); EXCEPTION WHEN OTHERS THEN PERFORM pg_advisory_unlock(hashtext('lightning-orphan-session-reap-15m:cron')); RAISE; END; PERFORM pg_advisory_unlock(hashtext('lightning-orphan-session-reap-15m:cron')); END IF; END $job$;$cron$
    );

    PERFORM cron.schedule(
      'lightning-morning-digest-daily',
      '18 14 * * *',
      $cron$DO $job$ BEGIN IF pg_try_advisory_lock(hashtext('lightning-morning-digest-daily:cron')) THEN BEGIN SET statement_timeout = '30s'; PERFORM public.fn_cash_lightning_morning_digest(); EXCEPTION WHEN OTHERS THEN PERFORM pg_advisory_unlock(hashtext('lightning-morning-digest-daily:cron')); RAISE; END; PERFORM pg_advisory_unlock(hashtext('lightning-morning-digest-daily:cron')); END IF; END $job$;$cron$
    );
  END IF;
END
$crons$;

-- ── Probes (always unwound before COMMIT) ─────────────────────────────────
-- @probe-for: public.fn_lightning_prime_time_state
DO $probe$
DECLARE
  v_st jsonb;
  v_g uuid := '57ca90e4-815e-4081-a5d2-1f10522d95c7'::uuid;
BEGIN
  v_st := public.fn_lightning_prime_time_state(v_g, '2026-12-21 19:00:00-06');
  IF EXISTS (SELECT 1 FROM public.cash_lightning_prime_time r WHERE r.game_id = v_g AND r.enabled) THEN
    IF NOT (v_st ->> 'in_peak')::boolean OR (v_st ->> 'target_players')::integer <> 24 THEN
      RAISE EXCEPTION 'probe_peak_not_24: %', v_st;
    END IF;
    -- Default DST Fall-Back 10:00-01:00
    v_st := public.fn_lightning_prime_time_state(v_g, '2026-11-01 06:30:00+00');
    IF NOT (v_st ->> 'tapering')::boolean OR (v_st ->> 'target_players')::integer <> 9 THEN
      RAISE EXCEPTION 'probe_dst_default_130_failed: %', v_st;
    END IF;
    v_st := public.fn_lightning_prime_time_state(v_g, '2026-11-01 07:30:00+00');
    IF (v_st ->> 'tapering')::boolean OR (v_st ->> 'active')::boolean THEN
      RAISE EXCEPTION 'probe_dst_default_2nd_130_failed: %', v_st;
    END IF;
    -- DST Fall-Back Saturday + weekend_ends_local='02:00' MUST still taper cleanly (Wave 3 fix!)
    UPDATE public.cash_lightning_prime_time SET weekend_ends_local = '02:00' WHERE game_id = v_g;
    v_st := public.fn_lightning_prime_time_state(v_g, '2026-11-01 06:30:00+00');
    IF NOT (v_st ->> 'in_window')::boolean OR (v_st ->> 'tapering')::boolean THEN
      RAISE EXCEPTION 'probe_dst_weekend_in_window_failed: %', v_st;
    END IF;
    v_st := public.fn_lightning_prime_time_state(v_g, '2026-11-01 07:30:00+00');
    IF NOT (v_st ->> 'tapering')::boolean OR (v_st ->> 'target_players')::integer <> 9 THEN
      RAISE EXCEPTION 'probe_dst_weekend_taper_skipped: %', v_st;
    END IF;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$probe$;

-- @probe-for: public.fn_lightning_prime_time_running_games
DO $probe$
BEGIN
  PERFORM * FROM public.fn_lightning_prime_time_running_games('2026-12-21 19:00:00-06', true);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$probe$;

-- @probe-for: public.fn_lightning_prime_time_lobby_read
DO $probe$
DECLARE v_res jsonb;
BEGIN
  v_res := public.fn_lightning_prime_time_lobby_read(NULL, NULL, '2026-12-21 04:00:00-06');
  IF v_res IS NULL OR NOT (v_res ? 'in_window') OR NOT (v_res ? 'total_hands_today') THEN
    RAISE EXCEPTION 'probe_lobby_read_invalid: %', v_res;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$probe$;

-- @probe-for: public.fn_set_lightning_prime_time_evening_alerts
DO $probe$
BEGIN
  BEGIN
    PERFORM public.fn_set_lightning_prime_time_evening_alerts(true);
    RAISE EXCEPTION 'probe_evening_pref_unsigned_allowed' USING ERRCODE = 'P0003';
  EXCEPTION WHEN invalid_authorization_specification THEN NULL;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$probe$;

-- @probe-for: public.fn_cash_lightning_taper_health
DO $probe$
DECLARE v_res jsonb;
BEGIN
  v_res := public.fn_cash_lightning_taper_health(
    '57ca90e4-815e-4081-a5d2-1f10522d95c7'::uuid,
    'NLH .50/1 Lightning',
    jsonb_build_object('active', true, 'tapering', false),
    '2026-12-21 19:00:00-06'
  );
  IF v_res ->> 'status' IS DISTINCT FROM 'active_skip' THEN
    RAISE EXCEPTION 'probe_taper_health_failed: %', v_res;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$probe$;

-- @probe-for: public.fn_lightning_prime_time_check
DO $probe$
DECLARE v_res jsonb;
BEGIN
  v_res := public.fn_lightning_prime_time_check();
  IF v_res IS NULL THEN
    RAISE EXCEPTION 'probe_prime_time_check_failed';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$probe$;

-- @probe-for: public.fn_ca_lightning_reap_orphaned_sessions
DO $probe$
DECLARE v_res jsonb;
BEGIN
  v_res := public.fn_ca_lightning_reap_orphaned_sessions('probe_check', '2026-12-21 19:00:00-06', 10);
  IF (v_res ->> 'ok')::boolean IS DISTINCT FROM true OR NOT (v_res ? 'reaped') OR NOT (v_res ? 'closed') THEN
    RAISE EXCEPTION 'probe_reap_orphans_failed: %', v_res;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$probe$;

-- @probe-for: public.fn_cash_lightning_dormant_demand
DO $probe$
DECLARE v_res jsonb;
BEGIN
  v_res := public.fn_cash_lightning_dormant_demand(14);
  IF v_res IS NULL OR NOT (v_res ? 'stakes') THEN
    RAISE EXCEPTION 'probe_dormant_demand_failed: %', v_res;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$probe$;

-- @probe-for: public.fn_lightning_prime_time_evening_report
DO $probe$
DECLARE v_rep jsonb;
BEGIN
  v_rep := public.fn_lightning_prime_time_evening_report(DATE '2026-12-21');
  IF v_rep IS NULL OR NOT (v_rep ? 'games') OR NOT (v_rep ? 'all_games_met_floor') THEN
    RAISE EXCEPTION 'probe_evening_report_failed: %', v_rep;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$probe$;

-- @probe-for: public.fn_lightning_prime_time_alert_send
DO $probe$
BEGIN
  PERFORM public.fn_lightning_prime_time_alert_send('2026-12-21 03:00:00-06');
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$probe$;

COMMIT;
