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
$function$
