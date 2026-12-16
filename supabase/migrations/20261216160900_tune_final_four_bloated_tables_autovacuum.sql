-- 20261216160900_tune_final_four_bloated_tables_autovacuum.sql
--
-- Wave 20B: Tune aggressive autovacuum on the 4 remaining public tables
-- observed in live production telemetry on 2026-12-16 with last_autovacuum = NULL
-- and 30%-70% dead tuples:
--   - client_shell_telemetry (297 MB, 30.3% dead)
--   - player_stats_snapshots (238 MB, 50.0% dead)
--   - venue_live_history (124 MB, 49.2% dead)
--   - video_enrichment_jobs (118 MB, 69.6% dead)
--
-- ALTER TABLE ... SET (autovacuum_...) takes SHARE UPDATE EXCLUSIVE (never
-- blocks reads or writes), preserves any existing reloptions, and is bounded
-- by lock_timeout = '2s' and statement_timeout = '8s'.
--
-- @live-proof: (SELECT count(*) = 4 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relname IN ('client_shell_telemetry','player_stats_snapshots','venue_live_history','video_enrichment_jobs') AND c.reloptions @> ARRAY['autovacuum_vacuum_scale_factor=0.02','autovacuum_vacuum_threshold=500'])

BEGIN;

SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

ALTER TABLE public.client_shell_telemetry SET (
  autovacuum_vacuum_scale_factor = 0.02,
  autovacuum_vacuum_threshold = 500,
  autovacuum_analyze_scale_factor = 0.01,
  autovacuum_analyze_threshold = 250,
  autovacuum_vacuum_cost_delay = 2
);

ALTER TABLE public.player_stats_snapshots SET (
  autovacuum_vacuum_scale_factor = 0.02,
  autovacuum_vacuum_threshold = 500,
  autovacuum_analyze_scale_factor = 0.01,
  autovacuum_analyze_threshold = 250,
  autovacuum_vacuum_cost_delay = 2
);

ALTER TABLE public.venue_live_history SET (
  autovacuum_vacuum_scale_factor = 0.02,
  autovacuum_vacuum_threshold = 500,
  autovacuum_analyze_scale_factor = 0.01,
  autovacuum_analyze_threshold = 250,
  autovacuum_vacuum_cost_delay = 2
);

ALTER TABLE public.video_enrichment_jobs SET (
  autovacuum_vacuum_scale_factor = 0.02,
  autovacuum_vacuum_threshold = 500,
  autovacuum_analyze_scale_factor = 0.01,
  autovacuum_analyze_threshold = 250,
  autovacuum_vacuum_cost_delay = 2
);

COMMIT;
