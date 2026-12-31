-- 20261231054704_a_knockout_backlog_pages_while_hands_are_dealt.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- A KNOCKOUT BACKLOG PAGES WHILE HANDS ARE BEING DEALT (owner order, Dan,
-- 2026-12-30 21:26 Chicago: "THIS CAN NEVER EVER EVER HAPPEN AGAIN").
--
-- WHAT WAS TRUE. On 2026-12-30 the Nightly 35K (8dc7e413) had knocked-out
-- players waiting to be recorded from 21:02:30 Chicago. The four-minute page
-- (public.fn_ca_bust_backlog_page(4), run on every odd minute) first raised
-- at 21:23:00, when the oldest had waited 20.5 minutes, and it counted 6
-- waiting players when 49 had waited more than four minutes.
--
-- WHY. public.fn_ca_bust_backlog_stalled forgives time spent on the hourly
-- synchronized break two ways, and both read what the tournament row says
-- about the break, never whether cards are being dealt:
--   1. a tournament whose row says on_break is skipped whole for 30 minutes;
--   2. a waiting player is credited the recorded break
--      (ca_tournament_break_resumptions), up to 15 minutes, and a recorded
--      break may be 30 minutes long.
-- The 20:55 break began normally. The event was then handed from engine
-- generation to generation eight times, each successor adopted the break it
-- found on the row, and the row was not released until about 21:22. Hands
-- were dealt from 21:01 (59 hands that minute). So for 20 minutes the watch
-- read a tournament "on break" that was playing, and when the row was
-- released the recorded break ran 20:55 to about 21:22, so every waiting
-- player was credited the 15 minute maximum. 4 + 15 = 19 minutes, and the
-- first odd minute after 21:21:30 is 21:23: the six players who busted
-- 21:02:30 to 21:04 were the only ones old enough. That is the page that was
-- sent. (Arithmetic from tournament_knockout_candidates and the alert's own
-- context; the row's break fields at the time are not kept.)
--
-- WHAT THIS CHANGES. One function, redefined; no table, grant or cron job.
-- A break is credited only while it is a break:
--   - from the break's start to the first hand of that tournament that
--     STARTS more than a minute after it (play has resumed, whatever the row
--     says), and never more than 10 minutes (a break is two minutes of last
--     hands and five minutes of break);
--   - the row's own on_break is credited by the same rule instead of hiding
--     the tournament for 30 minutes;
--   - the credit is measured in live engine minutes, so a maintenance minute
--     inside a break is not forgiven twice.
-- Replayed on the incident: play resumed 21:01, nothing after it is
-- credited, and the 21:07 run pages with four players waiting 4.5 minutes.
-- A tournament that never resumes after its break pages by 14 minutes after
-- the break began. The 30 minute wall-clock backstop is unchanged.
--
-- @replaces-md5: public.fn_ca_bust_backlog_stalled(integer)=9e0366876c2dc57779e69733015c9409
-- @live-proof: strpos(pg_get_functiondef('public.fn_ca_bust_backlog_stalled(integer)'::regprocedure), 'A_KNOCKOUT_BACKLOG_PAGES_WHILE_HANDS_ARE_DEALT_20261230') > 0
-- @live-proof: strpos(pg_get_functiondef('public.fn_ca_bust_backlog_stalled(integer)'::regprocedure), 'COALESCE(t.break_started_at, t.updated_at)') = 0
-- @live-proof: (SELECT NOT has_function_privilege('anon', 'public.fn_ca_bust_backlog_stalled(integer)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_ca_bust_backlog_stalled(integer)', 'EXECUTE'))

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $pre$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_bust_backlog_stalled(integer)'::regprocedure)) IS DISTINCT FROM '9e0366876c2dc57779e69733015c9409' THEN
    RAISE EXCEPTION 'KNOCKOUT_BACKLOG_20261230: fn_ca_bust_backlog_stalled pre-image drift';
  END IF;
END
$pre$;

CREATE OR REPLACE FUNCTION public.fn_ca_bust_backlog_stalled(p_minutes integer DEFAULT 20)
 RETURNS TABLE(tournament_id uuid, tournament_name text, variant text, backlog bigint, oldest_mins numeric, last_hand_at timestamp with time zone, minutes_no_hand numeric, message text)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  /* A_KNOCKOUT_BACKLOG_PAGES_WHILE_HANDS_ARE_DEALT_20261230. A break is
     forgiven only while it is a break: from its start to the first hand that
     starts more than a minute after it, and never more than ten minutes. What
     the tournament row says about its break is not proof that nobody is
     playing (Nightly 35K, 2026-12-30: the row said "on break" for 27 minutes
     of a five minute break while hands were dealt, and this page was 16
     minutes late). */
  WITH latest AS (
    SELECT DISTINCT ON (c.tournament_id, c.eliminated_user_id)
           c.tournament_id,
           c.eliminated_user_id,
           c.state,
           c.resolved_at,
           c.created_at
      FROM public.tournament_knockout_candidates c
      JOIN public.tournaments t
        ON t.id = c.tournament_id
       AND t.status = 'RUNNING'
     ORDER BY c.tournament_id, c.eliminated_user_id, c.hand_number DESC, c.id DESC
  ), waiting AS (
    SELECT l.tournament_id, l.created_at
      FROM latest l
     WHERE l.state = 'pending'
       AND l.resolved_at IS NULL
       AND l.created_at < now() - make_interval(mins => GREATEST(p_minutes, 1))
  ), break_credit AS (
    -- One row per tournament with somebody waiting: the span of its latest
    -- break that may be forgiven.
    SELECT w.tournament_id,
           k.started AS credit_from,
           LEAST(k.ended, k.started + interval '10 minutes',
                 COALESCE(r.resumed_at, 'infinity'::timestamptz)) AS credit_to
      FROM (SELECT DISTINCT wt.tournament_id FROM waiting wt) w
      JOIN public.tournaments t ON t.id = w.tournament_id
      LEFT JOIN public.ca_tournament_break_resumptions br ON br.tournament_id = w.tournament_id
     CROSS JOIN LATERAL (
       SELECT CASE WHEN t.on_break IS TRUE AND t.break_started_at IS NOT NULL
                   THEN t.break_started_at ELSE br.last_break_started_at END AS started,
              CASE WHEN t.on_break IS TRUE AND t.break_started_at IS NOT NULL
                   THEN now() ELSE br.last_break_ended_at END AS ended
     ) k
      LEFT JOIN LATERAL (
        -- Play has resumed when a hand of this tournament STARTS after the
        -- break began. Hands already in the air at the break finish inside
        -- its first minutes and started before it. The read is bounded to the
        -- twelve minutes after the start: idx_hand_history_tournament_created.
        SELECT min(h.started_at) AS resumed_at
          FROM public.hand_history h
         WHERE h.tournament_id = w.tournament_id
           AND h.created_at > k.started + interval '1 minute'
           AND h.created_at <= k.started + interval '12 minutes'
           AND h.started_at > k.started + interval '1 minute'
      ) r ON k.started IS NOT NULL
     WHERE k.started IS NOT NULL
       AND k.ended IS NOT NULL
       AND k.ended > k.started
  ), b AS (
    SELECT w.tournament_id,
           count(*) AS backlog,
           min(w.created_at) AS oldest
      FROM waiting w
      LEFT JOIN break_credit bc ON bc.tournament_id = w.tournament_id
     WHERE (
             public.fn_ca_engine_live_minutes(w.created_at, now())
             - CASE WHEN bc.credit_to > GREATEST(w.created_at, bc.credit_from)
                    THEN public.fn_ca_engine_live_minutes(
                           GREATEST(w.created_at, bc.credit_from),
                           LEAST(now(), bc.credit_to))
                    ELSE 0::numeric END
           ) >= GREATEST(p_minutes, 1)
        OR w.created_at < now() - GREATEST(make_interval(mins => 3 * GREATEST(p_minutes, 1)), interval '30 minutes')
     GROUP BY w.tournament_id
  )
  SELECT b.tournament_id,
         t.name,
         t.variant,
         b.backlog,
         round((extract(epoch FROM (now() - b.oldest)) / 60.0)::numeric, 1),
         h.last_hand_at,
         round((extract(epoch FROM (now() - h.last_hand_at)) / 60.0)::numeric, 1),
         b.backlog || ' busted player(s) in "' || t.name || '" have been waiting to be '
           || 'recorded for more than ' || round((extract(epoch FROM (now() - b.oldest)) / 60.0)::numeric, 1)
           || ' minute(s). Until each is recorded out, its chair still reads '
           || 'playing at zero chips, so smarter_private.f06_movement_prior '
           || 'refuses the table''s movement proof (F06_MOVEMENT_ELIMINATION_UNPROVEN) '
           || 'and no table of this event can break.'
    FROM b
    JOIN public.tournaments t ON t.id = b.tournament_id
    LEFT JOIN LATERAL (
      SELECT max(hh.created_at) AS last_hand_at
        FROM public.hand_history hh
        JOIN public.tables tb ON tb.id = hh.table_id
       WHERE tb.tournament_id = b.tournament_id
    ) h ON true
   ORDER BY b.backlog DESC
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_bust_backlog_stalled(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_bust_backlog_stalled(integer) TO service_role;

-- @probe-for: public.fn_ca_bust_backlog_stalled
-- The watch answers at the page's own threshold and at its default and every
-- row carries what its caller reads. It writes nothing. The miss itself is
-- replayed on real PostgreSQL in
-- tests/unit/aKnockoutBacklogPagesWhileHandsAreDealt.pg.test.ts.
DO $probe$
DECLARE
  v_rows bigint;
BEGIN
  SELECT count(*) INTO v_rows FROM public.fn_ca_bust_backlog_stalled(4) s
   WHERE s.tournament_id IS NULL OR s.backlog < 1 OR s.message IS NULL;
  IF v_rows <> 0 THEN
    RAISE EXCEPTION 'fn_ca_bust_backlog_stalled returned a row without its tournament, count or message';
  END IF;
  PERFORM 1 FROM public.fn_ca_bust_backlog_stalled();
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- The image this change leaves installed (computed on PostgreSQL 17 from the
-- installed pre-image's own migration text, whose md5 there equals
-- production's, 2026-12-31).
DO $post$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.fn_ca_bust_backlog_stalled(integer)', '9e0366876c2dc57779e69733015c9409', 'd60e914a0baf787ddfa54b51dfb1b662')
  ) AS installed(signature, pre, post) LOOP
    IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.post THEN
      RAISE EXCEPTION 'KNOCKOUT_BACKLOG_20261230: post-image mismatch on %: %', r.signature, md5(pg_get_functiondef(r.signature::regprocedure));
    END IF;
  END LOOP;
END $post$;

COMMIT;
