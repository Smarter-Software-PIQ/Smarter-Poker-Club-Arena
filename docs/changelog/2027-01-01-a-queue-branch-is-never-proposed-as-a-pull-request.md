# A Queue Branch Is Never Proposed As A Pull Request

Owner order: Dan, 2026-12-31, the deployment pipeline, within his three limits of that day. Two workflow filters and a law. No ruleset, setting, secret or product code is changed.

## What Was Wrong

A merge queue builds each entry on a branch of its own, `gh-readonly-queue/<base>/pr-<number>-<sha>`, and GitHub raises `push` when it creates one. `agent-branch-proposal.yml` starts on every push except to the branches it lists under `branches-ignore`, and `agent-open-pr.yml` (trusted, on main) then opens the missing pull request from that branch into main.

Neither listed the queue's branches. In the rehearsal of 2027-01-01 on the branch `merge-queue-rehearsal`, three queue branches started Agent Branch Proposal (runs 53092418083, 53093618737 and 53093621838, actor `github-merge-queue[bot]`), each ended success, and Agent Open PR went on to its steps for them. No pull request was opened, for one reason only: the entries' subjects began `wip:` and carried `[do-not-ship]`, which the unfinished-work guard holds.

On main's queue an entry's subject is the pull request's own title. Every entry would have been proposed into main a second time: a duplicate pull request with a full CI run for each merge.

## Why It Happened

Both lists were written before a merge queue existed, one prefix at a time, as each kind of branch that must not be proposed was met (backups, bookmarks, previews, bot branches). The merge queue work of 2026-12-31 added the workflows a queue needs and did not revisit the workflows a queue must not start. Nothing had ever pushed a `gh-readonly-queue/` branch here, so no run showed it.

## What Changed

- `agent-branch-proposal.yml` ignores `gh-readonly-queue/**`: a queue branch does not signal.
- `agent-open-pr.yml` refuses a head branch that starts with `gh-readonly-queue/`: whatever signalled, the holder of the GitHub App key opens nothing for one.

Two places on purpose. The signal file is the pushed branch's own copy, so an old branch can carry an old list; the opener always runs main's copy.

Neither file is in the estate's byte-identical set (`.github/scripts/estate-integrity.sh`, `SHARED_FILES`): `agent-open-pr.yml` left it on 2026-12-24 as each repository's own, and `agent-branch-proposal.yml` was never in it.

## Proof

`tests/a-queue-branch-is-never-proposed-as-a-pull-request.law.test.ts` (3 tests) evaluates both filters on the three real branch names and on one of main's queue, keeps ordinary branches proposed (including ones that only contain the words), and holds that every branch the signal ignores is refused by the opener, so the two lists cannot drift apart. Two of the three fail on the files as they were on main.

## Not Done

Not observed on a real queue: that needs a merge queue, and none may be enabled for this. GitHub documents `branches-ignore` for `push`, and the opener's condition is an ordinary expression.
