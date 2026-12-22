-- @live-proof: md5(pg_get_functiondef('public.fn_lightning_prime_time_check()'::regprocedure)) = '7597a6627a881408955c2d6b5f96ad58' AND md5(pg_get_functiondef('public.fn_lightning_alert_raise(text,uuid,text,text,text,jsonb)'::regprocedure)) = '052da7888422946d548c12130ae0ef00' AND md5(pg_get_functiondef('public.fn_lightning_alert_close(text)'::regprocedure)) = 'aeb9bb459bd5725a67e4de1487de8d2b' AND md5(pg_get_functiondef('public.fn_cash_lightning_experience_rollup(integer)'::regprocedure)) = 'effa0aa6a3d38301dfa38045403d0a66' AND md5(pg_get_functiondef('public.fn_cash_lightning_taper_health(uuid,text,jsonb,timestamp with time zone)'::regprocedure)) = 'd3c5d0adc953932062b88a3360af39c2' AND md5(pg_get_functiondef('public.fn_ca_lightning_reap_orphaned_sessions(text,timestamp with time zone,integer)'::regprocedure)) = 'c3d4cf6e5f5377d45f5ca799734a82b9' AND md5(pg_get_functiondef('public.fn_cash_lightning_dormant_demand(integer)'::regprocedure)) = '212361f173a6c729fe29fee35b6fc1a8' AND md5(pg_get_functiondef('public.fn_cash_lightning_morning_digest(date)'::regprocedure)) = 'b0f701385b04f3fbdfcbca6a3ef31434' AND regexp_replace(pg_get_functiondef('public.fn_lightning_prime_time_check()'::regprocedure), '--[^\n]*', '', 'g') !~ 'is_horse|horse_id' AND NOT has_function_privilege('anon', 'public.fn_ca_lightning_reap_orphaned_sessions(text,timestamp with time zone,integer)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_ca_lightning_reap_orphaned_sessions(text,timestamp with time zone,integer)', 'EXECUTE') AND (NOT EXISTS (SELECT 1 FROM public.cash_lightning_prime_time r WHERE r.enabled AND r.game_id = '57ca90e4-815e-4081-a5d2-1f10522d95c7'::uuid) OR ((SELECT count(*) FROM public.cash_lightning_prime_time r WHERE r.enabled AND r.game_id IN ('57ca90e4-815e-4081-a5d2-1f10522d95c7'::uuid, 'f26f6efa-2470-49e7-8e96-6128f4d0cdb5'::uuid) AND r.peak_target_players = 24) = 2 AND (public.fn_lightning_config('57ca90e4-815e-4081-a5d2-1f10522d95c7'::uuid) ->> 'alert_latency_wait_min_pool')::integer = 25))
-- 20261222003641_lightning_wave2_peak24_wait_pool_taper_health_and_rake_backf.sql
-- Wave 2 Part 1 of Lightning Prime Time Hardening (2026-12-22):
--   1. Raise .50/1.00 peak_target_players 22 -> 24 (exact 4 full 6-max rings,
--      <= 24 thin-pool cap), raise alert_latency_wait_min_pool 22 -> 25 so peak
--      pools stop raising false wait warnings while server legs stay armed, and
--      add weekend_ends_local ('02:00' Fri/Sat) on cash_lightning_prime_time.
--   2. Backfill historical cash_lightning_game_minute.person_rake where
--      person_hands > 0 AND person_rake = 0, and simplify rollup via DISTINCT.
--   3. Add read-only 01:00-02:30 taper-curve & post-taper health guard
--      (fn_cash_lightning_taper_health) called in-place from
--      fn_lightning_prime_time_check (Law 10.5 & historical check laws intact).
--   4. Add fn_ca_lightning_reap_orphaned_sessions (boot orphan session cleanup),
--      fn_cash_lightning_dormant_demand (dormant stake promotion tracker), and
--      fn_cash_lightning_morning_digest (5-second morning owner digest).

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

