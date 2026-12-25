# Cutover Readiness Hardening, Single-Command Status CLI, And 4:00 AM Kernel Reboot Runbook

Date: 2026-12-11 (Chicago)

## Why It Broke

### 1. Ghost Queued `Apply Merged Migration` Run Poisoned Readiness For Four Days

On 2026-12-07 at `1:20 PM CST`, GitHub Actions left `Apply Merged Migration` run `47900078801` permanently stuck in `status: "queued"` with zero jobs and no migration filename in `display_title`. Because `production_installs_after` in `scripts/release/three-hourly-readiness.py` raised `ReadError` on every unfinished nameless Apply run regardless of age, every subsequent T-85m and T-45m readiness post on Issue `#11599` printed `readiness unknown` instead of `READY` or `AT RISK`.

### 2. Unreadable Apply Logs Masked Stale `rehearsedServingSha`

In `judge_copy_freshness`, `production_installs_after` ran before `judge_certificate_selectability`. Whenever `production_installs_after` threw `ReadError` (such as from the ghost run above), a certificate whose rollback rehearsal targeted an old serving SHA returned `unread` instead of being immediately disqualified as `stale`.

## What Changed

- `scripts/release/three-hourly-readiness.py`:
  - Added `GHOST_QUEUED_APPLY_MAX_AGE = timedelta(hours=2)` and `_is_ghost_queued_apply_run(run, since_utc)` to skip permanently orphaned nameless, jobless queued Apply runs untouched for at least 2 hours before the Backup copy, while preserving `ReadError` for any fresh or active nameless run.
  - Moved `judge_certificate_selectability` ahead of `production_installs_after` inside `judge_copy_freshness` so a mismatched `rehearsedServingSha` is always disqualified immediately.
- `tests/operations/three-hourly-readiness.test.py`:
  - Added unit tests for both the ghost queued Apply run filter and fail-closed `rehearsedServingSha` disqualification under unread Apply logs.
- `scripts/ops/cutover-status.mjs`:
  - Added a read-only single-command cutover status snapshot covering live `/health`, host pre-flight warnings (including `dbClockSkewMs`), active Backup queue, latest certificate artifact, Stage election holder, and Ops Mac hygiene.
- `docs/ops/4am-kernel-reboot-runbook.md`:
  - Documented the fail-closed `4:00 to 6:00 AM CST` maintenance-window kernel reboot procedure for `engine-01`.
