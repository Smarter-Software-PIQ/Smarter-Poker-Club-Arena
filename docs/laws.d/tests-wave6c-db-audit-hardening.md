# tests/wave6c-db-audit-hardening.law.test.ts

Enforces Wave 6C database audit fixes: Option A horse Diamond Spins auth (`fn_horse_diamond_spins` + `PG_CONTEXT` in `fn_caller_session_is_live`), per-`(user_id, asset)` `ca_roll_hand_stats_forward` retention bounded by `v_deadline`, set-based single-base-relation `tournament_players_public` view, partial concurrent indexes and safe drops, F06/tournament autovacuum hygiene, `fn_ca_table_stall_watch_tick` 15s timeout/curlopt restoration, 198-job cron roster sync/decongestion, and materialized `holdem-tournament-raise-defence-export.sql`.
