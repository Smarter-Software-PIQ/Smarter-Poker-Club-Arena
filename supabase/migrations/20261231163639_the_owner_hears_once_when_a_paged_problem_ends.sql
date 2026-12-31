-- 20261231163639_the_owner_hears_once_when_a_paged_problem_ends.sql
--
-- THE OWNER HEARS ONCE WHEN A PROBLEM HE WAS PAGED ABOUT ENDS (owner, Dan,
-- 2026-12-31 09:50 Chicago: "FULLY BUILD ... ALL OF THESE", list item 11,
-- "Send you an all-clear when a problem ends").
--
-- THE EARLIER ORDER. On 2026-11-20 he ordered the opposite: "I DO NOT WANT
-- NOTIFICATIONS FOR WHEN THE ISSUES ARE CLEARED, ONLY WHEN THERE IS A
-- PROBLEM". That was about a watch that messaged on every open and every
-- clear. The later order asks for one message per problem he was paged about.
-- What the first one stopped stays stopped: no watch may message him, and a
-- resolved alert never goes through the page route.
--
-- WHAT WAS TRUE. The page route tells him a tournament is frozen and nothing
-- tells him it is over, so he has to open it or ask.
--
-- WHAT THIS CHANGES (one transaction; one function, one step in the existing
-- minute dispatcher; no new job, no chips, seats, rosters or tournament rows):
--   smarter_private.ca_owner_all_clear_tick() reads the pages on
--   smarter_private.ca_owner_pages that are still open. When no alert about
--   the same issue is firing and the last one ended ten minutes ago, it sends
--   one bell and one Messenger message, by the senders and to the recipients
--   of the page: what ended, how long it lasted and, for a tournament, whether
--   it finished and what was paid. Several pages about one issue get one
--   message. Ten minutes, because PokerSettlementBlocked cleared and fired
--   again five times in 37 minutes on 2026-12-30. If the next page about it
--   would be held by a limit, the message says until when.
--   Pages sent before this file are closed without a message.
--
-- Messenger: this file sends nothing. The request id is made from the page's
-- own id and a page gets one all-clear, so public.messenger_send_requests can
-- hold no earlier send under it, and the probe's send is unwound.
--
-- @replaces-md5: public.sp_ca_minute_watch_dispatcher(boolean)=94f942179699ad496515a2ff6a3c65c0
-- @live-proof: md5(pg_get_functiondef('public.sp_ca_minute_watch_dispatcher(boolean)'::regprocedure)) = '97a316876319c7a8482a39f798be6b0e'
-- @live-proof: to_regprocedure('smarter_private.ca_owner_all_clear_tick()') IS NOT NULL
-- @live-proof: (public.sp_ca_minute_watch_dispatcher(true) ->> 'missing_count') = '0'
-- @live-proof: NOT has_function_privilege('authenticated', 'smarter_private.ca_owner_all_clear_tick()', 'EXECUTE')

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $pre$
BEGIN
  IF md5(pg_get_functiondef('public.sp_ca_minute_watch_dispatcher(boolean)'::regprocedure)) IS DISTINCT FROM '94f942179699ad496515a2ff6a3c65c0' THEN
    RAISE EXCEPTION 'OWNER_ALL_CLEAR_20261231: sp_ca_minute_watch_dispatcher pre-image drift';
  END IF;
END
$pre$;

UPDATE smarter_private.ca_owner_pages SET closed_at = clock_timestamp() WHERE closed_at IS NULL;

CREATE INDEX ca_owner_pages_open_idx ON smarter_private.ca_owner_pages (kind, issue) WHERE closed_at IS NULL;

CREATE OR REPLACE FUNCTION smarter_private.ca_owner_all_clear_tick()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  c_quiet CONSTANT interval := interval '10 minutes';
  v_now timestamptz := clock_timestamp();
  i record;
  p smarter_private.ca_owner_pages%ROWTYPE;
  t record;
  v_state public.ca_owner_page_state%ROWTYPE;
  v_first bigint;
  v_began timestamptz;
  v_ended timestamptz;
  v_firing boolean;
  v_unstamped boolean;
  v_pages integer;
  v_paid integer;
  v_last_hand timestamptz;
  v_until timestamptz;
  v_name text;
  v_said text;
  v_false boolean;
  v_url text;
  v_rec uuid;
  v_sent integer := 0;
  v_failed text;
