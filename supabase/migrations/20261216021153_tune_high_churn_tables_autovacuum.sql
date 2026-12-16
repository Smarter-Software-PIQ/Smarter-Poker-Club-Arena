-- 20261216021153_tune_high_churn_tables_autovacuum.sql
--
-- Wave 15C: Tune aggressive autovacuum on 10 high-churn bloated tables that
-- showed last_autovacuum = NULL and 34%-75% dead tuples in production on
-- 2026-12-16 (~35+ GB dead heap bloat dragging heap_hit_pct down to 91.99%).
--
-- 9 of the 10 tables had reloptions = NULL (default 20% scale factor);
-- lightning_reservation had autovacuum_vacuum_threshold = 25000 (unreachable
-- with ~2,900 live rows and ~5,800 dead rows).
--
-- ALTER TABLE ... SET (autovacuum_...) takes SHARE UPDATE EXCLUSIVE (never
-- blocks reads or writes), bounded by lock_timeout = '2s' and
-- statement_timeout = '8s'.
--
-- @live-proof: (SELECT count(*) = 10 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relname IN ('horse_adaptive_observation_batches','lightning_hand','lightning_hand_player','lightning_reservation','entry_purchase_idempotency_receipts','ca_club_acct_fact','action_audit_logs','ca_club_tournament_player_daily','ca_club_data_fact','tournament_obligations') AND c.reloptions @> ARRAY['autovacuum_vacuum_scale_factor=0.02','autovacuum_vacuum_threshold=500'])

BEGIN;

SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

ALTER TABLE public.horse_adaptive_observation_batches SET (
  autovacuum_vacuum_scale_factor = 0.02,
  autovacuum_vacuum_threshold = 500,
  autovacuum_analyze_scale_factor = 0.01,
  autovacuum_analyze_threshold = 250,
  autovacuum_vacuum_cost_delay = 2
);

ALTER TABLE public.lightning_hand SET (
  autovacuum_vacuum_scale_factor = 0.02,
  autovacuum_vacuum_threshold = 500,
  autovacuum_analyze_scale_factor = 0.01,
  autovacuum_analyze_threshold = 250,
  autovacuum_vacuum_cost_delay = 2
);

ALTER TABLE public.lightning_hand_player SET (
  autovacuum_vacuum_scale_factor = 0.02,
  autovacuum_vacuum_threshold = 500,
  autovacuum_analyze_scale_factor = 0.01,
  autovacuum_analyze_threshold = 250,
  autovacuum_vacuum_cost_delay = 2
);

ALTER TABLE public.lightning_reservation SET (
  autovacuum_vacuum_scale_factor = 0.02,
  autovacuum_vacuum_threshold = 500,
  autovacuum_analyze_scale_factor = 0.01,
  autovacuum_analyze_threshold = 250,
  autovacuum_vacuum_cost_delay = 2
);

ALTER TABLE public.entry_purchase_idempotency_receipts SET (
  autovacuum_vacuum_scale_factor = 0.02,
  autovacuum_vacuum_threshold = 500,
  autovacuum_analyze_scale_factor = 0.01,
  autovacuum_analyze_threshold = 250,
  autovacuum_vacuum_cost_delay = 2
);

ALTER TABLE public.ca_club_acct_fact SET (
  autovacuum_vacuum_scale_factor = 0.02,
  autovacuum_vacuum_threshold = 500,
  autovacuum_analyze_scale_factor = 0.01,
  autovacuum_analyze_threshold = 250,
  autovacuum_vacuum_cost_delay = 2
);

ALTER TABLE public.action_audit_logs SET (
  autovacuum_vacuum_scale_factor = 0.02,
  autovacuum_vacuum_threshold = 500,
  autovacuum_analyze_scale_factor = 0.01,
  autovacuum_analyze_threshold = 250,
  autovacuum_vacuum_cost_delay = 2
);

ALTER TABLE public.ca_club_tournament_player_daily SET (
  autovacuum_vacuum_scale_factor = 0.02,
  autovacuum_vacuum_threshold = 500,
  autovacuum_analyze_scale_factor = 0.01,
  autovacuum_analyze_threshold = 250,
  autovacuum_vacuum_cost_delay = 2
);

ALTER TABLE public.ca_club_data_fact SET (
  autovacuum_vacuum_scale_factor = 0.02,
  autovacuum_vacuum_threshold = 500,
  autovacuum_analyze_scale_factor = 0.01,
  autovacuum_analyze_threshold = 250,
  autovacuum_vacuum_cost_delay = 2
);

ALTER TABLE public.tournament_obligations SET (
  autovacuum_vacuum_scale_factor = 0.02,
  autovacuum_vacuum_threshold = 500,
  autovacuum_analyze_scale_factor = 0.01,
  autovacuum_analyze_threshold = 250,
  autovacuum_vacuum_cost_delay = 2
);

COMMIT;
