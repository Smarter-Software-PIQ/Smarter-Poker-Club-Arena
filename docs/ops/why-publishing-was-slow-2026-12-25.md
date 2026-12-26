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

| Change                                                                       | Pull request                                   |
| ---------------------------------------------------------------------------- | ---------------------------------------------- |
| A publish's first and last jobs start from kept packs and send only changes  | #14507                                         |
| Every complete CI checkout starts from kept packs                            | #14511                                         |
| A client test that needs no browser page builds none                         | #14510                                         |
| Engine tests run on fourteen machines                                        | #14521                                         |
| A hung checkout is stopped and tried once more                               | #14514                                         |
| The chip-amount browser case is timed by its work (it failed #14497, #14504) | in `a-click-reaches-every-chip-amount.spec.ts` |

Publishes with all of it in, 10:24 to 11:20 PM: 481, 539, 411, 430, 449 and 460
seconds, median 455. Before: 577 to 678.

**Read the 25 minutes above with this.** `scripts/push-to-live.mjs` recorded eight
client changes between 7:15 and 11:15 PM. The three that took one clean pass went
live in 24 to 30 minutes. The other five took 37 to 56: two were run twice by the
chip-amount case, two touched money inputs (`BonusSetup.tsx`,
`source-binding.json`) and ran the money suites, as they should, and one changed
the CI classifier itself.

## Finished on December 26

| Cause                                                                             | How it got that way                                                                                                                                                                                                                                                                                                           | Fix                                                | Guard                                                                           |
| --------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- | ------------------------------------------------------------------------------- |
| A merge that ships no client still started sixteen client test machines           | Keeping the current client was added as a shorter path through the same workflow; the build was dropped and the tests stayed. 11 of the last 50 push runs did it, and three in nine minutes held up the next client publish                                                                                                   | #14557                                             | `tests/a-run-that-ships-nothing-tests-nothing.law.test.ts`                      |
| A publish overtaken by a newer client reported a failure                          | `finalize` had no verdict for it                                                                                                                                                                                                                                                                                              | #14543 (another session)                           | `tests/operations/an-overtaken-publish-is-not-a-failure.test.mjs`               |
| World Hub pull requests waited for one long browser part                          | Each new browser check was added where a server was already running                                                                                                                                                                                                                                                           | World Hub #4825, #4840                             | `the-required-browser-gates-always-report.law`                                  |
| World Hub browser checks failed by chance                                         | Three were real faults of the site that needed the right moment                                                                                                                                                                                                                                                               | World Hub #4842 (Trivia), #4843 (Home Games forms) | `a-trivia-reminder-never-moves-the-page.law`, `a-form-keeps-what-you-typed.law` |
| Merges that change only Horse, release or monitoring tools republished the client | Every file under `scripts/` counted as part of it, and any JSON name containing "lock" ("unlock", "NoBlockerBet") as a lock file. 64 of the last 150 merges; 13 with the fix                                                                                                                                                  | #14568                                             | `tests/a-tool-is-not-the-client.law.test.ts`                                    |
| One new law on main stopped every merge until the hour ended                      | Each re-check read the checks of every other ready pull request, about 100 requests a run: 112 runs in 36 minutes spent some 11,000 of the 15,000 an hour that all jobs share. Every workflow failed from 2:48 to 3:12 AM                                                                                                     | #14570                                             | `tests/one-law-does-not-spend-the-hours-requests.law.test.ts`                   |
| A pull request with every check green never merged                                | GitHub sent nothing to one job's code download for its whole ten minutes, twice in 500 runs, and the check it owed was never posted (#14568). `ci.yml` had a guard since December 25; the seven other workflows that decide a merge did not                                                                                   | the pull request that adds this line               | `tests/a-required-check-never-waits-on-a-silent-download.law.test.ts`           |
| The guard against a silent download ended nothing                                 | It gave up below 1 byte a second, and a server preparing its answer sends exactly that: a 5-byte "still here" every five seconds. Four checkouts hung for ten minutes with it on. And git has no limit while it is still connecting. The floor is now 1,024 bytes, and every checkout has three minutes and then a second try | the pull request that adds this line               | the same law                                                                    |
| A burst of merges starved its own publishing                                      | Each merge tested by itself, up to ten at once on sixteen machines each. 25 merges at 4:15 AM took until 4:49                                                                                                                                                                                                                 | #14578                                             | `tests/publishing-has-two-lanes.law.test.ts`                                    |

**A frozen Vercel build.** World Hub build `dpl_9eHfRt626PnaREoziCrzL4zjWyib`
stopped at its git clone at about 2:07 AM and held the only build slot for 26
minutes; canceling it released the next one, which contained it. One of 538
builds since December 15. Nothing in our code runs that early, so nothing here
can prevent it. The sign is a build past ten minutes whose log ends at the clone:
cancel that one build in Vercel.

## Looked at and left alone

**The PostgreSQL accounting suite for an engine-only change.** It took 1,503 of
4,480 CI machine minutes in one hour (11:40 PM to 12:40 AM, December 25), mostly
for Horse strategy changes. It cannot be skipped: 70 of its 269 steps read files
under `server/`, on all ten machines, and the engine files they start import the
Horse brain. Only a split of those steps by what they read could make it smaller.

**More World Hub browser parts.** The pool runs about 60 machines at once. The
split took a run from 64 to 75 machine minutes and the slowest tenth of waits
from 57 to 90 seconds, for a longest check of 10 minutes instead of 13. Another
split would cost more waiting than it saves.

Shard balance (perfect balance saves about 1.5 seconds), dependency install (a
cache hit already skips it), superseded publish runs (ending them would strand
good work behind an unproven newer run), repeat tests after a merge (GitHub holds
no record that proves the merged tree).
