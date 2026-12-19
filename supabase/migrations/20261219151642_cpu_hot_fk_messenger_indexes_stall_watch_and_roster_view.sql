-- 20261219151642_cpu_hot_fk_messenger_indexes_stall_watch_and_roster_view.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch.
--
-- @replaces-md5: public.fn_ca_table_stall_watch_ingest(text,timestamp with time zone,bigint)=fa580774707221b318b38dfa97661a00
-- @replaces-md5: public.sp_ca_promo_profit_hourly_sweep(integer)=6a84a40026700d792f2bec9ba41970cd
-- @replaces-md5: public.fn_messenger_accounting_threads(uuid,uuid[])=3ecdd8b48da59dcdd0f552e5276acb21
-- @replaces-md5: public.is_club_admin(uuid)=54ee7a793d84f9053477e5aa694908ae
-- @live-proof: COALESCE((SELECT (SELECT count(*) FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND i.indisvalid AND i.indisready AND i.indislive AND c.relname IN ('idx_accounting_conversations_sender_conv','idx_accounting_conversations_recipient_conv','idx_social_messages_conv_live_newest','idx_union_clubs_club_id','idx_clubs_live_non_retired','idx_operational_alert_events_source_alert_last_received','idx_cash_games_lightning_cluster','idx_rake_records_tournament_id_fk','idx_tournaments_restart_source_id_fk','idx_tables_tournament_id_fk','idx_tournament_refund_entitlements_source_sat_fk','idx_chip_transactions_to_user_id_fk','idx_chip_transactions_from_user_id_fk','idx_action_audit_logs_target_user_id_fk')) = 14 AND (CASE WHEN to_regprocedure('public.fn_ca_table_stall_watch_ingest(text,timestamp with time zone,bigint)') IS NULL THEN false ELSE position('CREATE TEMP TABLE' IN pg_get_functiondef(to_regprocedure('public.fn_ca_table_stall_watch_ingest(text,timestamp with time zone,bigint)'))) = 0 AND position('v_stalled_rows' IN pg_get_functiondef(to_regprocedure('public.fn_ca_table_stall_watch_ingest(text,timestamp with time zone,bigint)'))) > 0 END) AND (CASE WHEN to_regprocedure('public.sp_ca_promo_profit_hourly_sweep(integer)') IS NULL THEN false ELSE position('sig_stale' IN pg_get_functiondef(to_regprocedure('public.sp_ca_promo_profit_hourly_sweep(integer)'))) > 0 END) AND (CASE WHEN to_regprocedure('public.fn_messenger_accounting_threads(uuid,uuid[])') IS NULL THEN false ELSE position('v_msg.invoice_id IS NOT NULL' IN pg_get_functiondef(to_regprocedure('public.fn_messenger_accounting_threads(uuid,uuid[])'))) > 0 END) AND COALESCE((SELECT provolatile = 's' FROM pg_proc WHERE oid = to_regprocedure('public.is_club_admin(uuid)')), false) AND NOT EXISTS (SELECT 1 FROM pg_policies p WHERE p.schemaname = 'public' AND (p.tablename, p.policyname) IN (('ca_stats_workspace_collection_hands','ca_stats_workspace_collection_hands_own'),('player_hud_funnel_events','player_hud_funnel_events_insert_own')) AND (COALESCE(p.qual, '') NOT ILIKE '%SELECT auth.uid()%' AND COALESCE(p.with_check, '') NOT ILIKE '%SELECT auth.uid()%')) AND COALESCE((SELECT COALESCE(c.reloptions, ARRAY[]::text[]) @> ARRAY['fillfactor=80'] FROM pg_class c WHERE c.oid = to_regclass('public.member_record_daily_facts')), false) AND COALESCE((SELECT COALESCE(c.reloptions, ARRAY[]::text[]) @> ARRAY['autovacuum_vacuum_insert_threshold=50000'] FROM pg_class c WHERE c.oid = to_regclass('public.ca_hand_facts')), false)), false)
--
-- SUPABASE CPU REDUCTION - ORDINARY ZERO-DOWNTIME WAVE (2026-12-19)
--
-- 1. Fourteen bounded-runtime concurrent indexes (all target tables <= 808,418
--    pages / <= 6.32 GB, well below the 1,500,000-page ordinary concurrent limit):
--      * idx_accounting_conversations_sender_conv and
--        idx_accounting_conversations_recipient_conv on
--        public.accounting_conversations (130 pages): eliminates 235,241
--        sequential scans (2.11B tuples) from World Hub Messenger and covers
--        sender_id/recipient_id FKs to public.profiles.
--      * idx_social_messages_conv_live_newest on public.social_messages
--        (8,853 pages): allows fn_messenger_accounting_threads to walk
--        (conversation_id, created_at DESC, id DESC) directly without sorting
--        every message of long accounting threads.
--      * idx_union_clubs_club_id (1 page) and idx_clubs_live_non_retired (<5
--        pages): eliminates 97.58M sequential scans on union_clubs and skips
--        retired certification clubs inside tournament_players_public InitPlans.
--      * idx_operational_alert_events_source_alert_last_received (80,665 pages)
--        and idx_cash_games_lightning_cluster (752 pages): eliminates 474.8 ms
--        operational_alert_events FOR UPDATE scans and cash_games seq scans.
--      * Seven unpredicated child FK indexes covering parent DELETE checks on
--        public.tournaments and public.profiles during certification cleanup
--        (rake_records.tournament_id, tournaments.restart_source_id,
--        tables.tournament_id, tournament_refund_entitlements.source_satellite_id,
--        chip_transactions.to_user_id, chip_transactions.from_user_id,
--        action_audit_logs.target_user_id), eliminating 1.61 TB (201M blocks)
--        of sequential heap scans in fn_ca_retire_welcome_certification_club.
--
-- 2. Replace CREATE TEMP TABLE IF NOT EXISTS stall_sample ... ON COMMIT DROP
--    (8,640 catalog DDLs/day, 2.74% of total DB CPU) inside
--    public.fn_ca_table_stall_watch_ingest with an in-memory jsonb sample array
--    sorted deterministically by table_id, preserving all v3 maintenance thaw
--    and recovery invariants byte-for-byte.
--
-- 3. Deduplicate fn_ca_promo_fee_state_signature(a.club_id, a.user_id) inside
--    PROCEDURE public.sp_ca_promo_profit_hourly_sweep via short-circuiting
--    CROSS JOIN LATERAL (sig_stale) so it runs at most once per account instead
--    of twice (WHERE + ORDER BY), keeping proconfig NULL for COMMIT safety.
--
-- 4. Eliminate redundant per-message accounting_invoice_deliveries subqueries
--    in public.fn_messenger_accounting_threads (#2 overall DB CPU consumer) by
--    reusing the unique LEFT JOIN delivery row d.invoice_id and walking
--    idx_social_messages_conv_live_newest in exact index order.
--
-- 5. Mark public.is_club_admin(uuid) STABLE with hoisted (SELECT auth.uid())
--    and upgrade the final 2 bare-auth.uid() RLS policies in public
--    (ca_stats_workspace_collection_hands_own, player_hud_funnel_events_insert_own)
--    to InitPlan (SELECT auth.uid()).
--
-- 6. Tune SHARE UPDATE EXCLUSIVE fillfactor=80 on the 6 low-HOT high-update
--    rollup tables (member_record_daily_facts, horse_exact_profiles,
--    horse_exploit_profiles, horse_mind_stats, horse_mind_stats_scoped,
--    profiles) and raise ca_hand_facts autovacuum_vacuum_insert_threshold from
--    5,000 to 50,000 (~306 -> ~30 autovacuums/day).

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_accounting_conversations_sender_conv
  ON public.accounting_conversations (sender_id, conversation_id)
  INCLUDE (scope_id, recipient_id, last_discussion_at);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_accounting_conversations_recipient_conv
  ON public.accounting_conversations (recipient_id, conversation_id)
  INCLUDE (scope_id, sender_id, last_discussion_at);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_social_messages_conv_live_newest
  ON public.social_messages (conversation_id, created_at DESC, id DESC)
  WHERE COALESCE(is_deleted, false) = false;

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_union_clubs_club_id
  ON public.union_clubs (club_id)
  INCLUDE (union_id);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_clubs_live_non_retired
  ON public.clubs (id)
  INCLUDE (asset, is_platform, union_id, is_union, owner_id)
  WHERE lifecycle_status IS DISTINCT FROM 'retired';

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_operational_alert_events_source_alert_last_received
  ON public.operational_alert_events (source, alertname, last_received_at DESC, id DESC);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_cash_games_lightning_cluster
  ON public.cash_games (lightning_enabled, cluster_mode, id);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_rake_records_tournament_id_fk
  ON public.rake_records (tournament_id);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_tournaments_restart_source_id_fk
  ON public.tournaments (restart_source_id);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_tables_tournament_id_fk
  ON public.tables (tournament_id);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_tournament_refund_entitlements_source_sat_fk
  ON public.tournament_refund_entitlements (source_satellite_id);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_chip_transactions_to_user_id_fk
  ON public.chip_transactions (to_user_id);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_chip_transactions_from_user_id_fk
  ON public.chip_transactions (from_user_id);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_action_audit_logs_target_user_id_fk
  ON public.action_audit_logs (target_user_id);

BEGIN;

SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

-- ---------------------------------------------------------------------------
-- PART 1: Verify all 14 concurrent indexes are valid, ready, and live
-- ---------------------------------------------------------------------------
DO $verify_cpu_indexes$
DECLARE
  v_idx text;
  v_ok boolean;
  v_indexes text[] := ARRAY[
    'idx_accounting_conversations_sender_conv',
    'idx_accounting_conversations_recipient_conv',
    'idx_social_messages_conv_live_newest',
    'idx_union_clubs_club_id',
    'idx_clubs_live_non_retired',
    'idx_operational_alert_events_source_alert_last_received',
    'idx_cash_games_lightning_cluster',
    'idx_rake_records_tournament_id_fk',
    'idx_tournaments_restart_source_id_fk',
    'idx_tables_tournament_id_fk',
    'idx_tournament_refund_entitlements_source_sat_fk',
    'idx_chip_transactions_to_user_id_fk',
    'idx_chip_transactions_from_user_id_fk',
    'idx_action_audit_logs_target_user_id_fk'
  ];
BEGIN
  FOREACH v_idx IN ARRAY v_indexes LOOP
    SELECT (i.indisvalid AND i.indisready AND i.indislive)
      INTO v_ok
      FROM pg_index i
      JOIN pg_class c ON c.oid = i.indexrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public'
       AND c.relname = v_idx;

    IF v_ok IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'cpu wave concurrent index % missing or invalid', v_idx
        USING ERRCODE = '55000';
    END IF;
  END LOOP;
END $verify_cpu_indexes$;

-- ---------------------------------------------------------------------------
-- PART 2: Eliminate 8,640/day CREATE TEMP TABLE catalog DDLs in stall watch
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_ca_table_stall_watch_ingest(
  p_body text,
  p_now timestamp with time zone DEFAULT clock_timestamp(),
  p_threshold_ms bigint DEFAULT 60000
)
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
  r record;
  v_facts jsonb;
  v_reason text;
  v_alert_id bigint;
  v_people boolean;
  v_summary text;
  v_stop record;
  v_maint_since timestamptz;
  v_last_thaw timestamptz;
BEGIN
  SELECT * INTO v_state FROM smarter_private.ca_table_stall_watch_state WHERE singleton FOR UPDATE;
  IF p_body IS NULL OR position('poker_fleet_tables_stalled' IN p_body) = 0 THEN
    RETURN public.fn_ca_table_stall_watch_failed(p_now, 'metrics body missing the fleet gauges', NULL);
  END IF;
  -- Recovery requires complete, unambiguous telemetry, never null-as-healthy.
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
  ) THEN
    RETURN public.fn_ca_table_stall_watch_failed(p_now, 'metrics missing or ambiguous recovery witnesses', NULL);
  END IF;
  BEGIN
    v_uptime := (regexp_match(p_body, E'\npoker_uptime_seconds ([0-9.]+)'))[1]::numeric;
    v_instance := (regexp_match(p_body, E'\npoker_engine_info\\{instance_id="([^"]+)"'))[1];
    v_active := COALESCE((regexp_match(p_body, E'\npoker_active_tables ([0-9]+)'))[1]::int, 0);
    v_stalled_total := COALESCE((regexp_match(p_body, E'\npoker_fleet_tables_stalled ([0-9]+)'))[1]::int, 0);
    v_maint := COALESCE((regexp_match(p_body, E'\npoker_maintenance_break_active (\\d)'))[1] = '1', false);
  EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN
    RETURN public.fn_ca_table_stall_watch_failed(p_now, 'metrics contain an invalid recovery scalar', NULL);
  END;

  -- 2026-10-31: a maintenance or recovery break is by design only inside its
  -- bound (5-minute break plus last-hand lead and resume spread).
  IF v_maint THEN
    UPDATE smarter_private.ca_table_stall_watch_state SET maint_since = COALESCE(maint_since, p_now)
     WHERE singleton RETURNING maint_since INTO v_maint_since;
    v_maint := p_now - v_maint_since < interval '12 minutes';
  ELSE
    UPDATE smarter_private.ca_table_stall_watch_state SET maint_since = NULL WHERE singleton AND maint_since IS NOT NULL;
  END IF;
  IF v_uptime IS NOT NULL AND v_state.last_uptime_s IS NOT NULL AND v_instance IS NOT DISTINCT FROM v_state.last_instance
     AND v_uptime = v_state.last_uptime_s THEN
    RETURN public.fn_ca_table_stall_watch_failed(p_now, 'stale metrics: engine uptime did not advance', NULL);
  END IF;

  -- Pure in-memory sample aggregation (2026-12-19): replaces temporary catalog
  -- table churn so 10-second scrapes never touch pg_class or pg_attribute.
  SELECT count(*)::int,
         COALESCE(array_agg(d.tid ORDER BY d.tid) FILTER (WHERE d.ms >= p_threshold_ms), '{}'::uuid[]),
         COALESCE(
           jsonb_agg(
             jsonb_build_object('table_id', d.tid, 'ms', d.ms, 'paused', d.paused)
             ORDER BY d.tid
           ) FILTER (WHERE d.ms >= p_threshold_ms),
           '[]'::jsonb
         )
    INTO v_samples, v_silent, v_stalled_rows
    FROM (
      SELECT DISTINCT ON (tid) tid, ms, paused
        FROM (
          SELECT (regexp_match(m[1], 'table_id="([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})"'))[1]::uuid AS tid,
                 m[2]::bigint AS ms,
                 CASE WHEN m[1] ~ 'paused="1"' THEN true WHEN m[1] ~ 'paused="0"' THEN false END AS paused
            FROM regexp_matches(p_body, E'\npoker_table_ms_since_progress\\{([^}]*)\\} ([0-9]+)', 'g') m
        ) x
       WHERE tid IS NOT NULL
       ORDER BY tid
    ) d;

  IF v_stalled_total > v_samples THEN v_can_resolve := false; v_note := format('sample truncated (%s of %s)', v_samples, v_stalled_total);
  ELSIF v_active = 0 THEN v_can_resolve := false; v_note := 'engine reports no tables (standby or booting)';
  ELSIF v_uptime IS NOT NULL AND v_uptime < 120 THEN v_can_resolve := false; v_note := 'engine restarted under two minutes ago';
  END IF;
  IF v_maint THEN
    v_can_resolve := false;
    v_note := COALESCE(v_note, 'maintenance does not certify recovery');
  END IF;

  -- Watch rows bound the work. The first durable hand is useful even when
  -- only one hand returned and sustained recovery cannot yet be proved.
  WITH first_hand AS (
    SELECT e.id AS episode_id, h.id, h.created_at,
           (e.payload->>'detected_at')::timestamptz AS detected_at
      FROM smarter_private.ca_table_stall_watch w
      JOIN public.operational_alert_events e ON e.id = w.alert_id
      CROSS JOIN LATERAL (
        SELECT h.id, h.created_at FROM public.hand_history h
         WHERE h.table_id = w.table_id AND h.created_at <= p_now
           AND h.created_at > CASE WHEN pg_input_is_valid(e.payload->>'detected_at','timestamptz')
                                   THEN (e.payload->>'detected_at')::timestamptz END
         ORDER BY h.created_at, h.id LIMIT 1
      ) h
     WHERE e.status = 'firing' AND NOT (e.payload ? 'first_progress_hand_id')
  )
  UPDATE public.operational_alert_events e
     SET payload = e.payload || jsonb_build_object('first_progress_hand_id', f.id,
         'first_progress_hand_at', f.created_at,
         'detection_to_first_hand_ms', extract(epoch FROM (f.created_at-f.detected_at))*1000)
    FROM first_hand f WHERE e.id = f.episode_id;

  IF v_can_resolve THEN
    FOR r IN
      SELECT w.*, progress.id AS progress_hand_id, progress.created_at AS progress_hand_at,
             previous.id AS previous_progress_hand_id, previous.created_at AS previous_progress_hand_at
        FROM smarter_private.ca_table_stall_watch w
        LEFT JOIN public.operational_alert_events episode ON episode.id = w.alert_id
        LEFT JOIN LATERAL (
          SELECT h.id, h.created_at FROM public.hand_history h
           WHERE h.table_id = w.table_id
             AND h.created_at > CASE
               WHEN pg_input_is_valid(episode.payload->>'detected_at', 'timestamp with time zone')
               THEN (episode.payload->>'detected_at')::timestamptz END
             AND h.created_at <= p_now
           ORDER BY h.created_at DESC, h.id DESC LIMIT 1
        ) progress ON w.alert_id IS NOT NULL
        LEFT JOIN LATERAL (
          SELECT h.id, h.created_at FROM public.hand_history h
           WHERE h.table_id = w.table_id
             AND h.created_at > CASE
               WHEN pg_input_is_valid(episode.payload->>'detected_at', 'timestamp with time zone')
               THEN (episode.payload->>'detected_at')::timestamptz END
             AND (h.created_at, h.id) < (progress.created_at, progress.id)
           ORDER BY h.created_at DESC, h.id DESC LIMIT 1
        ) previous ON progress.id IS NOT NULL
       WHERE NOT (w.table_id = ANY (v_silent))
         AND (w.alert_id IS NULL OR (previous.id IS NOT NULL
           AND progress.created_at > p_now - make_interval(secs => p_threshold_ms / 1000.0)))
    LOOP
      IF r.alert_id IS NOT NULL THEN
        UPDATE public.operational_alert_events SET status = 'resolved', last_received_at = p_now,
               payload = payload || jsonb_build_object('resolved_at', p_now, 'resolution', 'recorded dealing resumed; root cause unverified',
                           'root_cause_verified', false,
                           'previous_progress_hand_id', r.previous_progress_hand_id,
                           'previous_progress_hand_at', r.previous_progress_hand_at,
                           'progress_hand_id', r.progress_hand_id, 'progress_hand_at', r.progress_hand_at,
                           'stopped_for_seconds', round(extract(epoch FROM (p_now - r.first_seen_at))))
         WHERE id = r.alert_id AND status = 'firing';
      END IF;
      DELETE FROM smarter_private.ca_table_stall_watch WHERE table_id = r.table_id;
    END LOOP;
  END IF;

  /* A TABLE WHOSE TOURNAMENT FINISHED RESOLVES ITS STALL (2026-11-17).
     It will never deal again, so the dealing-resumed path above cannot
     resolve it. */
  UPDATE public.operational_alert_events e
     SET status = 'resolved', last_received_at = p_now,
         payload = e.payload || jsonb_build_object('resolved_at', p_now, 'resolution', 'the table''s tournament finished; it will not deal again', 'root_cause_verified', false)
    FROM smarter_private.ca_table_stall_watch w
    JOIN public.tournaments t ON t.id = w.tournament_id
   WHERE e.id = w.alert_id AND e.status = 'firing' AND t.status IN ('COMPLETED', 'CANCELLED');
  DELETE FROM smarter_private.ca_table_stall_watch w
   USING public.tournaments t
   WHERE t.id = w.tournament_id AND t.status IN ('COMPLETED', 'CANCELLED');

  -- The latest completed maintenance break (20261107032642, 20261124041800).
  -- Include bounded complete v3 engine_maintenance_thaws.release_target_at so a
  -- post-thaw scrape before engine_maintenance_break_log commits still observes
  -- the certified thaw boundary without weakening the 60s stall catch.
  SELECT GREATEST(
    (SELECT max(l.break_ended_at) FROM public.engine_maintenance_break_log l
      WHERE l.break_ended_at <= p_now AND l.break_ended_at > p_now - interval '1 day'),
    (SELECT max(t.release_target_at) FROM public.engine_maintenance_thaws t
      WHERE t.contract_version = 3
        AND COALESCE((t.shifted->>'complete')::boolean, false)
        AND t.freeze_started_at IS NOT NULL
        AND t.release_target_at > t.freeze_started_at
        AND t.release_target_at <= t.freeze_started_at + interval '12 minutes'
        AND t.release_target_at <= p_now
        AND t.release_target_at > p_now - interval '1 day')
  ) INTO v_last_thaw;

  FOR r IN
    SELECT (e->>'table_id')::uuid AS table_id,
           (e->>'ms')::bigint AS ms,
           (e->>'paused')::boolean AS paused
      FROM jsonb_array_elements(v_stalled_rows) AS e
  LOOP
    v_facts := public.fn_ca_table_stall_facts(r.table_id, v_silent, p_now) || jsonb_build_object('maintenance_thawed_at', v_last_thaw);
    v_reason := public.fn_ca_table_stall_decide(v_facts, r.ms, p_now, v_maint, r.paused);
    v_people := (v_facts->>'people_waiting')::boolean;
    INSERT INTO smarter_private.ca_table_stall_watch AS w (table_id, first_seen_at, last_seen_at, ms_since_progress, intended_reason, people_waiting, tournament_id)
    VALUES (r.table_id, p_now - make_interval(secs => r.ms / 1000.0), p_now, r.ms, v_reason, v_people, (v_facts->>'tournament_id')::uuid)
    ON CONFLICT (table_id) DO UPDATE SET last_seen_at = EXCLUDED.last_seen_at, ms_since_progress = EXCLUDED.ms_since_progress,
          intended_reason = EXCLUDED.intended_reason, people_waiting = EXCLUDED.people_waiting, tournament_id = EXCLUDED.tournament_id
    RETURNING w.alert_id INTO v_alert_id;
    IF v_reason IS NULL AND v_alert_id IS NULL THEN
      v_summary := CASE WHEN v_last_thaw IS NOT NULL AND p_now - make_interval(secs => r.ms / 1000.0) < v_last_thaw
        THEN format('%s has not dealt for %s seconds since the maintenance break ended%s.', COALESCE(NULLIF(v_facts->>'name', ''), 'A table'),
                    floor(extract(epoch FROM p_now - v_last_thaw))::bigint, CASE WHEN v_people THEN ' with a player waiting' ELSE '' END)
        ELSE format('%s has made no progress for %s seconds%s.', COALESCE(NULLIF(v_facts->>'name', ''), 'A table'), r.ms / 1000,
                    CASE WHEN v_people THEN ' with a player waiting' ELSE '' END) END;
      INSERT INTO public.operational_alert_events (source, event_key, alertname, status, severity, payload)
      VALUES ('ca-stall-watch', format('table:%s:%s', r.table_id, floor(extract(epoch FROM p_now - make_interval(secs => r.ms / 1000.0)) / 10) * 10),
              'TableStoppedDealing', 'firing', CASE WHEN v_people THEN 'critical' ELSE 'warning' END,
              jsonb_build_object('table_id', r.table_id, 'tournament_id', v_facts->'tournament_id', 'name', v_facts->'name',
                'ms_since_progress', r.ms, 'people_waiting', v_people, 'threshold_ms', p_threshold_ms, 'detected_at', p_now, 'facts', v_facts,
                'alert', jsonb_build_object('annotations', jsonb_build_object('summary', v_summary))))
      ON CONFLICT (source, event_key) DO NOTHING RETURNING id INTO v_alert_id;

      IF v_alert_id IS NOT NULL THEN
        -- Link adjacent episodes once, within the transaction opening the new one.
        WITH predecessor AS (
          SELECT e.id FROM public.operational_alert_events e
           WHERE e.source = 'ca-stall-watch' AND e.alertname = 'TableStoppedDealing'
             AND e.status = 'resolved' AND e.payload->>'table_id' = r.table_id::text
             AND e.id < v_alert_id ORDER BY e.id DESC LIMIT 1
        ), linked AS (
          UPDATE public.operational_alert_events e SET payload = e.payload ||
             jsonb_build_object('next_stall_alert_id', v_alert_id, 'next_stall_detected_at', p_now)
            FROM predecessor p WHERE e.id = p.id AND NOT (e.payload ? 'next_stall_alert_id')
          RETURNING e.id
        )
        UPDATE public.operational_alert_events e SET payload = e.payload ||
             jsonb_build_object('previous_stall_alert_id', linked.id)
          FROM linked WHERE e.id = v_alert_id;
      END IF;
      UPDATE smarter_private.ca_table_stall_watch SET alert_id = v_alert_id, alerted_at = p_now WHERE table_id = r.table_id;
    ELSIF v_reason IS NOT NULL AND v_alert_id IS NOT NULL THEN
      UPDATE public.operational_alert_events
         SET payload = payload || jsonb_build_object('intended_wait_reason', v_reason,
               'intended_wait_observed_at', p_now, 'root_cause_verified', false)
       WHERE id = v_alert_id AND status = 'firing'
         AND payload->>'intended_wait_reason' IS DISTINCT FROM v_reason;
    END IF;
  END LOOP;

  SELECT count(DISTINCT a.tournament_id) AS events, min(a.requested_at) AS oldest, min(a.operation_id::text) AS op,
         count(DISTINCT tp.user_id) FILTER (WHERE tp.status IN ('playing','registered') AND NOT COALESCE(p.is_horse, false)) AS people
    INTO v_stop
    FROM smarter_private.tournament_abort_targets a
    LEFT JOIN public.tournament_players tp ON tp.tournament_id = a.tournament_id
    LEFT JOIN public.profiles p ON p.id = tp.user_id
   WHERE a.settled_at IS NULL AND a.requested_at < p_now - interval '30 minutes';
  IF v_stop.events > 0 THEN
    IF v_state.stop_alert_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.operational_alert_events e WHERE e.id = v_state.stop_alert_id AND e.status = 'firing') THEN
      INSERT INTO public.operational_alert_events (source, event_key, alertname, status, severity, payload)
      VALUES ('ca-stall-watch', format('stop:%s:%s', v_stop.op, floor(extract(epoch FROM v_stop.oldest))), 'TournamentStopNotSettled', 'firing',
              CASE WHEN v_stop.people > 0 THEN 'critical' ELSE 'warning' END,
              jsonb_build_object('events', v_stop.events, 'real_players_held', v_stop.people, 'oldest_requested_at', v_stop.oldest,
                'operation_id', v_stop.op, 'detected_at', p_now,
                'alert', jsonb_build_object('annotations', jsonb_build_object('summary',
                  format('%s stopped tournaments have not been settled or refunded for %s; %s real players are still held in them.',
                         v_stop.events,
                         CASE WHEN p_now - v_stop.oldest >= interval '1 hour' THEN floor(extract(epoch FROM p_now - v_stop.oldest) / 3600) || ' hours'
                              ELSE floor(extract(epoch FROM p_now - v_stop.oldest) / 60) || ' minutes' END, v_stop.people)))))
      ON CONFLICT (source, event_key) DO NOTHING RETURNING id INTO v_state.stop_alert_id;
      IF v_state.stop_alert_id IS NULL THEN
        SELECT e.id INTO v_state.stop_alert_id FROM public.operational_alert_events e
         WHERE e.source = 'ca-stall-watch' AND e.event_key = format('stop:%s:%s', v_stop.op, floor(extract(epoch FROM v_stop.oldest)));
      END IF;
    END IF;
  ELSIF v_state.stop_alert_id IS NOT NULL THEN
    UPDATE public.operational_alert_events SET status = 'resolved', last_received_at = p_now,
           payload = payload || jsonb_build_object('resolved_at', p_now, 'resolution', 'every stop target settled')
     WHERE id = v_state.stop_alert_id AND status = 'firing';
    v_state.stop_alert_id := NULL;
  END IF;
  IF v_state.blind_alert_id IS NOT NULL THEN
    UPDATE public.operational_alert_events SET status = 'resolved', last_received_at = p_now,
           payload = payload || jsonb_build_object('resolved_at', p_now)
     WHERE id = v_state.blind_alert_id AND status = 'firing';
  END IF;
  UPDATE smarter_private.ca_table_stall_watch_state
     SET last_run_at = p_now, last_ok_at = p_now, last_http_status = 200, last_error = NULL, first_failure_at = NULL, blind_alert_id = NULL,
         stop_alert_id = v_state.stop_alert_id, last_uptime_s = v_uptime, last_instance = v_instance, last_note = v_note,
         tables_silent = (SELECT count(*) FROM smarter_private.ca_table_stall_watch),
         tables_stopped = (SELECT count(*) FROM smarter_private.ca_table_stall_watch WHERE intended_reason IS NULL),
         tables_with_people = (SELECT count(*) FROM smarter_private.ca_table_stall_watch WHERE intended_reason IS NULL AND people_waiting)
   WHERE singleton;
  RETURN (SELECT to_jsonb(s) FROM smarter_private.ca_table_stall_watch_state s);
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_table_stall_watch_ingest(text, timestamp with time zone, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_table_stall_watch_ingest(text, timestamp with time zone, bigint) TO service_role;

-- ---------------------------------------------------------------------------
-- PART 3: Deduplicate fn_ca_promo_fee_state_signature in promo profit sweep
--         (PROCEDURE with COMMIT loop: proconfig stays NULL)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE PROCEDURE public.sp_ca_promo_profit_hourly_sweep(IN p_budget_seconds integer DEFAULT 15)
 LANGUAGE plpgsql
AS $procedure$
DECLARE
  r             record;
  t_start       timestamptz := clock_timestamp();
  t0            timestamptz;
  v_err         text;
  v_unlock      uuid[];
  v_met         uuid[];
  v_act_mutated boolean;
  v_rows_u      integer;
  v_rows_m      integer;
  v_budget      integer := GREATEST(5, LEAST(COALESCE(p_budget_seconds, 15), 100));
  v_key         integer := hashtext('ca-promo-profit-hourly-sweep');
BEGIN
  -- The :55 freeze stops everything; so does this.
  IF public.fn_platform_frozen() THEN RETURN; END IF;
  -- One sweep at a time. Session scope, because every account commits alone.
  IF NOT pg_try_advisory_lock(v_key) THEN RETURN; END IF;

  FOR r IN
    SELECT a.club_id, a.user_id
      FROM (
        SELECT g.club_id, g.user_id
          FROM public.ca_promo_play_through_grants g
          JOIN public.ca_promo_profit_gates w ON w.grant_id = g.id
         WHERE w.unlocked_at IS NULL
           AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o
                            WHERE o.grant_id = g.id)
        UNION
        SELECT g.club_id, g.user_id
          FROM public.ca_promo_play_through_grants g
         WHERE g.closed_at IS NULL
      ) a
      LEFT JOIN public.ca_promo_profit_sweep_state s
        ON s.club_id = a.club_id AND s.user_id = a.user_id
      LEFT JOIN public.ca_promo_fee_state_cache k
        ON k.club_id = a.club_id AND k.user_id = a.user_id
      CROSS JOIN LATERAL (
        SELECT CASE
          WHEN k.club_id IS NULL
            OR k.valid_until <= clock_timestamp()
            OR k.computed_at <= clock_timestamp() - interval '6 hours'
            OR (s.last_swept_at IS NOT NULL AND k.computed_at > s.last_swept_at + interval '10 seconds')
          THEN true
          ELSE k.signature IS DISTINCT FROM public.fn_ca_promo_fee_state_signature(a.club_id, a.user_id)
        END AS sig_stale
      ) st
     WHERE s.last_swept_at IS NULL
        OR (
          st.sig_stale
          AND (s.last_error IS NULL OR s.last_swept_at <= clock_timestamp() - interval '5 minutes')
        )
        OR (
          s.last_swept_at <= clock_timestamp() - interval '1 hour'
          AND (
            EXISTS (
              SELECT 1 FROM public.rake_attributions ra
               WHERE ra.player_id = a.user_id AND ra.club_id = a.club_id
                 AND ra.created_at >= LEAST(k.computed_at, s.last_swept_at) - interval '2 minutes'
            )
            OR EXISTS (
              SELECT 1 FROM public.accounting_tournament_fee_sources fs
               WHERE fs.club_id = a.club_id AND fs.player_id = a.user_id
                 AND fs.charged_at >= LEAST(k.computed_at, s.last_swept_at) - interval '2 minutes'
            )
            OR EXISTS (
              SELECT 1 FROM public.ca_promo_event_fee_consumption_receipts cr
               WHERE cr.club_id = a.club_id AND cr.player_id = a.user_id
                 AND cr.earned_at >= LEAST(k.computed_at, s.last_swept_at) - interval '2 minutes'
            )
          )
        )
     ORDER BY
       st.sig_stale DESC,
       s.last_swept_at NULLS FIRST,
       a.club_id,
       a.user_id
  LOOP
    EXIT WHEN clock_timestamp() - t_start > make_interval(secs => v_budget);
    EXIT WHEN public.fn_platform_frozen();
    t0 := clock_timestamp();
    v_err := NULL;
    v_unlock := NULL;
    v_met := NULL;
    v_act_mutated := false;

    -- LOOK. No grant row, no member row and no member scope is held.
    BEGIN
      IF public.fn_ca_promo_fee_state_refresh(r.club_id, r.user_id) THEN
        SELECT array_agg(DISTINCT x.grant_id) FILTER (WHERE x.profit_target > 0 AND x.profit_earned >= x.profit_target
                 AND w.unlocked_at IS NULL AND o.grant_id IS NULL),
               array_agg(DISTINCT x.grant_id) FILTER (WHERE x.phase_kind = 'gift' AND x.principal_state = 'met_pending'
                 AND g.closed_at IS NULL)
          INTO v_unlock, v_met
          FROM public.ca_promo_fee_state_cache k
          CROSS JOIN LATERAL jsonb_to_recordset(k.state) x(grant_id uuid, profit_target numeric, profit_earned numeric,
                 phase_kind text, principal_state text)
          JOIN public.ca_promo_play_through_grants g ON g.id = x.grant_id
          LEFT JOIN public.ca_promo_profit_gates w ON w.grant_id = x.grant_id
          LEFT JOIN public.ca_promo_profit_overrides o ON o.grant_id = x.grant_id
         WHERE k.club_id = r.club_id AND k.user_id = r.user_id AND k.computed_at >= t0;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      v_err := left(SQLERRM, 500);
    END;
    -- The look is committed before anything is locked.
    COMMIT;

    -- ACT. Never queue behind a chip movement and never make one wait: a busy
    -- account is left alone and looked at again on the next run.
    IF v_err IS NULL AND (v_unlock IS NOT NULL OR v_met IS NOT NULL) THEN
      BEGIN
        PERFORM set_config('lock_timeout', '1s', true);
        IF pg_try_advisory_xact_lock(hashtextextended(
             'ca_promo_play_through:' || r.club_id::text || ':' || r.user_id::text, 0)) THEN
          PERFORM 1 FROM public.ca_promo_play_through_grants g
            WHERE g.club_id = r.club_id AND g.user_id = r.user_id
            ORDER BY g.granted_at, g.id FOR UPDATE NOWAIT;
          UPDATE public.ca_promo_profit_gates w SET unlocked_at = clock_timestamp()
           WHERE w.grant_id = ANY (COALESCE(v_unlock, '{}'::uuid[])) AND w.unlocked_at IS NULL
             AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = w.grant_id);
          GET DIAGNOSTICS v_rows_u = ROW_COUNT;
          UPDATE public.ca_promo_play_through_grants g
             SET closed_at = clock_timestamp(), close_reason = 'met', remaining = 0
           WHERE g.id = ANY (COALESCE(v_met, '{}'::uuid[])) AND g.closed_at IS NULL
             AND g.club_id = r.club_id AND g.user_id = r.user_id;
          GET DIAGNOSTICS v_rows_m = ROW_COUNT;
          v_act_mutated := (v_rows_u > 0 OR v_rows_m > 0);
        ELSE
          v_err := 'busy';
        END IF;
      EXCEPTION WHEN OTHERS THEN
        v_err := CASE WHEN SQLSTATE = '55P03' THEN 'busy' ELSE left(SQLERRM, 500) END;
      END;
    END IF;

    IF v_err IS DISTINCT FROM 'busy' THEN
      INSERT INTO public.ca_promo_profit_sweep_state AS st
        (club_id, user_id, last_swept_at, last_ms, last_error)
      VALUES (r.club_id, r.user_id, clock_timestamp(),
              (extract(epoch FROM clock_timestamp() - t0) * 1000)::integer, v_err)
      ON CONFLICT (club_id, user_id) DO UPDATE
        SET last_swept_at = EXCLUDED.last_swept_at,
            last_ms       = EXCLUDED.last_ms,
            last_error    = EXCLUDED.last_error;
    END IF;
    COMMIT;

    -- POST-ACT CACHE SYNC (20261122205903): closing a grant or unlocking a gate
    -- changes fn_ca_promo_fee_state_signature, immediately invalidating the
    -- cache row written in LOOK.
    IF v_act_mutated AND v_err IS NULL AND NOT public.fn_platform_frozen() THEN
      IF EXISTS (
        SELECT 1 FROM public.ca_promo_play_through_grants g
         WHERE g.club_id = r.club_id AND g.user_id = r.user_id AND g.closed_at IS NULL
      ) OR EXISTS (
        SELECT 1 FROM public.ca_promo_play_through_grants g
          JOIN public.ca_promo_profit_gates w ON w.grant_id = g.id
         WHERE g.club_id = r.club_id AND g.user_id = r.user_id
           AND w.unlocked_at IS NULL
           AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = g.id)
      ) THEN
        BEGIN
          IF public.fn_ca_promo_fee_state_refresh(r.club_id, r.user_id) THEN
            UPDATE public.ca_promo_profit_sweep_state
               SET last_swept_at = clock_timestamp()
             WHERE club_id = r.club_id AND user_id = r.user_id;
          END IF;
        EXCEPTION WHEN OTHERS THEN
          NULL;
        END;
        COMMIT;
      END IF;
    END IF;
  END LOOP;

  PERFORM pg_advisory_unlock(v_key);
