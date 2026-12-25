# Small PostgreSQL proofs share one runner

**Seen.** On the evening of 2026-12-24 publish jobs waited 16 to 40 minutes for a runner. From 7 to 11 PM Chicago, 26 pushes to pull requests carried a migration, and each one started fifteen small proof workflows at once, each on a runner of its own: 381 runs in four hours.

**Why.** Every new database proof came as a new workflow file, copied from the last one. Each needs a checkout and a PostgreSQL 17 install before it can start. In the measured runs those took 37 to 71 seconds in fourteen files (194 seconds in the other), and the proof itself took 1 to 5 seconds in fourteen of the fifteen. Nothing counted what the next file cost, so the set grew to fifteen.

**Fix.** `.github/workflows/migration-pg17-proofs.yml` does the checkout and the install once and runs the same twenty commands as steps, under the same names and with the same environment. Each step runs whatever the one before it did, so one red proof never hides another. The trigger is every path the fifteen had. The fifteen files are removed. None of them was a required check, and neither is this.

**Left alone, and why.** `approved-agent-adjustment.yml` and `weekly-close-hour-guard.yml` have their bytes pinned by source-binding records. `unpaid-lightning-funding-contracts.yml` runs over seven minutes of proofs and would hold the other answers back. `production-e2e-synthetic-hand-guard.yml`, `hand-path-shared-writes.yml`, `settlement-lane-doctrine.yml`, `the-pair-list-matches-main-on-the-merge-result.yml` and the other small checks that need another trigger, another job or another checkout are not the same shape and were not touched.

**Stays fixed.** `tests/small-postgres-proofs-share-one-runner.law.test.ts` holds every command and path of the fifteen and refuses a new workflow of the same shape.
