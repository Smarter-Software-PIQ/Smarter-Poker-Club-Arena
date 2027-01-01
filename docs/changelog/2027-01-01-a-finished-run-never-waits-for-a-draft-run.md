# A Finished Run Never Waits For A Draft Run

Lane: ci-and-agent-tooling.

## What Was Slow Or Wrong

- A push to a draft and `gh pr ready` seconds later made two runs of `ci.yml` for one commit. The complete one stood pending behind the draft one. From December 30 11:00 AM to January 1 11:00 AM Central, 87 commits had such a pair. In 21 of them the complete run was held, 7 minutes at the median and 24.5 at most, 2.9 hours in all.
- The draft run's red required checks stayed on the finished commit and were read as failures. On #15696 the complete run had the earlier id, so going by order cancelled the wrong one.
- Marking a pull request ready also cancelled and restarted "Window Migrations Install Before Merge", which does the same whole work for a draft. 106 commits were rehearsed twice: 875 machine minutes. 19 of the cancelled runs wrote "The files of this pull request could not be listed (cancelled)" in red under required names.
- `scripts/gh-status.mjs` answered nothing when the REST allowance was used up, although pull requests are read with GraphQL, which was not. It also read each failed commit with up to 7 REST requests.

## Why It Broke

The change of December 30 put both runs in one concurrency group on purpose: a commit's last result for a check decides, and a draft result must never land on top of a complete one. That made the order matter, and waiting was the price. The order matters only because both runs reported the same names.

## What Changed

- A draft's run has its own concurrency group, and reports the five required checks that wait for other jobs, and the closing summary, as "Draft run of ...". No rule requires those names. Until the complete run reports, the required names are missing and GitHub refuses the merge.
- `ci-supersede.yml` also runs on `ready_for_review` and cancels the draft group of that head. A cancelled draft run takes no machine to report.
- The browser gate now starts on every current head and says when no client file changed. It was skipped there, and GitHub publishes the name of a skipped job unread when it is an expression (#15458 met this with Production Build). It costs one job of a few seconds on those changes, which were 78 of 104 complete runs looked at.
- The migration rehearsal no longer restarts when a pull request is marked ready. The commit already has its own run. What this gives up: a draft left open for days is no longer rehearsed again by the click. A finished pull request left open never was.
- `gh-status.mjs` tells red apart by what each run was: FAILED, CANCELLED, UNTESTED (a draft with no complete run) and LEFTOVER (another run of that workflow decides). When an allowance is used up it says which, says when it returns in Central time, answers from the last reading, and nobody asks again before then. It reads the refusal's own headers: at 10:41 AM GitHub's `/rate_limit` page said 4,687 left while every read of a run was refused until 10:52. Failed tests are read with GraphQL.

## What Stops It Coming Back

`tests/a-finished-run-never-waits-for-a-draft-run.law.test.ts` renders every group and evaluates every name and condition as written. `tests/operations/gh-status.test.mjs` reads three commits of January 1 as GitHub returned them.

## Not Done

- The three required proofs that do their own work keep their names on a draft, because they run whole there. A draft run cancelled before they start leaves them "skipped", which a rule reads as passed. They cannot pass a commit alone: every other required check of `ci.yml` waits for the same first job, and is missing until the complete run reports.
- Marking a pull request ready still restarts the short workflows that read its draft state (merge window, ownership map, laws).
