# A summary step is not a cause

**Seen.** Production Integrity Audit 51860887171 (4:58 PM Chicago, December 25) said one check was failing across the estate. Five pull requests had failed for five different reasons. The step it named only repeats other jobs' results.

**Why.** `check-open-prs-are-green.mjs` drops such steps by a written list of two. `ci.yml` had gained six more since September.

**Fix.** The six are on the list. A summary step is now dropped only from a pull request that also names a cause. If a job every branch owes is never started, the summary is the only failure, and it is reported. Before this, that case was dropped in silence for the two listed steps.

**Stays fixed.** `tests/every-branch-red-at-once.test.ts` reads `ci.yml` and fails when a step that restates another job is not on the list.
