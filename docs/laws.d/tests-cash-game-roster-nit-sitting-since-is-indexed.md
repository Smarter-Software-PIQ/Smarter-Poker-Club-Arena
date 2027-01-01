# tests/cash-game-roster-nit-sitting-since-is-indexed.law.test.ts

Guards the concurrent covering index `idx_cash_game_roster_game_user_joined_cover` on `public.cash_game_roster (game_id, user_id, joined_at) INCLUDE (left_at)` so between-hands `fn_nit_sitting_since` (`fn_nit_status` / `fn_nit_enforce`) never regresses to full-game heap scans across historical visits.
