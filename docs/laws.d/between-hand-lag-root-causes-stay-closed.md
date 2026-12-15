# tests/between-hand-lag-root-causes-stay-closed.law.test.ts

Pins the three permanent database root-cause fixes for between-hand delays and Prime Time Postgres 2XL saturation (2026-12-14, migration `20261215034900_eliminate_between_hand_db_lag_root_causes.sql`):

1. `public.tournament_players_public` stays a disjoint `UNION ALL` joining `public.tournaments auth_t` with `fn_ca_can_read_tournament_roster(auth_t.id)` so roster authorization runs once per tournament instead of once per player row, while preserving `ca_closed_player_labels` closed-person scrubbing and explicit grants.
2. `public.fn_horse_fund_from_treasury` never re-introduces an unconditional `public.clubs FOR UPDATE` lock ahead of `fn_horse_fund_from_treasury_before_maintenance_gate` while preserving `rebuy_already_pending` mapping over unresolved `table_pending_addons` rows (including the low-treasury race).
3. `public.accounting_conversations(conversation_id)` stays indexed (`idx_accounting_conversations_conversation_id`).