DO $preimage$
BEGIN
  IF md5(pg_get_functiondef('public.fn_lightning_prime_time_check()'::regprocedure))
       IS DISTINCT FROM 'c0447cd8c99263b61f2bf06976295fa2' THEN
    RAISE EXCEPTION 'lightning_wave2_predecessor_changed:fn_lightning_prime_time_check';
  END IF;
  IF md5(pg_get_functiondef('public.fn_lightning_alert_raise(text,uuid,text,text,text,jsonb)'::regprocedure))
       IS DISTINCT FROM '6f40b72a1f0ee0a87c2a2d1831e82335' THEN
    RAISE EXCEPTION 'lightning_wave2_predecessor_changed:fn_lightning_alert_raise';
  END IF;
  IF md5(pg_get_functiondef('public.fn_lightning_alert_close(text)'::regprocedure))
       IS DISTINCT FROM 'dfcb9bc9974d377cf46452dcf369dd5e' THEN
    RAISE EXCEPTION 'lightning_wave2_predecessor_changed:fn_lightning_alert_close';
  END IF;
  IF md5(pg_get_functiondef('public.fn_cash_lightning_experience_rollup(integer)'::regprocedure))
       IS DISTINCT FROM 'c4ced0f94d0f3b5c2ec51e3196d2e133' THEN
    RAISE EXCEPTION 'lightning_wave2_predecessor_changed:fn_cash_lightning_experience_rollup';
  END IF;
END
$preimage$;

-- ── 1. Peak 24 + wait-leg alert ceiling 25 + weekend late-night schedule ──
UPDATE public.cash_games cg
   SET ruleset_snapshot = jsonb_set(
         jsonb_set(
           coalesce(cg.ruleset_snapshot, '{}'::jsonb),
           '{lightning}',
           coalesce(cg.ruleset_snapshot -> 'lightning', '{}'::jsonb),
           true
         ),
         '{lightning,alert_latency_wait_min_pool}',
         '25'::jsonb,
         true
       )
 WHERE cg.id IN (
   '57ca90e4-815e-4081-a5d2-1f10522d95c7'::uuid,
   'f26f6efa-2470-49e7-8e96-6128f4d0cdb5'::uuid
 );

ALTER TABLE public.cash_lightning_prime_time
  ADD COLUMN IF NOT EXISTS weekend_ends_local time;

DO $weekend_check$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.cash_lightning_prime_time'::regclass
       AND conname = 'cash_lightning_prime_time_weekend_check'
  ) THEN
    ALTER TABLE public.cash_lightning_prime_time
      ADD CONSTRAINT cash_lightning_prime_time_weekend_check CHECK (
        weekend_ends_local IS NULL
        OR (
          weekend_ends_local <> starts_local
          AND (
            CASE WHEN weekend_ends_local > starts_local
                 THEN extract(epoch FROM (weekend_ends_local - starts_local))
                 ELSE 86400.0 - extract(epoch FROM (starts_local - weekend_ends_local)) END
            + (ramp_minutes + taper_minutes) * 60.0
          ) < 86400.0
        )
      ) NOT VALID;
    ALTER TABLE public.cash_lightning_prime_time
      VALIDATE CONSTRAINT cash_lightning_prime_time_weekend_check;
  END IF;
END
$weekend_check$;

UPDATE public.cash_lightning_prime_time
   SET peak_target_players = 24
 WHERE game_id IN (
   '57ca90e4-815e-4081-a5d2-1f10522d95c7'::uuid,
   'f26f6efa-2470-49e7-8e96-6128f4d0cdb5'::uuid
 )
   AND enabled;

