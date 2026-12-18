-- ═══════════════════════════════════════════════════════════════════════
-- trivia_weekly_pvp_quest_counts_every_opponent.sql
-- ═══════════════════════════════════════════════════════════════════════
-- TIER:        2 (one read-only function body)
-- AUTHOR:      Claude (Trivia lane), owner authority 2026-12-17
-- AFFECTS:     public.trivia_weekly_quests_summary_v1(uuid, date)
-- IRREVERSIBLE: no (rollback below)
--
-- WHY (ledger 190, Horses Are Players, CLAUDE.md 10.5): the Head-To-Head
--   Shark weekly quest counted only wins in 'human_human' matches with no
--   horse seat, and its description read "Win 3 Human Head-To-Head PvP
--   Matches". A win over a horse never moved the quest bar, so a player who
--   won and saw no progress learned their opponent was a horse, and the quest
--   labelled players as human. Every settled PvP win now counts, whoever the
--   opponent was, and the description names no kind of player. The
--   Double-Header day count also stops filtering the viewer's own entries by
--   participant kind (the viewer is the participant; the filter decided
--   nothing). Nothing else in the body changes; the quest id, target and
--   window are unchanged.
--
-- HOW:
--   * Pin md5(pg_get_functiondef) of the installed body, then replace it.
--     ACL (postgres and service_role EXECUTE) is unchanged.
--
-- ROLLBACK (pasteable):
-- reinstall the previous body (md5 f891efd1c98a382cfe6f1c67eda095bb), read
-- from pg_get_functiondef before this migration and kept in ledger 190.
-- ═══════════════════════════════════════════════════════════════════════

DO $pre$
BEGIN
    IF md5(pg_get_functiondef('public.trivia_weekly_quests_summary_v1(uuid, date)'::regprocedure))
       <> 'f891efd1c98a382cfe6f1c67eda095bb' THEN
        RAISE EXCEPTION 'pre-flight failed: trivia_weekly_quests_summary_v1 is not the body this migration was written against';
    END IF;
END
$pre$;

