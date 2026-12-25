-- @live-proof: md5(pg_get_functiondef('public.fn_lightning_prime_time_state(uuid,timestamp with time zone)'::regprocedure)) = '3cb86a453fcee2ba888f649a681efd3b' AND md5(pg_get_functiondef('public.fn_lightning_prime_time_alert_send(timestamp with time zone)'::regprocedure)) = '55b3bb0015fb7fba0e4e9b9952e167cd' AND md5(pg_get_functiondef('public.fn_lightning_prime_time_lobby_read(uuid,uuid,timestamp with time zone)'::regprocedure)) = 'aa706569864fa42ceb69a4473e69d597' AND regexp_replace(pg_get_functiondef('public.fn_lightning_prime_time_state(uuid,timestamp with time zone)'::regprocedure), '--[^\n]*', '', 'g') !~ 'is_horse|horse_id' AND regexp_replace(pg_get_functiondef('public.fn_lightning_prime_time_alert_send(timestamp with time zone)'::regprocedure), '--[^\n]*', '', 'g') !~ 'is_horse|horse_id' AND NOT has_function_privilege('anon', 'public.fn_lightning_prime_time_alert_send(timestamp with time zone)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_lightning_prime_time_alert_send(timestamp with time zone)', 'EXECUTE') AND (NOT EXISTS (SELECT 1 FROM public.cash_lightning_prime_time r WHERE r.enabled AND r.game_id = '57ca90e4-815e-4081-a5d2-1f10522d95c7'::uuid) OR (public.fn_lightning_prime_time_target('57ca90e4-815e-4081-a5d2-1f10522d95c7'::uuid, '2026-12-21 19:00:00-06') = 24 AND public.fn_lightning_prime_time_target('57ca90e4-815e-4081-a5d2-1f10522d95c7'::uuid, '2026-12-21 13:00:00-06') = 18 AND public.fn_lightning_prime_time_target('57ca90e4-815e-4081-a5d2-1f10522d95c7'::uuid, '2026-11-01 06:30:00+00') = 9 AND public.fn_lightning_prime_time_target('57ca90e4-815e-4081-a5d2-1f10522d95c7'::uuid, '2026-11-01 07:30:00+00') = 0))
-- 20261222003742_lightning_wave2_state_alert_dedupe_and_lobby_telemetry.sql
-- Wave 2 Part 2 of Lightning Prime Time Hardening (2026-12-22):
--   1. Weekend late-night schedule (weekend_ends_local on Fri/Sat Chicago
--      start-day) + taper_s / since_taper_end_s telemetry in
--      fn_lightning_prime_time_state (DST Fall-Back UTC epoch clock intact).
--   2. Fix empty sent=0 duplicate audit rows in fn_lightning_prime_time_alert_send
--      by deduplicating on outcome='sent' regardless of sent count while still
--      delivering to any late opt-in (v_sent > 0).
--   3. Enrich fn_lightning_prime_time_lobby_read with read-only live speed &
--      social proof (hands_today, hands_per_hour, median_wait_ms,
--      total_hands_today) read strictly from cash_lightning_game_minute.

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

DO $preimage$
BEGIN
  IF md5(pg_get_functiondef('public.fn_lightning_prime_time_state(uuid,timestamp with time zone)'::regprocedure))
       IS DISTINCT FROM 'e847fb9db740273aed32100736a63528' THEN
    RAISE EXCEPTION 'lightning_wave2_predecessor_changed:fn_lightning_prime_time_state';
  END IF;
  IF md5(pg_get_functiondef('public.fn_lightning_prime_time_alert_send(timestamp with time zone)'::regprocedure))
       IS DISTINCT FROM 'b5843aa82a2aa8b50b161d57e3b266a6' THEN
    RAISE EXCEPTION 'lightning_wave2_predecessor_changed:fn_lightning_prime_time_alert_send';
  END IF;
  IF md5(pg_get_functiondef('public.fn_lightning_prime_time_lobby_read(uuid,uuid,timestamp with time zone)'::regprocedure))
       IS DISTINCT FROM 'ee5fcc599c9515e13d56f537365a8b61' THEN
    RAISE EXCEPTION 'lightning_wave2_predecessor_changed:fn_lightning_prime_time_lobby_read';
  END IF;
END
$preimage$;