-- ── 2. Backfill person_rake & simplify rollup via DISTINCT ────────────────
UPDATE public.cash_lightning_game_minute m
   SET person_rake = x.p_rake,
       updated_at = clock_timestamp()
  FROM (
    SELECT dh.game_id,
           dh.minute,
           coalesce(sum(hh.rake_amount), 0)::numeric(14,2) AS p_rake
      FROM (
        SELECT DISTINCT ph.game_id,
               date_trunc('minute', ph.formed_at) AS minute,
               ph.hand_id
          FROM public.cash_lightning_person_hand ph
         WHERE EXISTS (
           SELECT 1
             FROM public.cash_lightning_game_minute m0
            WHERE m0.game_id = ph.game_id
              AND m0.minute = date_trunc('minute', ph.formed_at)
              AND m0.person_hands > 0
              AND m0.person_rake = 0
         )
      ) dh
      JOIN public.lightning_hand h
        ON h.hand_id = dh.hand_id AND h.voided_at IS NULL
      JOIN public.hand_history hh
        ON hh.id = h.hand_history_id
     GROUP BY dh.game_id, dh.minute
  ) x
 WHERE m.game_id = x.game_id
   AND m.minute = x.minute
   AND m.person_hands > 0
   AND m.person_rake = 0
   AND x.p_rake > 0;

CREATE OR REPLACE FUNCTION public.fn_cash_lightning_experience_rollup(p_minutes integer DEFAULT 15)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
-- A LIGHTNING EVENING IS MEASURED BY ITS PEOPLE (20261219003904; person_rake
-- read-only ops reporting 20261221174229; DISTINCT hand dedupe 20261222003641).
-- Never alters money, rakeback, BBJ or PnL (Law 10.5); keeps is_horse in fn_cash_*.
DECLARE
  r record; v_state jsonb; v_from timestamptz; v_to timestamptz;
  v_minutes integer := least(greatest(coalesce(p_minutes, 15), 1), 360);
  v_out jsonb := '[]'::jsonb; v_key text; v_faults text[]; v_ctx jsonb;
  v_slow_first integer; v_slowest_first_s numeric; v_wait_n integer; v_wait_p95 numeric;
  v_early integer; v_rows integer;