CREATE OR REPLACE FUNCTION public.trivia_weekly_quests_summary_v1(p_user_id uuid, p_week_start date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'extensions', 'pg_temp'
AS $function$
DECLARE
    v_today date := (NOW() AT TIME ZONE 'America/Chicago')::date;
    v_week_start date := COALESCE(p_week_start, date_trunc('week', v_today::timestamp)::date);
    v_week_end date := v_week_start + 6;
    v_daily_days integer := 0;
    v_leaks_cleared integer := 0;
    v_pvp_wins integer := 0;
    v_double_header_days integer := 0;
BEGIN
    IF (SELECT auth.role()) IS DISTINCT FROM 'service_role' THEN
        RAISE EXCEPTION 'service_role required' USING ERRCODE = '42501';
    END IF;

    IF p_user_id IS NULL THEN
        RETURN jsonb_build_object('ok', false, 'error', 'user_required');
    END IF;

    SELECT COUNT(DISTINCT COALESCE(s.play_date, (s.created_at AT TIME ZONE 'America/Chicago')::date))::integer
      INTO v_daily_days
      FROM public.trivia_scores s
     WHERE s.user_id = p_user_id
       AND s.mode = 'daily'
       AND s.server_verified = true
       AND COALESCE(s.play_date, (s.created_at AT TIME ZONE 'America/Chicago')::date) BETWEEN v_week_start AND v_week_end;

    SELECT COUNT(*)::integer
      INTO v_leaks_cleared
      FROM public.trivia_user_study_srs r
     WHERE r.user_id = p_user_id
       AND r.last_reviewed_at >= (v_week_start::timestamp AT TIME ZONE 'America/Chicago')
       AND r.correct_streak >= 1;

    SELECT COUNT(*)::integer
      INTO v_pvp_wins
      FROM public.trivia_pvp_matches m
     WHERE m.winner_id = p_user_id
       AND m.status IN ('complete', 'completed', 'settled')
       AND COALESCE(m.completed_at, m.created_at) >= (v_week_start::timestamp AT TIME ZONE 'America/Chicago');

    SELECT COUNT(*)::integer
      INTO v_double_header_days
      FROM (
          SELECT t.scheduled_local_date
            FROM public.trivia_tournament_entrants e
            JOIN public.trivia_tournaments t ON t.id = e.tournament_id
           WHERE e.participant_id = p_user_id
             AND e.entry_state = 'entered'
             AND t.scheduled_local_date BETWEEN v_week_start AND v_week_end
           GROUP BY t.scheduled_local_date
          HAVING COUNT(DISTINCT t.id) >= 2
      ) dh;

    RETURN jsonb_build_object(
        'ok', true,
        'weekStart', v_week_start,
        'weekEnd', v_week_end,
        'doubleHeaderDays', COALESCE(v_double_header_days, 0),
        'quests', jsonb_build_array(
            jsonb_build_object(
                'id', 'weekly_daily_grinder',
                'title', 'Daily Grinder',
                'description', 'Complete 4 Verified Daily Challenge Runs This Week',
                'progress', LEAST(4, COALESCE(v_daily_days, 0)),
                'target', 4,
                'completed', COALESCE(v_daily_days, 0) >= 4,
                'ctaHref', '/hub/trivia/daily',
                'ctaLabel', 'Play Daily'
            ),
            jsonb_build_object(
                'id', 'weekly_leak_crusher',
                'title', 'Leak Crusher',
                'description', 'Clear 15 Study Deck Leaks With A Correct Review This Week',
                'progress', LEAST(15, COALESCE(v_leaks_cleared, 0)),
                'target', 15,
                'completed', COALESCE(v_leaks_cleared, 0) >= 15,
                'ctaHref', '/hub/trivia/study?filter=due',
                'ctaLabel', 'Open Study Deck'
            ),
            jsonb_build_object(
                'id', 'weekly_double_header',
                'title', 'Double-Header Competitor',
                'description', 'Enter Both 1 PM Matinee And 8 PM Nightly On The Same Day',
                'progress', LEAST(1, COALESCE(v_double_header_days, 0)),
                'target', 1,
                'completed', COALESCE(v_double_header_days, 0) >= 1,
                'ctaHref', '/hub/trivia/tournaments',
                'ctaLabel', 'View Tournaments'
            ),
            jsonb_build_object(
                'id', 'weekly_pvp_shark',
                'title', 'Head-To-Head Shark',
                'description', 'Win 3 Head-To-Head PvP Matches This Week',
                'progress', LEAST(3, COALESCE(v_pvp_wins, 0)),
                'target', 3,
                'completed', COALESCE(v_pvp_wins, 0) >= 3,
                'ctaHref', '/hub/trivia/pvp',
                'ctaLabel', 'Play 1v1 PvP'
            )
        )
    );
END;
$function$;

DO $post$
DECLARE
    v_def text := lower(pg_get_functiondef('public.trivia_weekly_quests_summary_v1(uuid, date)'::regprocedure));
BEGIN
    IF position('human' in v_def) > 0 OR position('horse' in v_def) > 0
       OR position('match_kind' in v_def) > 0 OR position('participant_kind' in v_def) > 0 THEN
        RAISE EXCEPTION 'post-check failed: the weekly quests still sort players by kind';
    END IF;
    IF has_function_privilege('authenticated', 'public.trivia_weekly_quests_summary_v1(uuid, date)', 'EXECUTE')
       OR has_function_privilege('anon', 'public.trivia_weekly_quests_summary_v1(uuid, date)', 'EXECUTE')
       OR NOT has_function_privilege('service_role', 'public.trivia_weekly_quests_summary_v1(uuid, date)', 'EXECUTE') THEN
        RAISE EXCEPTION 'post-check failed: weekly quests execute privileges changed';
    END IF;
END
$post$;