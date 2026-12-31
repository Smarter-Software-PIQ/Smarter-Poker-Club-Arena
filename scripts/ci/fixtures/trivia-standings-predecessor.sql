CREATE OR REPLACE FUNCTION public.trivia_monthly_championship_standings_v1(p_month text DEFAULT NULL::text, p_include_horses boolean DEFAULT true, p_limit integer DEFAULT 50)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
    v_month text := NULLIF(btrim(COALESCE(p_month, '')), '');
    v_include_horses boolean := COALESCE(p_include_horses, true);
    v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 50), 1), 100);
    v_settled_count integer := 0;
    v_items jsonb := '[]'::jsonb;
BEGIN
    IF v_month IS NULL THEN
        v_month := to_char(now() AT TIME ZONE 'America/Chicago', 'YYYY-MM');
    ELSIF v_month !~ '^[0-9]{4}-(0[1-9]|1[0-2])$' THEN
        RETURN jsonb_build_object('success', false, 'error', 'invalid_month_format');
    END IF;

    SELECT count(*)::integer INTO v_settled_count
      FROM public.trivia_tournaments t
     WHERE t.schedule_kind = 'public_nightly'
       AND t.lifecycle_state = 'settled'
       AND to_char(t.scheduled_local_date, 'YYYY-MM') = v_month;

    WITH scored AS (
        SELECT
            e.participant_id,
            r.participant_kind,
            r.display_name,
            t.scheduled_local_date,
            r.final_rank,
            r.payout,
            r.correct_total,
            CASE
                WHEN r.final_rank = 1 THEN 100
                WHEN r.final_rank = 2 THEN 75
                WHEN r.final_rank IN (3, 4) THEN 50
                WHEN r.final_rank BETWEEN 5 AND 8 THEN 30
                WHEN r.final_rank BETWEEN 9 AND 16 THEN 15
                WHEN r.payout > 0 THEN 10
                ELSE 5
            END AS event_points
        FROM public.trivia_tournaments t
        JOIN public.trivia_tournament_results r
          ON r.tournament_id = t.id
        JOIN public.trivia_tournament_entrants e
          ON e.id = r.entrant_id AND public.fn_ca_listed_player(e.participant_id)
        WHERE t.schedule_kind = 'public_nightly'
          AND t.lifecycle_state = 'settled'
          AND to_char(t.scheduled_local_date, 'YYYY-MM') = v_month
          AND (v_include_horses IS TRUE OR r.participant_kind = 'human')
    ), aggregated AS (
        SELECT
            s.participant_id,
            s.participant_kind,
            (array_agg(s.display_name ORDER BY s.scheduled_local_date DESC))[1] AS display_name,
            sum(s.event_points)::integer AS points,
            count(*) FILTER (WHERE s.final_rank = 1)::integer AS wins,
            count(*) FILTER (WHERE s.payout > 0)::integer AS cashes,
            count(*)::integer AS entries,
            COALESCE(sum(s.payout), 0)::integer AS total_payout,
            min(s.final_rank)::integer AS best_rank,
            COALESCE(sum(s.correct_total), 0)::integer AS correct_total
        FROM scored s
        GROUP BY s.participant_id, s.participant_kind
    ), ranked AS (
        SELECT
            row_number() OVER (
                ORDER BY a.points DESC, a.wins DESC, a.total_payout DESC, a.best_rank ASC, a.correct_total DESC, a.participant_id ASC
            )::integer AS standing_rank,
            a.*
        FROM aggregated a
        ORDER BY standing_rank ASC
        LIMIT v_limit
    )
    SELECT COALESCE(
        jsonb_agg(jsonb_build_object(
            'rank', r.standing_rank,
            'participantId', r.participant_id,
            'participantKind', r.participant_kind,
            'displayName', r.display_name,
            'points', r.points,
            'wins', r.wins,
            'cashes', r.cashes,
            'entries', r.entries,
            'totalPayout', r.total_payout,
            'bestRank', r.best_rank,
            'correctTotal', r.correct_total
        ) ORDER BY r.standing_rank ASC),
        '[]'::jsonb
    )
    INTO v_items
    FROM ranked r;

    RETURN jsonb_build_object(
        'success', true,
        'month', v_month,
        'timezone', 'America/Chicago',
        'includeHorses', v_include_horses,
        'settledTournaments', v_settled_count,
        'pointsSchedule', jsonb_build_object(
            'first', 100,
            'second', 75,
            'semifinalist', 50,
            'top8', 30,
            'top16', 15,
            'cash', 10,
            'entry', 5
        ),
        'items', v_items
    );
END;
$function$;
