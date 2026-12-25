-- 20261224102329_a_lightning_taper_alert_counts_only_horses_held_over_from_be.sql
--
-- A LIGHTNING TAPER ALERT COUNTS ONLY HORSES HELD OVER FROM BEFORE CLOSING
-- (alert 463577, 2026-12-24).
--
-- WHAT WAS WRONG. prime_time_taper exists to find Horses stranded in a pool
-- after its nightly wind-down. It counted everyone seated. Horses may start
-- these games again at any hour (Dan 2026-11-05: "there should never be a on
-- off timer for these games"), and they do most nights: on 2026-12-24 NLH and
-- PLO4 .50/1 emptied by 08:03:14 UTC, six Horses sat down at each again at 08:49
-- and 10:19, and each new table was reported within a minute as "still seated".
--
-- WHAT CHANGES. A player counts as held over only when no session of theirs
-- opened after the taper ended. A player with no open session still counts, so
-- a ghost pool row is still found. The two-player line, the 15 minutes, the
-- people checks and the collapse check are unchanged.
--
-- Reads only; the function already ran every check. No table is locked.
-- periodic-work: none added.
--
-- @replaces-md5: public.fn_cash_lightning_taper_health(uuid,text,jsonb,timestamp with time zone)=c9783e3e5f8208543e3a0638ba51bc5d
-- @live-proof: md5(pg_get_functiondef('public.fn_cash_lightning_taper_health(uuid,text,jsonb,timestamp with time zone)'::regprocedure)) = '03e311c02a3173285fdad8a7e9b92151'

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $preimage$
BEGIN
  IF md5(pg_get_functiondef('public.fn_cash_lightning_taper_health(uuid,text,jsonb,timestamp with time zone)'::regprocedure))
       IS DISTINCT FROM 'c9783e3e5f8208543e3a0638ba51bc5d' THEN
    RAISE EXCEPTION 'lightning_taper_predecessor_changed' USING ERRCODE = '55000';
  END IF;
END $preimage$;

CREATE OR REPLACE FUNCTION public.fn_cash_lightning_taper_health(p_game_id uuid, p_label text, p_state jsonb, p_at timestamp with time zone DEFAULT clock_timestamp())
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
-- WAVE 4 TAPER HEALTH GUARD (20261222204500): dynamic collapse window
-- (60 s .. 75% of taper_minutes) AND unbounded post-taper stranded-Horses check
-- using active-only human census so sat-out humans never suppress alerts.
DECLARE
  v_key text := 'lightning_prime_time_taper:' || p_game_id;
  v_tapering boolean := coalesce((p_state ->> 'tapering')::boolean, false);
  v_active boolean := coalesce((p_state ->> 'active')::boolean, false);
  v_taper_s numeric := (p_state ->> 'taper_s')::numeric;
  v_since_end_s numeric := (p_state ->> 'since_taper_end_s')::numeric;
  v_taper_collapse_max_s numeric := greatest(60.0, coalesce((p_state ->> 'taper_minutes')::numeric, 60.0) * 60.0 * 0.75);
  v_players integer := 0;
  v_people integer := 0;
  v_tables integer := 0;
  v_held_over integer := 0;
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

  IF v_tapering AND v_taper_s IS NOT NULL AND v_taper_s >= 60 AND v_taper_s <= v_taper_collapse_max_s THEN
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
      -- Horses may start this game again at any hour (Dan 2026-11-05), so a
      -- seat is stranded only if its session began before the taper ended.
      -- A player with no open session is counted: unknown is not new.
      SELECT count(DISTINCT h.player_id)::integer INTO v_held_over
        FROM (SELECT s.user_id AS player_id
                FROM public.tables t JOIN public.table_seats s ON s.table_id = t.id
               WHERE t.cluster_id = p_game_id AND NOT coalesce(t.is_deleted, false)
                 AND coalesce(t.lifecycle, '') <> 'closed' AND t.tournament_id IS NULL
                 AND s.left_at IS NULL AND s.user_id IS NOT NULL
              UNION ALL
              SELECT ps.player_id
                FROM public.lightning_pool_session ps
               WHERE ps.cluster_id = p_game_id AND ps.exited_at IS NULL) h
       WHERE NOT EXISTS (
               SELECT 1 FROM public.cash_player_session cs
                WHERE cs.cluster_id = p_game_id AND cs.player_id = h.player_id
                  AND cs.closed_at IS NULL
                  AND cs.opened_at >= p_at - make_interval(secs => v_since_end_s::double precision));
      IF v_held_over > 2 THEN
        v_fault := format('%s still has %s players seated from before its taper ended %s min ago, with 0 humans',
                          p_label, v_held_over, round(v_since_end_s / 60.0));
      END IF;
    END IF;
  END IF;

  IF v_fault IS NOT NULL THEN
    PERFORM public.fn_lightning_alert_raise('prime_time_taper', p_game_id, v_key, 'warning', v_fault,
      jsonb_build_object('players', v_players, 'people', v_people, 'live_tables', v_tables, 'held_over', v_held_over,
                         'tapering', v_tapering, 'taper_s', v_taper_s, 'since_taper_end_s', v_since_end_s));
    RETURN jsonb_build_object('status', 'raised', 'fault', v_fault);
  END IF;

  PERFORM public.fn_lightning_alert_close(v_key);
  RETURN jsonb_build_object('status', 'ok', 'players', v_players, 'people', v_people);
END
$function$;

REVOKE ALL ON FUNCTION public.fn_cash_lightning_taper_health(uuid,text,jsonb,timestamp with time zone)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_cash_lightning_taper_health(uuid,text,jsonb,timestamp with time zone)
  TO service_role;

DO $postimage$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.fn_cash_lightning_taper_health(uuid,text,jsonb,timestamp with time zone)', '03e311c02a3173285fdad8a7e9b92151')
  ) AS installed(signature, pin) LOOP
    IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.pin THEN
      RAISE EXCEPTION 'lightning_taper_post_image_mismatch: % is %',
        r.signature, md5(pg_get_functiondef(r.signature::regprocedure)) USING ERRCODE = '55000';
    END IF;
  END LOOP;
END $postimage$;

-- The body runs once against the live game before COMMIT, and unwinds.
-- @probe-for: public.fn_cash_lightning_taper_health
DO $probe$
DECLARE
  v_run jsonb;
BEGIN
  v_run := public.fn_cash_lightning_taper_health(
    'f26f6efa-2470-49e7-8e96-6128f4d0cdb5'::uuid, 'probe',
    '{"active": false, "tapering": false, "since_taper_end_s": 900}'::jsonb, clock_timestamp());
  IF coalesce(v_run ->> 'status', '') NOT IN ('ok', 'raised') THEN
    RAISE EXCEPTION 'LIGHTNING_TAPER_RETURNED_NO_STATUS' USING ERRCODE = '55000';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
