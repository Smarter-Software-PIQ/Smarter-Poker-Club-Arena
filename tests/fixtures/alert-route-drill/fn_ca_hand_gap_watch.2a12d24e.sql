CREATE OR REPLACE FUNCTION public.fn_ca_hand_gap_watch(p_at timestamp with time zone DEFAULT now())
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
 SET statement_timeout TO '20s'
 SET lock_timeout TO '2s'
AS $function$
DECLARE
  c_source   constant text     := 'fn_ca_hand_gap_watch';
  c_minutes  constant int      := 5;
  c_windows  constant int      := 3;   -- 15 minutes = 3 consecutive 5-minute windows
  c_min_n    constant int      := 5;   -- graded hands a window needs before its p95 counts
  c_quiet    constant interval := interval '30 minutes';
  c_keep     constant interval := interval '30 days';
  v_end      timestamptz := date_trunc('hour', p_at)
                            + floor(extract(minute FROM p_at) / 5) * interval '5 minutes';
  v_prev1    timestamptz := v_end - interval '5 minutes';
  v_prev2    timestamptz := v_end - interval '10 minutes';
  v_recorded int := 0; v_breaching int := 0; v_new int := 0; v_resolved int := 0;
  v_alert_id uuid;
  v_split_windows int; v_over int; v_bust int; v_move int; v_both int;
  v_attr     text;
  v_entity_suffix text;
  v_release_sha text;
  v_worst_by_key jsonb := '{}'::jsonb;
  v_worst_entry jsonb;
  v_worst_hands jsonb;
  v_unintended_max_ms int;
  v_top_hand_uuid uuid;
  v_top_table_uuid uuid;
  v_top_tournament_uuid uuid;
  v_top_hand_created_at timestamptz;
  v_top_table_id text;
  v_top_table_name text;
  v_top_tournament_id text;
  v_top_tournament_name text;
  v_top_phase text;
  v_top_phase_ms int;
  v_dom_phase text;
  v_dom_phase_n int;
  v_dom_phase_total int;
  r record;
  res record;
  -- ENOUGH_SLOW_HANDS_20261231: how many slow hands in 15 minutes prove a delay.
  c_min_slow constant int := 5;
  -- And one hand held this long is a stall by itself, however few there were.
  c_stall_ms constant int := 8000;
  v_hands_15m int; v_slow_15m int; v_slow_needed int; v_slowest_ms int; v_severity text;
