# tests/dec27-primetime-stats-single-scan-and-manifest-shift.law.test.ts

- **Migration:** `supabase/migrations/20261227184500_primetime_stats_single_scan_and_manifest_shift.sql`
- **Date:** 2026-12-27

## Why this law exists

During Prime Time (19:45-22:30 America/Chicago), two avoidable database CPU spikes degraded player-facing responsiveness:

1. `public.ca_player_stats_overview_separated` timed out 5x at the 8s PostgREST statement timeout because it invoked `ca_player_stats_full(...)` only to overwrite almost every returned key, then scanned `ca_hand_player_stat` and `ca_hand_facts` three separate times, without `work_mem` or `statement_timeout` configuration.
2. `ca-ledger-day-manifest` (a 70s daily manifest job) was scheduled at `25 4 * * *` (22:25 Central), inside Prime Time.

## What it enforces

1. `public.ca_player_stats_overview_separated` never calls `ca_player_stats_full(`, uses a single `WITH source_rows AS MATERIALIZED` scan and a single `WITH tournament_rows AS MATERIALIZED` scan, and sets `work_mem = '64MB'` and `statement_timeout = '20s'`.
2. `ca-ledger-day-manifest` is scheduled at `48 4 * * *` (22:48 Central, outside Prime Time) in both the migration and `docs/attestation/cron-roster.tsv`.