END
$procedure$;

REVOKE ALL ON PROCEDURE public.sp_ca_promo_profit_hourly_sweep(integer) FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- PART 4: Optimize fn_messenger_accounting_threads (#2 overall DB CPU query)
--         Walk idx_social_messages_conv_live_newest directly and reuse the
--         unique LEFT JOIN accounting_invoice_deliveries row instead of two
--         correlated EXISTS/NOT EXISTS re-probes per message.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_messenger_accounting_threads(
  p_user_id uuid,
  p_conversation_ids uuid[]
)
 RETURNS TABLE(
   conversation_id uuid,
   recipient_visible boolean,
   last_message_preview text,
   last_message_at timestamp with time zone
 )
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_conv uuid;
  v_msg record;
  v_vis boolean;
BEGIN
  IF p_user_id IS NULL OR p_conversation_ids IS NULL OR cardinality(p_conversation_ids)>200 THEN
    RAISE EXCEPTION 'invalid_accounting_thread_request' USING ERRCODE = '22023';
  END IF;
  IF NOT public.fn_caller_is_engine() AND (auth.uid() IS NULL OR auth.uid() <> p_user_id) THEN
    RAISE EXCEPTION 'accounting_threads_not_authorised' USING ERRCODE = '42501';
  END IF;

  /* EACH QUESTION STOPS AT ITS NEWEST ANSWER (2026-12-17, second pass 2026-12-18,
     third pass 2026-12-19). Walk idx_social_messages_conv_live_newest in exact
     (conversation_id, created_at DESC, id DESC) order and reuse the unique
     accounting_invoice_deliveries row d (message_id is UNIQUE) directly rather
     than re-probing accounting_invoice_deliveries twice per message. */
  FOR v_conv IN
    SELECT c.conversation_id
      FROM public.accounting_conversations c
      JOIN public.social_conversation_participants p
        ON p.conversation_id = c.conversation_id
       AND p.user_id = p_user_id
     WHERE c.conversation_id = ANY(p_conversation_ids)
       AND (c.sender_id = p_user_id OR c.recipient_id = p_user_id)
  LOOP
    conversation_id := v_conv;
    recipient_visible := false;

    FOR v_msg IN
      SELECT sm.id, sm.message_type
        FROM smarter_private.weekly_agent_statements s
        JOIN public.social_messages sm ON sm.id = s.message_id
       WHERE s.agent_user_id = p_user_id
         AND sm.conversation_id = v_conv
         AND NOT EXISTS (
           SELECT 1 FROM public.messenger_hidden_messages h
            WHERE h.user_id = p_user_id AND h.message_id = sm.id
         )
    LOOP
      IF public.fn_messenger_message_visible_to(v_msg.id, p_user_id) THEN
        recipient_visible := true; EXIT;
      END IF;
    END LOOP;

    IF NOT recipient_visible THEN
      FOR v_msg IN
        SELECT m.id, m.message_type
          FROM public.accounting_invoice_deliveries d
          JOIN public.social_messages m ON m.id = d.message_id
         WHERE d.recipient_id = p_user_id
           AND d.delivery_mode = 'immediate'
           AND m.conversation_id = v_conv
           AND COALESCE(m.is_deleted, false) = false
      LOOP
        IF public.fn_messenger_message_visible_to(v_msg.id, p_user_id)
           OR (v_msg.message_type = 'invoice'
               AND public.fn_accounting_correction_legacy_identity(v_msg.id, p_user_id) IS NOT NULL) THEN
          recipient_visible := true; EXIT;
        END IF;
      END LOOP;
    END IF;

    last_message_preview := NULL;
    last_message_at := NULL;

    FOR v_msg IN
      SELECT m.id,
             m.content,
             m.created_at,
             m.message_type,
             (d.message_id IS NOT NULL) AS has_delivery,
             d.invoice_id,
             d.recipient_id AS delivery_recipient_id,
             d.delivery_mode
        FROM public.social_messages m
        LEFT JOIN public.accounting_invoice_deliveries d ON d.message_id = m.id
       WHERE m.conversation_id = v_conv
         AND COALESCE(m.is_deleted, false) = false
       ORDER BY m.created_at DESC, m.id DESC
    LOOP
      CONTINUE WHEN COALESCE(v_msg.delivery_mode, 'immediate') = 'weekly_detail';

      IF v_msg.has_delivery
         AND v_msg.invoice_id IS NOT NULL
         AND NOT (v_msg.delivery_recipient_id = p_user_id AND COALESCE(v_msg.delivery_mode, 'immediate') = 'immediate') THEN
        CONTINUE WHEN EXISTS (
          SELECT 1
            FROM public.settlement_invoices i0
           WHERE i0.id = v_msg.invoice_id
             AND i0.to_entity_type IN ('agent', 'player')
        ) AND NOT EXISTS (
          SELECT 1
            FROM public.accounting_invoice_deliveries d1
            LEFT JOIN public.settlement_invoices i1 ON i1.id = d1.invoice_id
           WHERE d1.message_id = v_msg.id
             AND (
               d1.invoice_id IS NULL
               OR i1.id IS NULL
               OR i1.to_entity_type IS NULL
               OR i1.to_entity_type NOT IN ('agent', 'player')
               OR EXISTS (
                 SELECT 1
                   FROM public.accounting_invoice_deliveries d2
                  WHERE d2.invoice_id = d1.invoice_id AND d2.recipient_id = p_user_id
                    AND d2.delivery_mode = 'immediate'
               )
             )
        );
      END IF;

      v_vis := COALESCE(public.fn_messenger_message_visible_to(v_msg.id, p_user_id), false);
      IF v_vis THEN
        last_message_preview := v_msg.content;
        last_message_at := v_msg.created_at;
        EXIT;
      ELSIF v_msg.message_type = 'invoice'
        AND public.fn_accounting_correction_legacy_identity(v_msg.id, p_user_id) IS NOT NULL THEN
        last_message_preview := 'Correction receipt unavailable.';
        last_message_at := v_msg.created_at;
        EXIT;
      END IF;
    END LOOP;

    RETURN NEXT;
  END LOOP;
END $function$;

REVOKE ALL ON FUNCTION public.fn_messenger_accounting_threads(uuid, uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_messenger_accounting_threads(uuid, uuid[]) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- PART 5: Mark public.is_club_admin(uuid) STABLE with single auth.uid() read
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.is_club_admin(p_club_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := (SELECT auth.uid());
BEGIN
  IF v_uid IS NULL THEN
    RETURN false;
  END IF;
  RETURN EXISTS (
    SELECT 1
      FROM public.club_members m
     WHERE m.club_id = p_club_id
       AND m.user_id = v_uid
       AND m.role IN ('owner', 'co_owner', 'admin')
       AND public.fn_cashier_member_is_active(m.club_id, m.user_id)
  );
END $function$;

REVOKE ALL ON FUNCTION public.is_club_admin(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_club_admin(uuid) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- PART 6: Upgrade the remaining 2 bare-auth.uid() RLS policies to InitPlan
-- ---------------------------------------------------------------------------
DO $upgrade_remaining_rls_initplan$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_policies
     WHERE schemaname = 'public'
       AND tablename = 'ca_stats_workspace_collection_hands'
       AND policyname = 'ca_stats_workspace_collection_hands_own'
  ) THEN
    ALTER POLICY ca_stats_workspace_collection_hands_own
      ON public.ca_stats_workspace_collection_hands
      USING (user_id = (SELECT auth.uid()))
      WITH CHECK (user_id = (SELECT auth.uid()));
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_policies
     WHERE schemaname = 'public'
       AND tablename = 'player_hud_funnel_events'
       AND policyname = 'player_hud_funnel_events_insert_own'
  ) THEN
    ALTER POLICY player_hud_funnel_events_insert_own
      ON public.player_hud_funnel_events
      WITH CHECK (user_id = (SELECT auth.uid()));
  END IF;
END $upgrade_remaining_rls_initplan$;

-- ---------------------------------------------------------------------------
-- PART 7: SHARE UPDATE EXCLUSIVE HOT-update fillfactor & ca_hand_facts vacuum
-- ---------------------------------------------------------------------------
ALTER TABLE public.member_record_daily_facts SET (fillfactor = 80);
ALTER TABLE public.horse_exact_profiles SET (fillfactor = 80);
ALTER TABLE public.horse_exploit_profiles SET (fillfactor = 80);
ALTER TABLE public.horse_mind_stats SET (fillfactor = 80);
ALTER TABLE public.horse_mind_stats_scoped SET (fillfactor = 80);

ALTER TABLE public.profiles SET (
  fillfactor = 80,
  autovacuum_vacuum_scale_factor = 0.02,
  autovacuum_analyze_scale_factor = 0.01,
  autovacuum_vacuum_cost_delay = 2,
  autovacuum_vacuum_cost_limit = 1000
);

ALTER TABLE public.ca_hand_facts SET (
  autovacuum_freeze_max_age = 126000000,
  autovacuum_vacuum_threshold = 50000,
  autovacuum_vacuum_insert_threshold = 50000,
  autovacuum_vacuum_insert_scale_factor = 0.0,
  autovacuum_vacuum_scale_factor = 0.01,
  autovacuum_analyze_scale_factor = 0.02
);

-- ---------------------------------------------------------------------------
-- PART 8: Mandatory runtime function probes (unwound via probe-unwind)
-- ---------------------------------------------------------------------------
-- @probe-for: public.fn_ca_table_stall_watch_ingest
DO $probe_stall_ingest$
BEGIN
  INSERT INTO smarter_private.ca_table_stall_watch_state (singleton)
  VALUES (true)
  ON CONFLICT (singleton) DO NOTHING;

  PERFORM public.fn_ca_table_stall_watch_ingest(
    E'# metrics\npoker_uptime_seconds 300\npoker_engine_info{instance_id="probe"} 1\npoker_active_tables 0\npoker_fleet_tables_stalled 0\npoker_maintenance_break_active 0\n',
    '1970-01-01 00:00:00+00'::timestamptz,
    60000
  );
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe_stall_ingest$;

-- @probe-for: public.fn_messenger_accounting_threads
DO $probe_messenger_accounting$
BEGIN
  PERFORM * FROM public.fn_messenger_accounting_threads(
    '00000000-0000-0000-0000-000000000000'::uuid,
    ARRAY[]::uuid[]
  );
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe_messenger_accounting$;

-- @probe-for: public.is_club_admin
DO $probe_is_club_admin$
BEGIN
  PERFORM public.is_club_admin('00000000-0000-0000-0000-000000000000'::uuid);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe_is_club_admin$;

COMMIT;
