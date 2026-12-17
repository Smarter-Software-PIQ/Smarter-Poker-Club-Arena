# The Double-Paid Audit Reads Recent Tournaments By Index

Date: 2026-12-17 (Chicago). Lane: db-seat-writes. Migration:
`supabase/migrations/20261217193633_the_double_paid_audit_reads_recent_tournaments_by_index.sql`.

All numbers below were read on production (PokerIQ-Production) with bounded
catalog and statistics queries only. The statistics counters restarted with the
move to the 2XL compute on Dec 13 at 4:32 AM Chicago, so "since the reset" means
about four and a half days.

## What Broke

The owner's lead was "something reads through a 1.2 GB wallet table start to
finish a few times an hour". The table is `public.wallet_credit_idempotency`
(358 MB of rows plus 827 MB of indexes, about 2.16 million keys). Since the reset
it had 321 full scans that read 236 million rows.

The reader is `fn_tournament_double_paid_obligations(24)`, which the engine's
reconciler pass (`FeeReconciler.auditDoublePaidObligations`) calls through the API
about once an hour: 92 calls, 3.2 seconds each, 300,591 blocks per call, 5.48
million of them read from disk.

## Why

The function was `LANGUAGE sql` with `SECURITY DEFINER` and its own
`search_path`. PostgreSQL never inlines such a function, so it plans the body with
the number of hours unknown and guesses that a third of all one million
tournaments ended "recently". The plan was a parallel hash join that read three
tables in full every call: all wallet keys, all of `tournament_payouts` (402 MB)
and all of `tournaments` (1.57 GB). A parallel scan counts once per worker, so
each call counted three wallet scans: 92 calls times 3 is 276 of the 321.

Even with the hours known, `tournaments` had no index on `ended_at` by itself, only
partial ones for certain statuses and Spin events, so a correct estimate still read
the 1.57 GB table.

The audit has run on every reconciler pass since September. It became a disk
problem when the Dec 13 move to the 2XL halved memory, so the tables no longer stay
in cache and each hourly call reads them from disk during play.

## The Fix

1. `idx_tournaments_ended_at`, a plain btree on `tournaments (ended_at)`, built
   concurrently before the transaction. About 200,000 pages, well under the
   1.5 million page bound for ordinary concurrent builds; same shape as
   `idx_tournaments_created_at` (20261217164152).
2. The function becomes `plpgsql` running the same query through `RETURN QUERY`
   with `plan_cache_mode = force_custom_plan`, so every call is planned with its
   own hours: about 100 recent tournaments by the new index, their payouts by
   `idx_tournament_payouts_tournament`, and each key checked by equality on
   `wallet_credit_idempotency_key_pattern_idx`.

The answer is unchanged: same columns, same rows, same order, same `now()`
(transaction start in both languages), same owner, security definer, search path
and grants (service role only). The preimage guard refuses unless the installed
body is the one measured on production today (md5 `b4ac29d1...`) or this file's
own body on a rerun.

## Proof

- `tests/unit/theDoublePaidAuditReadsRecentTournamentsByIndex.pg.test.ts`, native
  PostgreSQL (17 in CI): seeds 60,300 tournaments, 181,000 payouts and their keys,
  with double payments inside and outside 24 hours, one-path repeats, bounty
  repeats, unregistered keys and events with no end time. The old body's md5
  matches production; the migration installs and reruns as a no-op; for windows of
  NULL, 0, 1, 24, 72 and 100,000 hours the new function returns exactly the old
  body's JSON; eight calls in a row (past the five after which a cached plan goes
  generic) make zero sequential scans of the three tables, while the old body,
  as installed on production before the index, read whole tables.
- `tests/the-double-paid-audit-reads-recent-tournaments-by-index.law.test.ts`: the
  index is built concurrently and never dropped later, the newest definition stays
  plpgsql on custom plans with its window on `ended_at`, the guard keeps both
  hashes, and the engine still calls the audit with 24 hours.

