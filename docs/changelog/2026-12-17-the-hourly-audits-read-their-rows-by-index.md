# The Hourly Audits Read Their Rows By Index

**Date:** 2026-12-17 (Lane E, 2XL background load)
**Migration:** `20261217184639_hourly_audits_read_their_rows_by_index`

## What Players Saw

Since the 2026-12-13 move from Supabase 4XL to 2XL, tables paused between hands ("Unintended Delay Between Hands"), worst around the hourly audits. The conservation sweep that runs at :19 every hour took 62 seconds and read 2.2 GB from disk each run; every one of those reads waited in the same disk queue as the hand commits.

## Why It Broke

On 4XL (64 GB) the history these audits touch stayed in memory, so reading it was cheap. On 2XL (32 GB) it does not fit, and three checks inside the sweep were reading history to answer a question about the last day:

| Check | Before | What it read |
|---|---|---|
| `fn_union_governance_check` | 21.6 s, 197,861 blocks from disk | every union table (945,797) twice and every union tournament (839,757) once, to count live union games and private rows with a union (both 0) |
| `fn_satellite_conservation_audit` | 16.7 s warm, 45 s cold, 8,039 blocks | the satellite id of every seat award ever written (15,382 rows, 7,940 random heap pages) |
| `fn_ca_payout_rows_without_money` | 4.3 s, 51,246 blocks | a sequential scan of `tournament_payouts` (422 MB) |

The third one is a quiet PostgreSQL 17 trap. Its index, `idx_tournament_payouts_paid_money`, was built `WHERE amount > 0 AND user_id IS NOT NULL`. `user_id` is a NOT NULL column, and PostgreSQL 17 removes `user_id IS NOT NULL` from a query before it checks whether a partial index applies, so no query could ever match that predicate. The index had 0 scans in every snapshot and only cost writes.

## The Fix

Indexes only change how rows are found, never which rows:

- `idx_tournament_payouts_paid_positive (paid_at) WHERE amount > 0`: the same rows as the broken index (user_id is never NULL), now usable. The broken index is dropped.
- `idx_rake_records_satellite_seat_by_satellite` on the seat award's satellite id, and the satellite audit reads the day's satellites through it. The writer stores that id from a uuid, so its text is always the canonical form; over 60 days (1,282 satellites) the old and new reads return the same 10,419 rows.
- `idx_tables_union_game_live`, `idx_tables_private_union_visible`, `idx_tournaments_private_union_visible`: partial indexes whose predicates are the governance check's own WHERE clauses, holding only the handful of rows it counts.
- `idx_user_daily_challenges_daily_streak` is dropped: no query carries its regex predicate and it had 0 scans in every epoch.

Four other large zero-scan indexes (`idx_rake_attributions_union_gap_record_player`, `union_pnl_cash_outcomes_shape_gate_window`, `idx_rake_records_union_gap_hand_window`, `idx_managed_game_contract_versions_hash`) were examined and kept: they back the union close and are pinned by preimage guards.

## Hardening

- `tests/hourly-audits-read-their-rows-by-index.law.test.ts`: the five indexes stay, the satellite audit stays on its index, and the seat award writer keeps the canonical uuid text that makes the read identical.
- `tests/a-partial-index-never-names-a-not-null-column.law.test.ts`: every later partial index whose predicate says `<column> IS NOT NULL` must declare `-- @nullable: <table>.<column>`, so a predicate PostgreSQL 17 can never match is not written again.

## Follow-up: the two drops are concurrent

The first version dropped `idx_tournament_payouts_paid_money` and
`idx_user_daily_challenges_daily_streak` with a plain `DROP INDEX` inside the
transaction. That takes ACCESS EXCLUSIVE on `tournament_payouts` and
`user_daily_challenges`, and production's table-size and hot-table lock guard
refuses it (the pre-merge DDL guard check and
`tests/a-large-table-index-or-hot-lock-fails-before-merge.law.test.ts` both
named it). Both drops now run as `DROP INDEX CONCURRENTLY IF EXISTS` before the
verifying transaction, the same route the five new indexes take. The live proof
is unchanged: both old names must be gone.

## Follow-up 2: the two drops move to the maintenance window

`DROP INDEX CONCURRENTLY` before `BEGIN;` is refused by the applier, which
admits only `CREATE INDEX CONCURRENTLY IF NOT EXISTS` there
(`scripts/ci/migration-concurrent-preamble.mjs`;
`tests/unit/aMergedMigrationIsInstallable.test.ts` and the Phase 4 hygiene law
both named it). The lock guard's own message had advised that route, so two
gates gave advice that could not be followed together. The two drops now live
in `20261217193718_the_hourly_audits_drop_their_two_unusable_indexes_in_the_mai`,
a `-- @install-window: daily-maintenance` file that installs in the 04:00
Chicago break, refuses to run unless `idx_tournament_payouts_paid_positive` is
valid, and refuses to drop a unique, primary, replica-identity or
constraint-backed index. Its live proof carries the "both old names are gone"
check that moved out of 20261217184639. The guard no longer advises
`DROP INDEX CONCURRENTLY`, and
`tests/a-lock-guard-advises-only-an-installable-route.law.test.ts` keeps its
advice on the one route that installs.
