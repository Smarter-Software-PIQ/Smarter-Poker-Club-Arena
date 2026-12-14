# Cutover Release-Control Hardening Batch (2026-12-11)

Batched release-control hardening targeting the 01:10 CST post-seal merge window (without using the outage override, so no 01:00 CST Backup certificate is stranded).

## Changes

1. **Backup Engine early `CONTROL_INPUTS` yield (`.github/workflows/backup-engine.yml`):**
   - Confirmed `# >>> keep-serving target is prequalified (2026-12-10)` already resolves any `workflow_dispatch` with empty `inputs.sha` (not only `after_cycle` / `wakeup_reason`) to the newest prequalified `main` commit while keeping `plan` at 13,000 chars (under the 14,000-char law ceiling).
   - Added a dedicated pre-lease `CONTROL_INPUTS` projection check (`id: control_yield` in `refresh`, before `turn`) for non-booking, non-freeze-baseline `push` runs. When `origin/main` has already moved `CONTROL_INPUTS` past `SHA`, the run stands down cleanly (`deferred=1`, exit `0`, zero SSH calls to `ca-backup`, no status written) instead of burning 35 to 50 minutes certifying an unselectable commit. Any unreadable git or projection read fails open.

2. **Apply Merged Migration queue-timeout already-applied check (`.github/workflows/apply-merged-migration.yml`):**
   - Before emitting `[apply] REFUSED: ... earlier applier run(s) still active after 900s` (as occurred on run `#48911685588` after an earlier run's `--drain-newer` had already installed the migration), ordinary installs perform a bounded read-only `SELECT` against `supabase_migrations.schema_migrations` over `DATABASE_URL` with the pinned Supabase CA certificate.
   - If the target version is already recorded, the step exits `0` with `[apply] ALREADY-APPLIED (drained by earlier run)`, `code=0`, and `applied_count=0`, preventing false `Migration apply refusal alert` posts on Issue `#11599`. Recovery/bounded-pages dispatches and unreadable/unrecorded DB checks continue to refuse fail-closed with `code=1`.

3. **Cutover log freeze-drain summary (`.github/workflows/auto-deploy-hetzner.yml`):**
   - Exposed `freeze_drain_summary` from `Publish Through Hetzner Club Arena` (`deploy`) step `freeze_drain_summary` (`summary=p50=Xs p95=Ys max=Zs (N tables)`).
   - Appended ` | Drain: p50=Xs p95=Ys max=Zs (N tables)` to the `Result: SEALED` line posted by `Post The Cutover To The Engine Cutover Log` on Issue `#11599` when present, preserving `post-cutover-receipt.mjs` parsing.

## Verification

- Added `tests/cutover-release-control-hardening-batch.law.test.ts` covering all three release-control behaviors end-to-end.
- Ran `tests/backup-fast-ghcr-dedupe-and-control-soak.law.test.ts`, `tests/the-runbook-names-what-it-cites.law.test.ts`, `tests/a-keep-serving-backup-certifies-a-prequalified-commit.law.test.ts`, `tests/the-apply-run-reports-its-own-refusal.law.test.ts`, `tests/a-release-control-change-merges-only-after-a-cycle.law.test.ts`, `tests/cutover-release-controls-hardening.law.test.ts`, `tests/the-backup-day-ends-with-only-a-four-am-release.law.test.ts`, and `tests/unit/postCutoverReceipt.test.ts`.
