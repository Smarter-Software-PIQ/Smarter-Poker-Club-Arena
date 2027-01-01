# A Test That Lists Folders Is Chosen By A Change In Them

Lane: ci-and-agent-tooling.

## What Went Wrong

#15706 changed `server/src/engine/HorseLogic.ts` and broke `aSatelliteExclusionReadsTheEventsOwnStatement.law.test.ts`, which reads every source in that folder. All its required checks were green (run 53160443633, 14 engine shards). It merged at 10:07 AM Central, and main failed engine prequalification until #15721.

The test did not fail unseen. It was never started: the selection gave the change 3,233 of 3,505 engine tests, and that law was one of the 272 left out. It was not an older base, a part that timed out, or the timing tests measured alone.

## Why It Broke

`scripts/ci/affected-tests.mjs` links a test to a folder when the test lists folders and a path written in a string names one. Three ways of naming a folder were not read:

1. `readdirSync(__dirname)`, or a name for the same folder. There is no string in it. This is #15706.
2. A folder that has an `index.ts`, `server/src` above all. It was taken for that one file, so a law that lists `server/src` was linked to `index.ts` alone.
3. A git pattern such as `server/src` with two stars and `*.ts`. The comment remover took the stars and slashes for a comment.

A test that lists folders and named none of them was then silently linked to nothing. #15674 closed the same gap the same day for `git ls-files` with no folder.

## What Changed

All three are read. A test, helper or tool that lists a folder nobody can name now counts as reading every file, so it is chosen by any change instead of by none. No test that was chosen before is left out now: compared over six kinds of change, 0 were lost. The change of #15706 gets 3,238 engine tests and the same machines as before; an ordinary engine service file gets one more reader machine.

## Proof

`tests/a-change-runs-the-tests-it-can-break.law.test.ts`: one case for each way of naming a folder, the real laws of #15706's folder on this repository, and a case that fails when any test of the repository lists folders without the selection knowing which.

The 267 engine tests still left out for a change to `HorseLogic.ts` were run with every source they read as text recorded: none reads that file.

## Not Done

A test that names one folder in a string and a second only through a constant of another module is known by the first alone.
