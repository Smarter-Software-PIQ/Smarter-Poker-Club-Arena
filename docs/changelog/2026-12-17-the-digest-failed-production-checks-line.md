# The Digest's Failed Production Checks Line Has A Contract And A Tested Module (2026-12-17)

## What This Adds

The owner's daily Smarter.Poker digest exists (`fn_sp_daily_digest`, World Hub `/api/cron/daily-digest`), but it cannot list failed production verification checks: its only identity is the Supabase service role, and the Post-Deploy E2E jobs and scoped proofs live in GitHub Actions. `scripts/ops/digest-failed-production-checks.mjs` produces the "Needs Your Attention" item for the previous Chicago day (check name, revision, run link per failed job) in the digest's own item shape, with three outcomes (failed, clean, could not tell). Contract and the two plug-in routes: `docs/ops/digest-failed-production-checks.md`.

## Verification

`tests/unit/digestFailedProductionChecks.test.ts` (Chicago days across both DST changes, revision from the run title, attempts, the time window, unreadable API, paging). Live read of 2026-12-16 through `gh api`: 26 failed jobs.

## Not Done Here

The line is not in the email yet: wiring needs a World Hub change or a Postgres receipt written by `post-deploy-e2e.yml` (a 3,765-line production workflow), both outside this lane.
