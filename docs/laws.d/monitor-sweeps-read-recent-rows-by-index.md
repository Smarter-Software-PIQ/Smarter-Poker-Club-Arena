# tests/monitor-sweeps-read-recent-rows-by-index.law.test.ts

`tournaments.created_at`, `tournament_payouts.created_at` and `tournament_knockout_candidates.resolved_at` are indexed (built concurrently before a verifying transaction by `20261217164152`), no later migration drops them, and the newest `fn_ca_knockout_door_stalled` reads candidates only by `resolved_at`. Before this the hourly conservation sweep aggregated 2.19M knockout candidates with a per-row subquery and recent-tournament watches scanned 1.6 GB of `tournaments` on the 2XL disk (2026-12-17).
