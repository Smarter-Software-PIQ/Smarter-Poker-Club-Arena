# Push to live is measured for every change

**Seen.** On 2026-12-24 and 25 a simple UI change took about an hour from push to live. The repository could not say where the hour went. The figures had to be dug out of GitHub by hand, one pull request at a time: 41 of 70 pull requests had needed more than one CI run, and publications had waited 16 to 40 minutes for a runner.

**Why.** Nothing recorded the time. Each stage had its own logs, and no place put the push, the green, the merge and the live moment of one change side by side.

**Fix.** `push-to-live-record.yml` runs once when a `Publish Club Arena` run completes. When that run put a client on the origin, `scripts/ci/push-to-live-record.mjs` writes one record for each pull request it carried, from GitHub's own records for the exact commits: first and final push, opened, CI runs and attempts, green (the last required check), merged, publish started and live, and the minutes for CI, the wait to merge, publish and the total. Budgets are in `scripts/ci/push-to-live-budgets.mjs`: CI 12, publish 6, total 30 minutes for a client-only change. The record names the stage that went over.

**Where it shows.** On the run's summary page; with `node scripts/push-to-live.mjs` (reads the `push-to-live-records` branch with git, no GitHub API request); and, when a client-only change goes over the total, as one informational `PushToLiveOverBudget` row per Chicago day in Production Alerts. It never pages.

**It only observes.** No timer. It runs after the publisher has ended, so it cannot fail, delay, retry or certify a publication. The reading job can write nothing; the storing job can write only that one append-only branch.

**Not measured.** The local pre-push hook: its time stays on the machine that pushed. Nothing before 2026-12-25 was backfilled.

**Stays fixed.** `tests/push-to-live-is-measured.law.test.ts` and `tests/unit/pushToLiveRecord.test.ts` (GitHub's saved answers for #14402, #14417 and #14430). How to read the number: `docs/ops/push-to-live.md`.
