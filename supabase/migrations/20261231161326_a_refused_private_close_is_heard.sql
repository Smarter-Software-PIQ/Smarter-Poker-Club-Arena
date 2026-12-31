-- 20261231161326_a_refused_private_close_is_heard.sql
--
-- A creator who cannot close their private game is heard within five minutes.
--
-- WHY. On December 31 2026 the creator of 5 Chip Spin NLH (1c65760c) pressed Unregister & Close 14
-- times from 03:48Z to 03:57Z and was refused 14 times. Nothing watches that. It was noticed only
-- because SpinHumanWaitingForOpponents happened to count the same board, and 20261231060810 rightly
-- stops that. A Private Heads-Up was never covered by anything.
--
-- WHERE A REFUSAL SURVIVES. The refused call rolls back, so it cannot leave a row of its own. The
-- player's page already reports it to client_error_events, signed in, with the tournament id: 12 of
-- the 14 presses are there. The gateway log has all 14 but not which match, and is not in the
-- database. So this reads client_error_events and adds no new record.
--
-- WHAT. fn_ca_private_close_refused_watch, every four minutes, looks only at open private matches
-- (Spin and Heads-Up) that have not started and still hold a player's entry. One refusal by an ERROR,
-- or two ANSWERED refusals, by the match's own creator, raise ONE warning for the agents
-- (PrivateMatchCloseRefused) that names the match, the refusal and the number of presses. These are
-- not counted: game_already_started, not_creator, platform_frozen, a maintenance break, a signed-out session,
-- and a press whose request never reached the server. It clears when the match closes, refunds, starts or ends.
-- It is not an owner page and changes neither owner page function.
--
-- @live-proof: to_regprocedure('public.fn_ca_private_close_refused_watch(timestamp with time zone)') IS NOT NULL AND EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'ca-private-close-refused-watch-4m' AND active) AND (smarter_private.reliability_classify('private-match-close-watch', 'PrivateMatchCloseRefused', 'warning', false)).incident_class = 'tournament_lifecycle'
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

CREATE OR REPLACE FUNCTION public.fn_ca_private_close_refused_watch(p_at timestamptz DEFAULT now())
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
SET statement_timeout TO '20s'
SET lock_timeout TO '2s'
AS $function$
DECLARE
  c_source constant text := 'private-match-close-watch';
  c_alert  constant text := 'PrivateMatchCloseRefused';
  r record;
  v_open integer := 0; v_cleared integer := 0;
