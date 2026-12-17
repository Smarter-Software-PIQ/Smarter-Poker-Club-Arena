# tests/incident-db-watches-accounting-cashout-hardening-20261215.law.test.ts

Pins the permanent root-cause database, cron, and CI hardening in migration `20261215160638_attention_watches_inventory_population_and_cashout_timeout.sql`:

1. `fn_ca_free_buy_funding_watch()` reuses materialized `promo_send_legs` in `early_prize_promo` instead of a lateral scan over `chip_ledger`, eliminating the 60s statement timeout (`ca-free-buy-funding-watch-15m`).
2. `fn_union_pnl_inventory_population()` verifies and reads from `smarter_private.union_pnl_inventory_sealed_populations` against `public.union_pnl_inventory_checkpoints.result_md5`, persists sealed populations in `fn_union_pnl_inventory_seal_advance()` and on verified read-through, avoids 3x 7.5M-row JSONB materializations on cold misses, and updates the exact pin in `smarter_private.original_inventory_proof_sources_match()`.
3. `fn_ca_engine_crash_watch_selfcheck()` probes the tick's shared advisory lock non-blockingly and defers firing between 90s and 150s while a live read is in flight, preventing false `EngineCrashAlarmSilent` pages while still paging at >90s when idle or >150s if stuck.
4. Cashout RPC `statement_timeout` (`10s`) on `fn_cashout_seat_occupancy`, `fn_cashout_unfunded_seat_occupancy`, and `atomic_seat_cashout_locked` stays strictly below Node's `DEFAULT_CLIENT_TIMEOUT_MS` (`15_000ms`), preventing late Postgres commits after Node aborts a timed-out HTTP cashout request.
5. `ca-hand-fact-projection-receipts-retention` uses a covering `(projected_at ASC) INCLUDE (hand_id)` index and a 750-row page, and colliding `:19/:20/:21` heavy analytical crons (`tournament_rake_settlement_check_hourly`, `ca-diamond-trial-balance-hourly`, `ca-stats-witness-audit-15m`) are staggered via `cron.alter_job`.
