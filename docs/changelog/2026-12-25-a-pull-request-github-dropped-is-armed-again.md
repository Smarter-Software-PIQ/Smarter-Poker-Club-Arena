# A pull request GitHub dropped at a window is armed again

**Seen.** At 4:15 AM Chicago on 2026-12-25 a migration window opened and GitHub merged four armed pull requests in seconds. #14380, #14397 and #14401 lost their auto-merge in the same four seconds. All were finished. Nobody was told; #14380 merged three hours later because an agent looked. #14371 had the same at 10:10 PM the night before.

**Why.** GitHub merges one pull request at a time. When main changes while it is merging another, it gives that one up and takes its auto-merge off ("Base branch was modified").

**Telling it from a person's decision.** The event names the same actor either way, but its `reasonCode` is `parent_mismatch` when GitHub did it and `manually_disabled` when a person did (#14239).

**Fix.** The merge window workflow has a second job beside the keeper, `scripts/ci/dropped-auto-merge.mjs`. For as long as the window, it arms again what GitHub dropped, for the exact head it judged, as the estate App. It leaves alone a pull request a person disarmed, pushed to, closed, drafted or holds (the same `unfinished-work-guard.sh` rule as everywhere), and a drop more than a day old. Any other reason is reported and never armed. GitHub's required checks still decide every merge.

**If one misses its window anyway**, the job that watches windows records `PullRequestMissedItsMergeWindow` in Production Alerts with the pull request numbers, and resolves it when they have merged, closed or been pushed to.

**Stays fixed.** `tests/a-dropped-auto-merge-is-armed-again.law.test.ts` uses GitHub's own timelines for #14380 and #14239. No new timer: it runs on the events and the clock the keeper already has. The repository is public, so the minutes are free.
