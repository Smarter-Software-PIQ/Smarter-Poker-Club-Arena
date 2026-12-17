# tests/wave2-db-indexes-and-autovacuum-stay-closed.law.test.ts

Pins the Wave 2C database hot-path index and high-churn autovacuum hardening migration (`supabase/migrations/20261215070000_wave2_hot_path_indexes_and_autovacuum.sql`, 2026-12-15):

1. Creates 6 missing hot-path indexes `CONCURRENTLY` strictly before `BEGIN;` and verifies `pg_index.indisvalid` for all 6 inside the bounded `BEGIN;...COMMIT;` block: `engine_maintenance_thaws(release_target_at) WHERE contract_version = 3`, `cash_game_waitlist(user_id, status)`, `ca_promo_profit_head_components(tournament_id, user_id)` & `(head_generation_id)`, `ca_hand_player_stat(created_at, user_id)`, and `horse_observation_capture_work(created_at, request_key) WHERE state IN ('queued', 'leased')`.
2. Sets `autovacuum_vacuum_scale_factor = 0.05` and `autovacuum_analyze_scale_factor = 0.02` on `cash_game_waitlist`, `tournament_rake_settlements`, `tournament_payouts`, and `operational_alert_events`, backed by a `-- @live-proof:` catalog predicate.
