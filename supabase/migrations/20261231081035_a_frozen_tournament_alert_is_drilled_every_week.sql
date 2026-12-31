-- 20261231081035_a_frozen_tournament_alert_is_drilled_every_week.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- A FROZEN TOURNAMENT ALERT IS DRILLED EVERY WEEK (owner order, Dan,
-- 2026-12-30 21:26 Chicago: "THIS CAN NEVER EVER EVER HAPPEN AGAIN").
--
-- WHAT WAS TRUE. The alerts built after the Nightly 35K froze (a tournament
-- restart loop, a starved database lane, unrecorded busts, a knockout backlog,
-- a blocked settlement) reach the owner's bell and Messenger through
-- public.fn_ca_a_real_alert_reaches_the_owner. Each was proven once, by the
-- probe of the migration that installed it. Nothing proves it again next
-- week, after another migration has rewritten the route, the recipients or
-- the Messenger sender.
--
-- WHAT THIS ADDS (one transaction; one cold table, one function, one weekly
-- job; no change to the route itself):
--   public.fn_ca_alert_route_drill() sends synthetic alerts down the real
--   route and checks what the route does with them:
--     1. alertmanager_delivered_recently: Alertmanager's own traffic. A row
--        with source 'alertmanager' was received in the last 24 hours, so
--        Prometheus, Alertmanager, the intake endpoint and its database
--        receipt are alive. (Evidence from real alerts; the drill sends
--        nothing through Alertmanager.)
--     2. kinds_are_mapped: the five alert names map to their owner page kinds
--        and their warning twins map to nothing.
--     3. frozen_alert_pages_the_owner: a TournamentRestartLoop alert, shaped
--        as Alertmanager's intake writes it and recorded through the same
--        function the intake's writer calls (public.fn_record_operational_alert),
--        moves the page state, writes the bell "Tournament Is Frozen" to
--        every senior platform recipient and writes the Messenger message
--        from the system sender into the owner's conversation.
--     4. repeat_is_held: the same tournament again is held, not sent twice.
--     5. warning_is_not_paged and another_clubs_tournament_is_not_paged.
--     6. knockout_backlog_is_said_plainly: the database's own knockout watch
--        alert pages in the owner's words.
--     7. blocked_settlement_is_his_or_silent: a blocked settlement either
--        names his games and pages, or writes nothing.
--   Arms 3 to 7 run inside one block that is always unwound: the alert rows,
--   the bell, the Messenger message and the page state it wrote are rolled
--   back before the function returns, so the owner receives nothing and no
--   reader ever sees a drill row. The verdicts are kept in
--   smarter_private.ca_alert_route_drills.
--   When any arm fails the function records a real critical alert
--   (source 'alert-route-drill', AlertRouteDrillFailed) in the operational
--   inbox for the agents. That source maps to no owner page kind, so a failed
--   drill never reaches the owner's Messenger. The next passing run resolves
--   it.
--   The job runs Tuesdays at 10:23 AM Chicago in winter (16:23 UTC), outside
--   the daily window, the hourly break and prime time.
--
-- WHAT THE DRILL CANNOT PROVE. That Prometheus on the monitoring host has the
-- tournament-frozen rules loaded and that they fire on real series (the rule
-- fixtures in tests/monitoring/tournament-frozen.test.yml prove the
-- expressions; arm 1 proves only that Alertmanager is delivering something),
-- and anything that happens after commit: the push to a phone and the
-- Messenger pop-up. No chips, seats, rosters or tournament rows are read for
-- writing or written.
--
-- @live-proof: to_regprocedure('public.fn_ca_alert_route_drill()') IS NOT NULL
-- @live-proof: (SELECT count(*) FROM cron.job WHERE jobname = 'ca-alert-route-drill-weekly' AND active AND schedule = '23 16 * * 2') = 1
-- @live-proof: public.fn_ca_owner_page_kind('alert-route-drill', 'AlertRouteDrillFailed', 'critical') IS NULL
-- @live-proof: NOT has_function_privilege('authenticated', 'public.fn_ca_alert_route_drill()', 'EXECUTE')
-- @live-proof: NOT has_table_privilege('authenticated', 'smarter_private.ca_alert_route_drills', 'SELECT')
-- @live-proof: (SELECT count(*) FROM public.operational_alert_events WHERE source IN ('alertmanager', 'financial-alerts-backfill') AND event_key >= 'alert-route-drill:' AND event_key < 'alert-route-drilm' AND event_key LIKE 'alert-route-drill:%') = 0

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

