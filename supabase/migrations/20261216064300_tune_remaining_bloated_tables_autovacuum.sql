-- 20261216064300_tune_remaining_bloated_tables_autovacuum.sql
--
-- Wave 18B: Tune aggressive autovacuum on 5 additional high-churn bloated tables
-- discovered in live production telemetry on 2026-12-16:
--   - horse_tournament_daily (85.5% dead, last_autovacuum = NULL)
--   - tournament_manager_wakes (80.4% dead, last_autovacuum = NULL)
--   - game_live_history (55.8% dead, last_autovacuum = NULL)
--   - club_member_daily_facts (16.1% dead, last_autovacuum = NULL)
--   - horse_daily_play (13.2% dead, last_autovacuum = 2026-12-13)
--
-- ALTER TABLE ... SET (autovacuum_...) takes SHARE UPDATE EXCLUSIVE (never
-- blocks reads or writes), preserves existing reloptions such as
-- autovacuum_freeze_max_age on game_live_history, and is bounded by
-- lock_timeout = '2s' and statement_timeout = '8s'.
--
-- @live-proof: (SELECT count(*) = 5 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relname IN ('horse_tournament_daily','tournament_manager_wakes','game_live_history','club_member_daily_facts','horse_daily_play') AND c.reloptions @> ARRAY['autovacuum_vacuum_scale_factor=0.02','autovacuum_vacuum_threshold=500'])

BEGIN;

SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

ALTER TABLE public.horse_tournament_daily SET (
  autovacuum_vacuum_scale_factor = 0.02,
  autovacuum_vacuum_threshold = 500,
  autovacuum_analyze_scale_factor = 0.01,
  autovacuum_analyze_threshold = 250,
  autovacuum_vacuum_cost_delay = 2
);

ALTER TABLE public.tournament_manager_wakes SET (
  autovacuum_vacuum_scale_factor = 0.02,
  autovacuum_vacuum_threshold = 500,
  autovacuum_analyze_scale_factor = 0.01,
  autovacuum_analyze_threshold = 250,
  autovacuum_vacuum_cost_delay = 2
);

ALTER TABLE public.game_live_history SET (
  autovacuum_vacuum_scale_factor = 0.02,
  autovacuum_vacuum_threshold = 500,
  autovacuum_analyze_scale_factor = 0.01,
  autovacuum_analyze_threshold = 250,
  autovacuum_vacuum_cost_delay = 2
);

ALTER TABLE public.club_member_daily_facts SET (
  autovacuum_vacuum_scale_factor = 0.02,
  autovacuum_vacuum_threshold = 500,
  autovacuum_analyze_scale_factor = 0.01,
  autovacuum_analyze_threshold = 250,
  autovacuum_vacuum_cost_delay = 2
);

ALTER TABLE public.horse_daily_play SET (
  autovacuum_vacuum_scale_factor = 0.02,
  autovacuum_vacuum_threshold = 500,
  autovacuum_analyze_scale_factor = 0.01,
  autovacuum_analyze_threshold = 250,
  autovacuum_vacuum_cost_delay = 2
);

COMMIT;
