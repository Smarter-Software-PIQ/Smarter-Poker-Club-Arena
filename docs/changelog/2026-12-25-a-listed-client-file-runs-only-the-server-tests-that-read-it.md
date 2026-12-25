# A listed client file runs only the server tests that read it

Law: `tests/a-listed-client-file-runs-only-the-server-tests-that-read-it.law.test.ts`.

**Measured.** In the 14 days to December 25, 98 of 370 merged client pull requests ran the whole server side of CI
without changing a server file: PostgreSQL accounting on ten machines (about 147 machine minutes), every engine test
that reads the repository on two (12 to 28 minutes), the Dockerfile smoke and the shared browser build. 80 of the 98
changed `src/pages/TablePage.tsx`. #14402 took 35 minutes and 418 machine minutes; #14417, a client change with no
listed file, took 21 and 323.

## Why It Broke And How

`scripts/ci/server-tests-client-inputs.json` (2026-12-07, after #12814) maps each client file a server test reads to the
tests that read it. The classifier used only the keys: `serverSuiteReadsChangedClientPath` answered yes or no, and yes
set `server`. `server` is one flag for everything on the server side, and each job added since (accounting shards, the
repository readers of #14362, the Dockerfile smoke, the shared browser build) hung off it. The list knew the six tests
that read `TablePage.tsx`; nothing read that half of it. The cost grew with every job added to `server` and with every
table change, and no check could notice, because running too much is always green.

The names in the list were also not enforced. The server suite's setup file refused a read of a client path that was
missing from the list, but not a read by a test that was missing from that path's readers. One was already missing:
`aPlayerHudShowsNoTimingStat.law.test.ts` reads `src/services/playerHud/playerHudTypes.ts` and was not named under it.
That was harmless while the names were unused and would have been a skipped test the day they were used.

## The Fix

- `listedClientServerTests` in `scripts/ci/classify-ci-changes.mjs` answers `only: true` when `server` is true for no
  reason other than a listed client path, and names the paths. `changes` publishes it as `listed_client_only` and
  `listed_client_paths`. `server` itself is unchanged.
- `server_listed_client_tests` in `ci.yml` runs `scripts/ci/run-listed-client-server-tests.mjs`: it maps the changed
  paths through the list of the tree under test (the pull request merged with main), runs exactly those test files the
  way the shards do (timing laws alone, then the rest) and proves from Vitest's report that each one ran and passed.
- On that answer, accounting, the repository readers, the Dockerfile smoke and the shared browser build do not run, and
  the browser shards build for themselves as they do for any client change. The server tests that read a changed doc
  still run in the compile job (`run-docs-readers.mjs`).
- `Server Engine (typecheck + tests)` keeps its name. It accepts the skipped suites only when the diff was read, on the
  current head, with `listed_client_only`, no engine change, and a passing run of the listed tests.

## Hardening

1. **Closed to every doubt.** An unreadable list, an entry whose readers are not server test files, a path list that
   is not one, an incomplete diff, any other server-bound path, an inconsistent answer (`engine` not `false`) and a
   branch whose classifier does not publish the answer all run the whole server side. The law evaluates the real job
   conditions and runs the real verdict script for each case.
2. **Every reader is named.** `aServerTestThatReadsClientSourceIsRegistered.ts` now fails a server test that reads a
   listed path without being named under it, with the line to add. A full recorded run of the 571 repository readers
   found the one missing name; it is added.
3. **The list is proved when it changes.** A change to the list, its builder or the runner script runs all eight engine
   shards (which enforce the names) and the client suite (which holds the law).
4. **CI gate.** The law runs in Client Unit Tests on every pull request. On the code before this change 26 of its 33
   cases fail.
5. **The script is run whole.** Vitest writes no report file for a pass that selects no test, and none of the readers
   of `TablePage.tsx` is a timing law, so the first version of the script refused every such change although all 131
   tests had passed. Found by running it on the real list before this merged. A missing report now says "ran nothing",
   which proves nothing for any expected test; the law runs the script with real Vitest in both shapes.

Not changed here: `.husky/pre-push` still treats a listed client file as a server change locally (#14440 owns that
file).
