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

## Finished later the same night

| Change                                                                       | Pull request                               |
| ---------------------------------------------------------------------------- | ------------------------------------------ |
| A publish's first and last jobs start from kept packs and send only changes  | #14507                                     |
| Every complete CI checkout starts from kept packs                            | #14511                                     |
| A client test that needs no browser page builds none                         | #14510                                     |
| Engine tests run on fourteen machines                                        | #14521                                     |
| A hung checkout is stopped and tried once more                               | #14514                                     |
| The chip-amount browser case is timed by its work (it failed #14497, #14504) | in `a-click-reaches-every-chip-amount.spec.ts` |

Publishes with all of it in, 10:24 to 11:20 PM: 481, 539, 411, 430, 449 and 460
seconds, median 455. Before: 577 to 678.

**Read the 25 minutes above with this.** `scripts/push-to-live.mjs` recorded eight
client changes between 7:15 and 11:15 PM. The three that took one clean pass went
live in 24 to 30 minutes. The other five took 37 to 56: two were run twice by the
chip-amount case, two touched money inputs (`BonusSetup.tsx`,
`source-binding.json`) and ran the money suites, as they should, and one changed
the CI classifier itself.

## Not done

- An engine-only merge can report a failed publish when a newer client goes live
  while it waits (run 51899837026, 1 of the last 12 failed publishes). Nothing is
  wrong with the site. `finalize` in `scripts/ci/client-runtime-retention.mjs`
  needs a "newer release won" verdict, and three workflows read that receipt.
- When a merge window releases many pull requests at once, each different main
  commit still builds and tests on its own. At 10:11 PM seven merges made four full
  publishes, which waited up to ten minutes for machines and took 14 to 17.

## Looked at and left alone

Shard balance (perfect balance saves about 1.5 seconds), dependency install (a
cache hit already skips it), superseded publish runs (ending them would strand
good work behind an unproven newer run), repeat tests after a merge (GitHub holds
no record that proves the merged tree).
