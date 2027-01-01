# 2026-12-30: A waiting production check ends when a newer release's check is waiting

Lane: ci-and-agent-tooling. Incident: post-release-checks-run-for-releases-already-replaced.

## What Was Slow Or Wrong

Post-Deploy E2E runs one at a time, oldest first. From 9:16 AM Chicago on December 29 to 5:17 PM on December 30 it finished 300 runs. Of the 148 that followed a publication, 132 tested nothing: their release had been replaced, or their publisher had shipped nothing. They waited a median of 56 minutes to find that out and then held the queue for a median of 2.1 minutes each, 262 minutes in all. The 16 that did test a release waited a median of 39 minutes, and at worst 108.

At 5:26 PM on December 30, 24 publication checks were waiting. 22 of them had nothing left to say. The check of the release players were on stood behind all of them, about 50 minutes away, while new publications added more.

The two short proofs (hero celebration, desktop table) have a queue of their own and had the same illness: 98 of 143 stood down, 279 minutes of a queue whose real proofs take 4.

## Why It Broke

Each run could only judge itself, and only once it reached the front. GitHub's own answer to this, one waiting run per queue with the newest replacing the older, cannot be used here: the queue also carries engine certificates and requests a person made, and a push that shipped nothing would replace the check of one that did. So the queue keeps everything (`queue: max`), and nothing ever took out what no longer mattered. That was invisible while publications were rare. With more than a hundred a day, checks for replaced releases arrived faster than they could stand down.

## What Changed

- The last job of every run asks one question before it lets go of the queue: which waiting checks have nothing left to say. It ends those. No waiting run can start while it asks, because this run still holds the queue.
- A publication check ends when a newer waiting check belongs to a publisher that proved its release on the origin. Production only moves forward, so that check tests this release or a descendant of it, which is how `every-publish-gets-a-verdict.mjs` already counts a release as covered. A check also ends when GitHub replaced its push before it had one job.
- A hero or desktop table proof ends when players are already on a protected descendant of its client and a newer proof of the same kind is waiting: the condition on which it stood itself down.
- The run's title names its publisher, or its proof and client. The title of an engine certificate is unchanged, letter for letter, because `dispatch-intent.mjs` checks it.

No assertion, suite, account lock or order of the queue changed. Nothing was made faster by testing less: the checks that end are the ones that would have tested nothing.

## What Stops It Coming Back

`tests/a-waiting-check-ends-for-a-newer-release.law.test.ts` runs the decision on every kind of waiting run and evaluates the real title and queue expressions of the workflow, so a title the reader no longer understands is red there. When anything cannot be read the check stays in the queue: the worst this can do is what happened before.

`every-publish-gets-a-verdict.mjs` still reports any published client that has no complete verdict after six hours, from its own run or a newer one.