BEGIN
  FOR r IN
    WITH held AS (
      -- Open, not started, and somebody's chips are still in it.
      SELECT m.tournament_id, m.creator_user_id, m.format, m.club_id, m.created_at, t.name
        FROM public.private_seat_first_matches m
        JOIN public.tournaments t ON t.id = m.tournament_id
       WHERE m.status <> 'closed'
         AND upper(COALESCE(t.status::text, '')) IN ('ANNOUNCED', 'REGISTERING')
         AND t.started_at IS NULL
         AND EXISTS (SELECT 1 FROM public.tournament_players tp
                      WHERE tp.tournament_id = m.tournament_id AND tp.status::text IN ('registered', 'playing'))
    ), press AS (
      SELECT h.*, e.received_at, e.occurrences,
             e.source = 'privateSeatFirstMatch.close_refused' AS exact,
             COALESCE(NULLIF(e.context->>'reason', ''), e.message, 'unknown') AS reason,
             CASE WHEN e.context->>'refusal' IN ('error', 'answer', 'unanswered') THEN e.context->>'refusal'
                  -- The table page's older report carries the reason as its message.
                  WHEN e.message ~ '^[a-z][a-z0-9_]*$' THEN 'answer'
                  WHEN e.message ~* 'failed to fetch|load failed|networkerror|network connection was lost|aborted|request timed out' THEN 'unanswered'
                  ELSE 'error' END AS refusal
        FROM held h
        JOIN public.client_error_events e
          ON e.user_id = h.creator_user_id
         AND e.received_at >= h.created_at AND e.received_at <= p_at
       WHERE e.source IN ('privateSeatFirstMatch.close_refused', 'TablePage.leave_seat_refund', 'TablePage.leave_table_seat_first')
         AND e.context->>'tournamentId' = h.tournament_id::text
    ), counted AS (
      SELECT * FROM press
       WHERE refusal <> 'unanswered'
         AND reason NOT IN ('game_already_started', 'not_creator', 'platform_frozen')
         AND reason !~ '(PLATFORM_FROZEN|SESSION_REVOKED)'
    )
    -- One press from the table page is reported twice, by the call and by the page: count the larger.
    SELECT tournament_id, creator_user_id, format, club_id, name,
           greatest(COALESCE(sum(occurrences) FILTER (WHERE exact), 0),
                    COALESCE(sum(occurrences) FILTER (WHERE NOT exact), 0))::integer AS presses,
           bool_or(refusal = 'error') AS by_error,
           (array_agg(reason ORDER BY (refusal = 'error') DESC, received_at DESC))[1] AS reason,
           min(received_at) AS first_at, max(received_at) AS last_at,
           (SELECT count(*) FROM public.tournament_players tp WHERE tp.tournament_id = counted.tournament_id
               AND tp.status::text IN ('registered', 'playing')) AS holding
      FROM counted
     GROUP BY tournament_id, creator_user_id, format, club_id, name
    HAVING bool_or(refusal = 'error')
        OR greatest(COALESCE(sum(occurrences) FILTER (WHERE exact), 0),
                    COALESCE(sum(occurrences) FILTER (WHERE NOT exact), 0)) >= 2
  LOOP
    v_open := v_open + 1;
    -- Told once; told again only when the player was refused again since.
    CONTINUE WHEN EXISTS (
      SELECT 1 FROM public.operational_alert_events a
       WHERE a.source = c_source AND a.status = 'firing'
         AND a.payload->>'tournament_id' = r.tournament_id::text
         AND a.last_received_at >= r.last_at);
    PERFORM public.fn_record_operational_alert(
      c_source, 'private-close-refused:' || r.tournament_id, c_alert, 'firing', 'warning',
      jsonb_build_object(
        'target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca',
        'problem_key', 'private-close-refused:' || r.tournament_id,
        'summary', format('The creator of %s (%s %s) was refused %s when closing it: %s. %s still in it.',
          COALESCE(r.name, 'a private match'),
          CASE r.format WHEN 'spin' THEN 'Private Spin' ELSE 'Private Heads-Up' END, left(r.tournament_id::text, 8),
          CASE WHEN r.presses = 1 THEN 'once' ELSE r.presses || ' times' END, left(r.reason, 200),
          CASE WHEN r.holding = 1 THEN '1 paid entry is' ELSE r.holding || ' paid entries are' END),
        'tournament_id', r.tournament_id, 'club_id', r.club_id, 'format', r.format,
        'creator_user_id', r.creator_user_id, 'refusal', left(r.reason, 500), 'refused_by_error', r.by_error,
        'refusals', r.presses, 'first_refused_at', r.first_at, 'last_refused_at', r.last_at,
        'entries_held', r.holding,
        'next_step', 'Read what fn_close_private_seat_first_match refuses for this match. Its players get their chips back only when it closes.'));
  END LOOP;

  FOR r IN
    SELECT a.payload->>'problem_key' AS problem_key, m.status AS match_status, t.status::text AS event_status
      FROM public.operational_alert_events a
      LEFT JOIN public.private_seat_first_matches m ON m.tournament_id::text = a.payload->>'tournament_id'
      LEFT JOIN public.tournaments t ON t.id = m.tournament_id
     WHERE a.source = c_source AND a.status = 'firing'
       AND NOT (m.tournament_id IS NOT NULL AND m.status <> 'closed' AND t.id IS NOT NULL
                AND upper(COALESCE(t.status::text, '')) IN ('ANNOUNCED', 'REGISTERING') AND t.started_at IS NULL
                AND EXISTS (SELECT 1 FROM public.tournament_players tp
                             WHERE tp.tournament_id = m.tournament_id AND tp.status::text IN ('registered', 'playing')))
  LOOP
    PERFORM public.fn_record_operational_alert(
      c_source, r.problem_key, c_alert, 'resolved', 'warning',
      jsonb_build_object('target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca',
        'problem_key', r.problem_key, 'resolved_at', now(),
        'summary', format('The private match no longer holds a waiting entry (match %s, event %s).',
                          COALESCE(r.match_status, 'gone'), COALESCE(r.event_status, 'gone'))));
    v_cleared := v_cleared + 1;
  END LOOP;

  RETURN jsonb_build_object('refused', v_open, 'cleared', v_cleared, 'checked_at', now());
END
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_private_close_refused_watch(timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_private_close_refused_watch(timestamptz) TO service_role;

-- Without a class it would fall to the last rule, which escalates every unknown alert.
INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class, default_severity, escalate_immediately, is_incident, note)
SELECT 100, '%', 'PrivateMatchCloseRefused', '%', 'tournament_lifecycle', 'warning', false, true,
       'fn_ca_private_close_refused_watch: a private match whose creator is refused when closing it'
 WHERE NOT EXISTS (SELECT 1 FROM smarter_private.reliability_alert_classes WHERE alertname_pattern = 'PrivateMatchCloseRefused');

-- periodic-work: it only looks and tells the agents. A refused close rolls back, so no event can tell them; it repairs, refunds and retries nothing.
-- These minutes keep every minute of the day under 26 jobs (todo12-ops-perf-cron-storage-20261229.law.test.ts).
SELECT cron.schedule('ca-private-close-refused-watch-4m', '1-29/4,31-59/4 * * * *', 'SELECT public.fn_ca_private_close_refused_watch();');

-- @probe-for: public.fn_ca_private_close_refused_watch
DO $probe$
DECLARE
  v jsonb;
BEGIN
  v := public.fn_ca_private_close_refused_watch('2020-01-01 00:00+00');
  IF v->>'refused' IS DISTINCT FROM '0' THEN
    RAISE EXCEPTION 'private-close-20261231: a refusal was read before private matches existed: %', v;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
