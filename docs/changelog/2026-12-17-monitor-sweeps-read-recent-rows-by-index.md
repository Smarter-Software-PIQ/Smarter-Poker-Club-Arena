# Monitor Sweeps Read Recent Rows By Index (2026-12-17)

Second half of the 2026-12-17 "Unintended Delay Between Hands" incident. The first half is `2026-12-17-the-certification-cleanup-stops-reading-hand-history.md`.

## Why It Broke

Since the 2026-12-13 move to 2XL (32 GB, 4,000 IOPS, 150 MiB/s) a full-table scan by a watch or sweep competes with every hand commit and seat write for the same disk. Over four live minutes (16:10 to 16:14 UTC) `pg_stat_user_tables` counted five full scans of `tournaments` (1.6 GB heap) and six of `tournament_payouts` (422 MB). An `EXPLAIN` of every statement reachable from the hourly sweeps found three reads with no index to use:

| Read                                                                                                           | Problem                                                                                      |
| -------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `tournaments WHERE created_at > now() - ...` (`fn_spin_ladder_drift_check` and the recent-tournament monitors) | no `created_at` index                                                                        |
| `tournament_payouts WHERE created_at > now() - ...`                                                            | no `created_at` index                                                                        |
| `fn_ca_knockout_door_stalled` (hourly, inside `fn_ca_conservation_sweep`)                                      | aggregated all 2.19M knockout candidates with a per-row `tournaments` lookup, cost 5,874,472 |

## The Fix

`20261217164152_monitor_sweeps_read_recent_rows_by_index.sql` builds three plain indexes concurrently (`tournaments.created_at`, `tournament_payouts.created_at`, `tournament_knockout_candidates.resolved_at`) and rewrites `fn_ca_knockout_door_stalled` to read the newest resolution and the open candidates through the new index. Its answer is unchanged (checked against production before and after in one rolled-back transaction).

## Hardening

`tests/monitor-sweeps-read-recent-rows-by-index.law.test.ts` keeps the three indexes built before the verifying transaction, refuses any later migration that drops them, and keeps the newest knockout-door definition reading candidates only by `resolved_at`.
