-- ═══════════════════════════════════════════════════════════════════════════
-- 20261219151000_trivia_daily_seat_ticket_accessible_and_streak.sql
-- ═══════════════════════════════════════════════════════════════════════════
-- TIER:        3 (constraint update + RPC & trigger replacement on seat ticket issuance)
-- AUTHOR:      Antigravity (Trivia DB lane, 2026-12-19)
-- AFFECTS:     public.trivia_nightly_seat_tickets (CHECK constraint),
--              public.trivia_nightly_seat_ticket_issue_v1(date),
--              public.trivia_nightly_seat_ticket_on_daily_submit(),
--              trigger trivia_sessions_daily_seat_ticket on public.trivia_sessions
-- IRREVERSIBLE: no (rollback section below)
--
-- WHY:
--   Live production issued 0 Nightly Seat Tickets over 30 days because requiring
--   >= 8/10 on a single Daily Trivia session was too steep for casual starters,
--   and both the trigger WHEN clause and the table's `CHECK (correct_count >= 8)`
--   blocked lower-score streak earners.
--
-- HOW:
--   1. Pin installed bodies of `trivia_nightly_seat_ticket_on_daily_submit()`
--      (`0d158cbb5492c0fd033fbe1fb56de16d`) and `trivia_nightly_seat_ticket_issue_v1(date)`
--      (`3017a957732e351e6c7cb24dc5974296`).
--   2. Relax `trivia_nightly_seat_tickets` `correct_count` check from `>= 8` to `>= 0`
--      so streak-earned tickets (with < 7 correct on the 3rd completed Daily) persist cleanly.
--   3. Issue an active 7-day Nightly Seat Ticket (when the user holds no unused
--      unexpired ticket) if EITHER:
--        (a) `correct_count >= 7` on a submitted 8..10-question `daily` session, OR
--        (b) the user has submitted >= 3 distinct America/Chicago-day 8..10-question
--            `daily` sessions within the trailing 7 days (`[v_from - interval '6 days', v_to)`).
--   4. Widens trigger `trivia_sessions_daily_seat_ticket` WHEN clause to
--      `(NEW.mode = 'daily' AND NEW.submitted_at IS NOT NULL)` so both 7/10 scores
--      and 3-in-7-days completions issue their ticket immediately at submit.
-- ═══════════════════════════════════════════════════════════════════════════

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

DO $pre$
BEGIN
    IF to_regclass('public.trivia_nightly_seat_tickets') IS NULL THEN
        RAISE EXCEPTION 'pre-flight failed: public.trivia_nightly_seat_tickets is missing';
    END IF;
    IF md5(pg_get_functiondef('public.trivia_nightly_seat_ticket_on_daily_submit()'::regprocedure))
       <> '0d158cbb5492c0fd033fbe1fb56de16d' THEN
        RAISE EXCEPTION 'pre-flight failed: public.trivia_nightly_seat_ticket_on_daily_submit() changed since it was read';
    END IF;
    IF md5(pg_get_functiondef('public.trivia_nightly_seat_ticket_issue_v1(date)'::regprocedure))
       <> '3017a957732e351e6c7cb24dc5974296' THEN
        RAISE EXCEPTION 'pre-flight failed: public.trivia_nightly_seat_ticket_issue_v1(date) changed since it was read';
    END IF;
END
$pre$;

DO $chk$
DECLARE
    c record;
BEGIN
    FOR c IN
        SELECT conname
          FROM pg_catalog.pg_constraint
         WHERE conrelid = 'public.trivia_nightly_seat_tickets'::regclass
           AND contype = 'c'
           AND pg_catalog.pg_get_constraintdef(oid) LIKE '%correct_count%'
    LOOP
        EXECUTE format('ALTER TABLE public.trivia_nightly_seat_tickets DROP CONSTRAINT %I', c.conname);
    END LOOP;
END
$chk$;

ALTER TABLE public.trivia_nightly_seat_tickets
    ADD CONSTRAINT trivia_nightly_seat_tickets_correct_count_check CHECK (correct_count >= 0);

