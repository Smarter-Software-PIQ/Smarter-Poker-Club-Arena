# Seat Writes Read Fewer Cold Pages: Two Unread Indexes Go, Bloated Hand History Indexes Are Rebuilt

## What Was Measured

On 2026-12-17 (lane seat-write-cold-pages, read-only, production) a single
seat write (`fn_cashout_seat_occupancy`, `atomic_table_buyin`,
`fn_move_tournament_player`) fires the row triggers of `public.table_seats`
and, through them, writes `public.tables`, `public.union_pnl_inventory_events`
and several ledgers. Since the 2026-12-13 statistics reset,
`pg_stat_statements` shows per call: `atomic_table_buyin` 2,253 ms mean and
4,062 shared blocks read; `fn_cashout_seat_occupancy` 1,697 ms and 1,663
blocks read; `fn_move_tournament_player` 156 ms and 16 blocks read.

`public.index_usage_snapshots` keeps the last counters of the previous
postmaster (2026-10-04 to 2026-12-13) beside the current one, so an index can
be judged over 74 days and ten weekly closes rather than four days.

## What Changed

1. Migration `20261217154016_two_indexes_no_query_has_read_in_seventy_days_are_dropped`
   drops the only two indexes that had zero scans in both postmaster lives,
   back no constraint or identity, and are named by no function, test or law:
   `idx_tables_live_by_club` (public.tables, written on every non-HOT seat
   count update) and `ca_club_data_pacific_cash_records_day_idx` (34 MB,
   written by every cash record insert). Every other zero-scan index of 20 MB
   or more either had scans in the previous postmaster life (for example
   `cash_rejoin_constraints_lookup` 12.4 M, `idx_chip_tx_table_id` 36 K,
   `idx_wallet_tx_table_created` 9.3 K, `idx_ca_seat_stack_rebases_table` 433)
   or is named by code, a test or a law (for example
   `idx_hand_history_horse_legacy_context`, read by the horse memory path and
   pinned by `tests/phase14-reindex-workflow-and-cutover-runbook.law.test.ts`),
   or was kept on purpose by `20261212204344`.
2. Online index rebuilds through `.github/workflows/reindex-concurrently-bloat.yml`
   (Stage 3 of `docs/ops/2XL-AND-CCX33-CUTOVER-RUNBOOK.md`), after measure-only
   run 50087860216, in off-peak minutes, all on `public.hand_history`:

   | Index                                 |   Before |   After |
   | ------------------------------------- | -------: | ------: |
   | `idx_hand_history_time_identity`      | 2.05 GiB | 184 MiB |
   | `idx_hand_history_created`            | 1.30 GiB |  61 MiB |
   | `idx_hand_history_table_created_id`   | 1.12 GiB | 160 MiB |
   | `idx_hand_history_hand_number_lookup` | 1.05 GiB |  61 MiB |
   | `uq_hand_history_global_hand_number`  | 1.05 GiB |  61 MiB |
   | `idx_hand_history_table_handnum`      |  824 MiB | 110 MiB |
   | `idx_hand_history_tournament_created` |  632 MiB |  37 MiB |
   | `hand_history_pkey`                   |  450 MiB |  86 MiB |
   | `idx_hand_history_table_created`      |  265 MiB | 110 MiB |

   About 8.7 GiB became about 0.87 GiB; every hand save writes each of these.
   Three rebuilds hit the 5 s lock timeout while dropping the old copy and left
   an invalid `_ccold` index (still written by every insert until dropped);
   `cleanup-invalid-only` runs 50108987803 and the one after run 50109470598
   dropped them with `DROP INDEX CONCURRENTLY`. No invalid index remains.

## Why It Grew This Way

Both dropped indexes were added for readers that were later answered by other
indexes (`idx_tables_club_id`, `ca_club_data_pacific_cash_records_source_idx`,
`ca_club_data_pacific_cash_records_window_idx`), and nothing removed them, so
every write kept paying for them. The hand history indexes are keyed by time
and table; deletes from retention leave mostly empty pages that inserts at the
right edge never reuse, so they grew to ten times their live size.

## Why The Drop Is A Window Migration And Not CONCURRENTLY

The migration door (`scripts/ci/migration-concurrent-preamble.mjs`) admits
only `CREATE INDEX CONCURRENTLY` before `BEGIN;`, and CLAUDE.md section 2 rule
10 forbids CONCURRENTLY in window files. `public.tables` is held by some
transaction in every instant of play, so the drop installs inside the 04:00
America/Chicago freeze with the installer's 1 s lock timeout, the same shape
as the Phase 14 drop in `20261212204344`.

## How It Is Pinned

`tests/a-seat-path-index-is-dropped-only-while-still-unread.law.test.ts`
(registry `docs/laws.d/tests-a-seat-path-index-is-dropped-only-while-still-unread.md`)
pins that the file is a single-transaction window migration that declares
`public.tables`, refuses before either DROP on any scan, a changed
definition, a unique, primary, replica-identity or constraint index, or a
missing fallback index, drops exactly the two measured indexes, and never
names an index that was read, is pinned or was kept by `20261212204344`.

## What Was Deliberately Not Changed

- `union_pnl_inventory_events` (143 GB, 142 M rows): about 78 percent of its
  table_seats rows in a measured two-hour sample are stack-only updates.
  They are not redundant: `fn_union_pnl_prove_posthand_escrow`,
  `fn_ca_tournament_felt_may_not_exceed_supply` and `fn_union_pnl_boundary`
  read `before_row->'stack'` and `after_row->'stack'` as per-hand witnesses,
  and `fn_union_pnl_inventory_state` treats any gap between one event's
  `after_row` and the next event's `before_row` as an issue. The observer
  already skips updates whose projection did not change. Partitioning or
  archiving closed weeks means moving 142 M md5-pinned evidence rows that
  `smarter_private.original_inventory_proof_sources_match()` and the weekly
  close read by row identity across weeks; it was not proven safe here.
- Narrowing the `table_seats` triggers: `UPDATE OF` lists are not safe for
  triggers that must see columns a BEFORE trigger rewrites (club_id,
  occupancy_id are stamped by `trg_table_seats_stamp_club` and
  `zzz_stamp_seat_occupancy`), because `UPDATE OF` tests the statement's
  target list, not the final row. A `WHEN` split of
  `union_pnl_original_inventory` is equivalent but saves only CPU, not disk
  pages, so it was left out of this change.
