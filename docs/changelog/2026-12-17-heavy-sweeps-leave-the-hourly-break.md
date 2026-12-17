# Heavy Sweeps Leave The Hourly Break

**Date:** 2026-12-17 (Lane E, 2XL background load)
**Migration:** `20261217185840_heavy_sweeps_leave_the_hourly_break`

## What Players Saw

Delays between hands that bunched up around the top of the hour, when tournaments go on break and come back.

## Why It Broke

On Supabase 4XL (64 GB) the data the hourly sweeps read was mostly in memory, so it did not matter much when they ran. On 2XL (32 GB, since 2026-12-13) their reads go to disk and wait in the same queue as hand commits. Four heavy sweeps fired inside the hourly tournament break (:50 to :05 UTC), the busiest few minutes of the hour:

| Job | Was | Avg / max (24 h) |
|---|---|---|
| union-integrity-sweep | :03 | 45.5 s / 136.7 s |
| club-tournament-leaderboard-fold | :24, :54 | 24.4 s / 106.4 s |
| ca-ratchet-watch-hourly | :56 | 20.0 s / 56.4 s |
| refresh-player-stats-hourly | :51 | 3.3 s / 10.4 s |

`db-saturation-selftest` (15 s) also shared :26 with `ca-pay-backed-payout-shortfalls-hourly` (24 s), one minute before `spin_unpaid_check`.

## The Fix

Schedules only; nothing a job does changes. union-integrity-sweep moves to :06, the ratchet watch to :16, refresh-player-stats to :13, the leaderboard fold to :12 and :42 (still every 30 minutes), and the saturation self-test to :48. The nine heavy hourly audits now run at :06 :09 :13 :16 :19 :27 :35 :40 :46, none inside the break, all more than 2 minutes apart, and every heavy watch at least 5 minutes from spin_unpaid_check. `docs/attestation/cron-roster.tsv` matches.

## Hardening

`tests/heavy-sweeps-leave-the-hourly-break.law.test.ts` refuses any schedule that puts one of the 19 sweeps measured at 10 s or more inside :50 to :05, alongside the existing spacing laws (wave5c cron spread, hourly I/O headroom).
