# Push To Live: What The Number Means And How To Read It

**The question it answers:** how long does a Club Arena change take from the push of the commit that merged until
players have it, and which stage took the time?

Since 2026-12-25 every client publication writes one record for each pull request it carried. Nothing has to be
asked of GitHub by hand, and a slowdown shows on the day it starts.

## Read It

```bash
node scripts/push-to-live.mjs                 # the last 20 changes
node scripts/push-to-live.mjs 50              # the last 50
node scripts/push-to-live.mjs --kind client   # client-only changes
node scripts/push-to-live.mjs --json          # the records themselves
```

It reads the `push-to-live-records` branch with git alone. It makes no GitHub API request, so it costs nothing
from the allowance every agent shares. Exit 0 answered; exit 3 means the store could not be read.

Each publication's own figures are also on the summary page of its `Push To Live Record` run.

## The Columns (Minutes)

| Column       | From                                                                                                      | Until                                            | Budget          |
| ------------ | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------ | --------------- |
| CI           | the push of the commit that merged                                                                        | the last required check run ended on that commit | 12              |
| wait         | that moment                                                                                               | the merge on main                                | none            |
| publish      | the merge on main                                                                                         | the origin served the bundle                     | 6               |
| total        | the push of the commit that merged                                                                        | the origin served the bundle                     | 30, client-only |
| first try    | in the summary lines and with `--by-day`: changes that went in on one CI run that was never started again |
| CI runs(att) | how many CI workflow runs the pull request took, and how many attempts of them in all                     |

- **Live** is the end of the publisher's step `Verify the origin serves this bundle`: the bundle was read back
  from the origin.
- **Green** is the last _required_ check run on the merged commit. GitHub says which checks are required. The CI
  workflow as a whole is not used: the merge often cancels it while optional jobs still run (#14430).
- **Wait** holds everything between green and the merge. For a database change that is mostly the migration
  merge window, which is why database changes are not held to the 30 minute total.
- **Total starts at the final push**, not the first one, so a pull request that sat open for a week does not
  read as a week of pipeline. The record keeps the first push too (`first_push_at`,
  `minutes.first_push_to_live`).
- **`n/m` means not measured.** GitHub gave no instant for that stage. It is never zero and never filled in
  from another instant.
- **Over budget** names the stage that went over: `ci`, `publish`, `total`.

## The Kind Of Change

| Kind           | The pull request touched                                                             |
| -------------- | ------------------------------------------------------------------------------------ |
| `database`     | anything under `supabase/`                                                           |
| `server`       | anything under `server/` (and nothing under `supabase/`)                             |
| `client`       | `src/`, `public/`, `index.html`, the package files or the client build configuration |
| `tooling`      | none of the above (workflows, scripts, tests, docs)                                  |
| `unclassified` | more files than GitHub listed in one answer; it is not guessed                       |

Only `client` is held to the 30 minute total. Every kind is recorded, and the command prints a median for each
kind, so database changes have their own figure.

For a server change, "live" here is the moment the client publication that carried it went live. The engine
itself is replaced in the daily maintenance window; that is not measured here.

## The Budgets

`scripts/ci/push-to-live-budgets.mjs` is the one place they are written: local hook 3, CI 12, publish 6, total
30 for a client-only change. They are targets. Nothing here blocks a merge or a publication.

## How It Is Made

`.github/workflows/push-to-live-record.yml` starts once when a `Publish Club Arena` run completes, and only for
a green run on a push to main that published to the origin. It has no timer. It runs after the publisher has
ended, so it cannot fail, delay, retry or certify a publication, and it dispatches nothing.

It reads GitHub's own records for the exact commits: the publisher run's jobs, main's history back to the last
recorded publication, and for each pull request its branch activity, its CI runs and its required checks. That
is two reads for the publication and three or four for each pull request.

A pull request is recorded once, by the first publication that carried it. The records are lines in
`records/<YYYY-MM>.jsonl` on the `push-to-live-records` branch (the UTC month the change went live). The branch
is append-only and never force-pushed.

## The Wait On The Mac

`scripts/agent-push.sh` writes one line for each push that landed, failed or was refused: how long it waited for its
turn, and how long the push and its hook then took. The command above prints the last 24 hours of the machine it
runs on, and says so when a wait or a refusal is over the 3 minute budget. The lines are in
`agent-push-times.jsonl` in the clone's shared Git folder: no branch name, path or commit. Pinned by
`tests/the-wait-on-the-mac-is-measured.law.test.ts`.

## Day By Day

The hourly production integrity audit writes one line for each finished Chicago day into the issue labelled
`pipeline-speed`: opened to merged, a passing run, merge to live, runs cancelled, and the World Hub's opened to
merged. A week clearly slower than the one before it pages the production alerts once (`PipelineIsSlower`).
`scripts/ci/speed-line.mjs` says what each figure is.

## What It Does Not Measure

- **The local wait, per pull request.** GitHub never sees it, so `minutes.local_hook` stays `null` in a record.
  It is measured on the machine that pushed instead; see the next section.
- **A recovery publication** started by dispatch. It can select another commit than the run names, so it writes
  no record; the next push publication records the pull requests it carried, with that later live time.
- **Publications before 2026-12-25.** Nothing was backfilled.
- If two publications finish close together and the newer one's record is written first, the pull requests of
  the older one are recorded with the newer one's live time (a few minutes late, never early).

Pinned by `tests/push-to-live-is-measured.law.test.ts` and `tests/unit/pushToLiveRecord.test.ts`.