BEGIN
  v_to := date_trunc('minute', clock_timestamp()) + interval '1 minute';

  FOR r IN SELECT p.* FROM public.cash_lightning_prime_time p WHERE p.enabled ORDER BY p.game_id LOOP
    SELECT least(v_to - make_interval(mins => v_minutes + 1),
                 greatest(st.read_to - interval '2 minutes', v_to - interval '6 hours'))
      INTO v_from FROM public.cash_lightning_experience_state st WHERE st.game_id = r.game_id;
    v_from := coalesce(v_from, v_to - make_interval(mins => v_minutes + 1));

    INSERT INTO public.cash_lightning_game_minute AS m
           (game_id, minute, hands, seats_dealt, wagered, rake, updated_at)
    SELECT r.game_id, date_trunc('minute', h.formed_at), count(*)::integer,
           coalesce(sum(h.player_count), 0)::integer,
           coalesce(sum(hh.pot_size), 0), coalesce(sum(hh.rake_amount), 0), clock_timestamp()
      FROM public.lightning_hand h
      LEFT JOIN public.hand_history hh ON hh.id = h.hand_history_id
     WHERE h.formed_at >= v_from AND h.formed_at < v_to AND h.cluster_id = r.game_id
       AND h.voided_at IS NULL
     GROUP BY 2
    ON CONFLICT (game_id, minute) DO UPDATE
       SET hands = EXCLUDED.hands, seats_dealt = EXCLUDED.seats_dealt,
           wagered = EXCLUDED.wagered, rake = EXCLUDED.rake, updated_at = EXCLUDED.updated_at;

    INSERT INTO public.cash_lightning_person_hand (hand_id, player_id, game_id, formed_at, waited_ms)
    SELECT hp.hand_id, hp.player_id, r.game_id, h.formed_at, hp.waited_ms
      FROM public.lightning_hand h
      JOIN public.lightning_hand_player hp ON hp.hand_id = h.hand_id
      LEFT JOIN public.profiles pr ON pr.id = hp.player_id
     WHERE h.formed_at >= v_from AND h.formed_at < v_to AND h.cluster_id = r.game_id
       AND h.voided_at IS NULL AND pr.is_horse IS DISTINCT FROM true
    ON CONFLICT (hand_id, player_id) DO NOTHING;

    UPDATE public.cash_lightning_game_minute m
       SET person_hands = x.p_hands,
           person_rake = x.p_rake,
           updated_at = clock_timestamp()
      FROM (
        SELECT dh.minute,
               count(*)::integer AS p_hands,
               coalesce(sum(hh.rake_amount), 0)::numeric(14,2) AS p_rake
          FROM (
            SELECT DISTINCT date_trunc('minute', ph.formed_at) AS minute,
                   ph.hand_id
              FROM public.cash_lightning_person_hand ph
             WHERE ph.game_id = r.game_id
               AND ph.formed_at >= v_from AND ph.formed_at < v_to
          ) dh
          LEFT JOIN public.lightning_hand lh ON lh.hand_id = dh.hand_id AND lh.voided_at IS NULL
          LEFT JOIN public.hand_history hh ON hh.id = lh.hand_history_id
         GROUP BY dh.minute
      ) x
     WHERE m.game_id = r.game_id AND m.minute = x.minute
       AND (m.person_hands IS DISTINCT FROM x.p_hands OR m.person_rake IS DISTINCT FROM x.p_rake);

    INSERT INTO public.cash_lightning_person_session AS ps
           (session_id, game_id, player_id, entered_at, exited_at, exit_reason, hands, updated_at)
    SELECT s.id, s.cluster_id, s.player_id, s.entered_at, s.exited_at, s.exit_reason,
           coalesce(s.hands, 0), clock_timestamp()
      FROM (SELECT * FROM public.lightning_pool_session o
             WHERE o.cluster_id = r.game_id AND o.exited_at IS NULL
            UNION
            SELECT k.* FROM public.lightning_pool_session k
             WHERE k.id IN (SELECT mine.session_id FROM public.cash_lightning_person_session mine
                             WHERE mine.game_id = r.game_id AND mine.exited_at IS NULL)
            UNION
            SELECT * FROM public.lightning_pool_session d
             WHERE d.cluster_id = r.game_id
               AND d.entered_at >= clock_timestamp() - interval '24 hours'
               AND (d.entered_at >= v_from OR d.exited_at >= v_from)) s
      LEFT JOIN public.profiles pr ON pr.id = s.player_id
     WHERE pr.is_horse IS DISTINCT FROM true
    ON CONFLICT (session_id) DO UPDATE
       SET exited_at = EXCLUDED.exited_at, exit_reason = EXCLUDED.exit_reason,
           hands = EXCLUDED.hands, updated_at = EXCLUDED.updated_at
     WHERE (ps.exited_at, ps.exit_reason, ps.hands)
           IS DISTINCT FROM (EXCLUDED.exited_at, EXCLUDED.exit_reason, EXCLUDED.hands);

    UPDATE public.cash_lightning_person_session ps
       SET first_hand_at = f.first_at, updated_at = clock_timestamp()
      FROM (SELECT ps2.session_id,
                   (SELECT min(ph.formed_at) FROM public.cash_lightning_person_hand ph
                     WHERE ph.player_id = ps2.player_id AND ph.game_id = ps2.game_id
                       AND ph.formed_at >= ps2.entered_at
                       AND ph.formed_at < coalesce(ps2.exited_at, 'infinity'::timestamptz)) AS first_at
              FROM public.cash_lightning_person_session ps2
             WHERE ps2.game_id = r.game_id AND ps2.first_hand_at IS NULL
               AND ps2.entered_at >= clock_timestamp() - interval '24 hours') f
     WHERE ps.session_id = f.session_id AND f.first_at IS NOT NULL;

    INSERT INTO public.cash_lightning_experience_state AS st (game_id, read_to, ran_at)
    VALUES (r.game_id, v_to, clock_timestamp())
    ON CONFLICT (game_id) DO UPDATE SET read_to = EXCLUDED.read_to, ran_at = EXCLUDED.ran_at;

    v_state := public.fn_lightning_prime_time_state(r.game_id);
    v_key := 'lightning_person_experience:' || r.game_id;
    IF coalesce((v_state ->> 'in_window')::boolean, false) THEN
      SELECT count(*) FILTER (WHERE coalesce(ps.first_hand_at, least(coalesce(ps.exited_at, clock_timestamp()), clock_timestamp()))
                                    - ps.entered_at > interval '60 seconds')::integer,
             max(extract(epoch FROM (coalesce(ps.first_hand_at, least(coalesce(ps.exited_at, clock_timestamp()), clock_timestamp()))
                                     - ps.entered_at)))::numeric(10,1),
             count(*) FILTER (WHERE ps.exited_at IS NOT NULL
                                AND ps.exited_at - ps.entered_at < interval '5 minutes'
                                AND ps.exit_reason IS DISTINCT FROM 'lightning_off')::integer
        INTO v_slow_first, v_slowest_first_s, v_early
        FROM public.cash_lightning_person_session ps
       WHERE ps.game_id = r.game_id AND ps.entered_at >= clock_timestamp() - interval '60 minutes';
      SELECT count(*)::integer,
             (percentile_cont(0.95) WITHIN GROUP (ORDER BY ph.waited_ms))::numeric(12,0)
        INTO v_wait_n, v_wait_p95
        FROM public.cash_lightning_person_hand ph
       WHERE ph.game_id = r.game_id AND ph.formed_at >= clock_timestamp() - interval '30 minutes'
         AND ph.waited_ms IS NOT NULL;
      v_faults := ARRAY[]::text[];
      IF coalesce(v_slow_first, 0) > 0 THEN
        v_faults := v_faults || format('%s person(s) waited over 60 s for a first hand (slowest %s s)',
                                       v_slow_first, v_slowest_first_s);
      END IF;
      IF coalesce(v_wait_n, 0) >= 10 AND v_wait_p95 > 10000 THEN
        v_faults := v_faults || format('persons'' p95 wait between hands is %s ms over %s hands (ceiling 10000)',
                                       v_wait_p95, v_wait_n);
      END IF;
      IF coalesce(v_early, 0) >= 2 THEN
        v_faults := v_faults || format('%s persons left within 5 minutes of joining in the last hour', v_early);
      END IF;
      v_ctx := jsonb_build_object('slow_first_hand', v_slow_first, 'slowest_first_hand_s', v_slowest_first_s,
                                  'person_wait_n', v_wait_n, 'person_wait_p95_ms', v_wait_p95,
                                  'early_leaves_1h', v_early);
      IF cardinality(v_faults) > 0 THEN
        PERFORM public.fn_lightning_alert_raise('person_experience', r.game_id, v_key, 'warning',
          format('%s: people are not getting Lightning: %s', r.label, array_to_string(v_faults, '; ')),
          v_ctx || jsonb_build_object('faults', to_jsonb(v_faults)));
      ELSE
        PERFORM public.fn_cash_lightning_person_alert_close(v_key);
      END IF;
    ELSE
      PERFORM public.fn_cash_lightning_person_alert_close(v_key);
      v_ctx := NULL;
    END IF;
    v_out := v_out || jsonb_build_object('game_id', r.game_id, 'in_window',
                                         coalesce((v_state ->> 'in_window')::boolean, false), 'people', v_ctx);
  END LOOP;

  DELETE FROM public.cash_lightning_game_minute WHERE minute < clock_timestamp() - interval '60 days';
  DELETE FROM public.cash_lightning_person_hand WHERE formed_at < clock_timestamp() - interval '60 days';
  DELETE FROM public.cash_lightning_person_session WHERE entered_at < clock_timestamp() - interval '60 days';
  RETURN v_out;
