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
| A pull request with every check green never merged                                | GitHub sent nothing to one job's code download for its whole ten minutes, twice in 500 runs, and the check it owed was never posted (#14568). `ci.yml` had a guard since December 25; the seven other workflows that decide a merge did not                                                                                   | #14584                                             | `tests/a-required-check-never-waits-on-a-silent-download.law.test.ts`           |
| The guard against a silent download ended nothing                                 | It gave up below 1 byte a second, and a server preparing its answer sends exactly that: a 5-byte "still here" every five seconds. Four checkouts hung for ten minutes with it on. And git has no limit while it is still connecting. The floor is now 1,024 bytes, and every checkout has three minutes and then a second try | #14584                                             | the same law                                                                    |
| A burst of merges starved its own publishing                                      | Each merge tested by itself, up to ten at once on sixteen machines each. 25 merges at 4:15 AM took until 4:49                                                                                                                                                                                                                 | #14578                                             | `tests/publishing-has-two-lanes.law.test.ts`                                    |

## Finished on the afternoon of December 26

| Cause                                                                                        | How it got that way                                                                                                                                                    | Fix                                                                  | Guard                                                                    |
| -------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| A new pull request failed its first check                                                    | The machine that opens it wrote an empty description, and a check asks the description for a security note. 16 of 80 jobs started again by hand in four days were this | #14616: the description is the commit message                        | `tests/a-proposed-pull-request-says-what-its-commits-say.law.test.ts`    |
| One changed line needed 13 copies of its fingerprint changed by hand                         | Each proof kept its own list of reviewed files                                                                                                                         | #14616: `scripts/ci/restamp-source-bindings.py`                      | `tests/one-command-restamps-every-pin.law.test.ts`                       |
| A database change waited 22 minutes for one group of tests                                   | The group was given two machines when it was made, and kept them as it grew                                                                                            | #14619: five machines; four money suites moved to quieter ones       | `tests/a-database-change-runs-the-engine-tests-that-read-it.law.test.ts` |
| An engine that could not be built merged (#14572)                                            | The check that knew ran only for engine files, so it could not be required                                                                                             | #14619: its eleven-second part is inside a required check            | `tests/server-dockerfile-smoke-ci.law.test.ts`                           |
| Tests failed by chance                                                                       | Each for its own reason                                                                                                                                                | #14626, [the list](random-test-failures.md)                          | `tests/a-test-fails-for-what-changed.law.test.ts`                        |
| An engine release stood still on a code download (24 to 28 minutes, four times in one night) | The release workflows had no limit on it                                                                                                                               | #14620; #14623 for the Backup Engine                                 | `tests/a-required-check-never-waits-on-a-silent-download.law.test.ts`    |
| A database install or a live proof could do the same                                         | As above                                                                                                                                                               | #14629                                                               | the same law                                                             |
| A change that only files an alert waited hours for a database slot                           | The list of what the engine never reads did not name that table                                                                                                        | #14622                                                               | `tests/non-engine-migrations-skip-engine-cutover-wait.law.test.ts`       |
| A World Hub build frozen at Vercel's download held the only slot for 26 and 31 minutes       | It happens before any command of ours runs                                                                                                                             | World Hub #4879, #4885: the next merge cancels it after five minutes | `a-frozen-build-ends.law`                                                |

## Finished on the evening of December 26

A client change waited a median 23 minutes for one group of browser checks, the longest of its
checks. Two causes, both on the machines that check the built client.

**The site map downloaded history, one commit at a time.** The build writes a date beside each
public page: the last commit that touched it. On December 24 (#14362) these machines stopped
downloading folders with their commits, to start sooner. Asked for a date, git then does not fail;
it fetches each missing folder by itself, and the script throws git's messages away. That was 311
to 519 seconds of a build of about 600, on up to five machines per run, with nothing printed. The
date now comes only from history that is already there, and a build nobody is served says
build-time. The publisher downloads its folders, so its dates were and are real, and its step
takes no time. Guard: `tests/the-arena-sitemap-lists-what-it-prerenders.law.test.ts` clones a small
repository without folders and fails if anything is downloaded.

**One machine ran the whole phone table.** Its spec grew to 11 to 13 minutes, half of it the
dealer button at eight sizes. It runs on two machines now, cut by one phrase that one runs and the
other skips. Guard: `tests/the-browser-cases-build-only-what-they-open.law.test.ts`.

The other browser group, eight machines of up to 11 minutes, would have been the longest next. It
runs on eleven: its cases were already dealt by measured time, and the build that no longer
stands still gives back far more machine time than three more machines use.

## First tries, December 26 and 27

**Half of the changes went in on their first try**: 38 of 71 on December 25, 46 of 98 on
December 26 (`node scripts/push-to-live.mjs --by-day`). In one day 83 of 272 test runs failed a
test and used 28 percent of the machine time. Another round costs more than any minute saved inside
a round.

| Cause                                                                                        | How it got that way                                                                                                                                                                                                  | Fix                                                                                                                                                                                                                                                      | Guard                                                                           |
| -------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| Rules that could answer in seconds answered on GitHub                                        | The pre-push hook ran 5 of CI's 24 quick guards and found the tests that name a changed file. A rule that reads a folder names no file; three lists of such rules were kept by hand, each written after a lost round | `scripts/ci/first-try-checks.mjs` runs CI's own list and finds the folder rules from the tests themselves, those that refused somebody lately first, in 60 worker-seconds. Learned from December 25, it caught 12 of the 37 rule failures of December 26 | `tests/what-ci-refuses-in-seconds-is-refused-before-the-push.law.test.ts`       |
| The pre-push hook did not run at all in a clone made by hand, every cloud session among them | `npm ci --ignore-scripts` skips the script that tells git where the hooks are, and git says nothing                                                                                                                  | `scripts/agent-push.sh` wires the hooks in or refuses                                                                                                                                                                                                    | `tests/unit/agentPushVerifiesTheRemoteRef.test.ts`                              |
| A written security review was refused                                                        | The check read the pull request's body; the machine fills that once, from the first commits. 16 of 36 failures of that job in two days                                                                               | A review in any commit of the pull request counts                                                                                                                                                                                                        | the first law above                                                             |
| A repair of a midnight failure failed 15 runs from 6:00 PM                                   | It pinned the UTC day, was written in the afternoon, and every run that judged it ran in the afternoon (#14626, repaired by #14639)                                                                                  | Tests that read the clock run again at five other moments: those a change edits, and daily all of them                                                                                                                                                   | `tests/a-test-that-reads-the-clock-runs-at-the-hours-that-break-it.law.test.ts` |
| From December 30 one test would have failed every change                                     | Fixed October dates on a page that takes the past 90 days                                                                                                                                                            | Found by moving the clock; the test carries its own date                                                                                                                                                                                                 | the same law                                                                    |
| The clock step stood still on five of eight machines                                         | PostgreSQL set-up hangs under the moved clock on Ubuntu 26.04; it worked on the older Ubuntu it was written on                                                                                                       | The step stops at 20 minutes and says its name. Tests that start a database were left out for a day; see "Left open, then closed"                                                                                                                        |
| A test at a moved hour failed though its code was right                                      | It started a program with an environment of its own, which ran at the real time                                                                                                                                      | `clock-children.cjs` gives every started program the same clock                                                                                                                                                                                          |
| Fourteen authors looked for one cause in their own changes                                   | Nothing compared one failure with another                                                                                                                                                                            | `node scripts/gh-status.mjs` names a test that failed on three or more pull requests in six hours                                                                                                                                                        | `tests/operations/gh-status.test.mjs`                                           |
| A stall of up to nine minutes in every build was seen after two days                         | The only limit was the job's thirty minutes                                                                                                                                                                          | Builds, suites and the build download have their own limits; the download is asked for twice                                                                                                                                                             | `tests/a-stalled-step-stops-and-says-its-name.law.test.ts`                      |
| Every script and migration waited 11 to 18 minutes for the alert rule tests                  | They shared the proof of a replay that reads all of `scripts/` and `supabase/`                                                                                                                                       | Their own proof, and one file per processor instead of one after another. `next-hand-gap.test.yml` was named by a law and run by nobody                                                                                                                  | `tests/the-alert-rules-run-when-an-alert-rule-changes.law.test.ts`              |
| Eight unit test machines finished minutes apart                                              | They were balanced by file size                                                                                                                                                                                      | Dealt by measured seconds; the test step now ends within four seconds on all eight                                                                                                                                                                       | `tests/operations/ui-test-selection.test.mjs`                                   |

**Not built, and why.**

- _Full tests only when a change is ready._ It was planned on a wrong reading: 22 percent of the
  machine time seemed to go to runs that were replaced. 92 of those 105 runs had finished every
  test and merged; GitHub calls them cancelled. Replaced runs use about 4 percent.
- _More machines for the last slow groups._ Tests keep about 47 machines busy, and at busy hours
  jobs wait for one. Spreading work further makes that line longer; balancing does not.
- _Fewer money tests for a change to an unrelated workflow._ Five or six changes a day would skip
  them, about 1 percent, for a looser money check.

**Proof that yesterday's and this morning's fixes hold.** Seven code downloads have hung
since each got a second try. Six recovered by themselves; in the seventh both
tries hung on the same machine. Seven merges landed within 50 seconds at 1:10 PM and all were
live 11 minutes later; four merges in 20 seconds at 4:10 PM were published 11 minutes later too.
Since merges publish in two lanes (11 AM), the median wait from merge
to live fell from 12.8 to 10.6 minutes and the slowest tenth from 31 to 17.

**Finished to live, by day.** Club Arena: `node scripts/push-to-live.mjs`. World Hub has the
same command. World Hub medians: 74 minutes on December 22, 57, 35, 24, and 28 on December 26;
its testing went from 44 minutes to 14.

## Good changes that still went round again, December 27

Read from every failed job of December 24 to 27 (521 jobs, 615 attempts). The causes that failed the
most changes in that time (the unread security review, 53 branches; a club-join receipt, 18; a rake refresh
test, 15) have not come back since their repairs. These still did, with nothing wrong in the change:

| Cause                                                                                                                                         | How it got that way                                                            | Fix                                                                                                                                                             | Guard                                                            |
| --------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| A machine that cannot reach GitHub asks twice over the same broken connection. 5 runs since the second try went in; #14715 waited eight hours | The second try runs on the same machine, and nobody was told                   | The failed jobs run once more on another machine, only when no test failed                                                                                      | `tests/a-machine-without-the-code-gets-one-more-try.law.test.ts` |
| All 8,151 tests passed and the run failed: "window is not defined"                                                                            | vitest takes the page away while a file's sockets still finish                 | The closed page stays readable until its process ends                                                                                                           | `tests/a-finished-test-file-cannot-fail-the-run.law.test.ts`     |
| All 7,476 tests passed and the run failed: a console line was "pending"                                                                       | A line printed while vitest closes its road to the main process                | A file prints nothing after its last test                                                                                                                       | the same law                                                     |
| A river price test failed three changes at 1.25, inside its limit of 1.5                                                                      | It measures until the reading settles and stopped at 20 blocks; 12 is ordinary | Up to 100 blocks; still refused if it never settles. Its example of a real cost is twice as costly, because it read 1.46 on a slow machine and must be over 1.5 | the test itself                                                  |

## Left open, then closed, December 27

| Was open                                                                                                                  | Why it was so                                                                                                                                                                                                                                                                                                       | Fix                                                                                                                                                                                                        | Guard                                                                           |
| ------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| 23 tests that start a database never ran at the hours that break tests                                                    | libfaketime makes the processes of a program take turns on one lock; `initdb` waited on it for ever (18 starts of 18). With the lock off, `lock_timeout` and `statement_timeout` never went off: while a program waits, that library answers with the real time, and PostgreSQL set its timer again for hours later | Our own clock, `scripts/ci/moved-clock.c`: a constant distance, no lock, no exception. Nothing is installed for it. All 23 run at all five moments                                                         | `tests/a-test-that-reads-the-clock-runs-at-the-hours-that-break-it.law.test.ts` |
| Every database change waited up to three hours for an engine cutover, 26 of them on December 27 for a median of two hours | A change skipped the wait only when its names were on a list of harmless ones, written from examples. Everything new waited                                                                                                                                                                                         | Turned round, by owner order: it waits only when it alters something the engine uses. That list is read from the engine's code. 235 of the 316 changes since December 22 would not have waited, against 71 | `tests/non-engine-migrations-skip-engine-cutover-wait.law.test.ts`              |

What still waits: a change to a hand, a seat, a blind, a rebuy, a Lightning pool, or any function the
engine calls, and the release machinery itself. Rows are free, because the certified copy holds none;
the Horse switches are the exception.

## Rebuilt on the evening of December 27, by owner order

"YOU CAN NOT TREAT EVERY SINGLE MERGE THE SAME!" and, an hour later, "NO MERGE SHOULD EVER HAVE ZERO CHECKS". The whole
story and its guards: `docs/changelog/2026-12-27-not-every-change-is-the-same.md`.

| What broke                                                                   | Why                                                                                                                                    | Fix                                                                                                   | What fails if it returns                                                                                         |
| ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| A push took up to an hour before GitHub saw it                               | The hook ran tests, two type checks and page scans from a drive every agent shares. This page's own repairs of December 26 added to it | The hook runs no tests; it takes seconds                                                              | `tests/a-push-runs-no-tests.law.test.ts`                                                                         |
| Four files that brightened the felt ran 63 checks and 226 machine minutes    | Each fault that reached main was given a check, and each check ran for every change                                                    | A change is simple or full, and says why                                                              | `tests/not-every-change-is-the-same.law.test.ts`                                                                 |
| The first simple change tested for twelve minutes on one machine             | `vitest related` follows imports without end                                                                                           | The tests that import the file and one step further, inside a time limit: 3.8 minutes on the next one | the same law                                                                                                     |
| A dozen workflows took a machine to say "nothing here for me"                | A required check must always answer, so each was started for every change                                                              | The answer is known before they start, and only a read answer skips them                              | `tests/superseded-ci-stops-at-the-push.law.test.ts`, `tests/an-unread-file-list-is-not-no-migration.law.test.ts` |
| Every simple change that opens a browser was refused for the first two hours | The code that deals cases to machines had never dealt to one                                                                           | One machine, its own cases first, about four minutes                                                  | `tests/the-browser-cases-build-only-what-they-open.law.test.ts`                                                  |
| A logo was refused for a lint warning in a file it never touched             | One total for all of `src`                                                                                                             | Each changed file against itself                                                                      | `tests/client-lint-never-gets-worse.law.test.ts`                                                                 |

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

**A merge queue.** Not switched on. A queue tests each merge again in line, which would add a
full run of about 20 minutes to every change. What it protects against is already covered:
"Laws pass on the merge with current main" judges the combined result, and a green pull
request now waits a tenth of a minute (median) to merge.

**A shorter hold on database changes before a cutover.** It is 150 minutes because 90 was not
enough: four migrations in four days each cost a cycle its engine release (November 2026).
Certification still takes 40 to 120 minutes. The way to wait less is to be on the list of
changes the engine never reads, which goes at any minute; 82 of 349 did in the last week.

**Retrying a failed test automatically.** It would hide the failure that is real.

**A second World Hub build slot.** It would end the waiting behind a frozen or a long build.
Vercel charges for it by the minute.
