# A replay exits when it has written its output (2026-12-11)

## What was wrong

`server/scripts/horse-memory-replay.ts` and `server/scripts/audited-node-option-replay.ts`
wrote every output line, printed `done`, and then never exited. Every grading
job that used them carried its own watchdog that killed the process by hand
(grade3, nlh-evidence, woowoo-now and others on Dec 10 and 11).

## Cause

`server/src/hub/ChannelHub.ts` builds its singleton when the module is
imported, and the constructor starts a ref'd 30 second lobby interval. Both
replays reach that module through `benchmark/ReplayBountyAsOf` ->
`services/TournamentBrainContext`. A ref'd timer keeps Node alive.

Measured on a 10 hand job (26 nodes, one seed): after `done`, the process's
only active resource was that one `Timeout`.

The interval is ref'd on purpose:
`services/horseCorrectiveReview/kernelCliLifecycle.test.ts` pins that importing
helpers leaves it so. The house pattern is that a finite script closes the hub
itself (`gtoV31Evaluate.ts`, the feature-ablation and qualify scripts). The two
replay scripts never did.

## Fix

`server/src/benchmark/ReplayProcessEnd.ts` exports `releaseReplayProcess()`,
which closes the hub. Both replay scripts call it once their output stream has
been flushed. Nothing is forced: the process exits because nothing holds it
open. `ChannelHub.ts` is not changed.

## Proof

`server/src/benchmark/ReplayExitsAfterItsOutput.test.ts` runs the two real
entrypoints, with no mocks, on an empty job and requires a natural exit (code
0, no signal) within 15 seconds of `done`. With the scripts as they were, both
cases fail (still alive after `done`). With the fix both pass, and the same 10
hand job exits by itself with code 0.

## Not changed

No Horse decision code and no option. The watchdogs in existing job scripts can
stay; they simply no longer fire.
