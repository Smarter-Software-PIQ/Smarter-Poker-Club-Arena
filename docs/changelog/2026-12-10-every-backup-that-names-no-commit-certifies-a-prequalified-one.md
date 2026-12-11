# Every Backup That Names No Commit Certifies A Prequalified One (2026-12-10)

## Why It Broke

PR #13078 fixed the 04:00 CST miss for one path only: the Backup that Stage dispatches after a cycle that did not seal. The same trap stayed open on every other Backup run that names no commit.

- At 2:47 PM CST on December 10, scheduled Backup run 48643911380 took main's head, f33e8287391a. That commit changed `.graphifyignore` and a changelog, so Engine release prequalification never ran on it and the selector could never take its certificate. The run still held the one Backup host for a full build, boot, crash and soak, ending 43 minutes before the 3:30 PM cutoff of the 4:00 PM cycle. The cycle sealed only because 87a8b417dd81 had been certified earlier.
- A manual dispatch with no `sha` (the custodian's own rescue command) had the same default.
- A push to `scripts/ci/record-engine-release-alert.mjs` started a Backup but not prequalification, because the two workflows' path lists differed by that one file.

## What Changed

- `.github/workflows/backup-engine.yml`, plan step: every run that names no commit, except a push run and the post-seal run, now certifies the newest main commit Engine release prequalification ran on for a push, when that commit is an ancestor of the run's commit. The log line is `PREQUALIFIED TARGET: <sha>`. Any unreadable answer keeps main's head, as before.
- `.github/workflows/engine-release-prequalification.yml`: `scripts/ci/record-engine-release-alert.mjs` joins the push paths, so the two lists agree.

## Prevention

`tests/a-keep-serving-backup-certifies-a-prequalified-commit.law.test.ts` now runs the plan step's own block for the schedule and manual cases, proves push and post-seal runs keep their commit, and fails if a push path can start a Backup without also starting prequalification.

## What A Player Or Room Will Notice

Nothing. This only changes which commit the Backup server tests.
