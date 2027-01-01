# Every required check can answer on a merge group again, and a law keeps it so

Owner approval for the merge queue: Dan, 2026-11-10 and 2026-11-11 (`docs/changelog/2026-11-11-merge-queue-required-checks-and-trusted-reporter.md`). Owner order for this work: Dan, 2026-12-31, the deployment pipeline ("find the bottle neck and fix any and all issues"), within his three limits of that day: no extra cost, nothing that works may break, nothing high risk.

**This change does not turn the merge queue on.** No ruleset, setting, secret, environment or variable is changed. Nothing in it starts until a merge group exists. The design, the open points and the rehearsal and switch-on steps are in `docs/MERGE-QUEUE-READINESS.md`.

## What was wrong

The queue was prepared on 2026-11-11 and never switched on. From 2026-11-18 to 2026-12-18 four more checks became required: "Window migrations install against production's schema", "Production's DDL guards pass before merge", "Migration merge window" and "Ordinary migrations apply, probe and prove on production's schema". Each answered on pull requests. None could answer on the commit a merge queue builds, so switching the queue on would have stopped every merge: each entry would have waited for four answers that never come until GitHub's time limit removed it.

Why nothing noticed: the law of the day (`tests/no-merge-gate-without-a-producer.law.test.ts`) asks that a required check has a producer, not that it has one for every event the ruleset can ask on. With the queue off nothing ever asks on a merge group, so the gap had no symptom.

## What changed

- **The three migration rehearsals** (`.github/workflows/window-migrations-install-before-merge.yml`). The workflow also starts on `workflow_run`, when the run that holds nothing starts on a merge group (`money-trigger-merge-group-request.yml`, the money trigger's request since 2026-11-11). `workflow_run` always runs main's copy, so the environment `ci-main` keeps admitting main alone and no code of the queued commit runs beside `DATABASE_URL`. Only GitHub's own `workflow_run` fields are trusted. The same jobs rehearse the group's migrations as data. A new last job, `report-merge-group`, the only one with a write scope (`checks: write`), writes the three required names on the queued commit: success only for a group still queued whose list was read and whose job passed, or was skipped because the list holds no migration. `scripts/ci/merge-group-migration-checks.mjs`.
- **The migration merge window** (`.github/workflows/migration-merge-window-merge-group.yml`, new; `scripts/ci/migration-merge-window-group.mjs`, new). Success at once for an entry with no engine migration and no release control. One that has either is green only in a minute when the install window is open and its other required checks have passed, and turns to failure on the minute the window closes, so a window that closes while a group is queued never merges late. `migration-merge-window.yml` and `migration-merge-window.mjs` are not touched.
- **What both share** (`scripts/ci/merge-group.mjs`): which commit is trusted, whether it is still queued, and what it changes, read from the commit and its migration trees and never from a file list capped at 300.
- **The capture jobs' condition** gains the long form of the job-token refusal beside the short one they always had. The short one still decides every event and implies the long one; the long one is the spelling `tests/unit/aJobTokenCannotStartTrustedWork.law.test.ts` asks of a workflow that `workflow_run` can start.

Pull requests and hand dispatches behave as before: every new clause is false for them (pinned in the new laws).

## The guard

`tests/every-required-check-answers-on-a-merge-group.law.test.ts` with `scripts/ci/merge-group-required-checks.mjs`. The required list is read from `REQUIRED_CHECKS` in `scripts/ci/apply-main-ruleset.mjs`, the file that writes the ruleset. Each required check must declare its merge-group route, and the route is proven against the workflow files: a job route runs on `merge_group`; a reporter route starts on `workflow_run` from the secretless request run, never on `merge_group` itself, trusts only GitHub's `workflow_run` fields, checks out the default branch only and writes the required name. A required check added without one fails the law.

## Tests

- `tests/every-required-check-answers-on-a-merge-group.law.test.ts` (14).
- `tests/the-migration-merge-window-holds-on-a-merge-group.law.test.ts` (42).
- `tests/a-merge-group-is-rehearsed-by-mains-code.law.test.ts` (43).

Each was run against the workflow files of main at `b1fb3a85c42` with the new scripts in place: 14 of 57 collected tests failed and the window law could not load its workflow at all (`migration-merge-window-merge-group.yml` did not exist); against this change all 99 pass. The guard alone, run against that main, names exactly the four checks above and passes the other nine.

Read paths tried once against GitHub itself, read-only, on 2026-12-31 (main `889a46a5e1f` and the head of the pull request it merged): the commit and its parent were read, both migration trees listed whole (8,517 files, not cut short), the queue answered "no queue", and the "other required checks have passed" reading came out true for that merged head with the real required list, both app pins and three skipped jobs. No write path has run against GitHub.

Pins moved in the same commit, each for the new trigger only: the list of the rehearsal workflow's triggers in `tests/a-migration-passes-productions-ddl-guards-before-merge.law.test.ts`, `tests/a-window-migration-installs-against-production-before-it-merges.law.test.ts`, `tests/a-draft-migration-has-somewhere-to-run.law.test.ts` and `tests/a-backup-refusal-and-the-afternoon-rehearsal-reach-the-alerts.law.test.ts`.

## Not done, on purpose

- The queue is not on, and no rehearsal was run. Nothing here has run on a real merge group.
- The money trigger's merge-group route still reads a compare file list capped at 300 files and would fail closed for a deep queue. Found, written down, not changed: it is the money lane's trusted verifier.
- An engine migration can rarely finish a full run inside one seventeen-minute window once merges go through a queue. Described with two ways out in the design; not decided here.
- The step that makes pull request runs light and runs the heavy matrix once on the group is designed, not built. Without it the queue would double the heavy runs.
