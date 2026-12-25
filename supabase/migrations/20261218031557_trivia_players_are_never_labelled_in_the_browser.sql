-- ═══════════════════════════════════════════════════════════════════════
-- trivia_players_are_never_labelled_in_the_browser.sql
-- ═══════════════════════════════════════════════════════════════════════
-- TIER:        2 (column privilege tightening, one read-only function body)
-- AUTHOR:      Claude (Trivia lane), owner authority 2026-12-17
-- AFFECTS:     column SELECT on trivia_pvp_matches.match_kind and
--              trivia_pvp_queue.match_kind for authenticated;
--              public.trivia_tournament_highlights_v2(uuid)
-- IRREVERSIBLE: no (rollback below)
--
-- WHY (ledger 190, Horses Are Players, CLAUDE.md 10.5): nothing a browser can
--   read may say which player is a horse.
--   1. authenticated held a column grant on match_kind in both PvP tables, and
--      RLS lets a player read their own match and ticket rows. Any signed-in
--      player could ask PostgREST for match_kind and read 'human_horse' or
--      'horse' straight from the database. No browser code reads either table:
--      every caller is a service-role API route or a SECURITY DEFINER
--      function, so the grant had no user.
--   2. trivia_tournament_highlights_v2 counted only participant_kind = 'human'
--      entrants as Double-Header Players, so horses who played both events of
--      a day were left out of a player-facing count, and it returned
--      participantKind, winnerKind and loserKind for the API to forward. Every
--      entrant now counts alike and no kind leaves the function. Nothing else
--      in the body changes.
--
-- HOW:
--   * REVOKE SELECT (match_kind) on both tables from authenticated.
--   * Pin md5(pg_get_functiondef) of the installed highlights_v2, then
--     replace it with the same body minus the kind fields and the human-only
--     filter. Its ACL (postgres and service_role EXECUTE) is unchanged.
--
-- ROLLBACK (pasteable):
-- BEGIN;
-- GRANT SELECT (match_kind) ON public.trivia_pvp_matches TO authenticated;
-- GRANT SELECT (match_kind) ON public.trivia_pvp_queue TO authenticated;
-- -- and reinstall the previous highlights_v2 body (md5 8bd585c124ecec56188273222af87376),
-- -- read from pg_get_functiondef before this migration and kept in ledger 190.
-- COMMIT;
-- ═══════════════════════════════════════════════════════════════════════

DO $pre$
BEGIN
    IF md5(pg_get_functiondef('public.trivia_tournament_highlights_v2(uuid)'::regprocedure))
       <> '8bd585c124ecec56188273222af87376' THEN
        RAISE EXCEPTION 'pre-flight failed: trivia_tournament_highlights_v2 is not the body this migration was written against';
    END IF;
END
$pre$;

REVOKE SELECT (match_kind) ON public.trivia_pvp_matches FROM authenticated;
REVOKE SELECT (match_kind) ON public.trivia_pvp_queue FROM authenticated;

