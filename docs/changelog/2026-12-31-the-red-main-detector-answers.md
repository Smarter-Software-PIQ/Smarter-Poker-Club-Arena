# The Red Main Detector Answers

**What happened.** `a-red-main-is-paged.yml` runs on every push to main and pages when main breaks one of its own laws. From December 27, 11:26 PM Chicago, until December 31 it gave no answer at all: 487 runs in a row were cancelled. Nobody was told, because no answer looks like nothing to report.

**Why.** It checks everything since the last main it found good, on one machine, in 40 minutes at most. One run did not finish in time. Only an answer moves the last good main, so the next run had more to check and could finish even less. The last one had 2,574 laws.

**What changed.** A `plan` job counts the laws and splits them over the machines they need: one for an ordinary push, never more than 16, and 16 hold every law in the repository. The shares' answers are joined; a missing one makes the run no answer.

**So it cannot return.** The law test proves that every law there is fits, so the range can no longer outgrow the limit. `check-main-is-green` is being taught to name a workflow that keeps starting and never answers (separate change).

**The ruleset file told a story that was not true.** `apply-main-ruleset.mjs` listed "Laws pass on the merge with current main" as required since December 22. The live ruleset never required it (#13972). It is off the list, with the numbers: required, it would hold ready pull requests in a loop, because main gains a law faster than one answer arrives.
