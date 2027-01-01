# The pipeline says what is wrong with it

## What Was Slow Or Wrong

- At 1:42 PM Chicago #15179 reached main and broke the table layout tests. For two hours unrelated
  pull requests failed the same tests and each author looked for the fault in their own change.
- Tests that fail by chance were listed only when somebody ran a script.
- Several agents hit a usage limit around 2:20 PM and left pull requests red with nobody on them.
- A merge could take over 20 minutes to reach players and nothing said so.

## Why It Broke

Every check judges one pull request. The one reader that looks across them,
`check-open-prs-are-green.mjs`, compares step names, rides an hourly schedule that GitHub delivers
late, and needs 60 percent of all failing pull requests to share a step. The laws that run on each
push to main do not include browser tests. So the fact that two strangers failed the same named test
was in GitHub's logs and nobody read it.

## What Changed

`scripts/ci/pipeline-watch.mjs` gives four answers through the existing production alerts:

- `MainBreaksPullRequests`: the same test fails on two open pull requests that share no commit and no
  source file. It names the merges that can have done it, newest first, and writes one comment on
  each affected pull request. It resolves when a pull request with a newer main passes those tests.
- `TestFailsByChance`: failed, then passed on the same commit. One row per test.
- `PullRequestsLeftRed`: red or in conflict with no push, written comment or claim for two hours. A
  head is announced once. Taking one over uses the existing branch claim (`docs/BRANCH-CLAIMS.md`).
- `ClientPublicationIsSlow`: not live 20 minutes after its merge with nothing newer live. A run its
  lane ended is not a failure.

No new workflow and no new timer. The first and last ride `a-machine-without-the-code.yml`, which
already hears every finished CI run; the hourly production integrity audit asks the other two, and
the last one again. Nothing is started, retried, merged or published.

Replayed on GitHub's records: on December 30 it pages at 2:03 PM, 21 minutes after #15179 merged,
with #15179 first in the list. It also pages at 12:48 PM, for an earlier break of main that nobody
had named. On December 29, 48 failed runs give two pages, both for `phone-table-layout`.

## What Stops It Coming Back

`tests/the-pipeline-says-what-is-wrong-with-it.law.test.ts` replays both days from
`tests/fixtures/pipeline-watch` and holds each rule: a stacked pair, a shared source file, a changed
test, a test known to fail by chance and an answer GitHub did not give page nobody.

Limits: the comparison needs two finished CI runs, so it cannot be faster than CI. A publication is
looked at when a CI run ends or once an hour, so a slow one can end between two looks.
