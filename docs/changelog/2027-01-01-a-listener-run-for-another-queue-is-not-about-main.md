# A Listener Run For Another Queue Is Not About Main

Owner order: Dan, 2026-12-31, the deployment pipeline, within his three limits of that day (no extra cost, nothing working broken, nothing high risk). One CI reader, its caller's output and a law. No workflow, ruleset, setting, migration or product code is changed, and no run, check or issue was deleted or altered.

## What Was Wrong

The hourly job "Nothing is silently red on main" (`scripts/ci/check-main-is-green.mjs`, inside Production Integrity Audit) reads every active workflow's runs on `main`. At 05:19 UTC on 2027-01-01 (run 53093607113) it ended:

    COULD NOT TELL: could not read every active workflow verdict (active workflow "Migration merge window (merge group)" has no completed verdict on main).

In that state it raises no issue and closes none, for any workflow. The hour before (04:19 UTC) it had named one red workflow and opened issue #15604.

Between 05:03 and 05:50 UTC a merge queue was rehearsed on a throwaway branch, `merge-queue-rehearsal`. Three workflows listen, on `workflow_run`, for the request run a queued merge group starts (`money-trigger-merge-group-request.yml`):

| workflow file                                | runs on `main` from the rehearsal     | conclusion |
| -------------------------------------------- | ------------------------------------- | ---------- |
| `migration-merge-window-merge-group.yml`     | 53092420661, 53093621396, 53093624076 | skipped    |
| `money-trigger-recovery.yml`                 | 53092420662, 53093621429, 53093624141 | skipped    |
| `window-migrations-install-before-merge.yml` | 53092420667, 53093621433, 53093624128 | failure    |

## Why It Happened

GitHub runs a `workflow_run` listener on the repository's default branch, whichever branch's queue built the group. Every one of the nine run objects says `head_branch: main` and carries main's head commit (`b621f3a4`), though the queue was not main's. The reader asks GitHub for "completed runs of this workflow on main" and had no way to tell these from runs about main.

- The three skipped runs were the only runs "Migration merge window (merge group)" had ever had (main has no merge queue, so nothing had ever started it). A workflow with runs and no verdict is "could not tell", by a rule that is right and is kept, and one such workflow stops the whole audit.
- Behind that, the three failures would have been read as "Window Migrations Install Before Merge" failing on main. They failed because of a second defect (its jobs run and fail for a queue that is not main's), which is repaired separately.

The listeners were written on 2026-12-31 for main's queue and were never run by any queue before the rehearsal, so the reader had never met a listener run.

## What Changed

`scripts/ci/lib/workflowVerdicts.mjs` ties each `workflow_run` run of the three listener files to the request run that started it, and through it to the queue it answered. A listener run records no triggering run; the request run records the queue in its `head_branch` (`gh-readonly-queue/<base>/pr-<number>-<sha>`) and the group's commit in its `head_sha`. One extra API call, made only when main holds a listener run, lists the recent request runs.

1. **By commit.** `window-migrations-install-before-merge.yml` and `money-trigger-recovery.yml` put the group's commit in the run title (`Merge group <sha>`, `Money trigger proof <sha>`), written by main's copy of the workflow from GitHub's own `workflow_run.head_sha`. The request with that `head_sha` is the one the run answered.
2. **By the clock**, only for a title with no commit (`migration-merge-window-merge-group.yml`). All three files listen to the request workflow and to nothing else, so each listener run was started by one request. When a request began in the two minutes before the run, and every request within fifteen minutes of it is for the same queue, every possible pairing gives the same queue.

Then:

- A run that answered the queue of **another branch** is set aside. It is returned as `setAside`, and the audit prints a count and one line for each with its workflow, run id, conclusion, the queue and how it was tied. It is not a verdict on main.
- A run that answered **main's** queue is a run about main and is read as before.
- A run that **cannot be tied** to a queue (no request found, a request for main's queue nearby, a list that could not be read or does not reach back far enough, a branch that is not a queue branch, one commit on two queues) is read as before: it counts when it holds a verdict, and a workflow left with no verdict still ends "could not tell". These runs are listed in the output too.

No rule of the kind "a workflow with only skipped runs is fine" exists. A workflow whose runs were all set aside has no run about main left and is reported where it was before the rehearsal, with the workflows that have no run on main.

A rule for a merge-group-only workflow that has never produced a verdict on main was considered and is not needed: with main's queue off such a workflow has no run about main at all, and once main has a queue its runs are runs about main and the existing rules apply, including "no verdict is could not tell".

## Proof

`tests/a-listener-run-for-another-queue-is-not-about-main.law.test.ts` (22 tests). The fixtures in `tests/fixtures/merge-queue-rehearsal-2027-01-01/` are the nine run objects and the three request runs as the API returned them (`repository` and `head_repository` cut down to `full_name`).

- With the reader as it was on main, 16 of the 22 fail and the old reader throws the 05:19 sentence on the real objects.
- With this change all nine are set aside by name, the audit reaches a verdict, and "Production Integrity Audit" (red since 00:19 UTC, issue #15604) is still the one red workflow.
- It still throws when the requests cannot be read, when no request explains the runs, when a request is unreadable, when a request for main's queue began in the same quarter hour, and when the runs answered main's own queue and were all skipped. A failed listener run with no request, or for main's queue, is still a red run about main.
- Read-only against the live API for the three listener workflows on 2027-01-01 about 06:00 UTC: the reader on main threw the same sentence; this one set the nine aside and named each.

## Not Done

- The nine runs stay in the run history. They leave the reader's window as newer runs arrive.
- Any later rehearsal on a queue that is not main's leaves listener runs on main again. The reader now sets them aside by name.
- `migration-merge-window-merge-group.yml` names no commit in its run title, so its runs are tied by the clock. Giving it a title with the commit is part of the listener repair.
