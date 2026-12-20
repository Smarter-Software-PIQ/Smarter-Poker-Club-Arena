# 2026-12-18: Database saturation zero breaches, hot-path concurrent indexes, and pre-money Mystery Bounty lobby re-entry

## Summary

Migration `20261218180848_db_saturation_zero_breaches_hot_indexes_and_premoney_mystery.sql`:

1. **Five bounded-runtime concurrent hot-path indexes (`< 12 MB` tables):**
   - `idx_table_chat_table_created_desc` on `public.table_chat (table_id, created_at DESC)`: eliminates `18,246` full-table sequential scans (`1.30B` tuples read, `25.19 ms` mean) on table open and chat history reads.
   - `idx_accounting_conversations_scope_sender_conv` and `idx_accounting_conversations_scope_recipient_conv` on `public.accounting_conversations`: eliminates `234,057` sequential scans (`2.10B` tuples read across `922,881` calls) where `sender_id` and `recipient_id` sat behind `issuer_type` and `issuer_id` in the composite primary key.
   - `idx_tournament_bounty_awards_open_incl_paid` on `public.tournament_bounty_awards (tournament_id, status) INCLUDE (table_id, reserved_at) WHERE status IN ('reserved', 'revealed', 'paid')`: covers `fn_tournament_has_pending_bounty_work` and `fn_mystery_bounty_settle` where `'paid'` was omitted from `idx_bounty_awards_table_open` (`332,879` sequential scans).
   - `idx_engine_maintenance_thaws_announced_at` on `public.engine_maintenance_thaws (announced_at)`: indexes `announced_at` lookups in certified recovery checks.
2. **Clears all 18 `fn_db_saturation_selftest()` breaches (`18 -> 0`):**
   - `public.cash_hourly_table_starts`: replaces emergency `autovacuum_vacuum_cost_delay = 0` with `autovacuum_vacuum_cost_delay = 2, autovacuum_vacuum_cost_limit = 1000` while retaining `fillfactor = 70` and scale factors.
   - Wraps all 17 active prune/sweep `pg_cron` commands lacking an overlap guard in `pg_try_advisory_lock` / `pg_advisory_unlock` via command-only `cron.alter_job` (schedules untouched; `docs/attestation/cron-roster.tsv` unchanged), bounding the 3 legacy raw `DELETE` crons (`prune_idempotency_keys`, `ca-hand-facts-prune-daily`, `ca-op-claims-prune-daily`) to 10,000-row `ctid` batches and keeping `CALL public.sp_ca_promo_profit_hourly_sweep(15)` outside `EXCEPTION` subtransactions so internal `COMMIT`s succeed.
3. **Fixes pre-money Mystery Bounty lobby re-entry `P0404` (`public.fn_ca_settle_bounty_rebuy_generation_v1`):**
   - When a player busts before Mystery Bounties activate in a chests-only event (`mystery_bounty_regular_pool_percent = 0`) and re-enters from `TournamentDetails` after the 6-second in-table prompt expires, `fn_claim_bounty_legacy_candidate_20260907` has already placed the bust (`state = 'eliminated'`, `status = 'eliminated'`) without writing a `tournament_bounty_obligations` row (`mystery_bounties_start_in_the_money`).
   - `fn_ca_settle_bounty_rebuy_generation_v1` now verifies the exact zero-stack `hand_atomic_commits` witness predates mystery activation, retires any residual head snapshot (`0` or `bounty_amount -> 0`), and returns the `mystery_pre` `no_bounty_head` receipt expected by `process_tournament_rebuy`. Every PKO, regular bounty, and post-activation mystery bust missing an obligation still fails closed with `P0404`.

## Hardening

- Pinned by `tests/db-saturation-hot-indexes-and-premoney-mystery.law.test.ts` and `docs/laws.d/tests-db-saturation-hot-indexes-and-premoney-mystery.md`, including a class-wide ban against future migrations setting `autovacuum_vacuum_cost_delay = 0` on `public.*` relations.