CREATE OR REPLACE FUNCTION public.trivia_tournament_highlights_v2(p_tournament_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'extensions', 'pg_temp'
AS $function$
DECLARE
    v_t public.trivia_tournaments%ROWTYPE;
    v_toughest jsonb := NULL;
    v_fastest jsonb := NULL;
    v_upset jsonb := NULL;
    v_double_header_count integer := 0;
BEGIN
    IF (SELECT auth.role()) IS DISTINCT FROM 'service_role' THEN
        RAISE EXCEPTION 'service_role required' USING ERRCODE = '42501';
    END IF;

    SELECT * INTO v_t FROM public.trivia_tournaments WHERE id = p_tournament_id;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('found', false);
    END IF;

    IF v_t.lifecycle_state IS DISTINCT FROM 'settled' THEN
        RETURN jsonb_build_object(
            'found', true,
            'settled', false,
            'tournamentId', v_t.id,
            'localDate', v_t.scheduled_local_date,
            'slotKey', CASE WHEN COALESCE(v_t.schedule_key, '') LIKE 'matinee:%' OR v_t.scheduled_local_time = TIME '13:00:00' THEN 'matinee' ELSE 'nightly' END,
            'lifecycleState', v_t.lifecycle_state
        );
    END IF;

    SELECT jsonb_build_object(
        'questionId', q.id,
        'category', q.category,
        'question', q.question,
        'answeredCount', stats.answered_count,
        'correctCount', stats.correct_count,
        'accuracyPct', ROUND((stats.correct_count::numeric / NULLIF(stats.answered_count, 0)) * 100.0, 1)
    )
    INTO v_toughest
    FROM (
        SELECT
            sa.question_id,
            COUNT(*)::integer AS answered_count,
            COUNT(*) FILTER (WHERE sa.is_correct IS TRUE)::integer AS correct_count
        FROM public.trivia_tournament_seats s
        JOIN public.trivia_session_answers sa ON sa.session_id = s.session_id
        WHERE s.tournament_id = p_tournament_id
          AND s.session_id IS NOT NULL
          AND sa.server_voided_at IS NULL
          AND sa.answered_at IS NOT NULL
        GROUP BY sa.question_id
        HAVING COUNT(*) >= 5
        ORDER BY (COUNT(*) FILTER (WHERE sa.is_correct IS TRUE))::numeric / NULLIF(COUNT(*), 0) ASC, COUNT(*) DESC
        LIMIT 1
    ) stats
    JOIN public.trivia_questions q ON q.id = stats.question_id;

    SELECT jsonb_build_object(
        'entrantId', tr.entrant_id,
        'displayName', tr.display_name,
        'finalRank', tr.final_rank,
        'matchesWon', tr.matches_won,
        'correctTotal', tr.correct_total,
        'tiebreakMsTotal', tr.tiebreak_ms_total,
        'avgMsPerCorrect', CASE WHEN tr.correct_total > 0 THEN ROUND(tr.tiebreak_ms_total::numeric / tr.correct_total)::integer ELSE NULL END
    )
    INTO v_fastest
    FROM public.trivia_tournament_results tr
    WHERE tr.tournament_id = p_tournament_id
      AND tr.matches_won >= 3
      AND tr.correct_total > 0
      AND tr.tiebreak_ms_total > 0
    ORDER BY (tr.tiebreak_ms_total::numeric / NULLIF(tr.correct_total, 0)) ASC
    LIMIT 1;

    SELECT jsonb_build_object(
        'roundNumber', m.round_number,
        'winnerName', w.display_name,
        'winnerSeed', w.seed_number,
        'loserName', l.display_name,
        'loserSeed', l.seed_number,
        'seedGap', (w.seed_number - l.seed_number)
    )
    INTO v_upset
    FROM public.trivia_tournament_matchups m
    JOIN public.trivia_tournament_entrants w ON w.id = m.winner_entrant_id
    JOIN public.trivia_tournament_entrants l ON l.id = m.loser_entrant_id
    WHERE m.tournament_id = p_tournament_id
      AND m.is_bye IS NOT TRUE
      AND w.seed_number IS NOT NULL
      AND l.seed_number IS NOT NULL
      AND w.seed_number > l.seed_number
    ORDER BY (w.seed_number - l.seed_number) DESC, m.round_number DESC
    LIMIT 1;

    IF v_t.scheduled_local_date IS NOT NULL THEN
        SELECT COUNT(*)::integer
        INTO v_double_header_count
        FROM (
            SELECT e.participant_id
            FROM public.trivia_tournament_entrants e
            JOIN public.trivia_tournaments t2 ON t2.id = e.tournament_id
            WHERE t2.scheduled_local_date = v_t.scheduled_local_date
              AND e.entry_state = 'entered'
            GROUP BY e.participant_id
            HAVING COUNT(DISTINCT t2.id) >= 2
        ) dh;
    END IF;

    RETURN jsonb_build_object(
        'found', true,
        'settled', true,
        'tournamentId', v_t.id,
        'localDate', v_t.scheduled_local_date,
        'slotKey', CASE WHEN COALESCE(v_t.schedule_key, '') LIKE 'matinee:%' OR v_t.scheduled_local_time = TIME '13:00:00' THEN 'matinee' ELSE 'nightly' END,
        'lifecycleState', v_t.lifecycle_state,
        'toughestQuestion', v_toughest,
        'fastestDraw', v_fastest,
        'biggestUpset', v_upset,
        'doubleHeaderCount', COALESCE(v_double_header_count, 0)
    );
END;
$function$;

DO $post$
DECLARE
    v_def text := pg_get_functiondef('public.trivia_tournament_highlights_v2(uuid)'::regprocedure);
BEGIN
    IF has_column_privilege('authenticated', 'public.trivia_pvp_matches', 'match_kind', 'SELECT')
       OR has_column_privilege('authenticated', 'public.trivia_pvp_queue', 'match_kind', 'SELECT')
       OR has_column_privilege('anon', 'public.trivia_pvp_matches', 'match_kind', 'SELECT')
       OR has_column_privilege('anon', 'public.trivia_pvp_queue', 'match_kind', 'SELECT') THEN
        RAISE EXCEPTION 'post-check failed: a browser role can still read match_kind';
    END IF;
    IF NOT has_column_privilege('authenticated', 'public.trivia_pvp_matches', 'status', 'SELECT')
       OR NOT has_column_privilege('authenticated', 'public.trivia_pvp_queue', 'status', 'SELECT') THEN
        RAISE EXCEPTION 'post-check failed: an unrelated column grant was removed';
    END IF;
    IF position('participant_kind' in v_def) > 0 THEN
        RAISE EXCEPTION 'post-check failed: highlights_v2 still reads or returns a participant kind';
    END IF;
    IF has_function_privilege('authenticated', 'public.trivia_tournament_highlights_v2(uuid)', 'EXECUTE')
       OR has_function_privilege('anon', 'public.trivia_tournament_highlights_v2(uuid)', 'EXECUTE')
       OR NOT has_function_privilege('service_role', 'public.trivia_tournament_highlights_v2(uuid)', 'EXECUTE') THEN
        RAISE EXCEPTION 'post-check failed: highlights_v2 execute privileges changed';
    END IF;
END
$post$;