BEGIN
  -- A page a week old with no end on record is no longer waited for.
  UPDATE smarter_private.ca_owner_pages x SET closed_at = v_now
   WHERE x.closed_at IS NULL AND x.paged_at < v_now - interval '7 days';

  FOR i IN SELECT x.kind, x.issue FROM smarter_private.ca_owner_pages x
            WHERE x.closed_at IS NULL GROUP BY x.kind, x.issue ORDER BY min(x.paged_at) LIMIT 20
  LOOP
    BEGIN
      -- The page route takes this row first, so no page about this kind can
      -- be sent while the end of one is being decided.
      SELECT * INTO v_state FROM public.ca_owner_page_state s WHERE s.kind = i.kind FOR UPDATE;
      SELECT * INTO p FROM smarter_private.ca_owner_pages x
       WHERE x.kind = i.kind AND x.issue = i.issue AND x.closed_at IS NULL ORDER BY x.paged_at DESC LIMIT 1;
      CONTINUE WHEN p.id IS NULL;
      SELECT min(x.inbox_id) INTO v_first FROM smarter_private.ca_owner_pages x
       WHERE x.kind = i.kind AND x.issue = i.issue AND x.closed_at IS NULL;
      SELECT COALESCE(e.received_at, p.paged_at) INTO v_began FROM (SELECT 1) one
        LEFT JOIN public.operational_alert_events e ON e.id = v_first;

      -- Every alert about the same issue since it began, whatever its name.
      SELECT COALESCE(bool_or(e.status = 'firing'), false),
             max(CASE WHEN e.status = 'resolved' AND pg_input_is_valid(COALESCE(e.payload ->> 'resolved_at', ''), 'timestamp with time zone')
                      THEN (e.payload ->> 'resolved_at')::timestamptz END),
             COALESCE(bool_or(e.status = 'resolved' AND e.id = p.inbox_id
                              AND NOT pg_input_is_valid(COALESCE(e.payload ->> 'resolved_at', ''), 'timestamp with time zone')), false)
        INTO v_firing, v_ended, v_unstamped
        FROM public.operational_alert_events e
       WHERE e.source IN (SELECT n.source FROM smarter_private.ca_owner_alert_trials n WHERE n.kind = p.kind)
         AND e.last_received_at >= v_began - interval '1 minute'
         AND public.fn_ca_owner_page_kind(e.source, e.alertname, e.severity) = p.kind
         AND smarter_private.ca_owner_alert_issue(p.kind, e.source, e.alertname, e.payload) = p.issue;
      -- A money finding is closed with no time on it: the end is when it was
      -- first seen closed, and it starts again if it fires again.
      IF v_unstamped OR v_firing THEN
        IF (p.ended_at IS NULL) <> v_firing THEN
          UPDATE smarter_private.ca_owner_pages x SET ended_at = CASE WHEN v_firing THEN NULL ELSE v_now END WHERE x.id = p.id;
        END IF;
        v_ended := greatest(v_ended, COALESCE(p.ended_at, v_now));
      END IF;
      CONTINUE WHEN v_firing OR v_ended IS NULL OR v_now - v_ended < c_quiet;

      SELECT x.id, x.name, x.status, x.started_at, x.ended_at, x.prize_pool, c.name AS club_name INTO t
        FROM public.tournaments x LEFT JOIN public.clubs c ON c.id = x.club_id WHERE x.id = p.tournament_id;
      v_name := CASE WHEN t.id IS NOT NULL THEN format('%s (%s)', t.name, COALESCE(t.club_name, 'unknown club')) END;
      v_false := COALESCE(p.kind = 'tournament_frozen' AND t.status IN ('COMPLETED', 'CANCELLED') AND t.ended_at <= p.paged_at, false);
      v_said := CASE
        WHEN v_false THEN format('%s was not frozen. It had already ended when you were messaged, so that message was wrong.', v_name)
        WHEN p.kind = 'tournament_frozen' THEN format('%s is no longer frozen.', COALESCE(v_name, 'The tournament'))
        WHEN p.kind = 'settlement_blocked' THEN 'Hands are being saved again, so the stuck tables can deal.'
        ELSE format('"%s" is over%s.', p.headline, CASE WHEN v_name IS NOT NULL THEN ' for ' || v_name ELSE '' END) END;
      v_said := v_said || CASE WHEN v_false THEN '' ELSE format(' It lasted %s and ended at %s Chicago time.',
        smarter_private.ca_plain_duration(greatest(v_ended - v_began, interval '0')),
        to_char(v_ended AT TIME ZONE 'America/Chicago', 'FMHH12:MI AM')) END;

      IF t.status = 'COMPLETED' THEN
        SELECT (SELECT count(*) FROM public.wallet_transactions w WHERE w.related_entity_id = t.id AND w.category = 'prize')
             + (SELECT count(*) FROM public.poker_diamond_tournament_ledger d WHERE d.tournament_id = t.id AND d.kind = 'prize' AND d.wallet_journal_id IS NOT NULL)
             + (SELECT count(*) FROM public.tournament_satellite_awards s WHERE s.tournament_id = t.id)
          INTO v_paid;
        v_said := v_said || format(' The tournament finished at %s and %s.',
          to_char(t.ended_at AT TIME ZONE 'America/Chicago', 'FMHH12:MI AM'),
          CASE WHEN v_paid = 1 THEN '1 prize was paid' WHEN v_paid > 1 THEN v_paid || ' prizes were paid'
               WHEN COALESCE(t.prize_pool, 0) > 0 THEN 'no prize has been paid yet' ELSE 'it had no prize to pay' END);
      ELSIF t.status = 'CANCELLED' THEN
        v_said := v_said || format(' The tournament was cancelled at %s.', to_char(t.ended_at AT TIME ZONE 'America/Chicago', 'FMHH12:MI AM'));
      ELSIF t.status = 'RUNNING' THEN
        SELECT h.created_at INTO v_last_hand FROM public.hand_history h WHERE h.tournament_id = t.id ORDER BY h.created_at DESC LIMIT 1;
        v_said := v_said || ' The tournament is still being played'
          || COALESCE('. Its last hand was ' || smarter_private.ca_plain_duration(v_now - v_last_hand) || ' ago', '') || '.';
      ELSIF t.id IS NOT NULL THEN
        v_said := v_said || ' The tournament has not started yet.';
      END IF;

      -- He was told it is over, so he is told when the next one would be held.
      IF p.kind IN ('tournament_frozen', 'settlement_blocked') THEN
        SELECT count(*) INTO v_pages FROM smarter_private.ca_owner_pages x
         WHERE x.kind = p.kind AND x.issue = p.issue AND x.paged_at > v_now - interval '24 hours';
        v_until := CASE WHEN v_pages >= 3 THEN p.paged_at + interval '6 hours' END;
      ELSE
        v_until := greatest(v_state.last_firing_at + interval '3 hours',
          CASE WHEN v_state.pages_in_window >= 3 AND v_now - v_state.window_started_at < interval '24 hours'
               THEN v_state.last_paged_at + interval '6 hours' END);
      END IF;
      IF v_until > v_now THEN
        v_said := v_said || format(' If it comes back before %s you will not get another message about it. The agents still see it.',
          to_char(v_until AT TIME ZONE 'America/Chicago', 'FMHH12:MI AM'));
      END IF;

      v_url := CASE WHEN p.kind = 'money' THEN '/hub/club-arena/financial-incidents'
                    WHEN p.tournament_id IS NOT NULL THEN '/hub/club-arena/tournaments/' || p.tournament_id
                    WHEN p.table_id IS NOT NULL THEN '/hub/club-arena/table/' || p.table_id
                    ELSE '/hub/club-arena' END;
      FOR v_rec IN
        SELECT DISTINCT r.user_id FROM public.ca_incident_recipients r
         WHERE r.scope = 'platform' AND r.active AND r.senior AND r.user_id IS NOT NULL
      LOOP
        PERFORM public.fn_raise_notification(v_rec, 'system', 'All Clear', v_said, v_url,
          jsonb_build_object('source', 'owner-real-alert', 'kind', p.kind, 'all_clear', true, 'alert', p.alertname,
                             'inbox_id', p.inbox_id, 'page_id', p.id, 'table_id', p.table_id, 'tournament_id', p.tournament_id, 'action_url', v_url));
      END LOOP;
      PERFORM public.fn_send_message_once(
        smarter_private.reliability_owner_conversation(),
        (SELECT rs.system_sender_id FROM smarter_private.reliability_settings rs WHERE rs.id),
        md5('owner-all-clear:' || p.id::text)::uuid,
        left(E'ALL CLEAR\n' || v_said || E'\nOpen: https://smarter.poker' || v_url, 2000),
        'text',
        jsonb_build_object('kind', 'owner_all_clear', 'alert_kind', p.kind, 'alert', p.alertname, 'inbox_id', p.inbox_id,
                           'action_url', v_url, 'table_id', p.table_id, 'tournament_id', p.tournament_id));
      UPDATE smarter_private.ca_owner_pages x
         SET closed_at = v_now, ended_at = v_ended, all_clear_at = CASE WHEN x.id = p.id THEN v_now END
       WHERE x.kind = i.kind AND x.issue = i.issue AND x.closed_at IS NULL;
      v_sent := v_sent + 1;
    EXCEPTION WHEN OTHERS THEN
      IF SQLSTATE IN ('40P01', '40001', '55P03', '57014', '53300') THEN
        RAISE;
      END IF;
      -- Bell and Messenger are undone together and tried again next minute.
      v_failed := format('%s: %s', i.issue, SQLERRM);
      RAISE WARNING 'the all-clear for % was not sent: %', i.issue, SQLERRM;
    END;
  END LOOP;
  -- With nothing sent there is nothing to undo: the dispatcher counts the
  -- failure and raises its own alert after three in a row.
  IF v_failed IS NOT NULL AND v_sent = 0 THEN
    RAISE EXCEPTION 'no all-clear could be sent. %', v_failed;
  END IF;
  RETURN v_sent;
