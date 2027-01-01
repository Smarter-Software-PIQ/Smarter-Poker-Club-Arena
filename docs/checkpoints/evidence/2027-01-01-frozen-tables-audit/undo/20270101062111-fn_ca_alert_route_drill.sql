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
  v_event_3 uuid := gen_random_uuid();
  v_event_4 uuid := gen_random_uuid();
  v_finished uuid;
  v_status text;
  v_checked integer := 0;
  v_stuck text;
  v_named record;
  v_storm_id bigint;
  v_storm_sent bigint;
  -- Read once: finding the mapped names takes a quarter of a second.
  v_mapped jsonb := (SELECT jsonb_agg(to_jsonb(a)) FROM smarter_private.ca_owner_page_alerts() a);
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
    DELETE FROM smarter_private.ca_owner_pages WHERE kind IN ('tournament_frozen', 'settlement_blocked');
    SELECT s.pages_sent INTO v_sent FROM public.ca_owner_page_state s WHERE s.kind = 'tournament_frozen';

    -- 3. The alert, through the function the intake's writer calls per alert.
    v_id := smarter_private.ca_owner_alert_drill_send(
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
    PERFORM smarter_private.ca_owner_alert_drill_send(
      'alertmanager', 'alert-route-drill:' || v_stamp || ':2', 'TournamentDatabaseLaneStarved', 'firing', 'critical',
      jsonb_set(v_alert, '{alert,labels,alertname}', '"TournamentDatabaseLaneStarved"') || jsonb_build_object('target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca'));
    SELECT * INTO v_state FROM public.ca_owner_page_state s WHERE s.kind = 'tournament_frozen';
    v_ok := v_state.pages_sent IS NOT DISTINCT FROM v_sent + 1 AND v_state.held_since_page = 1;
    v_results := v_results || jsonb_build_object('arm', 'repeat_is_held', 'ok', v_ok,
      'note', format('pages sent %s, held %s', v_state.pages_sent - v_sent, v_state.held_since_page));
    IF NOT v_ok THEN v_failing := array_append(v_failing, 'repeat_is_held'); END IF;

    -- 5. A warning, and a tournament of a club that is not his, write nothing.
    v_before := (SELECT to_jsonb(s) FROM public.ca_owner_page_state s WHERE s.kind = 'tournament_frozen');
    PERFORM smarter_private.ca_owner_alert_drill_send(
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
      PERFORM smarter_private.ca_owner_alert_drill_send(
        'alertmanager', 'alert-route-drill:' || v_stamp || ':4', 'TournamentRestartLoop', 'firing', 'critical',
        jsonb_set(v_alert, '{alert,labels,tournament_id}', to_jsonb(v_other)) || jsonb_build_object('target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca'));
      v_ok := (SELECT to_jsonb(s) FROM public.ca_owner_page_state s WHERE s.kind = 'tournament_frozen') IS NOT DISTINCT FROM v_before;
      v_results := v_results || jsonb_build_object('arm', 'another_clubs_tournament_is_not_paged', 'ok', v_ok, 'note',
        CASE WHEN v_ok THEN 'a tournament of another club left the page state untouched' ELSE 'a tournament of a club that is not the owner''s paged him' END);
      IF NOT v_ok THEN v_failing := array_append(v_failing, 'another_clubs_tournament_is_not_paged'); END IF;
    END IF;

    -- 6. The knockout watch's alert, in the owner's words. Another tournament
    --    is another issue, so it is sent at once.
    v_id := smarter_private.ca_owner_alert_drill_send(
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
    PERFORM smarter_private.ca_owner_alert_drill_send(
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

    -- 8. THE_LIMIT_IS_PER_GAME_20261231. A tournament paged three times today
    --    is held; another tournament still pages at once.
    INSERT INTO smarter_private.ca_owner_pages
      (inbox_id, kind, alert_source, alertname, issue, subject_keys, tournament_id, headline, paged_at)
    SELECT -g, 'tournament_frozen', 'alertmanager', 'TournamentRestartLoop', 'tournament_frozen:' || v_event_3,
           ARRAY['tournament_frozen:' || v_event_3], v_event_3, 'Drill', v_t0 - make_interval(mins => 40 * g)
      FROM generate_series(1, 3) g;
    SELECT s.pages_sent INTO v_sent FROM public.ca_owner_page_state s WHERE s.kind = 'tournament_frozen';
    PERFORM smarter_private.ca_owner_alert_drill_send(
      'alertmanager', 'alert-route-drill:' || v_stamp || ':7', 'TournamentRestartLoop', 'firing', 'critical',
      jsonb_set(v_alert, '{alert,labels,tournament_id}', to_jsonb(v_event_3)) || jsonb_build_object('target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca'));
    v_ok := (SELECT s.pages_sent FROM public.ca_owner_page_state s WHERE s.kind = 'tournament_frozen') IS NOT DISTINCT FROM v_sent;
    v_note := CASE WHEN NOT v_ok THEN 'a tournament already paged three times today paged again' END;
    PERFORM smarter_private.ca_owner_alert_drill_send(
      'alertmanager', 'alert-route-drill:' || v_stamp || ':8', 'TournamentRestartLoop', 'firing', 'critical',
      jsonb_set(v_alert, '{alert,labels,tournament_id}', to_jsonb(v_event_4)) || jsonb_build_object('target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca'));
    IF (SELECT s.pages_sent FROM public.ca_owner_page_state s WHERE s.kind = 'tournament_frozen') IS DISTINCT FROM v_sent + 1 THEN
      v_note := concat_ws('; ', v_note, 'another tournament did not page at once');
    END IF;
    v_ok := v_note IS NULL;
    v_results := v_results || jsonb_build_object('arm', 'limit_is_per_tournament', 'ok', v_ok,
      'note', COALESCE(v_note, 'the fourth page about one tournament was held and another tournament paged at once'));
    IF NOT v_ok THEN v_failing := array_append(v_failing, 'limit_is_per_tournament'); END IF;

    -- 9. A_STORM_IS_ONE_SUMMARY_20261231. Three tournaments have paged in this
    --    drill. Two more page, the next is a summary, and two after it are
    --    added to the summary he already has.
    SELECT s.pages_sent INTO v_storm_sent FROM public.ca_owner_page_state s WHERE s.kind = 'tournament_frozen';
    FOR g IN 1..5 LOOP
      v_id := smarter_private.ca_owner_alert_drill_send(
        'alertmanager', 'alert-route-drill:' || v_stamp || ':storm:' || g, 'TournamentRestartLoop', 'firing', 'critical',
        jsonb_set(v_alert, '{alert,labels,tournament_id}', to_jsonb(gen_random_uuid())) || jsonb_build_object('target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca'));
      IF g = 3 THEN v_storm_id := v_id; END IF;
    END LOOP;
    SELECT m.content INTO v_message FROM public.social_messages m
     WHERE m.conversation_id = v_conversation AND m.sender_id = v_sender
       AND m.request_id = md5('owner-real-alert:' || v_storm_id::text)::uuid;
    SELECT count(DISTINCT n.user_id) INTO v_bells FROM public.notifications n
     WHERE n.created_at = now() AND n.data->>'inbox_id' = v_storm_id::text AND strpos(n.message, '8 Tournaments Are Frozen') = 1;
    v_storm_sent := (SELECT s.pages_sent FROM public.ca_owner_page_state s WHERE s.kind = 'tournament_frozen') - v_storm_sent;
    v_ok := v_storm_sent = 3 AND v_bells = v_recipients AND COALESCE(strpos(v_message, '8 TOURNAMENTS ARE FROZEN') = 1, false);
    v_results := v_results || jsonb_build_object('arm', 'a_storm_is_one_summary', 'ok', v_ok,
      'note', format('five more tournaments were %s messages; the summary begins: %s', v_storm_sent, COALESCE(left(v_message, 40), 'no summary')));
    IF NOT v_ok THEN v_failing := array_append(v_failing, 'a_storm_is_one_summary'); END IF;

    -- 10. Every alert that names its game stays silent for one that has
    --    finished and one that was cancelled. The names come from the mapping.
    v_note := NULL;
    FOREACH v_status IN ARRAY ARRAY['COMPLETED', 'CANCELLED'] LOOP
      SELECT x.id INTO v_finished FROM (
        SELECT t.id, t.club_id, t.union_id FROM public.tournaments t
         WHERE t.status = v_status AND t.created_at > v_t0 - interval '7 days'
         ORDER BY t.created_at DESC LIMIT 200) x
       WHERE smarter_private.ca_club_is_the_owners(x.club_id, x.union_id) LIMIT 1;
      CONTINUE WHEN v_finished IS NULL;
      FOR v_named IN SELECT a.source, a.alertname, a.kind FROM jsonb_to_recordset(v_mapped) AS a(source text, alertname text, kind text)
                WHERE a.kind IN ('tournament_frozen', 'stage_held') OR (a.kind = 'dealing' AND a.source = 'ca-stall-watch')
      LOOP
        v_before := (SELECT to_jsonb(s) FROM public.ca_owner_page_state s WHERE s.kind = v_named.kind);
        PERFORM smarter_private.ca_owner_alert_drill_send(
          v_named.source, 'alert-route-drill:' || v_stamp || ':' || v_status || ':' || v_named.alertname, v_named.alertname, 'firing', 'critical',
          jsonb_build_object('drill', true, 'tournament_id', v_finished, 'summary', 'drill')
            || jsonb_build_object('target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca'));
        v_checked := v_checked + 1;
        IF (SELECT to_jsonb(s) FROM public.ca_owner_page_state s WHERE s.kind = v_named.kind) IS DISTINCT FROM v_before THEN
          v_note := concat_ws('; ', v_note, format('%s paged for a %s tournament', v_named.alertname, lower(v_status)));
        END IF;
      END LOOP;
    END LOOP;
    v_ok := v_note IS NULL;
    v_results := v_results || jsonb_build_object('arm', 'a_finished_game_is_not_paged', 'ok', v_ok,
      'note', COALESCE(v_note, format('%s alerts about finished and cancelled tournaments wrote nothing', v_checked)));
    IF NOT v_ok THEN v_failing := array_append(v_failing, 'a_finished_game_is_not_paged'); END IF;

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
              WHERE e.source IN ('alertmanager', 'financial-alerts-backfill', 'ca-stall-watch')
                AND e.event_key >= 'alert-route-drill:' AND e.event_key < 'alert-route-drilm'
                AND e.event_key LIKE 'alert-route-drill:' || v_stamp || ':%') THEN
    v_results := v_results || jsonb_build_object('arm', 'drill_left_nothing', 'ok', false, 'note', 'a drill alert row was not unwound');
    v_failing := array_append(v_failing, 'drill_left_nothing');
  END IF;

  -- 11. A_NEW_ALERT_IS_TRIED_IN_SILENCE_20261231. A name on trial does not
  --     reach the owner, so somebody has to hear about a trial that is not
  --     moving: three days old, a verdict owed for a day, or a mapped name
  --     that has no trial record at all.
  SELECT string_agg(x.said, '; ' ORDER BY x.said) INTO v_stuck FROM (
    SELECT format('%s (%s) has been on trial since %s: %s false alarms, %s alerts waiting for a verdict', t.alertname, t.source,
                  to_char(t.first_started_at AT TIME ZONE 'America/Chicago', 'Mon FMDD'), t.false_alarms, t.unjudged) AS said
      FROM smarter_private.ca_owner_alert_trials t
     WHERE t.graduated_at IS NULL
       AND ((t.first_started_at < v_t0 - interval '3 days' AND (t.unjudged > 0 OR t.started_at > v_t0 - interval '24 hours'))
            OR (t.unjudged > 0 AND t.last_firing_at < v_t0 - interval '24 hours'))
    UNION ALL
    SELECT format('%s (%s) is mapped to the owner and has no trial record', a.alertname, a.source)
      FROM jsonb_to_recordset(v_mapped) AS a(source text, alertname text, kind text)
     WHERE NOT EXISTS (SELECT 1 FROM smarter_private.ca_owner_alert_trials t WHERE t.source = a.source AND t.alertname = a.alertname)) x;
  v_ok := v_stuck IS NULL;
  v_results := v_results || jsonb_build_object('arm', 'new_alert_trials_are_moving', 'ok', v_ok,
    'note', COALESCE(v_stuck, 'every alert mapped to the owner has a trial record and no trial is stuck'));
  IF NOT v_ok THEN v_failing := array_append(v_failing, 'new_alert_trials_are_moving'); END IF;

  -- 12. A_PAGE_LEAVES_THE_WRITERS_TRANSACTION_20270101. The alert row only
  --     queues its page, the job that sends pages is scheduled, and none waits.
  v_note := smarter_private.ca_owner_pages_waiting_reason();
  v_ok := v_note IS NULL;
  v_results := v_results || jsonb_build_object('arm', 'pages_are_sent_after_the_commit', 'ok', v_ok,
    'note', COALESCE(v_note, 'an alert only queues its page, the sending job is scheduled and no page is waiting'));
  IF NOT v_ok THEN v_failing := array_append(v_failing, 'pages_are_sent_after_the_commit'); END IF;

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
     WHERE e.source = 'alert-route-drill' AND e.alertname IN ('AlertRouteDrillFailed', 'OwnerAlertRouteBroken', 'OwnerPagesNotSent') AND e.status = 'firing';
  END IF;

  RETURN jsonb_build_object('pass', cardinality(v_failing) = 0, 'failing', to_jsonb(v_failing),
                            'results', v_results, 'run', v_drill_id);
END;
$function$;
