# Orphaned Checks Watch Never Races Its Daily Cadence (2026-12-11)

## Why It Broke

`ca-orphaned-checks-daily` runs `fn_ca_orphaned_checks_watch()` once every 24 hours (`18 6 * * *`), while `ca_detector_registry.auto_resolve_hours` for `fn_ca_orphaned_checks_watch` was seeded at 24 hours. On 2026-12-11 at `06:18:00.203Z` (23 ms past 24 hours from `2026-12-10 06:18:00.180Z`), `ca-incident-escalation-tick` (`* * * * *`) raced with `ca-orphaned-checks-daily` and retired open incident `778d0d84` as `aged_out_unverified` ("no report for 24h") at the exact second `fn_ca_orphaned_checks_watch()` ran and opened a duplicate incident `e1bedf07` under a date-rotated key (`orphaned-checks:2026-12-11`). Because `fn_sp_daily_digest` refuses to infer verified closure from `aged_out_unverified`, the 2026-12-11 morning digest reported `"1 drift incidents are open past their deadline"` / `"Recorded Alert; Assignment Unconfirmed"`. In addition, when `fn_ca_orphaned_checks_watch()` closed its `financial_alerts` mirror on zero orphans, it left `financial_alerts.resolution` NULL.

## What Changed

- Migration `20261211175214_orphaned_checks_watch_never_races_its_daily_cadence.sql`:
  - Raises `ca_detector_registry.auto_resolve_hours` for `fn_ca_orphaned_checks_watch` from `24` to `72` (3x its 24-hour daily cron cadence, matching the registry's 3x inter-arrival rule).
  - Replaces the date-rotated `dedupe_key` (`'orphaned-checks:' || CURRENT_DATE::text`) in `fn_ca_orphaned_checks_watch()` with a single stable key (`'orphaned-checks'`).
  - Populates `financial_alerts.resolution` via `COALESCE(resolution, ...)` when closing `drift_incident:fn_ca_orphaned_checks_watch` on zero orphans.
  - Verifies the exact live preimage MD5 (`c9fa6dc23311081f1ef7128e3bba0071`) before replacing the function and preserves `service_role`-only grants.

## Prevention

Law: `tests/orphaned-checks-watch-never-races-its-daily-cadence.law.test.ts`.