END;
$function$;
REVOKE ALL ON FUNCTION smarter_private.ca_owner_all_clear_tick() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.sp_ca_minute_watch_dispatcher(p_dry_run boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'smarter_private'
 SET statement_timeout TO '55s'
 SET lock_timeout TO '2s'
AS $function$
DECLARE
  v_minute integer := EXTRACT(MINUTE FROM clock_timestamp())::integer;
  v_local_time time := (clock_timestamp() AT TIME ZONE 'America/Chicago')::time;
  v_prime_time boolean := (v_local_time BETWEEN time '19:45' AND time '22:30');
  v_ran integer := 0;
  v_errors integer := 0;
  v_last_err text;
  v_missing text[] := ARRAY[]::text[];
  v_sig text;
  v_t0 timestamptz;
  v_dur_ms integer;
  v_watch_err text;
  v_is_transient boolean := false;
  v_consec integer;
  v_expected_sigs constant text[] := ARRAY[
    'public.fn_ca_bound_outside_snapshots(interval)',
    'public.fn_ca_engine_crash_watch_selfcheck()',
    'public.fn_ca_hetzner_network_watch(timestamp with time zone)',
    'public.fn_ca_operator_floor_hold_watchdog()',
    'smarter_private.settle_due_owner_wallet_claims(integer)',
    'public.fn_lightning_alert_sweep(timestamp with time zone)',
    'public.fn_run_due_managed_game_schedules(integer)',
    'public.fn_ca_post_commit_lag_watch()',
    'public.fn_reconcile_tournament_denormals()',
    'smarter_private.reliability_tick(timestamp with time zone)',
    'public.check_upcoming_tournament_pushes()',
    'public.fn_ca_bust_backlog_page(integer)',
    'smarter_private.fn_horse_presence_tick()',
    'smarter_private.reliability_runbooks_run(timestamp with time zone,boolean,uuid)',
    'public.fn_prune_bus_event_log(integer)',
    'public.fn_ca_prune_archived_alert_mirrors(interval,integer)',
    'smarter_private.ca_owner_all_clear_tick()'
  ];
  v_step record;
BEGIN
  IF COALESCE(p_dry_run, false) THEN
    FOREACH v_sig IN ARRAY v_expected_sigs LOOP
      IF to_regprocedure(v_sig) IS NULL THEN
        v_missing := array_append(v_missing, v_sig);
      END IF;
    END LOOP;
    RETURN jsonb_build_object(
      'dry_run', true,
      'minute', v_minute,
      'ran', 0,
      'errors', COALESCE(array_length(v_missing, 1), 0),
      'missing_count', COALESCE(array_length(v_missing, 1), 0),
      'missing', to_jsonb(v_missing)
    );
  END IF;

  FOR v_step IN
    SELECT * FROM (VALUES
      ('ca-bound-outside-snapshots-1m', 'public.fn_ca_bound_outside_snapshots(interval)', true, 'SELECT public.fn_ca_bound_outside_snapshots()', 'ca-bound-outside-snapshots-1m', '5s'),
      ('ca-engine-crash-watch-selfcheck', 'public.fn_ca_engine_crash_watch_selfcheck()', true, 'SELECT public.fn_ca_engine_crash_watch_selfcheck()', NULL, '5s'),
      ('ca-hetzner-network-watch-1m', 'public.fn_ca_hetzner_network_watch(timestamp with time zone)', true, 'SELECT public.fn_ca_hetzner_network_watch()', NULL, '5s'),
      ('ca-operator-floor-hold-watchdog-1m', 'public.fn_ca_operator_floor_hold_watchdog()', true, 'SELECT public.fn_ca_operator_floor_hold_watchdog()', NULL, '5s'),
      ('ca-settle-outstanding-owner-wallet-claims', 'smarter_private.settle_due_owner_wallet_claims(integer)', true, 'SELECT smarter_private.settle_due_owner_wallet_claims(50)', NULL, '5s'),
      ('lightning-alert-sweep-1m', 'public.fn_lightning_alert_sweep(timestamp with time zone)', true, 'SELECT public.fn_lightning_alert_sweep()', 'lightning-alert-sweep-1m:cron', '5s'),
      ('managed-game-schedules-minute', 'public.fn_run_due_managed_game_schedules(integer)', true, 'SELECT public.fn_run_due_managed_game_schedules(50)', NULL, '5s'),
      ('post-commit-lag-watch-1m', 'public.fn_ca_post_commit_lag_watch()', true, 'SELECT public.fn_ca_post_commit_lag_watch()', NULL, '5s'),
      ('reconcile-tournament-denormals', 'public.fn_reconcile_tournament_denormals()', true, 'SELECT public.fn_reconcile_tournament_denormals()', 'reconcile-tournament-denormals', '5s'),
      ('reliability-controller-tick', 'smarter_private.reliability_tick(timestamp with time zone)', true, 'SELECT smarter_private.reliability_tick()', 'reliability-controller-tick:job', '8s'),
      ('sp_upcoming_tournament_pushes', 'public.check_upcoming_tournament_pushes()', true, 'SELECT public.check_upcoming_tournament_pushes()', NULL, '5s'),
      ('ca-owner-all-clear-1m', 'smarter_private.ca_owner_all_clear_tick()', true, 'SELECT smarter_private.ca_owner_all_clear_tick()', NULL, '5s'),
      ('ca-bust-backlog-page-2m', 'public.fn_ca_bust_backlog_page(integer)', (v_minute % 2) = 1, 'SELECT public.fn_ca_bust_backlog_page(4)', NULL, '5s'),
      ('horse-presence-heartbeat', 'smarter_private.fn_horse_presence_tick()', (v_minute % 2) = 1, 'SELECT smarter_private.fn_horse_presence_tick()', NULL, '5s'),
      ('reliability-controller-runbooks', 'smarter_private.reliability_runbooks_run(timestamp with time zone,boolean,uuid)', (v_minute % 2) = 0, 'SELECT smarter_private.reliability_runbooks_run()', NULL, '5s'),
      ('fn_prune_bus_event_log', 'public.fn_prune_bus_event_log(integer)', (v_minute % 5) = 2 AND NOT v_prime_time, 'SELECT public.fn_prune_bus_event_log(5000)', NULL, '5s'),
      ('fn_ca_prune_archived_alert_mirrors', 'public.fn_ca_prune_archived_alert_mirrors(interval,integer)', (v_minute % 15) = 7 AND NOT v_prime_time, 'SELECT public.fn_ca_prune_archived_alert_mirrors(interval ''30 days'', 150)', NULL, '5s')
    ) AS t(watch_name, sig, should_run, sql_cmd, lock_key, step_timeout)
  LOOP
    CONTINUE WHEN NOT v_step.should_run;

    IF to_regprocedure(v_step.sig) IS NULL THEN
      v_missing := array_append(v_missing, v_step.sig);
      v_errors := v_errors + 1;
      v_watch_err := 'missing: ' || v_step.sig;
      v_last_err := v_watch_err;
      INSERT INTO smarter_private.dispatcher_step_telemetry (
        watch_name, signature, last_ran_at, last_error, consecutive_errors, updated_at
      )
      VALUES (v_step.watch_name, v_step.sig, clock_timestamp(), v_watch_err, 1, clock_timestamp())
      ON CONFLICT (watch_name) DO UPDATE
         SET signature = EXCLUDED.signature,
             last_ran_at = EXCLUDED.last_ran_at,
             last_error = EXCLUDED.last_error,
             consecutive_errors = smarter_private.dispatcher_step_telemetry.consecutive_errors + 1,
             updated_at = EXCLUDED.updated_at;
      CONTINUE;
    END IF;

    v_t0 := clock_timestamp();
    v_watch_err := NULL;
    v_is_transient := false;
    BEGIN
      PERFORM set_config('statement_timeout', v_step.step_timeout, true);
      IF v_step.lock_key IS NULL OR pg_try_advisory_xact_lock(hashtext(v_step.lock_key)) THEN
        EXECUTE v_step.sql_cmd;
        v_ran := v_ran + 1;
      END IF;
      PERFORM set_config('statement_timeout', '55s', true);
    EXCEPTION WHEN OTHERS THEN
      PERFORM set_config('statement_timeout', '55s', true);
      v_is_transient := SQLSTATE IN ('40P01', '40001', '55P03', '57014');
      v_errors := v_errors + 1;
      v_watch_err := v_step.watch_name || ': ' || SQLERRM;
      v_last_err := v_watch_err;
    END;

    v_dur_ms := GREATEST(0, floor(extract(epoch FROM (clock_timestamp() - v_t0)) * 1000)::integer);

    INSERT INTO smarter_private.dispatcher_step_telemetry (
      watch_name, signature, last_ran_at, last_ok_at, last_duration_ms, last_error, consecutive_errors, updated_at
    )
    VALUES (
      v_step.watch_name,
      v_step.sig,
      clock_timestamp(),
      CASE WHEN v_watch_err IS NULL THEN clock_timestamp() ELSE NULL END,
      v_dur_ms,
      v_watch_err,
      CASE WHEN v_watch_err IS NULL THEN 0 ELSE 1 END,
      clock_timestamp()
    )
    ON CONFLICT (watch_name) DO UPDATE
       SET signature = EXCLUDED.signature,
           last_ran_at = EXCLUDED.last_ran_at,
           last_ok_at = COALESCE(EXCLUDED.last_ok_at, smarter_private.dispatcher_step_telemetry.last_ok_at),
           last_duration_ms = EXCLUDED.last_duration_ms,
           last_error = EXCLUDED.last_error,
           consecutive_errors = CASE
             WHEN EXCLUDED.last_error IS NULL THEN 0
             ELSE smarter_private.dispatcher_step_telemetry.consecutive_errors + 1
           END,
           updated_at = EXCLUDED.updated_at
    RETURNING consecutive_errors INTO v_consec;

    IF v_watch_err IS NOT NULL AND NOT v_is_transient AND COALESCE(v_consec, 0) >= 3 THEN
      IF NOT EXISTS (
        SELECT 1
          FROM public.financial_alerts fa
         WHERE fa.source = 'sp_ca_minute_watch_dispatcher'
           AND NOT fa.resolved
           AND fa.context ->> 'watch_name' = v_step.watch_name
      ) THEN
        INSERT INTO public.financial_alerts (severity, source, message, context)
        VALUES (
          'critical',
          'sp_ca_minute_watch_dispatcher',
          'Multiplexed minute watch ' || v_step.watch_name || ' failed ' || v_consec || ' consecutive times: ' || left(v_watch_err, 200),
          jsonb_build_object(
            'watch_name', v_step.watch_name,
            'signature', v_step.sig,
            'consecutive_errors', v_consec,
            'last_error', left(v_watch_err, 300),
            'dedupe_key', 'minute-watch-error:' || v_step.watch_name
          )
        );
      END IF;
    ELSIF v_watch_err IS NULL THEN
      UPDATE public.financial_alerts fa
         SET resolved = true,
             resolved_at = clock_timestamp(),
             resolution = 'multiplexed watch ' || v_step.watch_name || ' succeeded cleanly'
       WHERE fa.source = 'sp_ca_minute_watch_dispatcher'
         AND NOT fa.resolved
         AND fa.context ->> 'watch_name' = v_step.watch_name;
    END IF;
  END LOOP;

  IF COALESCE(array_length(v_missing, 1), 0) > 0 THEN
    IF NOT EXISTS (
      SELECT 1
        FROM public.financial_alerts fa
       WHERE fa.source = 'sp_ca_minute_watch_dispatcher'
         AND NOT fa.resolved
         AND fa.context ->> 'kind' = 'missing_signature'
    ) THEN
      INSERT INTO public.financial_alerts (severity, source, message, context)
      VALUES (
        'critical',
        'sp_ca_minute_watch_dispatcher',
        'Multiplexed minute watch dispatcher skipped ' || array_length(v_missing, 1) || ' watch(es) due to missing pg_proc signature(s)',
        jsonb_build_object(
          'kind', 'missing_signature',
          'missing', to_jsonb(v_missing),
          'dedupe_key', 'minute-watch-missing-signature'
        )
      );
    END IF;
  ELSE
    UPDATE public.financial_alerts fa
       SET resolved = true,
           resolved_at = clock_timestamp(),
           resolution = 'all multiplexed watch signatures resolved cleanly'
     WHERE fa.source = 'sp_ca_minute_watch_dispatcher'
       AND NOT fa.resolved
       AND fa.context ->> 'kind' = 'missing_signature';
  END IF;

  RETURN jsonb_build_object(
    'dry_run', false,
    'minute', v_minute,
    'ran', v_ran,
    'errors', v_errors,
    'missing_count', COALESCE(array_length(v_missing, 1), 0),
    'missing', to_jsonb(v_missing),
    'last_error', v_last_err
  );
END;
$function$;
REVOKE ALL ON FUNCTION public.sp_ca_minute_watch_dispatcher(boolean) FROM PUBLIC, anon, authenticated;

-- @probe-for: smarter_private.ca_owner_all_clear_tick
-- @probe-for: public.sp_ca_minute_watch_dispatcher
-- A page about an alert that ended twenty minutes ago gets one message, and
-- only one. Everything unwinds.
DO $probe$
DECLARE
  v_id bigint;
  v_dry jsonb := public.sp_ca_minute_watch_dispatcher(true);
BEGIN
  IF (v_dry ->> 'missing_count')::integer <> 0 THEN
    RAISE EXCEPTION 'the minute dispatcher names a step that does not exist: %', v_dry;
  END IF;
  IF smarter_private.ca_owner_all_clear_tick() <> 0 THEN
    RAISE EXCEPTION 'an all-clear was sent about nothing';
  END IF;
  IF EXISTS (SELECT 1 FROM public.ca_incident_recipients r WHERE r.scope = 'platform' AND r.active AND r.senior AND r.user_id IS NOT NULL)
     AND EXISTS (SELECT 1 FROM smarter_private.reliability_settings rs WHERE rs.id AND rs.system_sender_id IS NOT NULL) THEN
    v_id := public.fn_record_operational_alert('alertmanager', 'probe-all-clear-20261231', 'TournamentRestartLoop', 'resolved', 'critical',
      jsonb_build_object('alert', jsonb_build_object('labels', jsonb_build_object('tournament_id', '00000000-0000-4000-8000-0000000fa11c')),
                         'resolved_at', clock_timestamp() - interval '20 minutes',
                         'target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca'));
    INSERT INTO smarter_private.ca_owner_pages (inbox_id, kind, alert_source, alertname, issue, subject_keys, headline, paged_at)
    VALUES (v_id, 'tournament_frozen', 'alertmanager', 'TournamentRestartLoop', 'tournament_frozen:00000000-0000-4000-8000-0000000fa11c',
            ARRAY['tournament_frozen:00000000-0000-4000-8000-0000000fa11c'], 'Tournament Is Frozen', clock_timestamp());
    IF smarter_private.ca_owner_all_clear_tick() <> 1 OR smarter_private.ca_owner_all_clear_tick() <> 0 THEN
      RAISE EXCEPTION 'a problem that ended was not said to be over exactly once';
    END IF;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

DO $post$
BEGIN
  IF md5(pg_get_functiondef('public.sp_ca_minute_watch_dispatcher(boolean)'::regprocedure)) IS DISTINCT FROM '97a316876319c7a8482a39f798be6b0e' THEN
    RAISE EXCEPTION 'OWNER_ALL_CLEAR_20261231: post-image mismatch: %', md5(pg_get_functiondef('public.sp_ca_minute_watch_dispatcher(boolean)'::regprocedure));
  END IF;
END $post$;

COMMIT;
