# A Failed Concurrent Build Leaves No Stub (2026-12-16)

Incident: "Merged Migration Not Installed", reliability incident `08f6538b-0a85-4370-bd93-214ed1a53748` (3 occurrences, last 14:20 Chicago on December 16).

## What Happened

- 13:12 Chicago: `20261216163000_wave7c_hotpath_indexes_crons_and_autovacuum.sql` (#13478) merged.
- 13:18: Apply Merged Migration run 49881371013 sent its three `CREATE INDEX CONCURRENTLY` statements. `idx_hand_history_horse_only_created_id` built in 347 s. `idx_cash_cluster_events_feeder_abandoned` on `cash_cluster_events` (42 GB, 5,439,498 pages) ran the whole 600 s statement budget and was cancelled (57014).
- During those builds 52 database jobs timed out and tournament all-in hands ran p95 +966 to +5,409 ms over budget.
- The cancelled build left an INVALID index (oid 464391856). The migration and the two merged behind it (`20261216163100`, `20261216170723`) stayed uninstalled; the watch paged three times.
- #13485 removed the oversized index from the file in place, and the three migrations installed once the install window reopened after 16:10. The stub stayed, queued for removal by `20261216194158` in the 04:00 window. A catalog audit then found four more INVALID stubs of the same kind on `hand_atomic_commits`, left by failed builds in November (`20261216225505`, same window).

## Why It Broke

1. **Nothing compared the build with the size of the table.** Pre-merge checks run on a schema-only copy with empty tables, where any index builds instantly. #13490 added the ceiling (1,500,000 pages for an ordinary concurrent build) the same day.
2. **That ceiling could pass without knowing any size.** It skips a table it has no size for, which is right for a table the same pull request creates. With `table-stats.json` missing or empty it had no sizes at all and passed every file. Nothing made that visible.
3. **The applier could not undo its own failed build.** A cancelled `CREATE INDEX CONCURRENTLY` leaves its index behind, INVALID. A second dispatch skips the build (`IF NOT EXISTS` sees the stub) and is refused because the index is not VALID. `DROP INDEX CONCURRENTLY` cannot run inside a migration's transaction and a plain `DROP INDEX` on a live table is allowed only at 04:00, so one failed build blocked its migration until a person rewrote the file and left a stub that every write to the table maintained for fifteen hours.

## The Fix

**The applier removes exactly what its own failed build left** (`scripts/ci/failed-concurrent-index-cleanup.mjs`). Immediately before it sends a build it reads the catalog for that index name. If the build fails, it reads again and drops the index only if it was absent before, is there now exactly once on the table the statement named, is not VALID, and is not unique, an identity or behind a constraint. One `DROP INDEX CONCURRENTLY IF EXISTS` (5 s lock budget, 60 s statement budget, readers and writers never queued), then the catalog is read again and "removed" is said only when the index is gone. No retry. An INVALID index that was already there is never touched. The run is still refused: cleaning up is not installing. The cash HASH and serial journal routes keep their own exact recovery.

**A size ceiling with no sizes is UNKNOWN.** `migration-guards-before-merge.mjs` now answers UNKNOWN (exit 2, "this is not a pass") when a checked file builds a concurrent index the ceiling applies to and no table sizes were loaded.

## Hardening

- `tests/a-failed-concurrent-build-leaves-no-stub.law.test.ts`: the decision for the December 16 stub and every shape that must be left alone, one drop and no retry, the applier's read-before / clean-before-close order, the workflow wiring, and the UNKNOWN answer with no sizes.
- `scripts/ci/test-failed-concurrent-index-cleanup-postgres.mjs`: against a real PostgreSQL 17, a build that dies mid-way leaves a real INVALID index; the proof removes its own, leaves a pre-existing stub, a VALID index and another table's index alone, shows a writer and a reader are not queued behind the drop, and shows an exhausted budget is a refusal with a reason. Wired into `maintenance-window-migrations.yml` for every pull request that touches the applier.

## What Is Left In Production From December 16

Five INVALID stubs (`idx_cash_cluster_events_feeder_abandoned` and the four `ca_club_bbj_only_*` on `hand_atomic_commits`). Their removals are merged and declare `@install-window: daily-maintenance`, so the daily preparation installs them once inside the 04:00 Chicago freeze. Proof afterwards: `SELECT count(*) FROM pg_index WHERE NOT indisvalid` returns 0.
