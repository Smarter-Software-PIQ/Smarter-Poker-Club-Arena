-- Wave 2C: Hot-path missing indexes + high-churn table autovacuum tuning (2026-12-15)
--
-- Eliminates 5 remaining live production sequential-scan hot spots measured on
-- pg_stat_user_tables / pg_stat_statements without touching any money function
-- or overlapping PR #13408:
--   1. public.engine_maintenance_thaws(release_target_at) WHERE contract_version = 3
--      (1.8M seq scans / 3.0B tuples read).
--   2. public.cash_game_waitlist(user_id, status)
--      (128k calls/day scanning waitlist rows by user_id).
--   3. public.ca_promo_profit_head_components(tournament_id, user_id) and (head_generation_id)
--      (2.34B sequential tuple reads).
--   4. public.ca_hand_player_stat(created_at, user_id)
--      (eliminates 92 GB full-table scan in ca_roll_hand_stats_forward without modifying the function).
--   5. public.horse_observation_capture_work(created_at, request_key) WHERE state IN ('queued', 'leased')
--      (matches dequeue ORDER BY created_at, request_key).
--   6. Tighter autovacuum scale factors (0.05 vacuum / 0.02 analyze) on bloated
--      high-churn tables: cash_game_waitlist (62% dead), tournament_rake_settlements (53% dead),
--      tournament_payouts (46% dead), operational_alert_events (34% dead).
--
-- @live-proof: (SELECT count(*) = 6 FROM pg_catalog.pg_index i JOIN pg_catalog.pg_class c ON c.oid = i.indexrelid JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND i.indisvalid AND c.relname IN ('idx_engine_maintenance_thaws_release_target', 'idx_cash_game_waitlist_user_status', 'idx_ca_promo_profit_head_components_tourn_user', 'idx_ca_promo_profit_head_components_head_gen', 'idx_ca_hand_player_stat_created_user', 'idx_horse_capture_pending_order')) AND (SELECT count(*) = 4 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relname IN ('cash_game_waitlist', 'tournament_rake_settlements', 'tournament_payouts', 'operational_alert_events') AND 'autovacuum_vacuum_scale_factor=0.05' = ANY(coalesce(c.reloptions, ARRAY[]::text[])))

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_engine_maintenance_thaws_release_target
  ON public.engine_maintenance_thaws (release_target_at)
  WHERE contract_version = 3;

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_cash_game_waitlist_user_status
  ON public.cash_game_waitlist (user_id, status);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_ca_promo_profit_head_components_tourn_user
  ON public.ca_promo_profit_head_components (tournament_id, user_id);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_ca_promo_profit_head_components_head_gen
  ON public.ca_promo_profit_head_components (head_generation_id);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_ca_hand_player_stat_created_user
  ON public.ca_hand_player_stat (created_at, user_id);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_horse_capture_pending_order
  ON public.horse_observation_capture_work (created_at, request_key)
  WHERE state IN ('queued', 'leased');

BEGIN;

SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';

DO $$
DECLARE
  v_valid_count integer;
BEGIN
  SELECT count(*) INTO v_valid_count
  FROM pg_catalog.pg_index i
  JOIN pg_catalog.pg_class c ON c.oid = i.indexrelid
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public'
    AND i.indisvalid
    AND c.relname IN (
      'idx_engine_maintenance_thaws_release_target',
      'idx_cash_game_waitlist_user_status',
      'idx_ca_promo_profit_head_components_tourn_user',
      'idx_ca_promo_profit_head_components_head_gen',
      'idx_ca_hand_player_stat_created_user',
      'idx_horse_capture_pending_order'
    );

  IF v_valid_count <> 6 THEN
    RAISE EXCEPTION 'wave2_hot_path_indexes invalid: expected 6 valid indexes, found %', v_valid_count;
  END IF;
END $$;

ALTER TABLE public.cash_game_waitlist
  SET (autovacuum_vacuum_scale_factor = 0.05, autovacuum_analyze_scale_factor = 0.02);

ALTER TABLE public.tournament_rake_settlements
  SET (autovacuum_vacuum_scale_factor = 0.05, autovacuum_analyze_scale_factor = 0.02);

ALTER TABLE public.tournament_payouts
  SET (autovacuum_vacuum_scale_factor = 0.05, autovacuum_analyze_scale_factor = 0.02);

ALTER TABLE public.operational_alert_events
  SET (autovacuum_vacuum_scale_factor = 0.05, autovacuum_analyze_scale_factor = 0.02);

COMMIT;
