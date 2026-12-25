# 2026-12-11: cutover spectator early-exit on kept-serving breaks and pg_timezone_names row-validator law

Two non-release-control hardening improvements landed together:

## 1. Cutover spectator early-exit on clean kept-serving breaks (`tests/e2e/production-live-table-realtime.spec.ts`)

- **Cause.** When a scheduled engine cutover (for example the 04:00-04:05 America/Chicago maintenance window) safely refuses and the predecessor engine thaws cleanly on its existing SHA, the spectator's replacement poll loop waited for `health.releaseSha === target` for ~39 minutes until Playwright timed out (`Timeout 2340000ms exceeded`). Because `globalSetup` had already completed, that timeout tripped the F12 guard as an apparent post-setup continuity failure.
- **Fix.** Extracted `classifyCutoverPollState` and `keptServingNotObservedRecord` in `tests/e2e/support/cutoverSpectatorEarlyExit.ts` and wired them into the replacement poll loop in `tests/e2e/production-live-table-realtime.spec.ts`. Once the spectator has observed the maintenance break (or the clock is at least 60 s past the scheduled `:06` break end after arming) and `/health` reports `maintenance.active === false`, `maintenance.phase === 'idle'`, `maintenance.resumeWaves.finishedAt > armedAt`, and `releaseSha === before.releaseSha` (unchanged predecessor), the spec writes `cutover-spectator-not-observed.json` with `outcome: 'kept-serving-no-swap'`, records a non-verdict attachment, and skips cleanly instead of hanging for 40 minutes. No `cutover-spectator.json` witness is written.
- **Verification.** Unit tests in `tests/unit/cutoverSpectatorEarlyExit.test.ts` cover swap detection, break-observation tracking, clean kept-serving early exit, `:06 + 60 s` grace fallback, stale `resumeWaves.finishedAt` rejection, and record schema.

## 2. Row-level `pg_timezone_names` validator law (`tests/no-pg-timezone-names-in-row-validators.law.test.ts`)

- **Cause.** On 2026-12-08 (run `48077871133`), evaluating `public.fn_schedule_time_zone_is_known` across 135+ `tournament_schedules` CHECK rows exceeded the 12 s `transaction_timeout` because querying `pg_catalog.pg_timezone_names` scans the OS timezone directory (~90 ms per call). Migration `20261208074455` replaced it with an O(1) `pg_catalog.timezone(p_zone, ...)` lookup.
- **Fix.** Added `tests/no-pg-timezone-names-in-row-validators.law.test.ts` and its registry entry `docs/laws.d/tests-no-pg-timezone-names-in-row-validators.md` to assert that the latest migration definition of `public.fn_schedule_time_zone_is_known` uses `pg_catalog.timezone(...)` and never scans `pg_timezone_names`, and that no migration from `20261208074455` onward introduces `pg_timezone_names` inside a `CHECK` constraint or `RETURNS trigger` function body.