CREATE TABLE smarter_private.ca_alert_route_drills (
  id bigserial PRIMARY KEY,
  ran_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  pass boolean NOT NULL,
  failing text[] NOT NULL DEFAULT '{}',
  results jsonb NOT NULL
);
ALTER TABLE smarter_private.ca_alert_route_drills ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE smarter_private.ca_alert_route_drills FROM PUBLIC, anon, authenticated;
COMMENT ON TABLE smarter_private.ca_alert_route_drills IS
  'One row per run of public.fn_ca_alert_route_drill(): which arms of the owner alert route drill passed (20261231081035).';

-- The alert this change can raise has a reliability class of its own, so it
-- never waits in "unclassified".
INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT v.priority, v.source_pattern, v.alertname_pattern, v.severity_pattern, v.incident_class,
       v.default_severity, v.escalate_immediately, v.is_incident, v.note
  FROM (VALUES
    (140, 'alert-route-drill', '%', '%', 'monitoring_self', 'critical', false, true,
     'public.fn_ca_alert_route_drill: the weekly drill of the owner alert route failed a check (20261231081035)')
  ) AS v(priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
         default_severity, escalate_immediately, is_incident, note)
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes c
    WHERE c.source_pattern = v.source_pattern AND c.alertname_pattern = v.alertname_pattern
      AND c.severity_pattern = v.severity_pattern);

CREATE OR REPLACE FUNCTION public.fn_ca_alert_route_drill()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
 SET statement_timeout TO '10s'
 SET lock_timeout TO '3s'
AS $function$
DECLARE
  c_unwind CONSTANT text := 'ZD001';
  c_summary CONSTANT text := 'A tournament is stuck in a restart loop: the engine restarted it 3 times in 10 minutes and its tables freeze each time';
  v_stamp text := to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYYMMDD"T"HH24MISSUS');
  v_t0 timestamptz := clock_timestamp();
  v_results jsonb := '[]'::jsonb;
  v_failing text[] := '{}';
  v_ok boolean;
  v_note text;
  v_recipients integer;
  v_conversation uuid;
  v_sender uuid;
  v_event uuid := gen_random_uuid();
  v_event_2 uuid := gen_random_uuid();
  v_other uuid;
  v_id bigint;
  v_sent bigint;
  v_state public.ca_owner_page_state%ROWTYPE;
  v_before jsonb;
  v_bells integer;
  v_message text;
  v_subject jsonb;
  v_drill_id bigint;
  v_recent bigint;
  v_latest timestamptz;
  -- One alert as World Hub's intake (/api/internal/alertmanager-page) records
  -- it: Alertmanager's own alert object, the receiver and the fleet's task.
  -- The intake's batch writer calls public.fn_record_operational_alert once
  -- per alert, and so does the drill. "drill": true marks it for any reader.
  v_alert jsonb;