BEGIN
  FOR r IN
    SELECT * FROM public.fn_ca_hand_gap_unintended_delay(v_end, c_minutes)
  LOOP
    v_worst_by_key := v_worst_by_key || jsonb_build_object(
      r.kind || ':' || r.shape,
      jsonb_build_object(
        'worst_hands', COALESCE(r.worst_hands, '[]'::jsonb),
        'unintended_max_ms', r.unintended_max_ms
      )
    );
    INSERT INTO public.ca_hand_gap_watch_history AS h
           (window_end, window_minutes, kind, shape, graded, hands, gap_p50_ms, owed_p50_ms,
            unintended_p50_ms, unintended_p95_ms, unintended_p99_ms, over_budget, budget_ms,
            after_bust, after_bust_over_budget, after_bust_unintended_p95_ms,
            after_seat_move, after_seat_move_over_budget, after_seat_move_unintended_p95_ms,
            after_bust_and_seat_move_over_budget, neither_unintended_p95_ms, unintended_max_ms)
    VALUES (v_end, c_minutes, r.kind, r.shape, r.graded, r.hands, r.gap_p50_ms, r.owed_p50_ms,
            r.unintended_p50_ms, r.unintended_p95_ms, r.unintended_p99_ms, r.over_budget, r.budget_ms,
            r.after_bust, r.after_bust_over_budget, r.after_bust_unintended_p95_ms,
            r.after_seat_move, r.after_seat_move_over_budget, r.after_seat_move_unintended_p95_ms,
            r.after_bust_and_seat_move_over_budget, r.neither_unintended_p95_ms, r.unintended_max_ms)
    ON CONFLICT (window_end, kind, shape) DO NOTHING;
    IF FOUND THEN
      v_recorded := v_recorded + 1;
    END IF;
  END LOOP;

  SELECT h.engine_build INTO v_release_sha
    FROM public.hand_history h
   WHERE h.created_at > v_end - interval '15 minutes'
     AND h.created_at <= v_end
     AND h.engine_build ~ '^[0-9a-f]{40}$'
   ORDER BY h.created_at DESC
   LIMIT 1;

  -- Resolve (CLEAR): the shape's latest window with enough graded hands is back
  -- under the budget, or the shape has had no such window for 30 minutes.
  FOR res IN
    WITH done AS (
      UPDATE public.financial_alerts fa
         SET resolved = true, resolved_at = now(),
             context = COALESCE(fa.context, '{}'::jsonb) || jsonb_strip_nulls(jsonb_build_object(
               'resolved_release_sha', v_release_sha,
               'releaseSha', COALESCE(v_release_sha, fa.context->>'releaseSha'),
               'engine_release', COALESCE(v_release_sha, fa.context->>'engine_release'))),
             resolution = CASE WHEN l.kind IS NULL
               THEN 'no graded windows with >= ' || c_min_n || ' hands for 30 minutes for '
                    || COALESCE(fa.context->>'kind', '?') || ' ' || COALESCE(fa.context->>'shape', '?')
               ELSE 'unintended p95 back within the ' || l.budget_ms || ' ms budget for ' || l.kind || ' ' || l.shape
             END
        FROM (SELECT DISTINCT ON (fa2.id) fa2.id, x.kind, x.shape, x.budget_ms, x.unintended_p95_ms
                FROM public.financial_alerts fa2
                LEFT JOIN public.ca_hand_gap_watch_history x
                  ON x.kind = fa2.context->>'kind' AND x.shape = fa2.context->>'shape'
                 AND x.graded AND x.hands >= c_min_n
                 AND x.window_end > v_end - c_quiet AND x.window_end <= v_end
               WHERE fa2.source = c_source AND NOT fa2.resolved
               ORDER BY fa2.id, x.window_end DESC NULLS LAST) l
       WHERE fa.id = l.id
         AND (l.kind IS NULL OR l.unintended_p95_ms <= l.budget_ms)
      RETURNING fa.id,
                COALESCE(fa.context->>'kind', l.kind, '?') AS kind,
                COALESCE(fa.context->>'shape', l.shape, '?') AS shape,
                l.unintended_p95_ms,
                COALESCE(l.budget_ms, (fa.context->>'budget_ms')::int, 250) AS budget_ms,
                (l.kind IS NULL) AS quiet_timeout)
    SELECT * FROM done
  LOOP
    v_resolved := v_resolved + 1;
  END LOOP;

  -- Open: sustained unintended delay lasting 15 minutes (3 consecutive 5-minute
  -- windows: v_end, v_prev1, v_prev2), each with >= 5 graded hands and p95 > budget.
  FOR r IN
    SELECT cur.*,
           prev1.unintended_p95_ms AS prev1_p95_ms, prev1.hands AS prev1_hands,
           prev2.unintended_p95_ms AS prev2_p95_ms, prev2.hands AS prev2_hands,
           greatest(cur.unintended_max_ms, prev1.unintended_max_ms, prev2.unintended_max_ms,
                    cur.unintended_p99_ms, prev1.unintended_p99_ms, prev2.unintended_p99_ms) AS slowest_ms,
           prev1.over_budget AS prev1_over, prev1.after_bust_over_budget AS prev1_bust_over,
           prev1.after_seat_move_over_budget AS prev1_move_over,
           prev1.after_bust_and_seat_move_over_budget AS prev1_both_over,
           prev2.over_budget AS prev2_over, prev2.after_bust_over_budget AS prev2_bust_over,
           prev2.after_seat_move_over_budget AS prev2_move_over,
           prev2.after_bust_and_seat_move_over_budget AS prev2_both_over
      FROM public.ca_hand_gap_watch_history cur
      JOIN public.ca_hand_gap_watch_history prev1
        ON prev1.window_end = v_prev1 AND prev1.kind = cur.kind AND prev1.shape = cur.shape
      JOIN public.ca_hand_gap_watch_history prev2
        ON prev2.window_end = v_prev2 AND prev2.kind = cur.kind AND prev2.shape = cur.shape
     WHERE cur.window_end = v_end
       AND cur.graded   AND cur.hands   >= c_min_n AND cur.unintended_p95_ms   > cur.budget_ms
       AND prev1.graded AND prev1.hands >= c_min_n AND prev1.unintended_p95_ms > prev1.budget_ms
       AND prev2.graded AND prev2.hands >= c_min_n AND prev2.unintended_p95_ms > prev2.budget_ms
     ORDER BY cur.unintended_p95_ms DESC, cur.kind, cur.shape
  LOOP
    v_breaching := v_breaching + 1;
    -- A p95 over the budget says only that more than 1 hand in 20 was slow. It is a proven
    -- delay (critical) when at least c_min_slow hands were, and more than chance gives at
    -- 1 in 20 (one-sided 90% bound), or when one hand was held for c_stall_ms or longer.
    -- Otherwise it is a warning, for the agents only.
    v_hands_15m := r.hands + r.prev1_hands + r.prev2_hands;
    v_slow_15m := COALESCE(r.over_budget, 0) + COALESCE(r.prev1_over, 0) + COALESCE(r.prev2_over, 0);
    v_slow_needed := greatest(c_min_slow,
      ceil(v_hands_15m * 0.05 + 1.2816 * sqrt(v_hands_15m * 0.05 * 0.95)))::int;
    v_slowest_ms := r.slowest_ms;
    v_severity := CASE WHEN v_slow_15m >= v_slow_needed OR v_slowest_ms >= c_stall_ms THEN 'critical' ELSE 'warning' END;
    CONTINUE WHEN EXISTS (SELECT 1 FROM public.financial_alerts fa
                           WHERE fa.source = c_source AND NOT fa.resolved
                             AND (fa.severity = 'critical' OR v_severity = 'warning')
                             AND fa.context->>'kind' = r.kind AND fa.context->>'shape' = r.shape);
    -- The warning is replaced by the critical alert opened below: one open alert, one page.
    UPDATE public.financial_alerts fa
       SET resolved = true, resolved_at = now(),
           resolution = 'replaced by a critical alert: ' || v_slow_15m || ' slow hands of '
                        || v_hands_15m || ' in 15 minutes, the slowest ' || COALESCE(v_slowest_ms::text, '?')
                        || ' ms, for ' || r.kind || ' ' || r.shape
     WHERE fa.source = c_source AND NOT fa.resolved
       AND fa.context->>'kind' = r.kind AND fa.context->>'shape' = r.shape;

    v_split_windows := (r.after_bust_over_budget IS NOT NULL)::int
                     + (r.prev1_bust_over IS NOT NULL)::int + (r.prev2_bust_over IS NOT NULL)::int;
    v_over := CASE WHEN r.after_bust_over_budget IS NOT NULL THEN COALESCE(r.over_budget, 0) ELSE 0 END
            + CASE WHEN r.prev1_bust_over IS NOT NULL THEN COALESCE(r.prev1_over, 0) ELSE 0 END
            + CASE WHEN r.prev2_bust_over IS NOT NULL THEN COALESCE(r.prev2_over, 0) ELSE 0 END;
    v_bust := COALESCE(r.after_bust_over_budget, 0) + COALESCE(r.prev1_bust_over, 0) + COALESCE(r.prev2_bust_over, 0);
    v_move := COALESCE(r.after_seat_move_over_budget, 0) + COALESCE(r.prev1_move_over, 0) + COALESCE(r.prev2_move_over, 0);
    v_both := COALESCE(r.after_bust_and_seat_move_over_budget, 0) + COALESCE(r.prev1_both_over, 0) + COALESCE(r.prev2_both_over, 0);
    v_attr := CASE WHEN v_split_windows > 0 AND v_over > 0 THEN format(
      'Over budget in %s min: %s hands; %s%% after a bust, %s%% after a tournament seat move, %s%% both. Latest 5 min p95 %s after a bust, %s after neither.',
      v_split_windows * c_minutes, v_over,
      round(100.0 * v_bust / v_over)::int, round(100.0 * v_move / v_over)::int, round(100.0 * v_both / v_over)::int,
      COALESCE(CASE WHEN r.after_bust_unintended_p95_ms >= 0 THEN '+' ELSE '' END || r.after_bust_unintended_p95_ms || ' ms', 'n/a'),
      COALESCE(CASE WHEN r.neither_unintended_p95_ms >= 0 THEN '+' ELSE '' END || r.neither_unintended_p95_ms || ' ms', 'n/a'))
    END;

    -- Extract top offending table, tournament, and dominant slow engine phase.
    v_worst_entry := v_worst_by_key->(r.kind || ':' || r.shape);
    v_worst_hands := CASE
      WHEN jsonb_typeof(v_worst_entry->'worst_hands') = 'array' THEN v_worst_entry->'worst_hands'
      ELSE '[]'::jsonb
    END;
    v_unintended_max_ms := CASE
      WHEN (v_worst_entry->>'unintended_max_ms') ~ '^-?\d+$' THEN (v_worst_entry->>'unintended_max_ms')::int
      ELSE NULL
    END;
    v_top_hand_uuid := NULL;
    v_top_table_uuid := NULL;
    v_top_tournament_uuid := NULL;
    v_top_hand_created_at := NULL;
    v_top_table_id := NULL;
    v_top_table_name := NULL;
    v_top_tournament_id := NULL;
    v_top_tournament_name := NULL;
    v_top_phase := NULL;
    v_top_phase_ms := NULL;
    v_dom_phase := NULL;
    v_dom_phase_n := NULL;
    v_dom_phase_total := NULL;

    IF jsonb_array_length(v_worst_hands) > 0 THEN
      IF (v_worst_hands->0->>'table_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
        v_top_table_uuid := (v_worst_hands->0->>'table_id')::uuid;
        v_top_table_id := v_top_table_uuid::text;
      END IF;
      IF (v_worst_hands->0->>'hand_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
        v_top_hand_uuid := (v_worst_hands->0->>'hand_id')::uuid;
      END IF;
    END IF;

    IF v_top_hand_uuid IS NOT NULL THEN
      SELECT hh.tournament_id, hh.created_at
        INTO v_top_tournament_uuid, v_top_hand_created_at
        FROM public.hand_history hh
       WHERE hh.id = v_top_hand_uuid;
    END IF;

    IF v_top_table_uuid IS NOT NULL THEN
      SELECT NULLIF(btrim(tb.name), ''), COALESCE(v_top_tournament_uuid, tb.tournament_id)
        INTO v_top_table_name, v_top_tournament_uuid
        FROM public.tables tb
       WHERE tb.id = v_top_table_uuid;
    END IF;

    IF v_top_tournament_uuid IS NOT NULL THEN
      v_top_tournament_id := v_top_tournament_uuid::text;
      SELECT NULLIF(btrim(trn.name), '')
        INTO v_top_tournament_name
        FROM public.tournaments trn
       WHERE trn.id = v_top_tournament_uuid;
    END IF;

    -- 1) Prefer per-hand cadence.top_phase stamped on the successor hand on that table.
    IF v_top_table_uuid IS NOT NULL AND v_top_hand_created_at IS NOT NULL THEN
      SELECT NULLIF(btrim(nx.cadence->>'top_phase'), ''),
             CASE WHEN (nx.cadence->>'top_phase_ms') ~ '^\d+$' THEN (nx.cadence->>'top_phase_ms')::int END
        INTO v_top_phase, v_top_phase_ms
        FROM public.hand_history nx
       WHERE nx.table_id = v_top_table_uuid
         AND nx.created_at > v_top_hand_created_at
         AND nx.created_at <= v_end + interval '1 minute'
       ORDER BY nx.created_at ASC
       LIMIT 1;
    END IF;

    -- 2) Fallback to ClubArenaFleetNextHandGapPhaseSlow in operational_alert_events.
    IF v_top_phase IS NULL THEN
      SELECT NULLIF(btrim(COALESCE(e.payload->'alert'->'labels'->>'phase', e.payload->'labels'->>'phase')), '')
        INTO v_top_phase
        FROM public.operational_alert_events e
       WHERE e.source = 'alertmanager'
         AND e.alertname = 'ClubArenaFleetNextHandGapPhaseSlow'
         AND e.last_received_at >= v_prev2 - interval '5 minutes'
         AND e.last_received_at <= v_end + interval '1 minute'
         AND COALESCE(e.payload->'alert'->'labels'->>'mode', e.payload->'labels'->>'mode') = r.kind
       ORDER BY (e.status = 'firing') DESC, e.last_received_at DESC
       LIMIT 1;
    END IF;

    -- Modal (dominant) phase across the worst_hands sample (O(5) indexed lookups)
    -- so alerts distinguish a systemic phase from a single slowest outlier (2027-01-01).
    IF jsonb_array_length(v_worst_hands) > 0 THEN
      WITH wh AS (
        SELECT (e->>'hand_id')::uuid AS hand_id, (e->>'table_id')::uuid AS table_id
          FROM jsonb_array_elements(v_worst_hands) e
         WHERE (e->>'hand_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
           AND (e->>'table_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      ),
      ph AS (
        SELECT NULLIF(btrim(nx.cadence->>'top_phase'), '') AS phase
          FROM wh
          JOIN public.hand_history prev_h ON prev_h.id = wh.hand_id
          JOIN LATERAL (
            SELECT h2.cadence
              FROM public.hand_history h2
             WHERE h2.table_id = wh.table_id
               AND h2.created_at > prev_h.created_at
               AND h2.created_at <= v_end + interval '1 minute'
             ORDER BY h2.created_at ASC
             LIMIT 1
          ) nx ON true
         WHERE NULLIF(btrim(nx.cadence->>'top_phase'), '') IS NOT NULL
      ),
      agg AS (
        SELECT phase, count(*)::int AS cnt, sum(count(*)) OVER ()::int AS tot
          FROM ph
         GROUP BY phase
         ORDER BY cnt DESC, phase ASC
         LIMIT 1
      )
      SELECT agg.phase, agg.cnt, agg.tot
        INTO v_dom_phase, v_dom_phase_n, v_dom_phase_total
        FROM agg;
    END IF;

    v_entity_suffix := concat_ws(' ',
      CASE
        WHEN v_top_tournament_name IS NOT NULL THEN format('Top tournament: %s.', v_top_tournament_name)
        WHEN v_top_table_name IS NOT NULL THEN format('Top table: %s.', v_top_table_name)
      END,
      CASE
        WHEN v_top_phase IS NOT NULL AND v_top_phase_ms IS NOT NULL
          THEN format('Slowest phase: %s (%s ms).', initcap(replace(v_top_phase, '_', ' ')), v_top_phase_ms)
        WHEN v_top_phase IS NOT NULL
          THEN format('Slowest phase: %s.', initcap(replace(v_top_phase, '_', ' ')))
      END,
      CASE
        WHEN v_dom_phase IS NOT NULL AND v_dom_phase_n IS NOT NULL AND v_dom_phase_total IS NOT NULL
             AND v_dom_phase IS DISTINCT FROM v_top_phase
          THEN format('Dominant phase: %s (%s/%s worst).', initcap(replace(v_dom_phase, '_', ' ')), v_dom_phase_n, v_dom_phase_total)
      END
    );
    IF v_entity_suffix <> '' THEN
      v_attr := concat_ws(' ', NULLIF(v_attr, ''), v_entity_suffix);
    END IF;

    INSERT INTO public.financial_alerts (severity, source, message, context)
    VALUES (v_severity, c_source,
            'Unintended delay between hands: for three consecutive 5-minute windows (15 minutes), the p95 of the gap between hands beyond the beats the hand is owed is over the engine budget. Something the engine waits on between hands is not an intended animation or pause.',
            jsonb_build_object(
              'kind', r.kind, 'shape', r.shape, 'window_end', r.window_end, 'window_minutes', r.window_minutes,
              'consecutive_windows', c_windows, 'sustained_minutes', c_windows * c_minutes,
              'hands', r.hands, 'gap_p50_ms', r.gap_p50_ms, 'owed_p50_ms', r.owed_p50_ms,
              'unintended_p50_ms', r.unintended_p50_ms, 'unintended_p95_ms', r.unintended_p95_ms,
              'unintended_p99_ms', r.unintended_p99_ms, 'over_budget', r.over_budget,
              'budget_ms', r.budget_ms,
              'hands_15m', v_hands_15m, 'slow_hands_15m', v_slow_15m, 'slow_hands_needed', v_slow_needed,
              'slowest_hand_ms_15m', v_slowest_ms, 'stall_ms', c_stall_ms,
              'previous_window_p95_ms', r.prev1_p95_ms, 'previous_window_hands', r.prev1_hands,
              'two_windows_ago_p95_ms', r.prev2_p95_ms, 'two_windows_ago_hands', r.prev2_hands,
              'grade', 'scripts/sql/hand-gap-unintended-delay.sql',
              'history', 'ca_hand_gap_watch_history')
            || jsonb_build_object(
              'attribution', v_attr,
              'attribution_minutes', v_split_windows * c_minutes,
              'over_budget_attributed', v_over,
              'over_budget_after_bust', v_bust,
              'over_budget_after_seat_move', v_move,
              'over_budget_after_bust_and_seat_move', v_both,
              'after_bust', r.after_bust,
              'after_bust_unintended_p95_ms', r.after_bust_unintended_p95_ms,
              'after_seat_move', r.after_seat_move,
              'after_seat_move_unintended_p95_ms', r.after_seat_move_unintended_p95_ms,
              'neither_unintended_p95_ms', r.neither_unintended_p95_ms)
            || jsonb_strip_nulls(jsonb_build_object(
              'table_id', v_top_table_id,
              'table_name', v_top_table_name,
              'tournament_id', v_top_tournament_id,
              'tournament_name', v_top_tournament_name,
              'top_phase', v_top_phase,
              'top_phase_ms', v_top_phase_ms,
              'dominant_phase', v_dom_phase,
              'dominant_phase_count', v_dom_phase_n,
              'dominant_phase_sample', v_dom_phase_total,
              'unintended_max_ms', v_unintended_max_ms,
              'worst_hands', CASE WHEN jsonb_array_length(v_worst_hands) > 0 THEN v_worst_hands END,
              'releaseSha', v_release_sha,
              'engine_release', v_release_sha)))
    RETURNING id INTO v_alert_id;
    v_new := v_new + 1;

  END LOOP;

  DELETE FROM public.ca_hand_gap_watch_history WHERE window_end < v_end - c_keep;

  RETURN jsonb_build_object(
    'window_end', v_end, 'recorded', v_recorded, 'breaching', v_breaching,
    'opened', v_new, 'resolved', v_resolved,
    'paged_via', 'operational_alert_events',
    'checked_at', now());
END
$function$