-- ── 1. Weekend late-night schedule + taper_s / since_taper_end_s ──────────
CREATE OR REPLACE FUNCTION public.fn_lightning_prime_time_state(p_game_id uuid, p_at timestamp with time zone DEFAULT clock_timestamp())
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
  -- LIGHTNING DAILY SCHEDULE (Dan 2026-12-17, 20261218031113; peak, ramp and
  -- taper 20261219005135; overnight 10:00-01:00 daily + 01:00-02:00 organic
  -- taper 20261219193500; DST-safe monotonic taper clock 20261221174229;
  -- Fri/Sat weekend_ends_local + taper_s/since_taper_end_s 20261222003742).
  -- Reads no Horse flag (Law 10.5).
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
      'starts_local', r.starts_local, 'ends_local', c.eff_ends_local, 'tz', r.tz,
      'weekend_extended', c.is_weekend_ext,
      'ramp_starts_local', r.starts_local - make_interval(mins => r.ramp_minutes),
      'peak_starts_local', r.peak_starts_local, 'peak_ends_local', r.peak_ends_local,
      'taper_minutes', r.taper_minutes,
      'taper_s', CASE WHEN w.tapering THEN round(ts.taper_s, 1) ELSE NULL END,
      'since_taper_end_s', CASE WHEN NOT w.active AND NOT w.tapering AND ts.taper_s >= c.taper_sec
                                THEN round(ts.taper_s - c.taper_sec, 1) ELSE NULL END,
      'since_start_s', CASE WHEN w.in_window THEN m.since_start ELSE NULL END,
      'in_ramp_s', CASE WHEN w.active AND NOT w.in_window THEN c.ramp_sec - (86400.0 - m.since_start) ELSE NULL END)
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
        SELECT sd.local_d,
               sd.local_t,
               sd.start_d,
               we.is_weekend_ext,
               we.eff_ends_local,
               extract(epoch FROM sd.local_t) AS t_sec,
               extract(epoch FROM r.starts_local) AS s_sec,
               extract(epoch FROM we.eff_ends_local) AS e_sec,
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
      CROSS JOIN LATERAL (
        SELECT LEAST(
                 ((c.start_d + CASE WHEN c.eff_ends_local <= r.starts_local THEN 1 ELSE 0 END) + c.eff_ends_local) AT TIME ZONE r.tz,
                 ((c.start_d + r.starts_local) AT TIME ZONE r.tz) + make_interval(secs => m.win_sec)
               ) AS end_ts) d
      CROSS JOIN LATERAL (
        SELECT extract(epoch FROM (p_at - d.end_ts)) AS taper_s) ts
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
                 AND ts.taper_s >= 0.0
                 AND ts.taper_s < c.taper_sec AS tapering,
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

-- ── 2. Deduplicate empty sent=0 alert runs in fn_lightning_prime_time_alert_send ──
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
    INSERT INTO public.lightning_prime_time_alert_runs(alert_date, alert_slot, outcome, games)
    VALUES (v_date, v_slot, 'no_game_running', v_games);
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

  -- WAVE 2 FIX (20261222003742): dedupe whenever any 'sent' row already
  -- exists for this (alert_date, alert_slot), including sent=0 runs, so
  -- 0-recipient slots log once instead of 7x while late opt-ins (v_sent > 0)
  -- still deliver and record immediately.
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

-- ── 3. Live speed & social proof in fn_lightning_prime_time_lobby_read ────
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
  v_today_start timestamptz := ((p_at AT TIME ZONE 'America/Chicago')::date + time '00:00') AT TIME ZONE 'America/Chicago';
BEGIN
  IF p_user IS NULL OR p_club_id IS NULL OR p_at IS NULL OR NOT EXISTS (
       SELECT 1 FROM public.club_members cm
        WHERE cm.club_id = p_club_id AND cm.user_id = p_user
          AND cm.status IN ('active', 'approved') AND cm.departed_at IS NULL) THEN
    RETURN jsonb_build_object('in_window', false, 'games', '[]'::jsonb,
                              'total_hands_today', 0,
                              'alerts', false, 'evening_alerts', false, 'server_now', p_at);
  END IF;
  SELECT coalesce(c.union_id, CASE WHEN coalesce(c.is_union, false) THEN c.id END)
    INTO v_union FROM public.clubs c WHERE c.id = p_club_id;

  WITH running AS (
    SELECT g.game_id, g.label, g.players, g.live_tables, g.ends_at,
           coalesce((
             SELECT sum(m.hands)::integer
               FROM public.cash_lightning_game_minute m
              WHERE m.game_id = g.game_id
                AND m.minute >= v_today_start AND m.minute <= p_at
           ), 0) AS hands_today,
           coalesce((
             SELECT sum(m.hands)::integer
               FROM public.cash_lightning_game_minute m
              WHERE m.game_id = g.game_id
                AND m.minute >= p_at - interval '60 minutes' AND m.minute <= p_at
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

-- ── Probes (unwound before commit) ────────────────────────────────────────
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
    -- DST Fall-Back safety holds on default 10:00-01:00 daily schedule
    v_st := public.fn_lightning_prime_time_state(v_g, '2026-11-01 06:30:00+00');
    IF NOT (v_st ->> 'tapering')::boolean OR (v_st ->> 'target_players')::integer <> 9 THEN
      RAISE EXCEPTION 'probe_dst_first_130_failed: %', v_st;
    END IF;
    v_st := public.fn_lightning_prime_time_state(v_g, '2026-11-01 07:30:00+00');
    IF (v_st ->> 'tapering')::boolean OR (v_st ->> 'active')::boolean THEN
      RAISE EXCEPTION 'probe_dst_second_130_failed: %', v_st;
    END IF;
    -- Optional weekend_ends_local='02:00' extends Fri/Sat night cleanly (unwound below)
    UPDATE public.cash_lightning_prime_time SET weekend_ends_local = '02:00' WHERE game_id = v_g;
    v_st := public.fn_lightning_prime_time_state(v_g, '2026-12-26 01:30:00-06');
    IF NOT (v_st ->> 'in_window')::boolean OR NOT (v_st ->> 'weekend_extended')::boolean THEN
      RAISE EXCEPTION 'probe_weekend_ext_failed: %', v_st;
    END IF;
    v_st := public.fn_lightning_prime_time_state(v_g, '2026-12-26 02:30:00-06');
    IF NOT (v_st ->> 'tapering')::boolean OR (v_st ->> 'taper_s')::numeric < 1700 THEN
      RAISE EXCEPTION 'probe_weekend_taper_failed: %', v_st;
    END IF;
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

COMMIT;