BEGIN
  -- 1. Alertmanager's own traffic in the last 24 hours.
  SELECT count(*), max(e.last_received_at) INTO v_recent, v_latest
    FROM public.operational_alert_events e
   WHERE e.source = 'alertmanager' AND e.last_received_at > v_t0 - interval '24 hours';
  v_ok := v_recent > 0;
  v_results := v_results || jsonb_build_object('arm', 'alertmanager_delivered_recently', 'ok', v_ok,
    'note', CASE WHEN v_ok THEN format('%s alerts from Alertmanager in 24 hours, the latest at %s', v_recent, v_latest)
                 ELSE 'no alert from Alertmanager reached the inbox in 24 hours: Prometheus, Alertmanager or the intake endpoint is not delivering' END);
  IF NOT v_ok THEN v_failing := array_append(v_failing, 'alertmanager_delivered_recently'); END IF;

  -- 2. The names map to their kinds, and only at critical.
  v_ok := public.fn_ca_owner_page_kind('alertmanager', 'TournamentRestartLoop', 'critical') IS NOT DISTINCT FROM 'tournament_frozen'
      AND public.fn_ca_owner_page_kind('alertmanager', 'TournamentDatabaseLaneStarved', 'critical') IS NOT DISTINCT FROM 'tournament_frozen'
      AND public.fn_ca_owner_page_kind('alertmanager', 'TournamentBustsNotRecorded', 'critical') IS NOT DISTINCT FROM 'tournament_frozen'
      AND public.fn_ca_owner_page_kind('financial-alerts-backfill', 'fn_ca_bust_backlog_page', 'critical') IS NOT DISTINCT FROM 'tournament_frozen'
      AND public.fn_ca_owner_page_kind('alertmanager', 'PokerSettlementBlocked', 'critical') IS NOT DISTINCT FROM 'settlement_blocked'
      AND public.fn_ca_owner_page_kind('alertmanager', 'TournamentRestartLoop', 'warning') IS NULL
      AND public.fn_ca_owner_page_kind('alertmanager', 'TournamentDatabaseLaneStarvedDatabaseSilent', 'warning') IS NULL
      AND public.fn_ca_owner_page_kind('alert-route-drill', 'AlertRouteDrillFailed', 'critical') IS NULL;
  v_results := v_results || jsonb_build_object('arm', 'kinds_are_mapped', 'ok', v_ok,
    'note', CASE WHEN v_ok THEN 'five alert names map to their kinds; warnings and the drill''s own failure alert map to nothing'
                 ELSE 'fn_ca_owner_page_kind no longer maps the frozen tournament alerts as installed' END);
  IF NOT v_ok THEN v_failing := array_append(v_failing, 'kinds_are_mapped'); END IF;

  SELECT count(DISTINCT r.user_id) INTO v_recipients FROM public.ca_incident_recipients r
   WHERE r.scope = 'platform' AND r.active AND r.senior AND r.user_id IS NOT NULL;
  -- A conversation or sender that cannot be read is a failed check below,
  -- never an error that stops the drill.
  BEGIN
    v_conversation := smarter_private.reliability_owner_conversation();
    SELECT rs.system_sender_id INTO v_sender FROM smarter_private.reliability_settings rs WHERE rs.id;
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE IN ('40P01', '40001', '55P03', '57014', '53300') THEN
      RAISE;
    END IF;
    v_conversation := NULL;
    v_sender := NULL;
  END;
  -- A tournament in a club that is not the owner's, if one exists.
  SELECT t.id INTO v_other
    FROM public.tournaments t
    JOIN public.clubs c ON c.id = t.club_id
   WHERE NOT EXISTS (
     SELECT 1 FROM public.ca_incident_recipients r
      WHERE r.scope = 'platform' AND r.active AND r.senior AND r.user_id IS NOT NULL
        AND (c.owner_id = r.user_id
             OR EXISTS (SELECT 1 FROM public.club_members m
                         WHERE m.club_id = c.id AND m.user_id = r.user_id
                           AND m.status = 'active' AND m.departed_at IS NULL)
             OR EXISTS (SELECT 1 FROM public.unions u
                         WHERE u.owner_id = r.user_id AND u.id IN (c.union_id, t.union_id))))
   ORDER BY t.created_at DESC
   LIMIT 1;

  v_alert := jsonb_build_object(
    'drill', true,
    'receiver', 'codex-inbox',
    'externalURL', 'https://engine.smarter.poker/alertmanager',
    'alert', jsonb_build_object(
      'status', 'firing',
      'startsAt', to_char(v_t0 AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'endsAt', '0001-01-01T00:00:00Z',
      'fingerprint', 'a1e27d7111000000',
      'labels', jsonb_build_object('alertname', 'TournamentRestartLoop', 'severity', 'critical', 'component', 'tournament',
                                   'tournament_id', v_event, 'app', 'club-arena-engine', 'environment', 'production'),
      'annotations', jsonb_build_object('summary', c_summary, 'runbook', 'docs/runbooks/tournament-frozen.md')));

  -- 3 to 7. Everything inside this block is unwound, pass or fail.
  BEGIN
    UPDATE public.ca_owner_page_state
       SET last_firing_at = NULL, last_paged_at = NULL, window_started_at = NULL, pages_in_window = 0,
           held_since_page = 0, last_subject_key = NULL
     WHERE kind IN ('tournament_frozen', 'settlement_blocked');
    SELECT s.pages_sent INTO v_sent FROM public.ca_owner_page_state s WHERE s.kind = 'tournament_frozen';

    -- 3. The alert, through the function the intake's writer calls per alert.
    v_id := public.fn_record_operational_alert(
      'alertmanager', 'alert-route-drill:' || v_stamp || ':1', 'TournamentRestartLoop', 'firing', 'critical',
      v_alert || jsonb_build_object('target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca'));
    SELECT * INTO v_state FROM public.ca_owner_page_state s WHERE s.kind = 'tournament_frozen';
    -- created_at defaults to now(), when the transaction began: a row of this
    -- drill carries exactly that, and is always older than v_t0.
    SELECT count(DISTINCT n.user_id) INTO v_bells FROM public.notifications n
     WHERE n.created_at = now() AND n.title = 'Tournament Is Frozen'
       AND n.data->>'source' = 'owner-real-alert' AND n.data->>'inbox_id' = v_id::text
       AND strpos(n.message, c_summary) > 0;
    SELECT m.content INTO v_message FROM public.social_messages m
     WHERE m.conversation_id = v_conversation AND m.sender_id = v_sender
       AND m.request_id = md5('owner-real-alert:' || v_id::text)::uuid;
    v_note := concat_ws('; ',
      CASE WHEN v_id IS NULL THEN 'the alert was not recorded' END,
      CASE WHEN v_state.pages_sent IS DISTINCT FROM v_sent + 1 THEN 'the page state did not count a page' END,
      CASE WHEN v_state.last_subject_key IS DISTINCT FROM 'tournament_frozen:' || v_event::text THEN 'the page state does not name the tournament' END,
      CASE WHEN COALESCE(v_recipients, 0) = 0 THEN 'there is no senior platform recipient' END,
      CASE WHEN v_bells IS DISTINCT FROM v_recipients THEN format('the bell reached %s of %s recipients', COALESCE(v_bells, 0), COALESCE(v_recipients, 0)) END,
      CASE WHEN v_conversation IS NULL OR v_sender IS NULL THEN 'the owner conversation or the system sender is not set' END,
      CASE WHEN v_message IS NULL THEN 'no Messenger message was written to the owner''s conversation'
           WHEN left(v_message, 21) <> E'TOURNAMENT IS FROZEN\n' OR strpos(v_message, c_summary) = 0
             OR strpos(v_message, E'\nOpen: https://smarter.poker/hub/club-arena/tournaments/' || v_event::text) = 0
             THEN 'the Messenger message does not carry the headline, the summary and the link' END);
    v_ok := v_note = '';
    v_results := v_results || jsonb_build_object('arm', 'frozen_alert_pages_the_owner', 'ok', v_ok,
      'note', CASE WHEN v_ok THEN format('bell to %s recipient(s) and one Messenger message of %s characters, then unwound', v_recipients, length(v_message)) ELSE v_note END);
    IF NOT v_ok THEN v_failing := array_append(v_failing, 'frozen_alert_pages_the_owner'); END IF;

    -- 4. The same tournament again is held.
    PERFORM public.fn_record_operational_alert(
      'alertmanager', 'alert-route-drill:' || v_stamp || ':2', 'TournamentDatabaseLaneStarved', 'firing', 'critical',
      jsonb_set(v_alert, '{alert,labels,alertname}', '"TournamentDatabaseLaneStarved"') || jsonb_build_object('target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca'));
    SELECT * INTO v_state FROM public.ca_owner_page_state s WHERE s.kind = 'tournament_frozen';
    v_ok := v_state.pages_sent IS NOT DISTINCT FROM v_sent + 1 AND v_state.held_since_page = 1;
    v_results := v_results || jsonb_build_object('arm', 'repeat_is_held', 'ok', v_ok,
      'note', format('pages sent %s, held %s', v_state.pages_sent - v_sent, v_state.held_since_page));
    IF NOT v_ok THEN v_failing := array_append(v_failing, 'repeat_is_held'); END IF;

    -- 5. A warning, and a tournament of a club that is not his, write nothing.
    v_before := (SELECT to_jsonb(s) FROM public.ca_owner_page_state s WHERE s.kind = 'tournament_frozen');
    PERFORM public.fn_record_operational_alert(
      'alertmanager', 'alert-route-drill:' || v_stamp || ':3', 'TournamentRestartLoop', 'firing', 'warning',
      jsonb_set(jsonb_set(v_alert, '{alert,labels,severity}', '"warning"'), '{alert,labels,tournament_id}', to_jsonb(v_event_2))
        || jsonb_build_object('target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca'));
    v_ok := (SELECT to_jsonb(s) FROM public.ca_owner_page_state s WHERE s.kind = 'tournament_frozen') IS NOT DISTINCT FROM v_before;
    v_results := v_results || jsonb_build_object('arm', 'warning_is_not_paged', 'ok', v_ok, 'note',
      CASE WHEN v_ok THEN 'a warning left the page state untouched' ELSE 'a warning moved the page state' END);
    IF NOT v_ok THEN v_failing := array_append(v_failing, 'warning_is_not_paged'); END IF;

    IF v_other IS NULL THEN
      v_results := v_results || jsonb_build_object('arm', 'another_clubs_tournament_is_not_paged', 'ok', true,
        'note', 'not armed: every tournament on record is in one of the owner''s clubs');
    ELSE
      PERFORM public.fn_record_operational_alert(
        'alertmanager', 'alert-route-drill:' || v_stamp || ':4', 'TournamentRestartLoop', 'firing', 'critical',
        jsonb_set(v_alert, '{alert,labels,tournament_id}', to_jsonb(v_other)) || jsonb_build_object('target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca'));
      v_ok := (SELECT to_jsonb(s) FROM public.ca_owner_page_state s WHERE s.kind = 'tournament_frozen') IS NOT DISTINCT FROM v_before;
      v_results := v_results || jsonb_build_object('arm', 'another_clubs_tournament_is_not_paged', 'ok', v_ok, 'note',
        CASE WHEN v_ok THEN 'a tournament of another club left the page state untouched' ELSE 'a tournament of a club that is not the owner''s paged him' END);
      IF NOT v_ok THEN v_failing := array_append(v_failing, 'another_clubs_tournament_is_not_paged'); END IF;
    END IF;

    -- 6. The knockout watch's alert, in the owner's words. Another tournament
    --    is another issue, so it is sent at once.
    v_id := public.fn_record_operational_alert(
      'financial-alerts-backfill', 'alert-route-drill:' || v_stamp || ':5', 'fn_ca_bust_backlog_page', 'firing', 'critical',
      jsonb_build_object('drill', true, 'original_event', jsonb_build_object(
        'source', 'fn_ca_bust_backlog_page',
        'message', '6 busted player(s) in "Drill Event" have been waiting to be recorded for more than 20.5 minute(s).',
        'context', jsonb_build_object('tournament_id', v_event_2, 'tournament_name', 'Drill Event', 'backlog', 6,
                                      'oldest_minutes', 20.5, 'threshold_minutes', 4)))
        || jsonb_build_object('target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca'));
    SELECT m.content INTO v_message FROM public.social_messages m
     WHERE m.conversation_id = v_conversation AND m.sender_id = v_sender
       AND m.request_id = md5('owner-real-alert:' || v_id::text)::uuid;
    v_ok := COALESCE(strpos(v_message, '6 players knocked out of Drill Event have waited 20.5 minutes to be recorded out.') > 0
                     AND strpos(v_message, 'f06_movement_prior') = 0, false);
    v_results := v_results || jsonb_build_object('arm', 'knockout_backlog_is_said_plainly', 'ok', v_ok, 'note',
      CASE WHEN v_ok THEN 'the knockout backlog reached Messenger in plain words, then unwound'
           WHEN v_message IS NULL THEN 'the knockout backlog wrote no Messenger message'
           ELSE 'the knockout backlog message is not in the owner''s words' END);
    IF NOT v_ok THEN v_failing := array_append(v_failing, 'knockout_backlog_is_said_plainly'); END IF;

    -- 7. A blocked settlement names his games and pages, or is about nobody
    --    of his and writes nothing.
    v_subject := smarter_private.ca_owner_settlement_blocked_subject();
    v_before := (SELECT to_jsonb(s) FROM public.ca_owner_page_state s WHERE s.kind = 'settlement_blocked');
    SELECT s.pages_sent INTO v_sent FROM public.ca_owner_page_state s WHERE s.kind = 'settlement_blocked';
    PERFORM public.fn_record_operational_alert(
      'alertmanager', 'alert-route-drill:' || v_stamp || ':6', 'PokerSettlementBlocked', 'firing', 'critical',
      jsonb_build_object('drill', true, 'receiver', 'codex-inbox', 'alert', jsonb_build_object(
        'status', 'firing',
        'labels', jsonb_build_object('alertname', 'PokerSettlementBlocked', 'severity', 'critical', 'component', 'engine'),
        'annotations', jsonb_build_object('summary', '3 table settlement(s) remain blocked')))
        || jsonb_build_object('target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca'));
    IF v_subject ? 'outside_owners_clubs' THEN
      v_ok := (SELECT to_jsonb(s) FROM public.ca_owner_page_state s WHERE s.kind = 'settlement_blocked') IS NOT DISTINCT FROM v_before;
      v_note := CASE WHEN v_ok THEN 'no game of the owner''s is open or stopped, and nothing was written' ELSE 'a blocked settlement about nobody of his moved the page state' END;
    ELSE
      v_ok := (SELECT s.pages_sent FROM public.ca_owner_page_state s WHERE s.kind = 'settlement_blocked') IS NOT DISTINCT FROM v_sent + 1
          AND EXISTS (SELECT 1 FROM public.notifications n
                       WHERE n.created_at = now() AND n.title = 'Tables Are Stuck After A Hand'
                         AND strpos(n.message, 'settlement(s) remain blocked') = 0);
      v_note := CASE WHEN v_ok THEN 'his open games were named and the page was written, then unwound' ELSE 'a blocked settlement did not page in the owner''s words' END;
    END IF;
    v_results := v_results || jsonb_build_object('arm', 'blocked_settlement_is_his_or_silent', 'ok', v_ok, 'note', v_note);
    IF NOT v_ok THEN v_failing := array_append(v_failing, 'blocked_settlement_is_his_or_silent'); END IF;

    RAISE EXCEPTION 'alert-route-drill-unwind' USING ERRCODE = c_unwind;
  EXCEPTION
    WHEN SQLSTATE 'ZD001' THEN NULL;
    WHEN OTHERS THEN
      IF SQLSTATE IN ('40P01', '40001', '55P03', '57014', '53300') THEN
        RAISE;
      END IF;
      v_results := v_results || jsonb_build_object('arm', 'route_ran', 'ok', false, 'note', left(SQLERRM, 400));
      v_failing := array_append(v_failing, 'route_ran');
  END;

  -- Nothing the route arms wrote may remain.
  IF EXISTS (SELECT 1 FROM public.operational_alert_events e
              WHERE e.source IN ('alertmanager', 'financial-alerts-backfill')
                AND e.event_key >= 'alert-route-drill:' AND e.event_key < 'alert-route-drilm'
                AND e.event_key LIKE 'alert-route-drill:' || v_stamp || ':%') THEN
    v_results := v_results || jsonb_build_object('arm', 'drill_left_nothing', 'ok', false, 'note', 'a drill alert row was not unwound');
    v_failing := array_append(v_failing, 'drill_left_nothing');
  END IF;

  INSERT INTO smarter_private.ca_alert_route_drills (pass, failing, results)
  VALUES (cardinality(v_failing) = 0, v_failing, v_results)
  RETURNING id INTO v_drill_id;

  IF cardinality(v_failing) > 0 THEN
    -- A real alert for the agents. This source maps to no owner page kind.
    PERFORM public.fn_record_operational_alert(
      'alert-route-drill', 'alert-route-drill-failed:' || to_char(v_t0 AT TIME ZONE 'America/Chicago', 'YYYY-MM-DD'),
      'AlertRouteDrillFailed', 'firing', 'critical',
      jsonb_build_object(
        'summary', format('The weekly drill of the owner alert route failed %s of %s checks: %s. A real frozen tournament alert may not reach the owner. Read smarter_private.ca_alert_route_drills run %s.',
                          cardinality(v_failing), jsonb_array_length(v_results), array_to_string(v_failing, ', '), v_drill_id),
        'failing', to_jsonb(v_failing), 'results', v_results, 'drill_run', v_drill_id,
        'runbook', 'docs/runbooks/alert-route-drill.md')
        || jsonb_build_object('target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca'));
  ELSE
    UPDATE public.operational_alert_events e
       SET status = 'resolved', last_received_at = clock_timestamp(),
           payload = e.payload || jsonb_build_object('resolved_at', clock_timestamp(),
                       'resolution', format('alert route drill run %s passed every check', v_drill_id))
     WHERE e.source = 'alert-route-drill' AND e.alertname = 'AlertRouteDrillFailed' AND e.status = 'firing';
  END IF;

  RETURN jsonb_build_object('pass', cardinality(v_failing) = 0, 'failing', to_jsonb(v_failing),
                            'results', v_results, 'run', v_drill_id);
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_alert_route_drill() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_alert_route_drill() TO service_role;

-- periodic-work: once a week, Tuesday 16:23 UTC; a drill of the owner alert route that unwinds everything it sends
SELECT cron.schedule('ca-alert-route-drill-weekly', '23 16 * * 2', 'SELECT public.fn_ca_alert_route_drill();');

-- @probe-for: public.fn_ca_alert_route_drill
-- The drill is run once here. Every arm of the route must pass before this
-- migration commits (the Alertmanager traffic arm is evidence about the
-- monitoring host and is reported, not required), and the run itself is
-- unwound so the first recorded run is the job's.
DO $probe$
DECLARE
  v_run jsonb;
  v_bad text;
BEGIN
  v_run := public.fn_ca_alert_route_drill();
  SELECT string_agg(f, ', ') INTO v_bad
    FROM jsonb_array_elements_text(v_run->'failing') f
   WHERE f <> 'alertmanager_delivered_recently';
  IF jsonb_array_length(v_run->'results') < 8 THEN
    RAISE EXCEPTION 'the alert route drill did not run every arm: %', v_run->'results';
  END IF;
  -- Where the route has somebody to tell (production), every route arm must
  -- pass. A copy of the schema with no recipient and no page state has no
  -- route to prove: there the drill must still run to the end and say so.
  IF EXISTS (SELECT 1 FROM public.ca_incident_recipients r
              WHERE r.scope = 'platform' AND r.active AND r.senior AND r.user_id IS NOT NULL)
     AND EXISTS (SELECT 1 FROM public.ca_owner_page_state s WHERE s.kind = 'tournament_frozen') THEN
    IF v_bad IS NOT NULL THEN
      RAISE EXCEPTION 'the alert route drill does not pass on the installed route: % (%)', v_bad, v_run->'results';
    END IF;
  ELSIF v_bad IS NULL OR strpos(v_bad, 'frozen_alert_pages_the_owner') = 0 THEN
    RAISE EXCEPTION 'the alert route drill passed with nobody to tell: %', v_run->'results';
  END IF;
  -- The drill writes under these two sources only; naming them lets the read
  -- use the (source, event_key) index instead of walking the whole inbox.
  -- The two bounds hold under both the C and the en_US orderings; LIKE alone
  -- cannot use that index under en_US.
  IF EXISTS (SELECT 1 FROM public.operational_alert_events e
              WHERE e.source IN ('alertmanager', 'financial-alerts-backfill')
                AND e.event_key >= 'alert-route-drill:' AND e.event_key < 'alert-route-drilm'
                AND e.event_key LIKE 'alert-route-drill:%') THEN
    RAISE EXCEPTION 'the alert route drill left an alert row behind';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