## Measured And Planned, Not Changed Here

### Seat triggers

`public.table_seats` carries 57 non-internal triggers. Every sit, leave or move
runs all row triggers whose column list matches; most have no WHEN clause, so a
cash seat also enters every tournament guard function, which returns early after
its own lookups. Grouped by what they do:

- Writers (needed): `union_pnl_original_inventory` (the audit table below),
  `trg_log_seat_stack_exit` (`ca_seat_stack_exits`), `zz_record_ended_seat_occupancy`
  and `zz_record_deleted_seat_occupancy` (`cash_seat_occupancy_history`),
  `trg_cash_game_roster_track`, `trg_seat_insert_cancel_waitlist`,
  `zz_close_session_when_seat_vacated`, `member_record_seat`,
  `poker_bind_diamond_seat`, `zz_note_human_seat_seen` (`tables`),
  `trg_table_seats_lightning_pool_follows_seat` and `_on_insert`.
- Money and custody guards (needed, money path, not touched):
  `aaa_ca_refuse_replica_money_write`/`_truncate`, `zy_ca_tally_balance_move`,
  `zz_ca_balance_has_its_ledger_row`, `zzz_diamond_seat_keeps_custody`,
  `zzzzzz_tournament_felt_may_not_exceed_supply`, `zz_freeze_guard`,
  `zz_freeze_entry_guard`, `a00_f06_source_seat`, `trg_guard_retired_club_mutation`,
  `zz_moved_seat_leaves_no_locked_promo_position`, `poker_arena_chip_seat_guard`.
- Tournament seat guards (needed for tournaments, but they run for every cash seat
  too): `a0_tournament_live_seat_root_guard`, `aa_tournament_live_seat_proof_lock`,
  `ab_refuse_live_seat_on_closed_tournament_table`,
  `cancelled_tournament_seat_is_immutable`, `terminal_tournament_seat_is_immutable`,
  `trg_one_live_seat_per_tournament`, `tournament_live_seat_has_active_roster`
  and `_update_`.
- Entry guards (needed): `ca_operator_floor_entry_guard`, `trg_ca_guard_seat_creation`,
  `trg_enforce_four_table_limit`, `trg_no_live_seat_on_finished_game`,
  `trg_refuse_seat_on_closed_cluster_table` and `_revive_`,
  `trg_table_seats_human_user_club_only`, both lightning anchor guards,
  `zz_restriction_seat_guard` and `_revive_`, `zzzzz_require_live_seat_parent`,
  `zzzzz_seat_parent_keys_match`, `zzzzzz_horse_roster_seat_guard`,
  `trg_ca_arena_seat_is_same_asset`.
- Stampers (needed): `trg_table_seats_stamp_club`, `trg_stamp_seat_horse_id`,
  `trg_stamp_sit_out_at`, `trg_new_seat_clear_sitout`, `trg_clear_sitout_on_turnover`,
  `zzz_stamp_seat_occupancy`, `zzzz_stamp_active_seat_game_scope`,
  `trg_seat_change_syncs_seat_first_count`, `trg_notify_blinding_off`.

None could be proved redundant or dead from the catalog and repo in this lane: the
four sit-out and occupancy stampers act on different events, and every writer's
table has readers. Removing or merging any of them needs a dropped and recreated
trigger on `table_seats`, which is a daily-window change on a hot table and, for
most of them, the money path. The cheap safe step for a later lane is to add
`WHEN (NEW.tournament_id IS NOT NULL)` style clauses to the eight tournament seat
guards, so cash seats stop entering them, in a `daily-maintenance` window migration
proved on the PostgreSQL 17 harness.

### The 143 GB audit table