END
$function$;
REVOKE ALL ON FUNCTION public.fn_cash_lightning_experience_rollup(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_cash_lightning_experience_rollup(integer) TO service_role;

-- ── 3. Taper-curve & post-taper health guard (Law 10.5 clean) ─────────────
DO $patch_raise$
DECLARE
  s text := pg_get_functiondef('public.fn_lightning_alert_raise(text,uuid,text,text,text,jsonb)'::regprocedure);
  o constant text := $o$'prime_time_config', 'prime_time_ramp', 'prime_time_floor',$o$;
  n constant text := $n$'prime_time_config', 'prime_time_ramp', 'prime_time_floor', 'prime_time_taper',$n$;
BEGIN
  IF (length(s) - length(replace(s, o, ''))) / length(o) <> 1 THEN
    RAISE EXCEPTION 'patch_raise_anchor_not_unique';
  END IF;
  EXECUTE replace(s, o, n);
END
$patch_raise$;

DO $patch_close$
DECLARE
  s text := pg_get_functiondef('public.fn_lightning_alert_close(text)'::regprocedure);
  o constant text := $o$'^lightning_(prime_time_(config|ramp|floor)|bomb_pot):[0-9a-f-]{36}$'$o$;
  n constant text := $n$'^lightning_(prime_time_(config|ramp|floor|taper)|bomb_pot):[0-9a-f-]{36}$'$n$;
BEGIN
  IF (length(s) - length(replace(s, o, ''))) / length(o) <> 1 THEN
    RAISE EXCEPTION 'patch_close_anchor_not_unique';
  END IF;
  EXECUTE replace(s, o, n);
END
$patch_close$;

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
-- WAVE 2 TAPER HEALTH GUARD (20261222003641): read-only alert audit during
-- the 01:00-02:00 taper and 02:00-03:00 post-taper window. Lives in fn_cash_*
-- (Law 10.5) and never modifies demand, targets, or floor checks.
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

  IF v_tapering AND v_taper_s IS NOT NULL AND v_taper_s >= 60 AND v_taper_s <= 600 THEN
    IF coalesce(v_players, 0) = 0 AND coalesce(v_people, 0) = 0 THEN
      v_fault := format('%s collapsed to 0 players %s s into its organic taper (expected gradual wind-down)',
                        p_label, round(v_taper_s));
    END IF;
  ELSIF NOT v_tapering AND v_since_end_s IS NOT NULL AND v_since_end_s >= 1800 AND v_since_end_s <= 3600 THEN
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

DO $patch_pt_check$
DECLARE
  s text := pg_get_functiondef('public.fn_lightning_prime_time_check()'::regprocedure);
  o constant text := $o$IF NOT coalesce((v_state ->> 'active')::boolean, false) THEN CONTINUE; END IF;$o$;
  n constant text := $n$IF NOT coalesce((v_state ->> 'active')::boolean, false) THEN PERFORM public.fn_cash_lightning_taper_health(r.game_id, r.label, v_state); CONTINUE; END IF;$n$;
BEGIN
  IF (length(s) - length(replace(s, o, ''))) / length(o) <> 1 THEN
    RAISE EXCEPTION 'patch_pt_check_anchor_not_unique';
  END IF;
  EXECUTE replace(s, o, n);
END
$patch_pt_check$;

-- ── 4. Orphaned open lightning_pool_session boot cleanup RPC ──────────────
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
-- WAVE 2 ORPHAN SESSION CLEANUP (20261222003641): closes stale open
-- lightning_pool_session rows whose anchor seat is already gone (left_at IS
-- NOT NULL or missing) and which have no live hand or active reservation,
-- preventing ghost open sessions from holding human demand open across boots.
DECLARE
  s record;
  v_closed integer := 0;
  v_ids jsonb := '[]'::jsonb;
  v_reason text := coalesce(nullif(trim(p_reason), ''), 'engine_restart');
  v_at timestamptz := least(coalesce(p_now, clock_timestamp()), clock_timestamp());
BEGIN
  FOR s IN
    SELECT ps.id, ps.cluster_id, ps.player_id, ps.entered_at
      FROM public.lightning_pool_session ps
     WHERE ps.exited_at IS NULL
       AND ps.entered_at <= v_at - interval '30 seconds'
       AND NOT EXISTS (
         SELECT 1 FROM public.cash_games fz
          WHERE fz.id = ps.cluster_id AND fz.cluster_mode = 'frozen'
       )
       AND NOT EXISTS (
         SELECT 1 FROM public.table_seats ts
          WHERE ts.id = ps.anchor_seat_id AND ts.left_at IS NULL
       )
       AND NOT EXISTS (
         SELECT 1
           FROM public.table_seats ts2
           JOIN public.tables t2 ON t2.id = ts2.table_id
          WHERE ts2.user_id = ps.player_id
            AND ts2.left_at IS NULL
            AND t2.cluster_id = ps.cluster_id
            AND NOT coalesce(t2.is_deleted, false)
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
     WHERE ps.id = s.id AND ps.exited_at IS NULL;

    IF FOUND THEN
      UPDATE public.lightning_pool_slot sl
         SET closed_at = greatest(v_at, sl.opened_at),
             close_reason = 'pool_session_exited',
             updated_at = v_at
       WHERE sl.pool_session_id = s.id AND sl.closed_at IS NULL;

      v_closed := v_closed + 1;
      v_ids := v_ids || to_jsonb(s.id);
    END IF;
  END LOOP;

  RETURN jsonb_build_object('ok', true, 'closed', v_closed, 'session_ids', v_ids, 'reason', v_reason);
END
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_lightning_reap_orphaned_sessions(text, timestamp with time zone, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_lightning_reap_orphaned_sessions(text, timestamp with time zone, integer) TO service_role;

-- ── 5. Dormant-stake demand analytics & morning owner digest ──────────────
CREATE OR REPLACE FUNCTION public.fn_cash_lightning_dormant_demand(p_days integer DEFAULT 14)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
-- WAVE 2 DORMANT STAKE DEMAND TRACKER (20261222003641): read-only summary of
-- human sessions & hands across enabled non-prime-time Lightning stakes to
-- identify when real demand justifies promoting a 3rd daily Lightning stake.
  WITH win AS (
    SELECT least(greatest(coalesce(p_days, 14), 1), 90) AS days
  ),
  dormant AS (
    SELECT cg.id AS game_id, cg.name, cg.cluster_mode, cg.handedness,
           (SELECT count(*)::integer
              FROM public.table_seats s
              JOIN public.tables t ON t.id = s.table_id
             WHERE t.cluster_id = cg.id
               AND s.left_at IS NULL
               AND NOT coalesce(t.is_deleted, false)) AS live_seated
      FROM public.cash_games cg
     WHERE coalesce(cg.enabled, false)
       AND coalesce(cg.lightning_enabled, false)
       AND NOT EXISTS (
         SELECT 1 FROM public.cash_lightning_prime_time p
          WHERE p.game_id = cg.id AND p.enabled
       )
  ),
  stats AS (
    SELECT ps.cluster_id AS game_id,
           count(*)::integer AS human_sessions,
           count(DISTINCT ps.player_id)::integer AS unique_humans,
           coalesce(sum(ps.hands), 0)::integer AS human_hands,
           max(ps.entered_at) AS last_human_at
      FROM public.lightning_pool_session ps
      JOIN public.profiles pr ON pr.id = ps.player_id
      CROSS JOIN win
     WHERE pr.is_horse IS DISTINCT FROM true
       AND ps.entered_at >= clock_timestamp() - make_interval(days => win.days)
     GROUP BY ps.cluster_id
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
               'recommended_promote', coalesce(st.unique_humans, 0) >= 6 AND coalesce(st.human_hands, 0) >= 200
             ) ORDER BY coalesce(st.unique_humans, 0) DESC, d.live_seated DESC, d.name)
        FROM dormant d
        LEFT JOIN stats st ON st.game_id = d.game_id
    ), '[]'::jsonb)
  );
