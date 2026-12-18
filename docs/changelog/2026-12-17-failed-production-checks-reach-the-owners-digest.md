# Failed Production Checks Reach The Owner's Daily Digest (2026-12-17)

## What Broke

On 2026-12-16 26 jobs of `post-deploy-e2e.yml` (Client browser verification 12, Live-table and engine verification 8, Exact engine club channel lifecycle 4, two others) failed, and the owner's 7:00 AM Chicago digest named none of them.

## Cause

The digest is built in Postgres (`fn_sp_daily_metrics_snapshot` at 00:15 Chicago stores `fn_sp_digest_attention`; World Hub `/api/cron/daily-digest` renders `fn_sp_daily_digest`) with the Supabase service role, and job outcomes lived only in GitHub Actions. Nothing wrote them where the digest reads. The existing verdict recorder (`record-post-deploy-verdict.mjs`) writes one operational-inbox episode per run, not per check, and closes it on recovery, so a day's failures were never listed.

## Fix

- Migration `20261217154650`: ledger `public.ca_production_check_outcomes` (one row per job, keyed by the GitHub job id, cold, no foreign key, RLS on, no client access), owner-only writer `fn_ca_record_production_check_outcomes` (idempotent on the job id), reader `fn_sp_digest_failed_production_checks(day)` (that ledger only, the America/Chicago day, failures grouped by check with the latest revision and run), and one added line in `fn_sp_digest_attention` that puts the item first in Needs Your Attention, installed only on the pinned preimage md5 `ec58f4cd...` (postimage `42e4e075...`).
- `post-deploy-e2e.yml` job `record-production-check-outcomes` (last, `!cancelled()`): reads this attempt's job list and records every completed job, scoped proofs included, for the exact client revision (else the engine, publisher or workflow SHA), in one call with the workflow's existing database identity. No retry; a failed read or write turns the step red.
- World Hub needs no change: `attentionHtml` renders whatever items the digest returns.

## Hardening

`tests/failed-production-checks-reach-the-digest.law.test.ts` (recorder waits for every job, no retry, owner-only writer, the one prepended line, ledger-only reader, rule name shared with `scripts/ops/digest-failed-production-checks.mjs`); native proof `scripts/ci/test-digest-production-check-outcomes-postgres.py` (exact preimage, privileges, idempotency, Chicago days incl. both DST changes, drift aborts the file), run on pull requests by `failed-production-checks-reach-the-digest.yml`; `tests/unit/aStoodDownVerificationIsNotGreen.test.ts` and `aJobTokenCannotStartTrustedWork.law.test.ts` cover the new job.

## Not Yet Proven

Production: the migration installs after merge (migration merge window), the first ledger rows appear with the next Post-Deploy E2E run after that, and the first digest that can carry the line is the morning after the first failure recorded.
