# tests/wave1-tournaments-messenger-roster-cashier-stay-bounded.law.test.ts

Guards Wave 1 & 2 performance and 2XL headroom fixes: pins fn_mtt_lobby_entry_counts to SECURITY DEFINER with per-tournament visibility filtering, pins ca_club_members_page to set-based effective_rakeback_rate join, pins ca_club_members_period_summary free of per-descendant ca_club_roster_access N+1 calls, pins fn_cashier_roster_sort_keys to set-based chip_transactions aggregation, and retains all four covering indexes for Messenger and cron_execution_log retention.
