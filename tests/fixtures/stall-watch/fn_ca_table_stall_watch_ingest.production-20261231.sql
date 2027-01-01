CREATE OR REPLACE FUNCTION public.fn_ca_table_stall_watch_ingest(p_body text, p_now timestamp with time zone DEFAULT clock_timestamp(), p_threshold_ms bigint DEFAULT 60000)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_state smarter_private.ca_table_stall_watch_state%ROWTYPE;
  v_uptime numeric;
  v_instance text;
  v_active int;
  v_stalled_total int;
  v_samples int := 0;
  v_maint boolean;
  v_can_resolve boolean := true;
  v_note text := NULL;
  v_silent uuid[] := '{}'::uuid[];
  v_stalled_rows jsonb := '[]'::jsonb;
  v_has_watch_rows boolean := false;
  r record;
  v_facts jsonb;
  v_reason text;
  v_alert_id bigint;
  v_people boolean;
  v_summary text;
  v_stop record;
  v_maint_since timestamptz;
  v_last_thaw timestamptz;
  v_cnt_silent bigint := 0;
  v_cnt_stopped bigint := 0;
  v_cnt_people bigint := 0;
BEGIN
  SELECT * INTO v_state FROM smarter_private.ca_table_stall_watch_state WHERE singleton FOR UPDATE;
  IF p_body IS NULL OR position('poker_fleet_tables_stalled' IN p_body) = 0 THEN RETURN public.fn_ca_table_stall_watch_failed(p_now, 'metrics body missing the fleet gauges', NULL);
  END IF;
  IF NOT (
    regexp_like(p_body, E'\npoker_uptime_seconds [0-9]+(\\.[0-9]+)?(\n|$)')
    AND regexp_like(p_body, E'\npoker_engine_info\\{instance_id="[^"]+"')
    AND regexp_like(p_body, E'\npoker_active_tables [0-9]+(\n|$)')
    AND regexp_like(p_body, E'\npoker_fleet_tables_stalled [0-9]+(\n|$)')
    AND regexp_like(p_body, E'\npoker_maintenance_break_active [01](\n|$)')
    AND regexp_count(p_body, E'\npoker_uptime_seconds ') = 1
    AND regexp_count(p_body, E'\npoker_engine_info\\{') = 1
    AND regexp_count(p_body, E'\npoker_active_tables ') = 1
    AND regexp_count(p_body, E'\npoker_fleet_tables_stalled ') = 1
    AND regexp_count(p_body, E'\npoker_maintenance_break_active ') = 1
  ) THEN RETURN public.fn_ca_table_stall_watch_failed(p_now, 'metrics missing or ambiguous recovery witnesses', NULL);
  END IF;
  BEGIN
    v_uptime := (regexp_match(p_body, E'\npoker_uptime_seconds ([0-9.]+)'))[1]::numeric;
    v_instance := (regexp_match(p_body, E'\npoker_engine_info\\{instance_id="([^"]+)"'))[1];
    v_active := COALESCE((regexp_match(p_body, E'\npoker_active_tables ([0-9]+)'))[1]::int, 0);
    v_stalled_total := COALESCE((regexp_match(p_body, E'\npoker_fleet_tables_stalled ([0-9]+)'))[1]::int, 0);
    v_maint := COALESCE((regexp_match(p_body, E'\npoker_maintenance_break_active (\\d)'))[1] = '1', false);
  EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN RETURN public.fn_ca_table_stall_watch_failed(p_now, 'metrics contain an invalid recovery scalar', NULL);
  END;
  IF v_maint THEN UPDATE smarter_private.ca_table_stall_watch_state SET maint_since = COALESCE(maint_since, p_now) WHERE singleton RETURNING maint_since INTO v_maint_since;
    v_maint := p_now - v_maint_since < interval '12 minutes';
  ELSIF v_state.maint_since IS NOT NULL THEN UPDATE smarter_private.ca_table_stall_watch_state SET maint_since = NULL WHERE singleton AND maint_since IS NOT NULL;
  END IF;
  IF v_uptime IS NOT NULL AND v_state.last_uptime_s IS NOT NULL AND v_instance IS NOT DISTINCT FROM v_state.last_instance AND v_uptime = v_state.last_uptime_s THEN
    RETURN public.fn_ca_table_stall_watch_failed(p_now, 'stale metrics: engine uptime did not advance', NULL);
  END IF;
  SELECT count(*)::int, COALESCE(array_agg(d.tid ORDER BY d.tid) FILTER (WHERE d.ms >= p_threshold_ms), '{}'::uuid[]), COALESCE( jsonb_agg(
             jsonb_build_object('table_id', d.tid, 'ms', d.ms, 'paused', d.paused) ORDER BY d.tid ) FILTER (WHERE d.ms >= p_threshold_ms), '[]'::jsonb ) INTO v_samples, v_silent, v_stalled_rows FROM ( SELECT DISTINCT ON (tid) tid, ms, paused FROM (
          SELECT (regexp_match(m[1], 'table_id="([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})"'))[1]::uuid AS tid, m[2]::bigint AS ms, CASE WHEN m[1] ~ 'paused="1"' THEN true WHEN m[1] ~ 'paused="0"' THEN false END AS paused
            FROM regexp_matches(p_body, E'\npoker_table_ms_since_progress\\{([^}]*)\\} ([0-9]+)', 'g') m
        ) x WHERE tid IS NOT NULL ORDER BY tid ) d;
  IF v_stalled_total > v_samples THEN v_can_resolve := false; v_note := format('sample truncated (%s of %s)', v_samples, v_stalled_total);
  ELSIF v_active = 0 THEN v_can_resolve := false; v_note := 'engine reports no tables (standby or booting)';
  ELSIF v_uptime IS NOT NULL AND v_uptime < 120 THEN v_can_resolve := false; v_note := 'engine restarted under two minutes ago';
  END IF;
  IF v_maint THEN v_can_resolve := false;
    v_note := COALESCE(v_note, 'maintenance does not certify recovery');
  END IF;
  v_has_watch_rows := EXISTS (SELECT 1 FROM smarter_private.ca_table_stall_watch);
  IF v_has_watch_rows THEN WITH first_hand AS ( SELECT e.id AS episode_id, h.id, h.created_at, (e.payload->>'detected_at')::timestamptz AS detected_at FROM smarter_private.ca_table_stall_watch w
        JOIN public.operational_alert_events e ON e.id = w.alert_id CROSS JOIN LATERAL ( SELECT h.id, h.created_at FROM public.hand_history h
           WHERE h.table_id = w.table_id AND h.created_at <= p_now AND h.created_at > CASE WHEN pg_input_is_valid(e.payload->>'detected_at','timestamptz') THEN (e.payload->>'detected_at')::timestamptz END ORDER BY h.created_at, h.id LIMIT 1 ) h
       WHERE e.status = 'firing' AND NOT (e.payload ? 'first_progress_hand_id') ) UPDATE public.operational_alert_events e SET payload = e.payload || jsonb_build_object('first_progress_hand_id', f.id, 'first_progress_hand_at', f.created_at,
           'detection_to_first_hand_ms', extract(epoch FROM (f.created_at-f.detected_at))*1000) FROM first_hand f WHERE e.id = f.episode_id;
    IF v_can_resolve THEN FOR r IN SELECT w.*, progress.id AS progress_hand_id, progress.created_at AS progress_hand_at, previous.id AS previous_progress_hand_id, previous.created_at AS previous_progress_hand_at
          FROM smarter_private.ca_table_stall_watch w LEFT JOIN public.operational_alert_events episode ON episode.id = w.alert_id
          LEFT JOIN LATERAL ( SELECT h.id, h.created_at FROM public.hand_history h WHERE h.table_id = w.table_id AND h.created_at > CASE WHEN pg_input_is_valid(episode.payload->>'detected_at', 'timestamp with time zone')
                 THEN (episode.payload->>'detected_at')::timestamptz END AND h.created_at <= p_now ORDER BY h.created_at DESC, h.id DESC LIMIT 1
          ) progress ON w.alert_id IS NOT NULL LEFT JOIN LATERAL ( SELECT h.id, h.created_at FROM public.hand_history h WHERE h.table_id = w.table_id AND h.created_at > CASE
                 WHEN pg_input_is_valid(episode.payload->>'detected_at', 'timestamp with time zone') THEN (episode.payload->>'detected_at')::timestamptz END AND (h.created_at, h.id) < (progress.created_at, progress.id)
             ORDER BY h.created_at DESC, h.id DESC LIMIT 1 ) previous ON progress.id IS NOT NULL WHERE NOT (w.table_id = ANY (v_silent))
           AND (w.alert_id IS NULL OR (previous.id IS NOT NULL AND progress.created_at > p_now - make_interval(secs => p_threshold_ms / 1000.0)))
      LOOP IF r.alert_id IS NOT NULL THEN UPDATE public.operational_alert_events SET status = 'resolved', last_received_at = p_now,
                 payload = payload || jsonb_build_object('resolved_at', p_now, 'resolution', 'recorded dealing resumed; root cause unverified',
                             'root_cause_verified', false, 'previous_progress_hand_id', r.previous_progress_hand_id, 'previous_progress_hand_at', r.previous_progress_hand_at,
                             'progress_hand_id', r.progress_hand_id, 'progress_hand_at', r.progress_hand_at, 'stopped_for_seconds', round(extract(epoch FROM (p_now - r.first_seen_at)))) WHERE id = r.alert_id AND status = 'firing';
        END IF;
        DELETE FROM smarter_private.ca_table_stall_watch WHERE table_id = r.table_id;
      END LOOP;
    END IF;
    /* A TABLE WHOSE TOURNAMENT FINISHED RESOLVES ITS STALL (2026-11-17).
       It will never deal again, so the dealing-resumed path above cannot
       resolve it. */
    UPDATE public.operational_alert_events e SET status = 'resolved', last_received_at = p_now,
           payload = e.payload || jsonb_build_object('resolved_at', p_now, 'resolution', 'the table''s tournament finished; it will not deal again', 'root_cause_verified', false)
      FROM smarter_private.ca_table_stall_watch w JOIN public.tournaments t ON t.id = w.tournament_id WHERE e.id = w.alert_id AND e.status = 'firing' AND t.status IN ('COMPLETED', 'CANCELLED');
    DELETE FROM smarter_private.ca_table_stall_watch w USING public.tournaments t WHERE t.id = w.tournament_id AND t.status IN ('COMPLETED', 'CANCELLED');
  END IF;
  IF v_stalled_rows <> '[]'::jsonb THEN SELECT GREATEST( (SELECT max(l.break_ended_at) FROM public.engine_maintenance_break_log l
        WHERE l.break_started_at > p_now - interval '26 hours' AND l.break_ended_at <= p_now AND l.break_ended_at > p_now - interval '1 day'), (SELECT max(t.release_target_at) FROM public.engine_maintenance_thaws t WHERE t.contract_version = 3
          AND COALESCE((t.shifted->>'complete')::boolean, false) AND t.release_target_at > t.freeze_started_at
          AND t.release_target_at <= t.freeze_started_at + interval '12 minutes' AND t.release_target_at <= p_now AND t.release_target_at > p_now - interval '1 day') ) INTO v_last_thaw;
    FOR r IN SELECT (e->>'table_id')::uuid AS table_id, (e->>'ms')::bigint AS ms, (e->>'paused')::boolean AS paused FROM jsonb_array_elements(v_stalled_rows) AS e LOOP
      v_facts := public.fn_ca_table_stall_facts(r.table_id, v_silent, p_now) || jsonb_build_object('maintenance_thawed_at', v_last_thaw);
      v_reason := public.fn_ca_table_stall_decide(v_facts, r.ms, p_now, v_maint, r.paused);
      v_people := (v_facts->>'people_waiting')::boolean;
      INSERT INTO smarter_private.ca_table_stall_watch AS w (table_id, first_seen_at, last_seen_at, ms_since_progress, intended_reason, people_waiting, tournament_id)
      VALUES (r.table_id, p_now - make_interval(secs => r.ms / 1000.0), p_now, r.ms, v_reason, v_people, (v_facts->>'tournament_id')::uuid)
      ON CONFLICT (table_id) DO UPDATE SET last_seen_at = EXCLUDED.last_seen_at, ms_since_progress = EXCLUDED.ms_since_progress,
            intended_reason = EXCLUDED.intended_reason, people_waiting = EXCLUDED.people_waiting, tournament_id = EXCLUDED.tournament_id RETURNING w.alert_id INTO v_alert_id;
      IF v_reason IS NULL AND v_alert_id IS NULL THEN v_summary := CASE WHEN v_last_thaw IS NOT NULL AND p_now - make_interval(secs => r.ms / 1000.0) < v_last_thaw
          THEN format('%s has not dealt for %s seconds since the maintenance break ended%s.', COALESCE(NULLIF(v_facts->>'name', ''), 'A table'),
                      floor(extract(epoch FROM p_now - v_last_thaw))::bigint, CASE WHEN v_people THEN ' with a player waiting' ELSE '' END)
          ELSE format('%s has made no progress for %s seconds%s.', COALESCE(NULLIF(v_facts->>'name', ''), 'A table'), r.ms / 1000, CASE WHEN v_people THEN ' with a player waiting' ELSE '' END) END;
        INSERT INTO public.operational_alert_events (source, event_key, alertname, status, severity, payload)
        VALUES ('ca-stall-watch', format('table:%s:%s', r.table_id, floor(extract(epoch FROM p_now - make_interval(secs => r.ms / 1000.0)) / 10) * 10), 'TableStoppedDealing', 'firing', CASE WHEN v_people THEN 'critical' ELSE 'warning' END,
                jsonb_build_object('table_id', r.table_id, 'tournament_id', v_facts->'tournament_id', 'name', v_facts->'name',
                  'ms_since_progress', r.ms, 'people_waiting', v_people, 'threshold_ms', p_threshold_ms, 'detected_at', p_now, 'facts', v_facts,
                  'alert', jsonb_build_object('annotations', jsonb_build_object('summary', v_summary)))) ON CONFLICT (source, event_key) DO NOTHING RETURNING id INTO v_alert_id;
        IF v_alert_id IS NOT NULL THEN WITH predecessor AS ( SELECT e.id FROM public.operational_alert_events e WHERE e.source = 'ca-stall-watch' AND e.alertname = 'TableStoppedDealing'
               AND e.status = 'resolved' AND e.payload->>'table_id' = r.table_id::text AND e.id < v_alert_id ORDER BY e.id DESC LIMIT 1
          ), linked AS ( UPDATE public.operational_alert_events e SET payload = e.payload || jsonb_build_object('next_stall_alert_id', v_alert_id, 'next_stall_detected_at', p_now)
              FROM predecessor p WHERE e.id = p.id AND NOT (e.payload ? 'next_stall_alert_id') RETURNING e.id )
          UPDATE public.operational_alert_events e SET payload = e.payload || jsonb_build_object('previous_stall_alert_id', linked.id) FROM linked WHERE e.id = v_alert_id;
        END IF;
        UPDATE smarter_private.ca_table_stall_watch SET alert_id = v_alert_id, alerted_at = p_now WHERE table_id = r.table_id;
      ELSIF v_reason IS NOT NULL AND v_alert_id IS NOT NULL THEN UPDATE public.operational_alert_events SET payload = payload || jsonb_build_object('intended_wait_reason', v_reason,
                 'intended_wait_observed_at', p_now, 'root_cause_verified', false) WHERE id = v_alert_id AND status = 'firing' AND payload->>'intended_wait_reason' IS DISTINCT FROM v_reason;
      END IF;
    END LOOP;
  END IF;
  IF EXISTS ( SELECT 1 FROM smarter_private.tournament_abort_targets a WHERE a.settled_at IS NULL AND a.requested_at < p_now - interval '30 minutes' ) THEN
    SELECT count(DISTINCT a.tournament_id) AS events, min(a.requested_at) AS oldest, min(a.operation_id::text) AS op, count(DISTINCT tp.user_id) FILTER (WHERE tp.status IN ('playing','registered') AND NOT COALESCE(p.is_horse, false)) AS people
      INTO v_stop FROM smarter_private.tournament_abort_targets a LEFT JOIN public.tournament_players tp ON tp.tournament_id = a.tournament_id
      LEFT JOIN public.profiles p ON p.id = tp.user_id WHERE a.settled_at IS NULL AND a.requested_at < p_now - interval '30 minutes';
    IF v_stop.events > 0 THEN IF v_state.stop_alert_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.operational_alert_events e WHERE e.id = v_state.stop_alert_id AND e.status = 'firing') THEN
        INSERT INTO public.operational_alert_events (source, event_key, alertname, status, severity, payload) VALUES ('ca-stall-watch', format('stop:%s:%s', v_stop.op, floor(extract(epoch FROM v_stop.oldest))), 'TournamentStopNotSettled', 'firing',
                CASE WHEN v_stop.people > 0 THEN 'critical' ELSE 'warning' END, jsonb_build_object('events', v_stop.events, 'real_players_held', v_stop.people, 'oldest_requested_at', v_stop.oldest,
                  'operation_id', v_stop.op, 'detected_at', p_now, 'alert', jsonb_build_object('annotations', jsonb_build_object('summary',
                    format('%s stopped tournaments have not been settled or refunded for %s; %s real players are still held in them.', v_stop.events,
                           CASE WHEN p_now - v_stop.oldest >= interval '1 hour' THEN floor(extract(epoch FROM p_now - v_stop.oldest) / 3600) || ' hours' ELSE floor(extract(epoch FROM p_now - v_stop.oldest) / 60) || ' minutes' END, v_stop.people)))))
        ON CONFLICT (source, event_key) DO NOTHING RETURNING id INTO v_state.stop_alert_id;
        IF v_state.stop_alert_id IS NULL THEN SELECT e.id INTO v_state.stop_alert_id FROM public.operational_alert_events e WHERE e.source = 'ca-stall-watch' AND e.event_key = format('stop:%s:%s', v_stop.op, floor(extract(epoch FROM v_stop.oldest)));
        END IF;
      END IF;
    END IF;
  ELSIF v_state.stop_alert_id IS NOT NULL THEN UPDATE public.operational_alert_events SET status = 'resolved', last_received_at = p_now,
           payload = payload || jsonb_build_object('resolved_at', p_now, 'resolution', 'every stop target settled') WHERE id = v_state.stop_alert_id AND status = 'firing';
    v_state.stop_alert_id := NULL;
  END IF;
  IF v_state.blind_alert_id IS NOT NULL THEN UPDATE public.operational_alert_events SET status = 'resolved', last_received_at = p_now,
           payload = payload || jsonb_build_object('resolved_at', p_now) WHERE id = v_state.blind_alert_id AND status = 'firing';
  END IF;
  IF v_has_watch_rows OR v_stalled_rows <> '[]'::jsonb THEN SELECT count(*), count(*) FILTER (WHERE w.intended_reason IS NULL),
           count(*) FILTER (WHERE w.intended_reason IS NULL AND w.people_waiting) INTO v_cnt_silent, v_cnt_stopped, v_cnt_people FROM smarter_private.ca_table_stall_watch w;
  END IF;
  UPDATE smarter_private.ca_table_stall_watch_state SET last_run_at = p_now, last_ok_at = p_now, last_http_status = 200, last_error = NULL, first_failure_at = NULL, blind_alert_id = NULL,
         stop_alert_id = v_state.stop_alert_id, last_uptime_s = v_uptime, last_instance = v_instance, last_note = v_note, tables_silent = v_cnt_silent, tables_stopped = v_cnt_stopped, tables_with_people = v_cnt_people WHERE singleton;
  RETURN (SELECT to_jsonb(s) FROM smarter_private.ca_table_stall_watch_state s);
END;
$function$

