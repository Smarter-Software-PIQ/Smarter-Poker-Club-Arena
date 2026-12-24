# 2026-12-24: three things held runners while the queue stood at 480 jobs

## What was measured

From 14:20 UTC the account ran 180 to 210 jobs at once, its ceiling, with 400 to 680 more
queued. A job that starts in 6 seconds on a quiet hour waited 11 to 17 minutes. 86 full CI
runs started in three and a half hours; `ci.yml` was 77% of all runner time.

Most of that is real work. Three parts of it were not:

1. **Migration merge window held a runner for pull requests with nothing to open.** Every
   pull request event within 25 minutes of a window waited to its close. 64 of 96 such runs
   (1,105 of 1,601 minutes) had no migration or release control, or were drafts. At 16:20 UTC
   that was 19 of about 190 running jobs.
2. **Agent Open PR opened closed pull requests again.** It starts from a push but can wait
   minutes for a runner. #14272 was closed at 15:19 "to free runners"; the queued job opened
   the same commit as #14276 at 15:25 and the whole suite ran again. #14253 and #14262 were
   the same. The longer the queue, the more often it happened.
3. **Every browser job deleted the Android SDK for space it already had.** The step skips
   itself at 100 GiB free, a number chosen for a paid VM with 369 GiB. Standard runners start
   with 85 GiB, so it never skipped: a median 81 seconds in each of 20 jobs.

## What changed

- `migration-merge-window.mjs`: a single pull request's keeper lets go after its write when
  the clock cannot change the verdict (`nothingToOpen`). A draft needs a second read. Any
  migration, any release control, any unreadable file and the keeper for all pull requests
  are held exactly as before.
- `agent-open-pr.yml`: no pull request is opened for a commit whose pull request is already
  closed. A new commit is proposed as before.
- `ci.yml`: the SDK is removed only below 40 GiB free.

No check was removed and no required status changed.
