# Daily Digest: Failed Production Checks (Data Contract)

Status (2026-12-17, updated): wired through route 2 below in migration `20261217154650_production_check_outcomes_reach_the_daily_digest.sql` and the `record-production-check-outcomes` job of `post-deploy-e2e.yml`. World Hub needs no change: `src/lib/dailyDigest/render.mjs` `attentionHtml` prints every item `fn_sp_daily_digest` returns (title clipped at 260 characters with "and more", plus its status), so the item's title names each failed check with its failure count, latest revision and run id; per-job links are in `detail.failures` (shown on the email only if World Hub later renders `detail`). The GitHub reader in this file stays as the operator's command-line view of the same day.

## What The Line Says

Under "Needs Your Attention", after "Real Player Signups" (the owner's rule: that line stays first), one item when any production verification check failed in the previous Chicago day:

- Title: `<N> production verification check(s) failed on <YYYY-MM-DD>`
- One line per failed job: `<check name> (<workflow file>), revision <12 hex>, <job link>` plus `(attempt <n>)` for a re-run attempt.
- When GitHub could not be read: `Production checks for <day> could not be read (<reason>)`. A clean day adds no item. An unreadable API never reads as "nothing failed" (CLAUDE.md 10.86).

## Source

- Workflows: `PRODUCTION_CHECK_WORKFLOWS` = `post-deploy-e2e.yml` (the Post-Deploy E2E jobs and every scoped proof dispatched into it).
- Window: one America/Chicago calendar day `[00:00, next 00:00)` (23 or 25 hours on DST days). Runs created from 6 hours before the day are read, so a run that started the evening before and failed after midnight is counted on the day it failed.
- A failure: a job whose `conclusion` is `failure` and whose `completed_at` is inside the day. Every attempt counts (`filter=all`): a failed attempt is a failed production check even when a re-run passed. `cancelled` and `skipped` are not failures.
- Revision: the 40- or 12-hex SHA in the run title (dispatched proofs name the engine SHA they verified), else the run's `head_sha`.
- GitHub calls (GET only): `repos/{repo}/actions/workflows/{file}/runs?created=<from>..<to>` then `repos/{repo}/actions/runs/{id}/jobs?filter=all`, 100 per page. Needs `actions: read`.

## Item Shape

The same shape as `fn_sp_digest_attention` items:

```json
{
  "rule": "production_check_failed",
  "severity": "warning",
  "dispatch": false,
  "title": "2 production verification checks failed on 2026-12-16",
  "detail": {
    "day": "2026-12-16",
    "status": "failed",
    "count": 2,
    "lines": ["Client browser verification (post-deploy-e2e.yml), revision 09c9d2dc744c, https://github.com/.../job/153164386821"],
    "failures": [{ "check": "...", "workflow": "post-deploy-e2e.yml", "revision": "<40 hex>", "revisionShort": "<12 hex>", "runId": 0, "runAttempt": 1, "url": "...", "completedAt": "<ISO>" }]
  }
}
```

`dispatch` is false: the item reports; it does not open a fleet task.

## Module

`scripts/ops/digest-failed-production-checks.mjs`: `chicagoDayBounds`, `previousChicagoDay`, `collectFailures`, `attentionItem`, `readDay({ day, repo, get })` with an injectable GET (`fetchGetter(token)` or `ghGetter()`).

```bash
node scripts/ops/digest-failed-production-checks.mjs --via-gh            # previous Chicago day
node scripts/ops/digest-failed-production-checks.mjs --day 2026-12-16    # GH_TOKEN or GITHUB_TOKEN
```

Exit 0 clean, 1 failures, 3 could not tell, 64 bad arguments. Tests: `tests/unit/digestFailedProductionChecks.test.ts`. Measured live on 2026-12-17 for 2026-12-16: 26 failed jobs.

## Plugging In

Either route keeps the digest itself unchanged except for one appended item:

1. World Hub `/api/cron/daily-digest` gets a read-only GitHub token (`actions: read` on this repository), calls the same logic for the previous Chicago day and appends `attentionItem(outcome)` to the attention list after the signups line; or
2. `post-deploy-e2e.yml` records each job conclusion into a Postgres receipt table through a service-role function, and `fn_sp_digest_attention` emits the item from those rows for the day. This keeps the digest on its existing identity and is the route that needs no new secret.
