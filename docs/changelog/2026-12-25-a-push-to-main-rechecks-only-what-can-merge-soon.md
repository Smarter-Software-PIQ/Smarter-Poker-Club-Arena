# A push to main re-checks only what can merge soon

**Seen.** "Laws on current main" started 1,998 workflow runs in the 21 hours to 1:20 PM Chicago on 2026-12-25. 1,173 of them were skipped at once and used no runner (a required-check workflow finished and there was nothing to do). The cost was the 393 runs it started for itself, one per pull request it re-checked: three jobs and a full checkout each, 3,333 minutes of run time. In the evening of 2026-12-24, when publish jobs waited 16 to 40 minutes for a runner, it was the second largest user of run time after CI.

**What was being re-checked.** Read from the logs of 177 of the runs that start them (276 starts, 69 pull requests):

- Most starts were right: pull requests that were finished and waiting to merge, which is what the check is for.
- #14334 was started 33 times. GitHub said it conflicted with main the whole time, so every run answered "Conflicts" and the next law started it again.
- Pull requests nobody had touched for a day were started every six hours. With 344 open, every push to main also read the checks of each one that had no verdict, to decide whether to start it.

It was not the old pull requests from September to November that were being run: their other checks are not green, so they were read at every push and never started.

**Why it grew.** The rule from 2026-12-22 asked one question, "has main gained a law since this verdict", and then "are its other checks green". It did not ask whether the pull request could merge at all. Laws land with most merges, so the question was asked of every open pull request many times an hour, and the number of open pull requests had grown to 344.

**Fix.** In `scripts/ci/laws-on-current-main.mjs`:

- A pull request GitHub says conflicts with main gets its failure from that answer, with no run. It is run again when GitHub stops saying so, and its own push always runs the real merge.
- A pull request with no update for 24 hours that is not set to merge is not run by a push to main and its checks are not read. A success that main has outgrown still goes back to pending, so nothing can merge on it.
- It is checked the moment it is pushed to, marked ready, reopened or set to auto-merge, or by a hand run. Setting auto-merge is a new event for this workflow: it waits behind a run that is already answering instead of cancelling it, and starts nothing when the verdict still covers main.

The six-hour renewal is gone. No timer is added.

**Stays fixed.** `tests/a-push-to-main-rechecks-only-what-can-merge-soon.law.test.ts` drives the script with a fake GitHub: #14334's case, 344 open pull requests with 3 worked on, each event, and every combination of idle, set to merge, draft and conflict with a success main has outgrown, which must never stay a success. 12 of its tests fail on the script as it was.
