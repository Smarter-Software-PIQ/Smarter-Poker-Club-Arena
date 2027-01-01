# A Listener Starts Nothing For A Queue That Is Not Main's

Owner order: Dan, 2026-12-31, the deployment pipeline, within his three limits of that day. Three workflow files, their laws and the readiness document. No ruleset, setting, secret, environment or variable is changed, no merge queue was enabled, and no run, check or issue was deleted or altered.

## What Was Wrong

Three workflows start on `workflow_run` when a queued merge group starts the request run `money-trigger-merge-group-request.yml`: `window-migrations-install-before-merge.yml`, `money-trigger-recovery.yml` and `migration-merge-window-merge-group.yml`. GitHub runs a `workflow_run` listener on the default branch whichever branch's queue made the request.

A merge queue was rehearsed on the throwaway branch `merge-queue-rehearsal` on 2027-01-01. For each of its three entries, `window-migrations-install-before-merge.yml` ended in failure (runs 53092420667, 53093621433, 53093624128): the jobs "Window migrations install against production's schema", "Ordinary migrations apply, probe and prove on production's schema" and "Production's DDL guards pass before merge" each failed with "The files of this pull request could not be listed (skipped)". A `workflow_run` run belongs to main's head commit, so nine failed check runs under three required names were written on `b621f3a4`, a commit of main that had nothing to do with the rehearsal.

## Why It Happened

The list job `scope` starts only for main's queue (`startsWith(github.event.workflow_run.head_branch, 'gh-readonly-queue/main/')`), so for the rehearsal queue it was skipped. The three required jobs run on

    always() && (needs.scope.result != 'success' || needs.scope.outputs.rehearse != 'false')

which was written on 2026-12-27 for pull requests, where a list job that did not succeed means the list could not be read and the check must be red. That rule is right and is kept. On 2026-12-31 the same workflow gained the `workflow_run` start, and with it a second reason for `scope` to be skipped: the request is not for main at all. The condition could not tell "the list was not read" from "this request is not ours", and chose red.

No test evaluated the three conditions for a queue that is not main's; the laws pinned their text. Nothing had ever started the listeners before the rehearsal.

## What Was Found In The Other Two Listeners

- `money-trigger-recovery.yml`: its jobs `verify` and `verify_merge_group` name their own events and, for a merge group, main's queue. For the rehearsal queue every job was skipped (runs 53092420662, 53093621429, 53093624141, conclusion skipped). Not the same shape: no job runs on `always()` after a skipped one.
- `migration-merge-window-merge-group.yml`: one job, which requires main's queue. Skipped (runs 53092420661, 53093621396, 53093624076). Not the same shape.

Both still started a run on main for a queue that was not main's, which is what blinded the hourly check (`docs/changelog/2027-01-01-a-listener-run-for-another-queue-is-not-about-main.md`).

## What Changed

1. **The trigger.** All three listeners now carry `branches: ['gh-readonly-queue/main/**']` under `workflow_run`. GitHub applies that filter to the branch of the run that raised the event, so the request of another branch's queue starts no run at all: no jobs, no check runs on any commit, no run on main for the hourly check to read.
2. **The three jobs.** `rehearse`, `ordinary` and `guards` additionally require `github.event_name != 'workflow_run' || startsWith(github.event.workflow_run.head_branch, 'gh-readonly-queue/main/')`. For a pull request and a dispatch the new clause is true and the condition is the old one. For main's queue it is true as well, so a list that was skipped or failed there is still red. Only a `workflow_run` start whose request branch is not main's queue starts none of them. This holds whether or not the filter of point 1 is honoured.
3. **A title with the commit.** `migration-merge-window-merge-group.yml` gains `run-name: Migration merge window for merge group <sha>`, like the other two, so the hourly reader ties its runs to their request by commit.

## Proof

`tests/a-merge-group-is-rehearsed-by-mains-code.law.test.ts` evaluates every job condition of the workflow as written (`which jobs a request starts`, 4 tests):

- the request of `gh-readonly-queue/merge-queue-rehearsal/...` (the real branch), of a look-alike (`gh-readonly-queue/mainly/`), of `main` and of an empty branch starts no job;
- main's queue starts the list and the report, and the three when the list holds a migration; a list that failed, a list skipped by a bot re-run, and a request on main's queue branch that is not GitHub's merge-group request all still start the three, whose first step is the red refusal;
- a pull request and a dispatch start exactly what they started before, and a fork's pull request is still red.

On the workflow as it was on main, 3 of the 47 tests fail, and the first new one names the defect: it expects no job and receives `rehearse`, `ordinary`, `guards`.

The text pins of the same conditions in `tests/an-unread-file-list-is-not-no-migration.law.test.ts`, `tests/ordinary-migrations-apply-probe-and-prove-before-merge.law.test.ts`, `tests/the-paths-a-player-waits-on-are-measured-on-a-full-ledger.law.test.ts` and `tests/the-migration-merge-window-holds-on-a-merge-group.law.test.ts` are updated to the new text; their other assertions are unchanged. `tests/every-required-check-answers-on-a-merge-group.law.test.ts` passes unchanged.

## Not Done

- **Not seen on a real queue.** Proving the `branches` filter on a queue branch needs a merge queue, and none may be enabled for this. GitHub documents the filter for `workflow_run`, and `migration-merge-window.yml` has used one since 2026-12-08. If it were not honoured for main's queue, no listener would start and every entry would wait and be removed at the queue's time limit: nothing would merge unchecked. It is listed as unknown in `docs/MERGE-QUEUE-READINESS.md` section 7.2.1 and is the first thing to read in the next rehearsal.
- The nine failed check runs on `b621f3a4` stay where they are.