`public.union_pnl_inventory_events` (118 GB of rows, about 142 million, 143 GB with
indexes) is written by `fn_union_pnl_inventory_observe()`, an AFTER row trigger on
`table_seats`, `tables`, `tournament_players`, `tournaments` and `union_clubs`. It
records a projection of the row when the projection changed. Since the reset: about
935,000 inserts (about 210,000 a day), no full scans, 649,000 index reads.

Retention is not shipped: about 58 migrations and the weekly union close, original
cash-flow proofs and late-settlement proofs read event history, and only 13 sealed
weekly checkpoints exist in `union_pnl_inventory_checkpoints`. The plan: (1) make
every reader of a closed week read its sealed checkpoint (the
20260928141826 pattern), proved by a law that lists each reader; (2) then archive
rows older than the oldest week any reader can reopen, through a cron job in the
04:00 Chicago window deleting in small batches, following the existing
operational-telemetry prune jobs.

### Unused indexes

Since the reset, no non-unique index qualifies for a drop:

- Indexes with zero reads since Dec 13 but heavy use before it (for example
  `ca_club_data_game_ct_game_idx`, 93 million reads before) are not unused; their
  readers changed plans after the move. Reported to the club data lane.
- Indexes never read in either period: `idx_rake_attributions_union_gap_record_player`
  (1.6 GB), `union_pnl_cash_outcomes_shape_gate_window` (778 MB),
  `idx_rake_records_union_gap_hand_window` (604 MB),
  `idx_managed_game_contract_versions_hash` (415 MB) and
  `ca_club_data_pacific_cash_observations_read_idx` (82 MB). All five are pinned by
  install guards, proofs or tests (`tests/phase14-supabase-2xl-and-upgrade-unlock.law.test.ts`
  keeps the first four deliberately), so a drop needs those pins moved first.
- `idx_hand_history_horse_legacy_context` (165 MB, 9 million block reads to keep
  updated, no reads since Dec 13, 40,394 before) serves the live engine read
  `fn_horse_exploit_profiles_read`; kept. Its write cost means new hands are
  inserted with `horse_exploit_recorded = false`.
- `union_pnl_inventory_events_players_observed` (197 MB, 2 reads ever) backs
  weekly-close proofs; kept.

### Index bloat

Catalog estimate (row count times average key width from `pg_stats`, no page
reads) for the largest btree indexes:

| Index | Size | Estimated bloat |
|---|---|---|
| daily_challenge_progress_events_pkey | 16 GB | 13 GB |
| horse_adaptive_journal_scope_window | 15 GB | 12 GB |
| ca_hand_facts_observer_context_cover | 24 GB | 10 GB |
| ca_hand_facts_club_user_roster_idx | 17 GB | 6.6 GB |
| idx_ca_hand_facts_user_time | 10 GB | 4.7 GB |
| cash_cluster_events_by_game | 4.5 GB | 4.2 GB |
| union_pnl_inventory_identity | 12 GB | 4.2 GB |
| horse_adaptive_journal_metadata_cover | 5.1 GB | 4.0 GB |
| idx_ca_hand_player_idx_user_time | 3.9 GB | 3.0 GB |
| ca_hand_player_idx_pkey | 4.1 GB | 3.0 GB |

The rebuild mechanism exists: `.github/workflows/reindex-concurrently-bloat.yml`
(dispatch only) with its allowlist in `scripts/ci/reindex-concurrently-bloat-lib.mjs`,
which refuses to start outside 3:30 to 4:15 AM Chicago and checks free disk. Eight
of the top ten are on the allowlist. Plan: dispatch `mode=reindex-concurrently`
with `targets=batch-safe` in the 3:30 AM Chicago window, largest first.
`union_pnl_inventory_identity` and the two `ca_hand_player_idx` indexes are not
on the allowlist and need an allowlist change first.

## Not Verified Here

The new plan is proved on the native harness; production's plan is confirmed only
after the migration installs (expected: zero new full scans of
`wallet_credit_idempotency` from the hourly reconciler pass). Tonight's 7 to 11 PM
Chicago peak is not observed by this change.
