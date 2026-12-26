# Why push to live took over an hour, and what keeps it from coming back

Measured on December 25, 2026 (Chicago). The World Hub and Vercel were not the
cause: their builds take about six minutes and a Club Arena release does not use
them.

## Before and after

| Step                                       | Before                                                                                | After                                                                                                |
| ------------------------------------------ | ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Wait to push from the Mac                  | one push at a time; 18 in line, the first had waited 66 minutes, pushes refused at 60 | light pushes 1.5 to 2.5 minutes; at 6:25 PM the old line was empty and nothing waited in the new one |
| Pull request open to merged, client change | median 35 minutes (#14402 35, #14417 21, #14461 32)                                   | #14479 14.5, #14481 15.8, #14482 13.1, #14483 14.9                                                   |
| Merge to live                              | 577 to 678 seconds with no queue                                                      | 507 to 662 seconds over six publishes, median 570                                                    |
| A run with a failing test                  | ended at about 23 minutes                                                             | ends about 1 minute after the failure (#14471, `tests/a-failed-run-ends-at-once.law.test.ts`)        |

An ordinary client change is now live about 25 minutes after its pull request
opens. Changes to money, the database or the engine still take 20 to 25 minutes
to merge, because they run the PostgreSQL 17 and engine suites they can affect.

## What was slow, why, and what fails if it returns

| Cause                                                 | How it got that way                                                                                                                                             | Fix                                                                         | Guard                                                                                                              |
| ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| One clone lock around every push                      | It covered the whole of `git push`, test hook included. It protected only CPU, which the heavy queue already bounds                                             | #14453                                                                      | `tests/a-light-push-never-waits-for-a-heavy-one.law.test.ts`                                                       |
| A pull request read as hundreds of files              | Jobs compared the test merge with the main commit named when the pull request event was made. The more agents merged, the more often it was wrong: 4 of 15 runs | #14490                                                                      | `tests/a-change-is-judged-by-its-own-files.law.test.ts`                                                            |
| Browser cases rebuilt everything on 8 machines        | Each new case was added to a shard by count, never by measured time                                                                                             | #14471                                                                      | `tests/the-browser-cases-build-only-what-they-open.law.test.ts`                                                    |
| Fifteen small database proofs, a machine each         | Every proof was given a workflow of its own                                                                                                                     | #14456                                                                      | `tests/small-postgres-proofs-share-one-runner.law.test.ts`                                                         |
| A page file ran the whole engine suite                | The server tests read some client files, and any of them selected all eight shards                                                                              | #14466                                                                      | `tests/a-listed-client-file-runs-only-the-server-tests-that-read-it.law.test.ts`                                   |
| Every publish job fetched the repository from nothing | 90,927 files and 850 MB, grown one evidence file at a time                                                                                                      | #14455, #14457                                                              | `tests/admission-checks-out-one-commit.law.test.ts`, `tests/a-publish-checkout-starts-from-kept-packs.law.test.ts` |
| A test that failed one hosted run in ten              | The hosted machines' new `mkdir` can tell two callers they both won a lock. It failed a client publish at 5:06 PM                                               | #14482                                                                      | `tests/a-lock-has-one-winner.law.test.ts`                                                                          |
| Nobody could see it getting slower                    | No step's time was kept                                                                                                                                         | #14459: `node scripts/push-to-live.mjs` prints each step against its budget | `tests/push-to-live-is-measured.law.test.ts`                                                                       |

## Not done

- `publish-needed` and `publish-to-origin` still fetch from nothing, about 85
  seconds of a publish. Their file belongs to #14438, which is open.
- The client tests end last in a publish. About 2,215 of 5,562 test files appear
  to need no browser page; running them without one is worth about 10%. It needs
  a design that cannot skip a file by accident.

## Looked at and left alone

Shard balance (perfect balance saves about 1.5 seconds), dependency install (a
cache hit already skips it), superseded publish runs (ending them would strand
good work behind an unproven newer run), repeat tests after a merge (GitHub holds
no record that proves the merged tree).