$function$;
REVOKE ALL ON FUNCTION public.fn_cash_lightning_dormant_demand(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_cash_lightning_dormant_demand(integer) TO service_role;

CREATE OR REPLACE FUNCTION public.fn_cash_lightning_morning_digest(p_date date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
-- WAVE 2 MORNING OWNER DIGEST (20261222003641): read-only concise scoreboard
-- combining yesterday's fn_lightning_prime_time_evening_report with dormant
-- stake demand for 5-second morning review.
DECLARE
  v_day date := coalesce(p_date, (clock_timestamp() AT TIME ZONE 'America/Chicago')::date - 1);
  v_rep jsonb := public.fn_lightning_prime_time_evening_report(v_day);
  v_dormant jsonb := public.fn_cash_lightning_dormant_demand(14);
  v_lines jsonb;
BEGIN
  SELECT coalesce(jsonb_agg(
           format('%s: floor %s%%, humans %s (avg %s hands, p50 %sms), person_rake %s, taper_hands %s, server_alerts %s',
                  g ->> 'label',
                  coalesce(g #>> '{scoreboard,floor_pct}', 'n/a'),
                  coalesce(g #>> '{scoreboard,human_sessions}', '0'),
                  coalesce(g #>> '{scoreboard,human_hands_avg}', '0'),
                  coalesce(g #>> '{scoreboard,human_wait_p50_ms}', 'n/a'),
                  coalesce(g #>> '{scoreboard,person_rake}', '0'),
                  coalesce(g #>> '{scoreboard,taper_hands}', '0'),
                  coalesce(g #>> '{scoreboard,server_leg_alerts}', '0'))
         ), '[]'::jsonb)
    INTO v_lines
    FROM jsonb_array_elements(coalesce(v_rep -> 'games', '[]'::jsonb)) g;

  RETURN jsonb_build_object(
    'date', v_day,
    'all_games_met_floor', coalesce((v_rep ->> 'all_games_met_floor')::boolean, false),
    'summary_lines', v_lines,
    'dormant_demand', v_dormant,
    'report', v_rep
  );
END
$function$;
REVOKE ALL ON FUNCTION public.fn_cash_lightning_morning_digest(date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_cash_lightning_morning_digest(date) TO service_role;

-- ── Probes (unwound before commit) ────────────────────────────────────────
-- @probe-for: public.fn_cash_lightning_experience_rollup
DO $probe$
BEGIN
  PERFORM public.fn_cash_lightning_experience_rollup(1);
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

-- @probe-for: public.fn_ca_lightning_reap_orphaned_sessions
DO $probe$
DECLARE v_res jsonb;
BEGIN
  v_res := public.fn_ca_lightning_reap_orphaned_sessions('probe_check', '2026-12-21 19:00:00-06', 10);
  IF (v_res ->> 'ok')::boolean IS DISTINCT FROM true THEN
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

-- @probe-for: public.fn_cash_lightning_morning_digest
DO $probe$
DECLARE v_res jsonb;
BEGIN
  v_res := public.fn_cash_lightning_morning_digest(DATE '2026-12-21');
  IF v_res IS NULL OR NOT (v_res ? 'summary_lines') OR NOT (v_res ? 'dormant_demand') THEN
    RAISE EXCEPTION 'probe_morning_digest_failed: %', v_res;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$probe$;

-- @probe-for: public.fn_lightning_alert_raise
DO $probe$
BEGIN
  PERFORM public.fn_lightning_alert_raise(
    'prime_time_taper',
    '57ca90e4-815e-4081-a5d2-1f10522d95c7'::uuid,
    'lightning_prime_time_taper:57ca90e4-815e-4081-a5d2-1f10522d95c7',
    'warning',
    'probe_taper_raise',
    '{}'::jsonb
  );
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$probe$;

-- @probe-for: public.fn_lightning_alert_close
DO $probe$
BEGIN
  PERFORM public.fn_lightning_alert_close(
    'lightning_prime_time_taper:57ca90e4-815e-4081-a5d2-1f10522d95c7'
  );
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

COMMIT;
