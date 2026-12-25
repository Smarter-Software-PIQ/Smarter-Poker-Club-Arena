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

| Column       | From                                                                                  | Until                                            | Budget          |
| ------------ | ------------------------------------------------------------------------------------- | ------------------------------------------------ | --------------- |
| CI           | the push of the commit that merged                                                    | the last required check run ended on that commit | 12              |
| wait         | that moment                                                                           | the merge on main                                | none            |
| publish      | the merge on main                                                                     | the origin served the bundle                     | 6               |
| total        | the push of the commit that merged                                                    | the origin served the bundle                     | 30, client-only |
| CI runs(att) | how many CI workflow runs the pull request took, and how many attempts of them in all |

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

## The Alert

When a client-only change goes over the 30 minute total, the run records `PushToLiveOverBudget` in Production
Alerts (source `club-arena.push-to-live`) through `fn_record_operational_alert`, with status `info` and
severity `info`. Such a row is stored as informational and never pages. There is one row per Chicago day; later
changes that day raise its delivery count. The row's payload is the first change of the day; read the rest with
the command above.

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

## What It Does Not Measure

- **The local pre-push hook.** The hook writes its time into the worktree's private Git metadata on the machine
  that pushed, which GitHub never sees. `minutes.local_hook` is always `null` (not measured) until the hook's
  time is carried with the push.
- **A recovery publication** started by dispatch. It can select another commit than the run names, so it writes
  no record; the next push publication records the pull requests it carried, with that later live time.
- **Publications before 2026-12-25.** Nothing was backfilled.
- If two publications finish close together and the newer one's record is written first, the pull requests of
  the older one are recorded with the newer one's live time (a few minutes late, never early).

Pinned by `tests/push-to-live-is-measured.law.test.ts` and `tests/unit/pushToLiveRecord.test.ts`.
