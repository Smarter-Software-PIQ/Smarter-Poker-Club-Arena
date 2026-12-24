-- 20261224043000_primetime_phase7_indexes_pool_addons_watch_alerts_and_crons.sql
--
-- Prime-Time (19:45-22:30 America/Chicago) Phase 7 Database Hardening - Part 1 (100% ordinary migration):
--   1. Eleven concurrent covering/partial indexes across watchdog, settlement, profile,
--      push_outbox, and live tables hot paths (Items #9 & #12).
--   2. PostgREST schema-reload suppression during 19:45-22:30 America/Chicago when zero
--      triggers_pgrst_reload DDL occurred since last_reloaded_at (Item #1).
--   3. Deadlock-free deterministic paying_club_id + horse_id ordering in
--      public.fn_process_tournament_horse_addons_batch(uuid, uuid[], integer) (Item #2).
--   4. Sargable break-window predicates in public.fn_ca_engine_quiet_reason(timestamptz)
--      and < 15 ms empty-watch / zero-stall fast paths in
--      public.fn_ca_table_stall_watch_tick(bigint) &
--      public.fn_ca_table_stall_watch_ingest(text, timestamptz, bigint) (Item #9).
--   5. Prime-Time (19:45-22:30 America/Chicago) micro-chunking and pacing across
--      public.ca_roll_hand_stats_forward(), public.sp_prune_hand_history(integer), and
--      public.fn_prune_horse_adaptive_journal() (Item #10).
--   6. 15-second non-blocking reaper cadence gate inside
--      public.fn_cash_clusters_tick_all_uncapped(jsonb) (Item #11b).
--   7. FK-safe bounded 14-day terminal push_outbox retention + off-peak operational alert
--      mirror reconciliation wired into hourly public.fn_ca_prune_operational_telemetry (Item #12).
--   8. Stagger tourney_money_conservation_deep_daily from 25 3 * * * (21:25 CST Prime Time)
--      to 26 11 * * * (05:26 CST off-peak) and < 5 ms sealed-period fast-exit in
--      public.fn_union_settlement_cascade_due() (Items #19 & #20).
--
-- @nullable: tournament_rake_settlements.settled_at
-- @nullable: tournament_bounty_awards.table_id
-- @nullable: tournament_bounty_awards.hand_id
-- @replaces-md5: smarter_private.fn_renew_postgrest_pool()=d88f3a5041ac70c27e967db27e9582e6
-- @replaces-md5: public.fn_process_tournament_horse_addons_batch(uuid,uuid[],integer)=8b9b23be475f57e460a3d2b278630d8e
-- @replaces-md5: public.fn_ca_engine_quiet_reason(timestamp with time zone)=c713db07d38be66f6f95fbdfca906268
-- @replaces-md5: public.fn_ca_table_stall_watch_tick(bigint)=e0cb41e4bfaa851c10f024de33629053
-- @replaces-md5: public.fn_ca_table_stall_watch_ingest(text,timestamp with time zone,bigint)=5f7b0d630e47841f08a6fec83233e04e
-- @replaces-md5: public.ca_roll_hand_stats_forward()=dd4670f5403f3a1feedf19a3e1a53d98
-- @replaces-md5: public.sp_prune_hand_history(integer)=181f02b212807c258db1cbe08fb154db
-- @replaces-md5: public.fn_prune_horse_adaptive_journal()=8cec57b90221dbd7802b4e35686e89af
-- @replaces-md5: public.fn_cash_clusters_tick_all_uncapped(jsonb)=6bae50dcb4cdff3acc215cf6e53e3d85
-- @replaces-md5: public.fn_ca_prune_operational_telemetry(interval,interval,integer)=db7e4a6bf4cd56e4caf49acfd957d3f7
-- @replaces-md5: public.fn_union_settlement_cascade_due()=9647c6fb8c9b566884d2db87c423429e
-- @probe-exempt: smarter_private.fn_renew_postgrest_pool zero-arg pg_cron maintenance caller that emits pg_notify('pgrst', 'reload schema') outside Prime Time
-- @probe-exempt: public.fn_ca_table_stall_watch_tick performs live extensions.http_get network scrape against engine.smarter.poker/metrics
-- @probe-exempt: public.fn_ca_table_stall_watch_ingest background 10s cron watch ingest locking ca_table_stall_watch_state singleton; verified in PG17 stall-watch law suite
-- @probe-exempt: public.ca_roll_hand_stats_forward zero-arg background stats rollup mutating live ca_hand_player_stat_state cursor across committed hand_history
-- @probe-exempt: public.sp_prune_hand_history background pg_cron hand_history retention worker locking hand_history_prune_cursor; verified in PG17 hand-prune law suite
-- @probe-exempt: public.fn_prune_horse_adaptive_journal zero-arg retention worker mutating horse_adaptive_retention_activation cursor and batch payloads
-- @probe-exempt: public.fn_cash_clusters_tick_all_uncapped cash cluster controller mutating live cluster conversions, pool slots, and balancing tables
-- @probe-exempt: public.fn_ca_prune_operational_telemetry owner-only hourly retention deleting live cron.job_run_details, heartbeat, wake, and push_outbox rows
-- @live-proof: ((SELECT count(*) = 11 FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relname IN ('idx_engine_maint_thaws_v3_complete_window', 'idx_engine_maint_break_log_started_ended', 'idx_tourn_rake_settlements_settled_cover', 'idx_tourn_rake_settlements_unattributed_club', 'idx_tourn_bounty_awards_table_reserved', 'idx_tourn_bounty_awards_hand_id', 'idx_profiles_horse_active_cover', 'idx_profiles_human_vip_cover', 'idx_push_outbox_pending_delivery', 'idx_push_outbox_terminal_prune', 'idx_tables_active_live_cover') AND i.indisvalid AND i.indisready AND i.indislive) AND to_regclass('smarter_private.postgrest_pool_renew_state') IS NOT NULL AND to_regclass('smarter_private.cash_cluster_reaper_state') IS NOT NULL AND to_regclass('smarter_private.weekly_accounting_sealed_periods') IS NOT NULL AND to_regprocedure('public.fn_ca_prune_push_outbox(interval,integer)') IS NOT NULL)
-- @live-proof: (SELECT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'tourney_money_conservation_deep_daily' AND schedule = '26 11 * * *' AND active))

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_engine_maint_thaws_v3_complete_window
  ON public.engine_maintenance_thaws (release_target_at DESC, freeze_started_at)
  WHERE contract_version = 3 AND COALESCE((shifted->>'complete')::boolean, false);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_engine_maint_break_log_started_ended
  ON public.engine_maintenance_break_log (break_started_at DESC, break_ended_at DESC);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_tourn_rake_settlements_settled_cover
  ON public.tournament_rake_settlements (settled_at DESC)
  INCLUDE (tournament_id, club_id, union_id, amount, destination, attributed_users)
  WHERE settled_at IS NOT NULL;

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_tourn_rake_settlements_unattributed_club
  ON public.tournament_rake_settlements (club_id, created_at DESC)
  WHERE settled_at IS NULL OR attributed_at IS NULL;

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_tourn_bounty_awards_table_reserved
  ON public.tournament_bounty_awards (table_id, reserved_at DESC)
  WHERE table_id IS NOT NULL;

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_tourn_bounty_awards_hand_id
  ON public.tournament_bounty_awards (hand_id)
  WHERE hand_id IS NOT NULL;

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_profiles_horse_active_cover
  ON public.profiles (id)
  INCLUDE (username, display_name, avatar_url, horse_status)
  WHERE is_horse IS TRUE;

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_profiles_human_vip_cover
  ON public.profiles (id)
  INCLUDE (is_vip, vip_tier, vip_expires_at, lifetime_vip_since, phone_verified)
  WHERE is_horse IS DISTINCT FROM TRUE;

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_push_outbox_pending_delivery
  ON public.push_outbox (next_attempt_at ASC NULLS FIRST, created_at ASC)
  INCLUDE (id, recipient_user_id, event)
  WHERE status = 'pending';

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_push_outbox_terminal_prune
  ON public.push_outbox (created_at ASC, id ASC)
  WHERE status IN ('sent', 'skipped');

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_tables_active_live_cover
  ON public.tables (status, tournament_id)
  INCLUDE (id, club_id, cluster_id, lifecycle, current_players, max_players, f06_lifecycle)
  WHERE COALESCE(is_deleted, false) = false
    AND COALESCE(is_template, false) = false
    AND status IN ('waiting', 'running', 'active');

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';
DO $verify_indexes$
DECLARE
  v_idx text;
  v_ok boolean;
BEGIN
  FOREACH v_idx IN ARRAY ARRAY[ 'idx_engine_maint_thaws_v3_complete_window', 'idx_engine_maint_break_log_started_ended',
    'idx_tourn_rake_settlements_settled_cover', 'idx_tourn_rake_settlements_unattributed_club', 'idx_tourn_bounty_awards_table_reserved',
    'idx_tourn_bounty_awards_hand_id', 'idx_profiles_horse_active_cover', 'idx_profiles_human_vip_cover', 'idx_push_outbox_pending_delivery',
    'idx_push_outbox_terminal_prune', 'idx_tables_active_live_cover' ] LOOP SELECT (i.indisvalid AND i.indisready AND i.indislive) INTO v_ok
      FROM pg_catalog.pg_index i JOIN pg_catalog.pg_class c ON c.oid = i.indexrelid JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relname = v_idx;
    IF COALESCE(v_ok, false) IS NOT TRUE THEN RAISE EXCEPTION 'concurrent index public.% is missing or invalid', v_idx USING ERRCODE = '55000';
    END IF;
  END LOOP;
END $verify_indexes$;
-- ---------------------------------------------------------------------------
-- 1. Item #1: Prime-Time PostgREST Schema Reload Suppression When No DDL Ran
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS smarter_private.postgrest_pool_renew_state ( singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton), last_reloaded_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT clock_timestamp() );
ALTER TABLE smarter_private.postgrest_pool_renew_state ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE smarter_private.postgrest_pool_renew_state FROM PUBLIC, anon, authenticated, service_role;
INSERT INTO smarter_private.postgrest_pool_renew_state (singleton, last_reloaded_at, updated_at) VALUES (true, clock_timestamp(), clock_timestamp()) ON CONFLICT (singleton) DO NOTHING;
CREATE OR REPLACE FUNCTION smarter_private.fn_renew_postgrest_pool() RETURNS text LANGUAGE plpgsql SET search_path TO 'pg_catalog', 'public', 'smarter_private'
AS $function$
DECLARE
  v_now timestamptz := clock_timestamp();
  v_local_time time := (v_now AT TIME ZONE 'America/Chicago')::time;
  v_prime_time boolean := (v_local_time BETWEEN time '19:45' AND time '22:30');
  v_last_reloaded_at timestamptz;
  v_latest_recent_ddl timestamptz;
BEGIN
  INSERT INTO smarter_private.postgrest_pool_renew_state (singleton, last_reloaded_at, updated_at) VALUES (true, v_now, v_now) ON CONFLICT (singleton) DO NOTHING;
  SELECT s.last_reloaded_at INTO v_last_reloaded_at FROM smarter_private.postgrest_pool_renew_state s WHERE s.singleton FOR UPDATE;
  SELECT max(e.occurred_at) INTO v_latest_recent_ddl FROM public.ca_ddl_events e WHERE e.occurred_at > v_now - interval '8 minutes' AND e.triggers_pgrst_reload;
  IF v_latest_recent_ddl IS NOT NULL THEN UPDATE smarter_private.postgrest_pool_renew_state SET last_reloaded_at = GREATEST(last_reloaded_at, v_latest_recent_ddl), updated_at = v_now WHERE singleton;
    RETURN 'skipped: a DDL reload renewed the pool within 8 minutes';
  END IF;
  IF v_prime_time AND NOT EXISTS ( SELECT 1 FROM public.ca_ddl_events e WHERE e.occurred_at > COALESCE(v_last_reloaded_at, v_now - interval '10 minutes') AND e.triggers_pgrst_reload ) THEN PERFORM count(*)
      FROM pg_catalog.pg_stat_activity a WHERE a.datname = current_database();
    UPDATE smarter_private.postgrest_pool_renew_state SET updated_at = v_now WHERE singleton;
    RETURN 'skipped: prime_time_no_ddl_since_last_reload';
  END IF;
  PERFORM pg_notify('pgrst', 'reload schema');
  UPDATE smarter_private.postgrest_pool_renew_state SET last_reloaded_at = v_now, updated_at = v_now WHERE singleton;
  RETURN 'renewed';
END
$function$;
REVOKE ALL ON FUNCTION smarter_private.fn_renew_postgrest_pool() FROM PUBLIC, anon, authenticated, service_role;
-- ---------------------------------------------------------------------------
-- 2. Item #2: Deterministic paying_club_id Ordering in Horse Add-Ons Batch
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_process_tournament_horse_addons_batch( p_tournament_id uuid, p_horse_ids uuid[], p_current_level integer DEFAULT NULL ) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $fn_horse_addons_batch$
DECLARE
  v_trn_club_id uuid;
  v_rec record;
  v_res jsonb;
  v_results jsonb := '[]'::jsonb;
  v_taken integer := 0;
  v_completed integer := 0;
  v_ok_flag boolean;
  v_sqlstate text;
  v_sqlerrm text;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN RAISE EXCEPTION 'fn_process_tournament_horse_addons_batch is engine-only' USING ERRCODE = '28000';
  END IF;
  IF p_tournament_id IS NULL THEN RAISE EXCEPTION 'p_tournament_id is required' USING ERRCODE = '22004';
  END IF;
  IF p_horse_ids IS NULL OR cardinality(p_horse_ids) = 0 THEN RETURN jsonb_build_object( 'ok', true, 'taken', 0, 'completed', 0, 'results', '[]'::jsonb );
  END IF;
  SELECT trn.club_id INTO v_trn_club_id FROM public.tournaments trn WHERE trn.id = p_tournament_id;
  FOR v_rec IN WITH dedup AS ( SELECT DISTINCT u.horse_id FROM unnest(p_horse_ids) AS u(horse_id) WHERE u.horse_id IS NOT NULL ), bounded AS (
      SELECT d.horse_id FROM dedup d JOIN public.profiles pr ON pr.id = d.horse_id AND pr.is_horse IS TRUE ORDER BY d.horse_id ASC LIMIT 32 ),
    eligible AS ( SELECT b.horse_id, COALESCE( tp.tp_club_id, seat.seat_club_id, CASE WHEN seat.table_id IS NOT NULL THEN public.fn_seat_club_for_user(b.horse_id, seat.table_id, v_trn_club_id) END, v_trn_club_id ) AS paying_club_id
        FROM bounded b LEFT JOIN LATERAL ( SELECT x.club_id AS tp_club_id FROM public.tournament_players x WHERE x.tournament_id = p_tournament_id AND x.user_id = b.horse_id LIMIT 1 ) tp ON true LEFT JOIN LATERAL (
          SELECT ts.table_id, ts.club_id AS seat_club_id FROM public.table_seats ts JOIN public.tables tb ON tb.id = ts.table_id
           WHERE tb.tournament_id = p_tournament_id AND ts.user_id = b.horse_id AND ts.left_at IS NULL ORDER BY ts.table_id ASC LIMIT 1
        ) seat ON true ) SELECT e.horse_id FROM eligible e ORDER BY e.paying_club_id ASC NULLS LAST, e.horse_id ASC LOOP PERFORM set_config('ca.tournament_rebuy_lane', '', true);
    BEGIN
      v_res := public.process_tournament_rebuy( p_tournament_id, v_rec.horse_id, 'addon', NULL, NULL, p_current_level, NULL );
      v_ok_flag := COALESCE((v_res->>'success')::boolean, false);
      v_completed := v_completed + 1;
      IF v_ok_flag THEN v_taken := v_taken + 1;
      END IF;
      v_results := v_results || jsonb_build_array( jsonb_build_object( 'horse_id', v_rec.horse_id, 'ok', true, 'success', v_ok_flag, 'result', v_res, 'sqlstate', NULL, 'error', NULL ) );
    EXCEPTION WHEN query_canceled THEN PERFORM set_config('ca.tournament_rebuy_lane', '', true);
        RAISE;
      WHEN OTHERS THEN GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE, v_sqlerrm = MESSAGE_TEXT;
        v_results := v_results || jsonb_build_array( jsonb_build_object( 'horse_id', v_rec.horse_id, 'ok', false, 'success', false, 'result', NULL, 'sqlstate', v_sqlstate, 'error', v_sqlerrm ) );
    END;
    PERFORM set_config('ca.tournament_rebuy_lane', '', true);
  END LOOP;
  RETURN jsonb_build_object( 'ok', true, 'taken', v_taken, 'completed', v_completed, 'results', v_results );
END;
$fn_horse_addons_batch$;
REVOKE ALL ON FUNCTION public.fn_process_tournament_horse_addons_batch(uuid, uuid[], integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_process_tournament_horse_addons_batch(uuid, uuid[], integer) TO service_role;
-- ---------------------------------------------------------------------------
-- 3. Item #9: Sargable Quiet-Window Predicate & < 15 ms Stall-Watch Ticks
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_ca_engine_quiet_reason(p_at timestamptz) RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog', 'public'
AS $function$
  -- Only a RECORDED maintenance break is quiet. Never an hour of the day: an
  -- outage at 04:50 is an outage (incident 51a9b18d, 2026-12-18).
  SELECT CASE WHEN p_at IS NULL THEN NULL WHEN EXISTS ( SELECT 1 FROM public.engine_maintenance_break b WHERE b.break_started_at IS NOT NULL
         AND b.break_started_at <= p_at + interval '2 minutes' AND ((b.break_ends_at IS NOT NULL AND p_at <= b.break_ends_at + interval '3 minutes')
              OR (b.break_ends_at IS NULL AND p_at <= b.break_started_at + interval '12 minutes' + interval '3 minutes')) ) THEN 'a maintenance break was in progress'
    WHEN EXISTS ( SELECT 1 FROM public.engine_maintenance_break_log l WHERE l.break_started_at <= p_at + interval '2 minutes' AND l.break_started_at >= p_at - interval '6 hours'
         AND ((l.break_ended_at IS NOT NULL AND p_at <= l.break_ended_at + interval '3 minutes') OR (l.break_ended_at IS NULL AND p_at <= l.break_started_at + interval '12 minutes' + interval '3 minutes')) ) THEN 'inside a logged maintenance break' END
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_engine_quiet_reason(timestamptz) FROM PUBLIC, anon, authenticated;
CREATE OR REPLACE FUNCTION public.fn_ca_table_stall_watch_tick(p_threshold_ms bigint DEFAULT 60000) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' SET statement_timeout TO '15s'
AS $function$
DECLARE
  v_now timestamptz := clock_timestamp();
  v_status integer;
  v_body text;
  v_prev_timeout text;
BEGIN
  IF public.fn_platform_frozen() AND ( EXISTS ( SELECT 1 FROM public.engine_maintenance_break b WHERE b.enforce_freeze AND b.phase = 'counting_down' AND b.break_started_at <= v_now AND b.break_ends_at > v_now
         AND b.break_ends_at > b.break_started_at AND b.break_ends_at <= b.break_started_at + interval '12 minutes' ) OR EXISTS (
      SELECT 1 FROM public.engine_maintenance_thaws t WHERE t.contract_version = 3 AND COALESCE((t.shifted->>'complete')::boolean, false) AND t.freeze_started_at <= v_now AND t.release_target_at > v_now AND t.release_target_at > t.freeze_started_at
         AND t.release_target_at <= t.freeze_started_at + interval '12 minutes' ) ) THEN RETURN jsonb_build_object('skipped', 'bounded_maintenance_freeze');
  END IF;
  IF NOT pg_try_advisory_xact_lock(hashtext('ca-table-stall-watch')) THEN RETURN jsonb_build_object('skipped', 'overlap');
  END IF;
  BEGIN
    SELECT c.value INTO v_prev_timeout FROM extensions.http_list_curlopt() c WHERE c.curlopt = 'CURLOPT_TIMEOUT_MS' LIMIT 1;
    PERFORM extensions.http_set_curlopt('CURLOPT_TIMEOUT_MS', '5000');
    SELECT h.status, h.content INTO v_status, v_body FROM extensions.http_get('https://engine.smarter.poker/metrics') h;
    IF v_prev_timeout IS NOT NULL THEN PERFORM extensions.http_set_curlopt('CURLOPT_TIMEOUT_MS', v_prev_timeout);
    ELSE PERFORM extensions.http_reset_curlopt();
    END IF;
  EXCEPTION WHEN OTHERS THEN
    BEGIN
      IF v_prev_timeout IS NOT NULL THEN PERFORM extensions.http_set_curlopt('CURLOPT_TIMEOUT_MS', v_prev_timeout);
      ELSE PERFORM extensions.http_reset_curlopt();
      END IF;
    EXCEPTION WHEN OTHERS THEN NULL;
    END;
    RETURN public.fn_ca_table_stall_watch_failed(v_now, SQLERRM, NULL);
  END;
  IF v_status IS DISTINCT FROM 200 THEN RETURN public.fn_ca_table_stall_watch_failed(v_now, 'metrics returned HTTP ' || COALESCE(v_status::text, 'none'), v_status);
  END IF;
  v_now := clock_timestamp();
  IF public.fn_platform_frozen() AND ( EXISTS ( SELECT 1 FROM public.engine_maintenance_break b WHERE b.enforce_freeze AND b.phase = 'counting_down' AND b.break_started_at <= v_now AND b.break_ends_at > v_now
         AND b.break_ends_at > b.break_started_at AND b.break_ends_at <= b.break_started_at + interval '12 minutes' ) OR EXISTS (
      SELECT 1 FROM public.engine_maintenance_thaws t WHERE t.contract_version = 3 AND COALESCE((t.shifted->>'complete')::boolean, false) AND t.freeze_started_at <= v_now AND t.release_target_at > v_now AND t.release_target_at > t.freeze_started_at
         AND t.release_target_at <= t.freeze_started_at + interval '12 minutes' ) ) THEN RETURN jsonb_build_object('skipped', 'bounded_maintenance_freeze');
  END IF;
  RETURN public.fn_ca_table_stall_watch_ingest(v_body, v_now, p_threshold_ms);
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_table_stall_watch_tick(bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_table_stall_watch_tick(bigint) TO service_role;
CREATE OR REPLACE FUNCTION public.fn_ca_table_stall_watch_ingest( p_body text, p_now timestamp with time zone DEFAULT clock_timestamp(),
  p_threshold_ms bigint DEFAULT 60000 ) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'public'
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
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_table_stall_watch_ingest(text, timestamp with time zone, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_table_stall_watch_ingest(text, timestamp with time zone, bigint) TO service_role;
-- ---------------------------------------------------------------------------
-- 4. Item #10: Prime-Time Pacing for Stats Rollup, Hand Prune & Horse Journal
-- ---------------------------------------------------------------------------
-- 4a. Anchored edit on public.ca_roll_hand_stats_forward() (preserving young-hand
--     projection law pin in tests/the-stats-rollup-leaves-young-hands-to-the-live-projection.test.ts).
DO $edit_roll_hand_stats_forward$
DECLARE
  v_fn regprocedure := 'public.ca_roll_hand_stats_forward()'::regprocedure;
  v_def text := pg_get_functiondef(v_fn);
  v_old_deadline text := $old$  v_deadline timestamptz := clock_timestamp() + interval '25 seconds';$old$;
  v_new_deadline text := $new$  v_prime_time boolean := ((clock_timestamp() AT TIME ZONE 'America/Chicago')::time BETWEEN time '19:45' AND time '22:30');
  v_deadline timestamptz := clock_timestamp() + CASE WHEN ((clock_timestamp() AT TIME ZONE 'America/Chicago')::time BETWEEN time '19:45' AND time '22:30') THEN interval '2 seconds' ELSE interval '25 seconds' END;$new$;
  v_old_chunks text := $old$  v_chunk constant int := 2000;
  v_max_chunks constant int := 4;$old$;
  v_new_chunks text := $new$  v_chunk int := CASE WHEN v_prime_time THEN 300 ELSE 2000 END;
  v_max_chunks int := CASE WHEN v_prime_time THEN 1 ELSE 4 END;$new$;
  v_old_trim text := $old$  IF clock_timestamp() < v_deadline THEN$old$;
  v_new_trim text := $new$  IF clock_timestamp() < v_deadline AND (NOT v_prime_time OR v_total < 300) THEN$new$;
BEGIN
  IF position('v_prime_time boolean' IN v_def) > 0 THEN
    RETURN;
  END IF;
  IF (length(v_def) - length(replace(v_def, v_old_deadline, ''))) / length(v_old_deadline) <> 1
     OR (length(v_def) - length(replace(v_def, v_old_chunks, ''))) / length(v_old_chunks) <> 1
     OR (length(v_def) - length(replace(v_def, v_old_trim, ''))) / length(v_old_trim) <> 1 THEN
    RAISE EXCEPTION 'ca_roll_hand_stats_forward anchor mismatch'
      USING ERRCODE = '55000';
  END IF;
  EXECUTE replace(replace(replace(v_def, v_old_deadline, v_new_deadline), v_old_chunks, v_new_chunks), v_old_trim, v_new_trim);
END $edit_roll_hand_stats_forward$;
-- 4b. public.sp_prune_hand_history(p_batch integer DEFAULT 2500):
--     Prime-Time (19:45-22:30 America/Chicago) micro-cap (15 vs 75 off-peak) + 4s local timeout.
CREATE OR REPLACE FUNCTION public.sp_prune_hand_history(p_batch integer DEFAULT 2500) RETURNS integer LANGUAGE plpgsql SET search_path TO 'public', 'pg_temp' SET statement_timeout TO '20s'
AS $function$
DECLARE
  v_days integer;
  v_window interval;
  v_doomed uuid[];
  v_keepers uuid[];
  v_deleted integer := 0;
  v_round integer;
  v_pass_length constant interval := interval '60 minutes';
  v_resume_after timestamptz;
  v_pass_started timestamptz;
  v_reached timestamptz;
  v_resume_id uuid;
  v_reached_id uuid;
  v_prime_time boolean := ((clock_timestamp() AT TIME ZONE 'America/Chicago')::time BETWEEN time '19:45' AND time '22:30');
  v_cap integer := CASE WHEN v_prime_time THEN 15 ELSE 75 END;
BEGIN
  IF v_prime_time THEN PERFORM set_config('statement_timeout', '4s', true);
  END IF;
  IF public.fn_platform_frozen() IS DISTINCT FROM false THEN RETURN 0; END IF;
  IF pg_catalog.pg_try_advisory_xact_lock_shared(530090,2) IS NOT TRUE THEN RETURN 0; END IF;
  IF pg_catalog.pg_try_advisory_xact_lock_shared(530090,1) IS NOT TRUE THEN RETURN 0; END IF;
  IF public.fn_platform_frozen() IS DISTINCT FROM false THEN RETURN 0; END IF;
  SELECT greatest(coalesce(horse_retention_days,8),1) INTO v_days FROM public.hand_history_retention_policy LIMIT 1;
  IF v_days IS NULL THEN v_days := 8; END IF;
  v_window := make_interval(days=>v_days);
  INSERT INTO smarter_private.hand_history_prune_cursor(singleton) VALUES(true) ON CONFLICT DO NOTHING;
  SELECT c.resume_after,c.pass_started_at,c.resume_id INTO v_resume_after,v_pass_started,v_resume_id FROM smarter_private.hand_history_prune_cursor c WHERE c.singleton FOR UPDATE;
  IF v_pass_started IS NULL OR (v_resume_after IS NOT NULL AND v_resume_id IS NULL AND v_pass_started<clock_timestamp()-v_pass_length) THEN v_resume_after := NULL;
    v_resume_id := NULL;
    v_pass_started := clock_timestamp();
  END IF;
  v_doomed := NULL;
  v_keepers := NULL;
  WITH scanned AS MATERIALIZED ( SELECT hh.id,hh.created_at FROM public.hand_history hh WHERE hh.has_human IS FALSE AND hh.created_at<now()-v_window AND hh.created_at>=COALESCE(v_resume_after,'-infinity'::timestamptz)
       AND (v_resume_id IS NULL OR (hh.created_at,hh.id)>(v_resume_after,v_resume_id)) ORDER BY hh.created_at,hh.id LIMIT LEAST(GREATEST(p_batch,1),v_cap) ), cited AS MATERIALIZED ( SELECT DISTINCT sr->>'id' AS id
      FROM smarter_private.original_inventory_restoration_cases rc, jsonb_array_elements(rc.source_refs) sr WHERE EXISTS (SELECT 1 FROM scanned)
       AND sr->>'kind' IN ('atomic_economics','signed_economics') ), candidates AS ( SELECT hh.id,hh.players,hh.created_at,
           (hh.table_id IS NULL AND hh.tournament_id IS NULL AND hh.players = '[]'::jsonb) AS unattached FROM scanned scan CROSS JOIN LATERAL ( SELECT locked.* FROM public.hand_history locked
         WHERE locked.id=scan.id FOR UPDATE SKIP LOCKED -- @lifecycle-exclusive-lock: locks only public.hand_history row for prune disposal; public.tournaments below is a read-only NOT EXISTS filter
      ) hh WHERE hh.has_human IS FALSE AND NOT EXISTS (SELECT 1 FROM smarter_private.hand_submissions original
         WHERE original.table_id=hh.table_id AND original.hand_number=hh.hand_number AND (original.request#>'{p_hand_row,has_human}') IS DISTINCT FROM 'false'::jsonb)
       AND NOT EXISTS (SELECT 1 FROM public.poker_diamond_jackpot_hits dj WHERE dj.table_id=hh.table_id AND dj.hand_number=hh.hand_number AND dj.paid) AND hh.reported IS NOT true
       AND NOT EXISTS (SELECT 1 FROM smarter_private.tournament_abort_hand_dispositions ad WHERE ad.table_id=hh.table_id) AND smarter_private.horse_cash_retention_accounting_ready(hh.table_id,hh.hand_number)
       AND (hh.table_id IS NULL OR EXISTS (SELECT 1 FROM public.hand_atomic_commits a WHERE a.hand_id=hh.id AND a.table_id=hh.table_id AND a.hand_number=hh.hand_number AND isfinite(a.post_commit_completed_at) AND a.post_commit_completed_at<now()-v_window AND a.post_commit_result->>'ok'='true'))
       AND hh.created_at<now()-v_window AND NOT EXISTS (SELECT 1 FROM cited WHERE cited.id=hh.id::text) AND NOT EXISTS ( SELECT 1 FROM public.bbj_payouts bp WHERE bp.table_id=hh.table_id AND bp.hand_number=hh.hand_number) AND NOT EXISTS (
         SELECT 1 FROM public.hand_projection_outbox o WHERE o.hand_id=hh.id) AND NOT EXISTS ( SELECT 1 FROM public.tournament_knockout_candidates c WHERE c.hand_id=hh.id AND c.state='pending')
       AND (hh.tournament_id IS NULL OR NOT EXISTS ( SELECT 1 FROM public.tournaments ut WHERE ut.id=hh.tournament_id AND (upper(COALESCE(ut.status::text,'')) NOT IN ('COMPLETED','CANCELLED','CANCELED')
                 OR COALESCE(ut.bounty_pool,0)>COALESCE(ut.bounty_pool_paid,0) OR EXISTS (SELECT 1 FROM public.tournament_escrow ue
                             WHERE ue.tournament_id=ut.id AND ue.closed_at IS NULL)))) AND NOT smarter_private.f06_hand_cards_unresolved(hh.table_id,hh.hand_number::bigint)
       AND NOT smarter_private.f06_movement_boundary_retained(hh.table_id,hh.hand_number::bigint) AND ((hh.table_id IS NULL AND hh.tournament_id IS NULL AND hh.players = '[]'::jsonb) OR EXISTS ( SELECT 1 FROM public.tables tb
         LEFT JOIN public.tournaments t ON t.id=tb.tournament_id WHERE tb.id=hh.table_id AND (hh.tournament_id IS NULL OR hh.tournament_id=tb.tournament_id) AND ( (hh.tournament_id IS NULL AND tb.tournament_id IS NULL) OR ( t.id IS NOT NULL
                AND NULLIF(btrim(t.variant::text),'') IS NOT NULL AND NULLIF(btrim(t.tournament_type::text),'') IS NOT NULL AND (
                  (lower(t.variant::text)<>'spin' AND upper(t.tournament_type::text)<>'SPIN') OR (upper(COALESCE(t.status::text,''))='COMPLETED'
                      AND EXISTS ( SELECT 1 FROM public.tournament_terminal_settlements terminal WHERE terminal.tournament_id=t.id)) OR (upper(COALESCE(t.status::text,'')) IN ('CANCELLED','CANCELED') AND EXISTS (
                        SELECT 1 FROM public.tournament_cancellation_receipts cancellation WHERE cancellation.tournament_id=t.id)) ) ) ) ))
     ORDER BY hh.created_at LIMIT LEAST(GREATEST(p_batch,1),v_cap) ), classified AS ( SELECT c.id,c.created_at, CASE WHEN c.unattached THEN false
        WHEN jsonb_typeof(c.players) IS DISTINCT FROM 'array' THEN true WHEN jsonb_array_length(c.players)=0 THEN true ELSE EXISTS ( SELECT 1
            FROM jsonb_array_elements(c.players) e LEFT JOIN public.profiles p ON p.id=(CASE WHEN length(e.value->>'userId')=36 AND pg_catalog.regexp_like( e.value->>'userId',
                 '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
               ) THEN (e.value->>'userId')::uuid END) WHERE p.id IS NULL OR p.is_horse IS NOT true) END AS is_human FROM candidates c )
  SELECT array_agg(id) FILTER (WHERE is_human IS false), array_agg(id) FILTER (WHERE is_human IS DISTINCT FROM false), (SELECT created_at FROM scanned ORDER BY created_at DESC,id DESC LIMIT 1),
         (SELECT id FROM scanned ORDER BY created_at DESC,id DESC LIMIT 1) INTO v_doomed,v_keepers,v_reached,v_reached_id FROM classified;
  IF v_reached IS NULL THEN v_resume_after := now()-v_window;
    v_resume_id := NULL;
  ELSE v_resume_after := v_reached;
    v_resume_id := v_reached_id;
    IF v_keepers IS NOT NULL AND cardinality(v_keepers)>0 THEN UPDATE public.hand_history SET has_human=true WHERE id=ANY(v_keepers);
    END IF;
    IF v_doomed IS NOT NULL AND cardinality(v_doomed)>0 THEN PERFORM smarter_private.hand_submission_retention_disposal(v_doomed,
        'Retention pruned this settled hand under the horse hand-history policy; its durable record (atomic commit and history) has aged out, so the retained settlement request is closed here and must never be applied again. Zero credit: the hand settled when it was played.');
      PERFORM smarter_private.compact_horse_settlement_keys(v_doomed);
      PERFORM smarter_private.compact_horse_cash_play_contents(v_doomed);
      PERFORM smarter_private.archive_pruned_hand_index(v_doomed);
      DELETE FROM public.hand_atomic_commits WHERE hand_id=ANY(v_doomed);
      DELETE FROM public.hand_history WHERE id=ANY(v_doomed);
      GET DIAGNOSTICS v_round=ROW_COUNT;
      v_deleted := v_deleted+v_round;
    END IF;
  END IF;
  UPDATE smarter_private.hand_history_prune_cursor SET resume_after=v_resume_after,resume_id=v_resume_id,pass_started_at=v_pass_started,updated_at=clock_timestamp() WHERE singleton;
  RETURN v_deleted;
END;
$function$;
REVOKE ALL ON FUNCTION public.sp_prune_hand_history(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sp_prune_hand_history(integer) TO service_role;
-- 4c. public.fn_prune_horse_adaptive_journal():
--     Micro-caps Prime-Time work (25 items, 2 MB, 350 ms) and suppresses 1s catch-up spin.
CREATE OR REPLACE FUNCTION public.fn_prune_horse_adaptive_journal() RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'public', 'smarter_private' SET lock_timeout TO '2s'
AS $function$
DECLARE
  candidate record; member record; attempted uuid[]:='{}'; member_ids uuid[]; batch record;
  membership_count integer:=0; membership_bytes bigint:=0;
  n integer; work_count integer; statistics_count integer:=0; raw_count integer:=0; retired_count integer:=0;
  prime_time boolean:=((clock_timestamp() AT TIME ZONE 'America/Chicago')::time BETWEEN time '19:45' AND time '22:30');
  item_cap integer:=CASE WHEN prime_time THEN 25 ELSE 250 END;
  byte_cap bigint:=CASE WHEN prime_time THEN 2097152 ELSE 16777216 END;
  deadline timestamptz:=clock_timestamp()+CASE WHEN prime_time THEN interval '350 milliseconds' ELSE interval '2 seconds' END;
  budget_reached boolean:=false;
  membership_pending boolean; retirement_pending boolean:=false; hands_scanned integer:=0;
  scan smarter_private.horse_adaptive_retention_activation; remaining_window boolean;
  retired_hands text[]:='{}'; kept jsonb; statistics_cutoff_ms bigint;
BEGIN
 IF NOT pg_try_advisory_xact_lock(hashtextextended('horse-adaptive-work-capacity-v1',0)) THEN RETURN jsonb_build_object('version',3,'status','unavailable','reason','capacity_busy'); END IF;
 WITH candidate AS (SELECT batch_key FROM public.horse_adaptive_journal_work WHERE state='completed' AND completed_at<clock_timestamp()-interval '32 days'
  ORDER BY completed_at,batch_key LIMIT CASE WHEN prime_time THEN 25 ELSE 100 END FOR UPDATE SKIP LOCKED) DELETE FROM public.horse_adaptive_journal_work w USING candidate c WHERE w.batch_key=c.batch_key;
 GET DIAGNOSTICS work_count=ROW_COUNT;
 FOR batch IN SELECT batch_key,COALESCE(octet_length(canonical_payload),0) bytes FROM public.horse_adaptive_observation_batches WHERE NOT retention_membership_ready ORDER BY recorded_at,batch_key LIMIT item_cap FOR UPDATE SKIP LOCKED LOOP
  IF clock_timestamp()>=deadline OR membership_bytes+batch.bytes>byte_cap THEN budget_reached:=true; EXIT; END IF;
  PERFORM smarter_private.register_horse_adaptive_batch_membership(batch.batch_key);
  membership_count:=membership_count+1; membership_bytes:=membership_bytes+batch.bytes;
 END LOOP;
 membership_pending:=EXISTS(SELECT 1 FROM public.horse_adaptive_observation_batches WHERE NOT retention_membership_ready LIMIT 1);
 SELECT * INTO scan FROM smarter_private.horse_adaptive_retention_activation WHERE singleton FOR UPDATE;
 IF NOT membership_pending AND scan.enabled THEN IF scan.scan_through_qualified_at IS NULL THEN SELECT qualified_at,hand_id INTO scan.scan_through_qualified_at,scan.scan_through_hand_id
   FROM smarter_private.horse_adaptive_disposal_certificates WHERE (retired_at IS NULL OR raw_format_version<2) ORDER BY qualified_at DESC,hand_id DESC LIMIT 1;
  END IF;
  IF scan.scan_through_qualified_at IS NOT NULL THEN FOR candidate IN SELECT hand_id,qualified_at FROM smarter_private.horse_adaptive_disposal_certificates
    WHERE (retired_at IS NULL OR raw_format_version<2) AND (qualified_at,hand_id)<=(scan.scan_through_qualified_at,scan.scan_through_hand_id)
    AND (scan.scan_after_qualified_at IS NULL OR (qualified_at,hand_id)>(scan.scan_after_qualified_at,scan.scan_after_hand_id)) ORDER BY qualified_at,hand_id LIMIT item_cap FOR UPDATE SKIP LOCKED LOOP EXIT WHEN hands_scanned>=item_cap;
    IF clock_timestamp()>=deadline THEN budget_reached:=true; EXIT; END IF;
    IF NOT candidate.hand_id=ANY(attempted) THEN member_ids:=ARRAY(SELECT DISTINCT x.h::uuid FROM ( SELECT (t.value#>>'{}')::jsonb->>2 h
      FROM smarter_private.horse_adaptive_disposal_certificates s JOIN smarter_private.horse_adaptive_batch_hand_membership m ON m.hand_digest=s.hand_digest JOIN public.horse_adaptive_observation_batches b ON b.batch_key=m.batch_key
      CROSS JOIN LATERAL jsonb_array_elements(b.canonical_payload::jsonb->7) t WHERE s.hand_id=candidate.hand_id) x
      WHERE x.h ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')||candidate.hand_id;
     FOR member IN SELECT c.hand_id FROM smarter_private.horse_adaptive_disposal_certificates c WHERE c.hand_id=ANY(member_ids) AND NOT c.hand_id=ANY(attempted) AND (c.retired_at IS NULL OR c.raw_format_version<2)
      AND (c.qualified_at,c.hand_id)>=(candidate.qualified_at,candidate.hand_id) AND (c.qualified_at,c.hand_id)<=(scan.scan_through_qualified_at,scan.scan_through_hand_id)
      ORDER BY c.hand_id<>candidate.hand_id,c.qualified_at,c.hand_id LIMIT item_cap-hands_scanned FOR UPDATE SKIP LOCKED LOOP IF member.hand_id<>candidate.hand_id AND clock_timestamp()>=deadline THEN budget_reached:=true; EXIT; END IF;
      n:=smarter_private.retire_horse_adaptive_hand_deferred(member.hand_id); raw_count:=raw_count+n;
      hands_scanned:=hands_scanned+1; attempted:=attempted||member.hand_id;
      IF EXISTS(SELECT 1 FROM smarter_private.horse_adaptive_disposal_certificates WHERE hand_id=member.hand_id AND retired_at IS NOT NULL AND raw_format_version=2) THEN
       retired_count:=retired_count+1; retired_hands:=retired_hands||member.hand_id::text;
      END IF;
     END LOOP;
    END IF;
    scan.scan_after_qualified_at:=candidate.qualified_at;scan.scan_after_hand_id:=candidate.hand_id;
    EXIT WHEN budget_reached;
   END LOOP;
   IF cardinality(retired_hands)>0 THEN FOR batch IN SELECT DISTINCT m.batch_key FROM smarter_private.horse_adaptive_batch_hand_membership m
     JOIN smarter_private.horse_adaptive_disposal_certificates c ON c.hand_digest=m.hand_digest WHERE c.hand_id=ANY(retired_hands::uuid[]) ORDER BY m.batch_key LOOP
     SELECT canonical_payload::jsonb INTO kept FROM public.horse_adaptive_observation_batches WHERE batch_key=batch.batch_key FOR UPDATE;
     IF kept IS NOT NULL THEN kept:=jsonb_set(kept,'{7}',COALESCE((SELECT jsonb_agg(value ORDER BY ordinality) FROM jsonb_array_elements(kept->7) WITH ORDINALITY WHERE NOT COALESCE((value#>>'{}')::jsonb->>2=ANY(retired_hands),false)),'[]'::jsonb));
      UPDATE public.horse_adaptive_observation_batches SET canonical_payload=kept::text,retention_compacted=true WHERE batch_key=batch.batch_key;
     END IF;
    END LOOP;
   END IF;
   remaining_window:=EXISTS(SELECT 1 FROM smarter_private.horse_adaptive_disposal_certificates WHERE (retired_at IS NULL OR raw_format_version<2)
    AND (qualified_at,hand_id)<=(scan.scan_through_qualified_at,scan.scan_through_hand_id) AND (scan.scan_after_qualified_at IS NULL OR (qualified_at,hand_id)>(scan.scan_after_qualified_at,scan.scan_after_hand_id)) LIMIT 1);
   retirement_pending:=remaining_window OR EXISTS(SELECT 1 FROM smarter_private.horse_adaptive_disposal_certificates
    WHERE (retired_at IS NULL OR raw_format_version<2) AND (qualified_at,hand_id)>(scan.scan_through_qualified_at,scan.scan_through_hand_id) LIMIT 1);
   IF NOT remaining_window THEN scan.scan_after_qualified_at:=NULL;scan.scan_after_hand_id:=NULL;
    scan.scan_through_qualified_at:=NULL;scan.scan_through_hand_id:=NULL;
   END IF;
   UPDATE smarter_private.horse_adaptive_retention_activation SET scan_after_qualified_at=scan.scan_after_qualified_at,scan_after_hand_id=scan.scan_after_hand_id,
    scan_through_qualified_at=scan.scan_through_qualified_at,scan_through_hand_id=scan.scan_through_hand_id WHERE singleton;
  END IF;
 END IF;
 statistics_cutoff_ms:=floor(extract(epoch FROM (clock_timestamp()-interval '30 days'))*1000)::bigint;
 IF NOT prime_time AND clock_timestamp()<deadline THEN WITH expired AS (SELECT tableoid, ctid FROM smarter_private.horse_adaptive_statistics WHERE observed_at_ms<statistics_cutoff_ms ORDER BY observed_at_ms LIMIT 1000)
  DELETE FROM smarter_private.horse_adaptive_statistics s USING expired e WHERE s.tableoid=e.tableoid AND s.ctid=e.ctid;
  GET DIAGNOSTICS statistics_count=ROW_COUNT;
 ELSIF NOT prime_time THEN IF (SELECT min(observed_at_ms) FROM smarter_private.horse_adaptive_statistics)<statistics_cutoff_ms THEN budget_reached:=true; END IF;
 END IF;
 RETURN jsonb_build_object('version',3,'status','pruned','completedWork',work_count,'batches',0, 'observations',raw_count,'retiredHands',retired_count,'statisticsExpired',statistics_count, 'membershipsRegistered',membership_count,
  'membershipPending',CASE WHEN prime_time THEN false ELSE membership_pending END, 'handsScanned',hands_scanned,
  'retirementPending',CASE WHEN prime_time THEN false ELSE retirement_pending END, 'budgetReached',CASE WHEN prime_time THEN false ELSE budget_reached END);
END $function$;
REVOKE ALL ON FUNCTION public.fn_prune_horse_adaptive_journal() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_prune_horse_adaptive_journal() TO service_role;
-- ---------------------------------------------------------------------------
-- 5. Item #11b: 15-Second Global Reaper Cadence Gate in fn_cash_clusters_tick_all_uncapped
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS smarter_private.cash_cluster_reaper_state ( singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton), last_reaped_at timestamptz );
ALTER TABLE smarter_private.cash_cluster_reaper_state ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE smarter_private.cash_cluster_reaper_state FROM PUBLIC, anon, authenticated, service_role;
INSERT INTO smarter_private.cash_cluster_reaper_state (singleton, last_reaped_at) VALUES (true, NULL) ON CONFLICT (singleton) DO NOTHING;
CREATE OR REPLACE FUNCTION public.fn_cash_clusters_tick_all_uncapped(p_eligible jsonb DEFAULT '{}'::jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  w record;
  v_now timestamptz := clock_timestamp();
  v_games integer := 0;
  v_ticked integer := 0;
  v_errors integer := 0;
  v_rested integer := 0;
  v_balanced integer := 0;
  v_bal integer;
  v_eligible integer;
  v_anyone_seated boolean;
  v_res jsonb;
  v_results jsonb := '[]'::jsonb;
  v_rested_games jsonb := '[]'::jsonb;
  v_sqlstate text;
  v_message text;
  v_budget interval := interval '5500 milliseconds';
  v_lock_wait text := '2000ms';
  v_deferred integer := 0;
  v_run_reapers boolean := false;
  v_reaped jsonb := '{"ok":true,"skipped":"cadence_15s"}'::jsonb;
  v_lightning_reaped jsonb := '{"ok":true,"skipped":"cadence_15s"}'::jsonb;
  v_disconnects_reaped jsonb := '{"ok":true,"skipped":"cadence_15s"}'::jsonb;
  v_lightning_synced jsonb := '[]'::jsonb;
  v_lightning_driven jsonb := '[]'::jsonb;
  lc record;
  v_deferred_games jsonb := '[]'::jsonb;
BEGIN
  PERFORM set_config('lock_timeout', v_lock_wait, true);
  PERFORM set_config('ca.cluster_pass_deadline', (v_now + v_budget)::text, true);
  IF public.fn_platform_frozen() THEN RETURN jsonb_build_object('ok', false, 'skipped', 'frozen', 'games', 0, 'ticked', 0, 'errors', 0, 'rested', 0, 'balanced', 0, 'results', '[]'::jsonb, 'rested_games', '[]'::jsonb);
  END IF;
  UPDATE smarter_private.cash_cluster_reaper_state SET last_reaped_at = v_now WHERE ctid IN ( SELECT s.ctid FROM smarter_private.cash_cluster_reaper_state s WHERE s.singleton
        AND (s.last_reaped_at IS NULL OR s.last_reaped_at <= v_now - interval '15 seconds') FOR UPDATE SKIP LOCKED ) RETURNING true INTO v_run_reapers;
  IF COALESCE(v_run_reapers, false) THEN
    BEGIN
      v_reaped := public.fn_cash_cluster_reap_stuck_conversions();
    EXCEPTION WHEN OTHERS THEN GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE, v_message = MESSAGE_TEXT;
      v_reaped := jsonb_build_object('ok', false, 'sqlstate', v_sqlstate, 'message', v_message);
    END;
    BEGIN
      v_lightning_reaped := public.fn_lightning_reap_formations();
    EXCEPTION WHEN OTHERS THEN GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE, v_message = MESSAGE_TEXT;
      v_lightning_reaped := jsonb_build_object('ok', false, 'sqlstate', v_sqlstate, 'message', v_message);
    END;
    BEGIN
      v_disconnects_reaped := public.fn_lightning_reap_expired_disconnects();
    EXCEPTION WHEN OTHERS THEN GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE, v_message = MESSAGE_TEXT;
      v_disconnects_reaped := jsonb_build_object('ok', false, 'sqlstate', v_sqlstate, 'message', v_message);
    END;
  END IF;
  FOR lc IN SELECT cg.id FROM public.cash_games cg WHERE (coalesce(cg.lightning_enabled, false) AND coalesce(cg.must_move, false))
        OR cg.cluster_mode IN ('pending_on', 'lightning', 'pending_off', 'draining') OR EXISTS (SELECT 1 FROM public.lightning_cluster_drain d
                    WHERE d.cluster_id = cg.id AND d.completed_at IS NULL) ORDER BY cg.id LOOP IF clock_timestamp() - v_now > v_budget THEN v_lightning_driven := v_lightning_driven || jsonb_build_object( 'cluster_id', lc.id, 'deferred', true);
      CONTINUE;
    END IF;
    v_lightning_driven := v_lightning_driven || public.fn_cash_cluster_lightning_drive(lc.id);
  END LOOP;
  FOR lc IN SELECT cg.id FROM public.cash_games cg WHERE cg.cluster_mode = 'lightning' OR EXISTS (SELECT 1 FROM public.lightning_pool_slot sl
                    WHERE sl.cluster_id = cg.id AND sl.closed_at IS NULL) ORDER BY cg.id LOOP IF clock_timestamp() - v_now > v_budget THEN v_lightning_synced := v_lightning_synced || jsonb_build_object( 'cluster_id', lc.id, 'deferred', true);
      CONTINUE;
    END IF;
    BEGIN
      v_lightning_synced := v_lightning_synced || jsonb_build_object( 'cluster_id', lc.id, 'result', public.fn_lightning_pool_slots_sync(lc.id));
    EXCEPTION WHEN OTHERS THEN GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE, v_message = MESSAGE_TEXT;
      v_lightning_synced := v_lightning_synced || jsonb_build_object( 'cluster_id', lc.id, 'error', jsonb_build_object('sqlstate', v_sqlstate, 'message', v_message));
    END;
  END LOOP;
  FOR w IN SELECT l.game_id, l.club_id, l.main1_table_id, l.state, l.enabled, g.last_tick_at, coalesce((p_eligible ->> (l.main1_table_id::text))::integer, 0) AS eligible FROM public.fn_cash_clusters_to_tick() l
      JOIN public.cash_games g ON g.id = l.game_id ORDER BY g.last_tick_at NULLS FIRST, g.created_at LOOP v_games := v_games + 1;
    IF NOT ( w.state = 'live' OR NOT w.enabled OR w.eligible > 0 OR w.last_tick_at IS NULL OR w.last_tick_at < v_now - interval '180 seconds'
    ) THEN v_anyone_seated := EXISTS ( SELECT 1 FROM public.tables t JOIN public.table_seats ts ON ts.table_id = t.id AND ts.left_at IS NULL WHERE t.cluster_id = w.game_id AND t.lifecycle <> 'closed' );
      IF NOT v_anyone_seated THEN v_rested := v_rested + 1;
        v_rested_games := v_rested_games || jsonb_build_object( 'game_id', w.game_id, 'main1_table_id', w.main1_table_id, 'enabled', w.enabled, 'state', w.state );
        CONTINUE;
      END IF;
    END IF;
    IF clock_timestamp() - v_now > v_budget THEN v_deferred := v_deferred + 1;
      v_deferred_games := v_deferred_games || jsonb_build_object( 'game_id', w.game_id, 'main1_table_id', w.main1_table_id, 'enabled', w.enabled, 'state', w.state );
      CONTINUE;
    END IF;
    v_eligible := w.eligible;
    BEGIN
      v_res := public.fn_cash_cluster_tick_uncapped(w.game_id, v_eligible);
      v_ticked := v_ticked + 1;
      v_bal := public.fn_cash_cluster_balance(w.game_id, v_now);
      v_balanced := v_balanced + coalesce(v_bal, 0);
      v_results := v_results || jsonb_build_object( 'game_id', w.game_id, 'main1_table_id', w.main1_table_id, 'enabled', w.enabled, 'state', w.state, 'balanced', coalesce(v_bal, 0), 'result', coalesce(v_res, '{}'::jsonb) );
    EXCEPTION WHEN OTHERS THEN GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE, v_message = MESSAGE_TEXT;
      v_errors := v_errors + 1;
      INSERT INTO public.cash_cluster_events (game_id, table_id, kind, payload) VALUES (w.game_id, w.main1_table_id, 'controller_tick_error', jsonb_build_object('sqlstate', v_sqlstate, 'message', v_message, 'eligible_horses', v_eligible));
      v_results := v_results || jsonb_build_object( 'game_id', w.game_id, 'main1_table_id', w.main1_table_id, 'enabled', w.enabled, 'state', w.state, 'error', jsonb_build_object('sqlstate', v_sqlstate, 'message', v_message) );
    END;
  END LOOP;
  RETURN jsonb_build_object( 'ok', true, 'games', v_games, 'reaped', v_reaped, 'lightning_reaped', v_lightning_reaped, 'disconnects_reaped', v_disconnects_reaped, 'lightning_synced', v_lightning_synced, 'lightning_driven', v_lightning_driven,
    'ticked', v_ticked, 'errors', v_errors, 'rested', v_rested, 'deferred', v_deferred, 'balanced', v_balanced,
    'elapsed_ms', round(extract(epoch from (clock_timestamp() - v_now)) * 1000), 'results', v_results, 'rested_games', v_rested_games || v_deferred_games );
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_cash_clusters_tick_all_uncapped(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_cash_clusters_tick_all_uncapped(jsonb) TO service_role;
-- ---------------------------------------------------------------------------
-- 6. Item #12: FK-Safe Bounded 14-Day Terminal push_outbox Retention
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_ca_prune_push_outbox( p_keep interval DEFAULT interval '14 days', p_batch integer DEFAULT 5000 ) RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_prime_time boolean := ((clock_timestamp() AT TIME ZONE 'America/Chicago')::time BETWEEN time '19:45' AND time '22:30');
  v_cap integer := CASE WHEN v_prime_time THEN 500 ELSE 5000 END;
  v_batch integer := LEAST(v_cap, GREATEST(COALESCE(p_batch, v_cap), 1));
  v_cutoff timestamptz;
  v_deleted integer := 0;
BEGIN
  IF p_keep IS NULL OR p_keep < interval '14 days' THEN RAISE EXCEPTION 'push_outbox retention keeps at least 14 days' USING ERRCODE = '22023';
  END IF;
  IF to_regclass('public.push_outbox') IS NULL THEN RETURN 0;
  END IF;
  v_cutoff := now() - p_keep;
  WITH doomed AS MATERIALIZED ( SELECT po.id FROM public.push_outbox po WHERE po.status IN ('sent', 'skipped') AND po.created_at < v_cutoff AND ( to_regclass('smarter_private.reliability_notifications') IS NULL OR NOT EXISTS ( SELECT 1
             FROM smarter_private.reliability_notifications rn WHERE rn.push_outbox_id = po.id ) ) ORDER BY po.created_at ASC, po.id ASC LIMIT v_batch FOR UPDATE OF po SKIP LOCKED ) DELETE FROM public.push_outbox p USING doomed d WHERE p.id = d.id;
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted;
END $function$;
REVOKE ALL ON FUNCTION public.fn_ca_prune_push_outbox(interval, integer) FROM PUBLIC, anon, authenticated, service_role;
DO $edit_prune_operational_telemetry_p7$
DECLARE
  v_fn regprocedure := 'public.fn_ca_prune_operational_telemetry(interval,interval,integer)'::regprocedure;
  v_def text := pg_get_functiondef(v_fn);
  v_old_decl text := $old$  v_wakes_deleted integer := 0;
BEGIN$old$;
  v_new_decl text := $new$  v_wakes_deleted integer := 0;
  v_push_deleted integer := 0;
BEGIN$new$;
  v_old_skip text := $old$      'wakes_deleted', 0
    );$old$;
  v_new_skip text := $new$      'wakes_deleted', 0,
      'push_outbox_deleted', 0
    );$new$;
  v_old_ret text := $old$  RETURN jsonb_build_object(
    'skipped', false,
    'cron_deleted', v_cron_deleted,
    'heartbeat_deleted', v_hb_deleted,
    'wakes_deleted', v_wakes_deleted
  );$old$;
  v_new_ret text := $new$  IF to_regprocedure('public.fn_ca_prune_push_outbox(interval,integer)') IS NOT NULL THEN
    v_push_deleted := public.fn_ca_prune_push_outbox(
      interval '14 days',
      LEAST(v_batch, 5000)
    );
  END IF;

  IF NOT ((clock_timestamp() AT TIME ZONE 'America/Chicago')::time BETWEEN time '19:45' AND time '22:30')
     AND to_regprocedure('smarter_private.reconcile_stale_operational_alert_mirrors(integer)') IS NOT NULL THEN
    PERFORM smarter_private.reconcile_stale_operational_alert_mirrors(500);
  END IF;

  RETURN jsonb_build_object(
    'skipped', false,
    'cron_deleted', v_cron_deleted,
    'heartbeat_deleted', v_hb_deleted,
    'wakes_deleted', v_wakes_deleted,
    'push_outbox_deleted', v_push_deleted
  );$new$;
BEGIN
  IF position('push_outbox_deleted' IN v_def) > 0 THEN
    RETURN;
  END IF;
  IF (length(v_def) - length(replace(v_def, v_old_decl, ''))) / length(v_old_decl) <> 1
     OR (length(v_def) - length(replace(v_def, v_old_skip, ''))) / length(v_old_skip) <> 1
     OR (length(v_def) - length(replace(v_def, v_old_ret, ''))) / length(v_old_ret) <> 1 THEN
    RAISE EXCEPTION 'public.fn_ca_prune_operational_telemetry phase7 anchor mismatch'
      USING ERRCODE = '55000';
  END IF;
  EXECUTE replace(replace(replace(v_def, v_old_decl, v_new_decl), v_old_skip, v_new_skip), v_old_ret, v_new_ret);
END $edit_prune_operational_telemetry_p7$;
REVOKE ALL ON FUNCTION public.fn_ca_prune_operational_telemetry(interval, interval, integer) FROM PUBLIC, anon, authenticated, service_role;
-- ---------------------------------------------------------------------------
-- 7. Item #19 & #20: Stagger tourney_money_conservation_deep_daily Off Prime Time
--    & < 5 ms Sealed-Period Fast-Exit in fn_union_settlement_cascade_due()
-- ---------------------------------------------------------------------------
DO $stagger_deep_daily$
DECLARE
  v_jobid bigint;
BEGIN
  IF NOT EXISTS ( SELECT 1 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'cron' AND p.proname = 'alter_job' ) THEN RETURN;
  END IF;
  SELECT jobid INTO v_jobid FROM cron.job WHERE jobname = 'tourney_money_conservation_deep_daily' LIMIT 1;
  IF v_jobid IS NOT NULL THEN PERFORM cron.alter_job(v_jobid, schedule := '26 11 * * *');
  END IF;
END $stagger_deep_daily$;
CREATE TABLE IF NOT EXISTS smarter_private.weekly_accounting_sealed_periods ( period_end timestamptz PRIMARY KEY, sealed_at timestamptz NOT NULL DEFAULT clock_timestamp() );
ALTER TABLE smarter_private.weekly_accounting_sealed_periods ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE smarter_private.weekly_accounting_sealed_periods FROM PUBLIC, anon, authenticated, service_role;
CREATE OR REPLACE FUNCTION public.fn_union_settlement_cascade_due() RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' SET work_mem TO '128MB'
AS $function$
DECLARE
  v_now timestamptz := clock_timestamp();
  v_wk timestamptz;
  v_prev_wk timestamptz;
  v_due timestamptz;
  v_has_pending_work boolean := false;
  v_advance jsonb;
  v_promo jsonb;
  v_weekly_phase jsonb;
  v_close jsonb;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN RAISE EXCEPTION 'service_role_required' USING ERRCODE = '42501';
  END IF;
  IF COALESCE(current_setting('app.weekly_accounting_chunked', true), '') <> 'on' AND current_setting('statement_timeout') NOT IN ('0', '0ms')
     AND current_setting('statement_timeout')::interval < interval '60 seconds' THEN RETURN jsonb_build_object( 'success', true, 'checked', 0,
      'failed', 0, 'visited_scopes', 0, 'more_remaining', true, 'observed_at', v_now, 'detail', '[]'::jsonb, 'deferred_to', 'union-weekly-rakeback-close' );
  END IF;
  v_wk := public.fn_union_week_start(v_now);
  v_due := public.fn_union_accounting_run_at(v_wk);
  v_prev_wk := public.fn_union_week_start(v_wk - interval '1 day');
  v_has_pending_work := ( EXISTS ( SELECT 1 FROM public.union_accounting_runs q WHERE q.status = 'running' AND q.result->>'chunk_committed' = 'true' ) OR EXISTS ( SELECT 1 FROM public.union_accounting_runs q WHERE q.status = 'failed' AND (
           q.result->>'error' = 'weekly_scope_time_budget_exhausted' OR q.result->>'sqlstate' IN ('40P01', '40001', '55P03') ) AND q.finished_at > v_now - interval '3 hours' ) OR EXISTS ( SELECT 1 FROM public.weekly_accounting_payout_pauses p
       WHERE p.period_end = v_wk AND p.phase <> 'released' ) OR public.fn_accounting_close_gate_lifted_unstarted() OR public.fn_union_pnl_inventory_seal_in_progress() OR public.fn_weekly_close_first_visits_pending() );
  IF NOT v_has_pending_work THEN IF v_now < v_due AND EXISTS ( SELECT 1 FROM smarter_private.weekly_accounting_sealed_periods s
          WHERE s.period_end = v_prev_wk ) THEN RETURN jsonb_build_object( 'success', true, 'checked', 0, 'failed', 0, 'observed_at', v_now, 'detail', '[]'::jsonb, 'fast_exit', 'not_yet_due' );
    END IF;
    IF v_now >= v_due AND EXISTS ( SELECT 1 FROM smarter_private.weekly_accounting_sealed_periods s WHERE s.period_end = v_wk ) THEN
      RETURN jsonb_build_object( 'success', true, 'checked', 0, 'failed', 0, 'observed_at', v_now, 'detail', '[]'::jsonb, 'fast_exit', 'period_sealed' );
    END IF;
  END IF;
  v_weekly_phase := smarter_private.weekly_payout_due();
  IF v_weekly_phase IS NOT NULL THEN RETURN v_weekly_phase;
  END IF;
  v_promo := public.fn_midway_weekly_horse_promo_due();
  IF v_promo->>'advanced' = 'true' OR v_promo->>'owns_tick' = 'true' THEN RETURN v_promo;
  END IF;
  v_advance := public.fn_accounting_close_windows_advance_due();
  IF v_advance IS NOT NULL THEN RETURN v_advance;
  END IF;
  v_close := public.fn_process_weekly_accounting(NULL);
  IF v_now >= v_due AND NOT v_has_pending_work AND v_close->>'success' = 'true' AND COALESCE((v_close->>'checked')::integer, -1) = 0
     AND COALESCE((v_close->>'failed')::integer, -1) = 0 AND COALESCE((v_close->>'more_remaining')::boolean, false) IS FALSE AND COALESCE((v_close->>'skipped')::boolean, false) IS FALSE
     AND (v_promo->>'reason' = 'already_paid' OR v_wk < '2026-10-19 07:00:00+00'::timestamptz) THEN
    INSERT INTO smarter_private.weekly_accounting_sealed_periods (period_end, sealed_at) VALUES (v_wk, clock_timestamp()) ON CONFLICT (period_end) DO NOTHING;
  END IF;
  RETURN v_close;
END $function$;
REVOKE ALL ON FUNCTION public.fn_union_settlement_cascade_due() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_union_settlement_cascade_due() TO service_role;
-- ---------------------------------------------------------------------------
-- 8. Mandatory Bounded Unwound Runtime Function Probes
-- ---------------------------------------------------------------------------
-- @probe-for: public.fn_process_tournament_horse_addons_batch
DO $probe_p7_addons$
DECLARE
  v_res jsonb;
BEGIN
  v_res := public.fn_process_tournament_horse_addons_batch( '00000000-0000-4000-8000-000000000000'::uuid, ARRAY[]::uuid[], 1 );
  IF COALESCE((v_res->>'ok')::boolean, false) IS NOT TRUE THEN RAISE EXCEPTION 'fn_process_tournament_horse_addons_batch probe failed: %', v_res;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe_p7_addons$;
-- @probe-for: public.fn_ca_engine_quiet_reason
DO $probe_p7_quiet_reason$
BEGIN
  IF public.fn_ca_engine_quiet_reason(NULL) IS NOT NULL THEN RAISE EXCEPTION 'fn_ca_engine_quiet_reason(NULL) must return NULL';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe_p7_quiet_reason$;
-- @probe-for: public.fn_ca_prune_push_outbox
DO $probe_p7_prune_push$
BEGIN
  BEGIN
    PERFORM public.fn_ca_prune_push_outbox(interval '1 day', 1);
    RAISE EXCEPTION 'fn_ca_prune_push_outbox must reject < 14 days';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe_p7_prune_push$;
-- @probe-for: public.fn_union_settlement_cascade_due
DO $probe_p7_weekly_due$
DECLARE
  v_res jsonb;
BEGIN
  PERFORM set_config('app.weekly_accounting_chunked', '', true);
  PERFORM set_config('statement_timeout', '8s', true);
  v_res := public.fn_union_settlement_cascade_due();
  IF COALESCE(v_res->>'deferred_to', '') <> 'union-weekly-rakeback-close' THEN RAISE EXCEPTION 'fn_union_settlement_cascade_due 8s deferral probe failed: %', v_res;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe_p7_weekly_due$;
COMMIT;