CREATE OR REPLACE FUNCTION public.trivia_nightly_seat_ticket_issue_v1(p_day date)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
    v_from timestamptz := (p_day::timestamp AT TIME ZONE 'America/Chicago');
    v_to timestamptz := ((p_day + 1)::timestamp AT TIME ZONE 'America/Chicago');
    v_window_from timestamptz := LEAST(v_from - interval '6 days', ((p_day - 6)::timestamp AT TIME ZONE 'America/Chicago'));
    v_issued integer;
BEGIN
    WITH today_best AS (
        SELECT DISTINCT ON (s.user_id)
               s.user_id,
               s.id AS session_id,
               COALESCE(s.correct_count, 0) AS correct_count
          FROM public.trivia_sessions s
         WHERE s.mode = 'daily'
           AND s.user_id IS NOT NULL
           AND s.submitted_at >= v_from AND s.submitted_at < v_to
           AND COALESCE(array_length(s.question_ids, 1), 0) BETWEEN 8 AND 10
         ORDER BY s.user_id, COALESCE(s.correct_count, 0) DESC, s.submitted_at ASC
    ), qualified AS (
        SELECT tb.user_id, tb.session_id, tb.correct_count
          FROM today_best tb
         WHERE tb.correct_count >= 7
            OR (
                SELECT count(DISTINCT (s2.submitted_at AT TIME ZONE 'America/Chicago')::date)
                  FROM public.trivia_sessions s2
                 WHERE s2.user_id = tb.user_id
                   AND s2.mode = 'daily'
                   AND s2.submitted_at >= v_window_from
                   AND s2.submitted_at < v_to
                   AND (s2.submitted_at AT TIME ZONE 'America/Chicago')::date BETWEEN (p_day - 6) AND p_day
                   AND COALESCE(array_length(s2.question_ids, 1), 0) BETWEEN 8 AND 10
            ) >= 3
    ), ins AS (
        INSERT INTO public.trivia_nightly_seat_tickets (user_id, earned_day, source_session_id, correct_count, expires_at)
        SELECT q.user_id, p_day, q.session_id, q.correct_count, v_to + interval '7 days'
          FROM qualified q
         WHERE NOT EXISTS (
             SELECT 1 FROM public.trivia_nightly_seat_tickets k
              WHERE k.user_id = q.user_id AND k.used_at IS NULL AND k.expires_at > now()
         )
        ON CONFLICT (user_id, earned_day) DO NOTHING
        RETURNING 1
    )
    SELECT count(*) INTO v_issued FROM ins;
    RETURN jsonb_build_object('success', true, 'day', p_day, 'issued', v_issued);
END;
$function$;

CREATE OR REPLACE FUNCTION public.trivia_nightly_seat_ticket_on_daily_submit()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
    v_day date;
    v_from timestamptz;
    v_to timestamptz;
    v_window_from timestamptz;
    v_qualifies boolean := false;
BEGIN
    BEGIN
        IF NEW.mode IS DISTINCT FROM 'daily'
           OR NEW.user_id IS NULL
           OR NEW.submitted_at IS NULL
           OR COALESCE(array_length(NEW.question_ids, 1), 0) NOT BETWEEN 8 AND 10 THEN
            RETURN NULL;
        END IF;

        IF EXISTS (
            SELECT 1 FROM public.trivia_nightly_seat_tickets k
             WHERE k.user_id = NEW.user_id
               AND k.used_at IS NULL
               AND k.expires_at > now()
        ) THEN
            RETURN NULL;
        END IF;

        v_day := (NEW.submitted_at AT TIME ZONE 'America/Chicago')::date;
        v_from := (v_day::timestamp AT TIME ZONE 'America/Chicago');
        v_to := ((v_day + 1)::timestamp AT TIME ZONE 'America/Chicago');
        v_window_from := LEAST(v_from - interval '6 days', ((v_day - 6)::timestamp AT TIME ZONE 'America/Chicago'));

        IF COALESCE(NEW.correct_count, 0) >= 7 THEN
            v_qualifies := true;
        ELSE
            SELECT count(DISTINCT d.played_day) >= 3
              INTO v_qualifies
              FROM (
                  SELECT v_day AS played_day
                  UNION
                  SELECT (s.submitted_at AT TIME ZONE 'America/Chicago')::date AS played_day
                    FROM public.trivia_sessions s
                   WHERE s.user_id = NEW.user_id
                     AND s.mode = 'daily'
                     AND s.submitted_at >= v_window_from
                     AND s.submitted_at < v_to
                     AND (s.submitted_at AT TIME ZONE 'America/Chicago')::date BETWEEN (v_day - 6) AND v_day
                     AND COALESCE(array_length(s.question_ids, 1), 0) BETWEEN 8 AND 10
              ) d;
        END IF;

        IF v_qualifies THEN
            INSERT INTO public.trivia_nightly_seat_tickets (
                user_id, earned_day, source_session_id, correct_count, expires_at
            )
            SELECT NEW.user_id, v_day, NEW.id, COALESCE(NEW.correct_count, 0), v_to + interval '7 days'
             WHERE NOT EXISTS (
                 SELECT 1 FROM public.trivia_nightly_seat_tickets k
                  WHERE k.user_id = NEW.user_id
                    AND k.used_at IS NULL
                    AND k.expires_at > now()
             )
            ON CONFLICT (user_id, earned_day) DO NOTHING;
        END IF;
    EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'seat ticket issue at submit skipped (hourly backstop will issue): %', SQLERRM;
    END;
    RETURN NULL;
END;
$function$;

REVOKE ALL ON FUNCTION public.trivia_nightly_seat_ticket_issue_v1(date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.trivia_nightly_seat_ticket_issue_v1(date) TO service_role;
REVOKE ALL ON FUNCTION public.trivia_nightly_seat_ticket_on_daily_submit() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE TRIGGER trivia_sessions_daily_seat_ticket
    AFTER INSERT OR UPDATE OF submitted_at, correct_count ON public.trivia_sessions
    FOR EACH ROW
    WHEN (NEW.mode = 'daily' AND NEW.submitted_at IS NOT NULL)
    EXECUTE FUNCTION public.trivia_nightly_seat_ticket_on_daily_submit();

DO $post$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_catalog.pg_constraint
         WHERE conrelid = 'public.trivia_nightly_seat_tickets'::regclass
           AND conname = 'trivia_nightly_seat_tickets_correct_count_check'
           AND pg_catalog.pg_get_constraintdef(oid) LIKE '%>= 0%'
    ) THEN
        RAISE EXCEPTION 'post-apply assertion failed: relaxed correct_count check constraint missing';
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM pg_catalog.pg_trigger
         WHERE tgname = 'trivia_sessions_daily_seat_ticket'
           AND tgrelid = 'public.trivia_sessions'::regclass
           AND pg_catalog.pg_get_triggerdef(oid) NOT LIKE '%>= 8%'
    ) THEN
        RAISE EXCEPTION 'post-apply assertion failed: trigger still restricts correct_count >= 8';
    END IF;
    IF has_table_privilege('service_role', 'public.trivia_nightly_seat_tickets', 'SELECT')
       OR has_function_privilege('anon', 'public.trivia_nightly_seat_ticket_issue_v1(date)', 'EXECUTE')
       OR has_function_privilege('authenticated', 'public.trivia_nightly_seat_ticket_issue_v1(date)', 'EXECUTE')
       OR has_function_privilege('anon', 'public.trivia_nightly_seat_ticket_on_daily_submit()', 'EXECUTE')
       OR has_function_privilege('authenticated', 'public.trivia_nightly_seat_ticket_on_daily_submit()', 'EXECUTE') THEN
        RAISE EXCEPTION 'post-apply assertion failed: seat ticket privileges widened';
    END IF;
END
$post$;

COMMIT;

-- ═══════════════════════════════════════════════════════════════════════════
-- ROLLBACK (Tier 3 — run as a new forward migration if needed)
-- ═══════════════════════════════════════════════════════════════════════════
-- BEGIN;
-- -- Restore trivia_nightly_seat_ticket_issue_v1(date) from 20261206214455
-- -- and trivia_nightly_seat_ticket_on_daily_submit() from 20261211232629,
-- -- and restore trigger WHEN (NEW.mode = 'daily' AND NEW.submitted_at IS NOT NULL AND NEW.correct_count >= 8).
-- -- Keep CHECK (correct_count >= 0) if streak-issued tickets with correct_count < 8 already exist.
-- COMMIT;