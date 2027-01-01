# Merge Queue Readiness

State on 2026-12-31: **the merge queue is off, and this document does not turn it on.** No ruleset, setting, secret, environment or variable was changed to write it. It records what the repository needs before the queue can be switched on, what was built on 2026-12-31 to get there, what is still open, and the exact steps to rehearse, switch on and switch off.

Owner approval for the queue: Dan, 2026-11-10 18:26 Chicago, re-confirmed 2026-11-11 00:03 Chicago (`docs/changelog/2026-11-11-merge-queue-required-checks-and-trusted-reporter.md`). The 2026-12-31 work is recorded in `docs/changelog/2026-12-31-every-required-check-answers-on-a-merge-group.md`.

Words used here. A **queue entry** is one pull request in the queue. Its **group commit** is the commit GitHub builds for it: main, every entry ahead of it, then this pull request squashed on top, on a branch named `gh-readonly-queue/main/...`. GitHub asks for checks on that commit with the `merge_group` event and merges the commit itself (not the pull request's head) once every required check has passed on it.

## 1. Why This Was Not Ready, And What Now Keeps It Ready

The queue was prepared on 2026-11-11: every check required that day could answer on a group commit. It was never switched on. After that day the ruleset gained four more required checks:

| Required check                                                    | Required since                                        | Answered on a group commit before 2026-12-31 |
| ----------------------------------------------------------------- | ----------------------------------------------------- | -------------------------------------------- |
| Window migrations install against production's schema             | 2026-11-18                                            | no                                           |
| Production's DDL guards pass before merge                         | 2026-11-18                                            | no                                           |
| Migration merge window                                            | 2026-11-26 (by hand; listed in the writer 2026-12-18) | no                                           |
| Ordinary migrations apply, probe and prove on production's schema | 2026-12-18                                            | no                                           |

Each one had a producer on pull requests, which is all the law of the time asked (`tests/no-merge-gate-without-a-producer.law.test.ts`: a required check has a producer). None had one for a group commit, and nothing noticed, because with the queue off nothing ever asks for a check on a group commit. Switching the queue on would have stopped every merge: a required check that never answers holds each entry until GitHub's time limit removes it.

The guard added on 2026-12-31: `tests/every-required-check-answers-on-a-merge-group.law.test.ts`. It reads the required list from the ruleset writer itself (`REQUIRED_CHECKS` in `scripts/ci/apply-main-ruleset.mjs`, never a copy), requires each check to declare its merge-group route in `scripts/ci/merge-group-required-checks.mjs`, and proves each declaration against the workflow files. Add a required check to the writer without a route that holds and the law fails before the change can merge. Its limit: a check added to the live ruleset by hand and not to the writer is invisible to it, as it is to every other law here. The writer already refuses to drop such a check on its next run (2026-12-18); nothing compares the live ruleset with the writer on a timer, by the repository's own no-new-timer rule. Section 8 lists it.

## 2. How Each Required Check Answers On A Group Commit

Verified on 2026-12-31: the live ruleset 21163380 (`main protection`) requires the same 13 checks, with the same app pins, as `REQUIRED_CHECKS`. It has no `merge_queue` rule. Squash is the only merge method.

Two routes exist.

**Job route.** The workflow itself runs on `merge_group`, so the group commit's own copy of the workflow tests the group commit. Right for a check that holds no secret and no write token.

**Reporter route.** A `merge_group` run executes the group commit's own workflow files, which is code nobody has merged. A check that needs a secret or a write token therefore never starts on `merge_group`. Instead a run that holds nothing starts on the group (`money-trigger-merge-group-request.yml`, `permissions: {}`, no secret, no checkout); its start raises `workflow_run`; GitHub always runs **main's** copy of a `workflow_run` workflow; that copy reads the group commit as data and writes the answer on its SHA.

| #   | Required check                                                    | Route    | Producer on a group commit                                                                          | What it verifies there, and how it fails closed                                                                                                                                                              |
| --- | ----------------------------------------------------------------- | -------- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | TypeScript Check                                                  | job      | `ci.yml` job `typecheck`                                                                            | The same compile, repository checks and gates as a pull request, with the group's base passed to the diff gates. Any needed job not successful is failure.                                                   |
| 2   | Client Unit Tests (vitest)                                        | job      | `ci.yml` jobs `unit_shards` (simple tier) or `unit`                                                 | The client suites the change can break. A suite that was due and did not run is failure.                                                                                                                     |
| 3   | Server Engine (typecheck + tests)                                 | job      | `ci.yml` job `server`                                                                               | Engine typecheck and the engine shards due for the change.                                                                                                                                                   |
| 4   | Production Build                                                  | job      | `ci.yml` jobs `build` (simple tier) or `build_gate`                                                 | A validation build with the merge-group build identity (`scripts/stamp-build-provenance.mjs`); never publishable.                                                                                            |
| 5   | CSS Beat E2E (multi-table + animations)                           | job      | `ci.yml` job `css-beats-gate`                                                                       | Both browser halves; skipped (which GitHub counts as passed) only when no client source changed, as on a pull request.                                                                                       |
| 6   | Money trigger declaration authority                               | reporter | `money-trigger-recovery.yml` job `verify_merge_group` (2026-11-11)                                  | The migrations the group adds over main, by the trusted verifier; success only if the group is still queued with that head and the set read again equals the proof's. Written by the dedicated reporter App. |
| 7   | Weekly refusal receipt cover                                      | job      | `ci.yml` job `weekly-refusal-cover`                                                                 | The weekly refusal proof; skipped for a simple change, as on a pull request.                                                                                                                                 |
| 8   | Window migrations install against production's schema             | reporter | `window-migrations-install-before-merge.yml` jobs `rehearse` then `report-merge-group` (2026-12-31) | See section 3.                                                                                                                                                                                               |
| 9   | Production's DDL guards pass before merge                         | reporter | same workflow, jobs `guards` then `report-merge-group` (2026-12-31)                                 | See section 3.                                                                                                                                                                                               |
| 10  | Promo play-through lock ledger and fee meter                      | job      | `ci.yml` job `promo-play-through`                                                                   | The promo proof; skipped for a simple change.                                                                                                                                                                |
| 11  | Incident class proofs                                             | job      | `ci.yml` job `incident-class-proofs`                                                                | The incident proofs; skipped for a simple change.                                                                                                                                                            |
| 12  | Migration merge window                                            | reporter | `migration-merge-window-merge-group.yml` (2026-12-31)                                               | See section 4.                                                                                                                                                                                               |
| 13  | Ordinary migrations apply, probe and prove on production's schema | reporter | `window-migrations-install-before-merge.yml` jobs `ordinary` then `report-merge-group` (2026-12-31) | See section 3.                                                                                                                                                                                               |

The nine job-route checks were re-read on 2026-12-31, not re-run: `ci.yml` still has its `merge_group` trigger, every job named for a required check admits the event, the draft and superseded-head rules added in December are written so that their empty answer on a merge group means "run" (`draft != 'true'`, `head_current != 'false'`), and the two newer diff gates outside the eight pinned on 2026-11-11 (`check-new-migration-version-collisions.mjs`, `check-added-club-fk-indexes.mjs`) fall back to `origin/main` when there is no pull request base, which on a group commit is a correct, wider base. **None of the 13 has ever run on a real group commit in this repository.** That is what the rehearsal in section 7 is for.

## 3. The Three Migration Rehearsals On A Group Commit

`window-migrations-install-before-merge.yml` reads production's schema with `DATABASE_URL` in the environment `ci-main`, which admits main alone.

**Trust boundary.** The workflow gains one trigger, `workflow_run` on the request run, and no `merge_group` trigger. It therefore always runs main's copy. Only GitHub's own `workflow_run` fields are trusted, in the job conditions and again in the script (`trustedGroup` in `scripts/ci/merge-group.mjs`): the source run's event is `merge_group`, its workflow file is the request workflow, its repository is this one, its branch begins `gh-readonly-queue/main/`, and its head is a 40-hex commit. No job checks out anything but the default branch. The two capture jobs remain the only jobs with an environment or a secret, and they read nothing of the group. The jobs that touch the group's SQL hold no secret and a read-only token; they fetch the group's migration files by name at the group commit and send them only to the throwaway database, exactly as they do for a pull request.

**What is rehearsed.** A group is rehearsed only when its own commit (against the entry ahead of it) adds or changes a migration; then every migration the group holds over main is rehearsed, the entries ahead included, because they install first. The list is read from the commits' migration trees (`scripts/ci/merge-group-migration-checks.mjs scope`), never from a compare, whose file list stops at 300. A group main has overtaken, a head that is not one commit on one parent, a tree GitHub cut short, or anything unreadable is an error, and the three checks are failure: an unread list is never an empty one.

**Where the answer goes.** A `workflow_run` run belongs to main's commit, so the three jobs' own checks land there. The last job, `report-merge-group`, writes the three required names on the group commit with the job token (the ruleset pins these three to GitHub Actions, app 15368). A name is success only when the group is still in the queue with that head, the list was read, and its job passed or was skipped because the list holds no migration. Everything else is failure. If the report never arrives the check stays missing and the queue's time limit removes the entry. It is the only job in the workflow with a write scope (`checks: write`) and it never starts for a pull request or a dispatch.

**Pull requests and hand dispatches are unchanged.** Their conditions, concurrency group and list step evaluate as before; the new clauses are false for them. Pinned in `tests/a-merge-group-is-rehearsed-by-mains-code.law.test.ts`.

## 4. The Migration Merge Window On A Group Commit

The rule (`scripts/ci/migration-merge-window.mjs`, `release-freeze-admission.mjs`): an engine migration or a release-control change merges only while the applier admits an install, about 10 to 27 minutes after each three-hourly engine cycle and 4:15 to 4:27 AM Chicago, or under a written outage override. On a pull request the status follows the clock and auto-merge lands the pull request the minute it turns green.

With a queue the pull request's own status only decides whether it may **enter** the queue. The status on the group commit decides when the **merge** happens, many minutes later. `scripts/ci/migration-merge-window-group.mjs` writes it, from `migration-merge-window-merge-group.yml` (a file of its own, `workflow_run` only, main's copy, default-branch checkout only, a `statuses: write` token and no secret; `migration-merge-window.yml` is not changed):

- An entry whose own commit holds no engine migration and no release control: success at once, from one read of the commit, without asking the queue. What an entry ahead of it changes is judged on that entry's own commit; this one cannot merge before it.
- A written outage override on its pull request: success.
- Otherwise it waits. Pending while its other required checks run. Success only in a minute when the window is open, stays open for the three-minute merge in flight, **and** every other required check has passed on this commit, so the green answer and the merge are seconds apart. The other checks are the writer's `REQUIRED_CHECKS`, read on the commit with their app pins.
- **A window that closes while the group is queued:** failure, written on the minute the window stops admitting a merge in flight. GitHub then removes the pull request from the queue; it is queued again in the next window. The run that wrote green reads again every 15 seconds and is the one that closes it.
- The entry left the queue without merging, a read failed after green, or the run reached its own stop (40 minutes, under the job's 50): failure. A commit that merged keeps its answer.
- A version or name clash, a function body redefined unseen, a failed law on the merge: failure, judged against the exact commit the entry lands on (its single parent), which a pull request status can only approximate against a moving main. No override opens the first two.

**Open before switch-on: an engine migration can rarely finish inside one window.** A window is about 17 minutes; a full run on a group takes 15 to 60. Today a migration's checks finish beforehand and the merge takes seconds once the window opens. With a queue the pull request can only enter while its own status is green (the window is open), and then every check must finish on the group commit before the window closes. Two ways exist; neither is built, because the first changes pull request behaviour and both are the release custodian's call:

1. Open the pull request's own status earlier by a stated lead (about the length of a group run), and let the group status be the real gate. The group code already supports it: it waits, pending, for a window that opens before its stop time. Cost: every entry behind a waiting migration is held until the window opens, at most eight times a day.
2. Leave the lead at zero and use GitHub's "jump the queue" for an engine migration inside its window. Cost: every group ahead is rebuilt.

Until one is chosen, switching the queue on would in practice leave engine migrations merging only under an outage override.

The three pull-request-side helpers that exist because merges race each other today (`one-merge-at-a-time.mjs`, the four-minute turns for pull requests that replace one function, `dropped-auto-merge.mjs`) keep running on pull request heads. A queue serialises merges itself, so they become unnecessary once it is on; retiring them is a later change, after the rehearsal shows what GitHub does with an armed pull request whose status flips.

The `RELEASE FREEZE` ruleset (27627940, disabled outside owner engine windows) refuses merges into main while active. What the queue does with a group that is green while that ruleset is active was not established; see section 8.

## 5. What The Consumers Of A Merge See

Checked by reading each workflow's trigger and condition on 2026-12-31. With `max_entries_to_merge: 1` GitHub moves main one group commit at a time, so every consumer below sees what it sees today: one event per merged commit.

| Consumer                                                                                                                                                               | Trigger                                                     | With the queue                                                                                                                                                                   |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `publish-club-arena.yml` (client publisher)                                                                                                                            | push to main                                                | One push per merged commit, building `github.sha`. Unchanged.                                                                                                                    |
| `dispatch-merged-migrations.yml`                                                                                                                                       | `pull_request_target` closed and merged                     | Fires once per merged pull request as today. `merged_by` becomes GitHub's merge queue actor; the script only prints it. It reads the pull request's files, not the merge commit. |
| `engine-release-prequalification.yml`, `backup-engine.yml`, `stage-engine-release.yml`, `owner-window-ready.yml`                                                       | push to main (path filters)                                 | Unchanged: each reads `github.sha` and the push's own range.                                                                                                                     |
| `migration-merge-window.yml`, `laws-on-current-main.yml`, `a-red-main-is-paged.yml`, `migration-ledger-reconciled.yml`, `main-rewind-guard.yml`, `source-bindings.yml` | push to main                                                | Unchanged.                                                                                                                                                                       |
| `a-machine-without-the-code.yml`, `agent-autopilot.yml` (disabled), `laws-on-current-main.yml`, `a-red-main-is-paged.yml`                                              | `workflow_run` on `ci.yml` completed                        | Each also starts once per group run and does nothing: their conditions require the source event `pull_request` or `schedule`. Cost: a run whose jobs are all skipped.            |
| `laws-on-current-main.yml`                                                                                                                                             | `workflow_run` on the rehearsal and money trigger workflows | Same: requires the source event `pull_request` or `pull_request_target`.                                                                                                         |
| `post-deploy-e2e.yml`, `push-to-live-record.yml`, `scoped-proofs-after-publish.yml`, `club-create-certification.yml`, `indexnow-public-routes.yml`                     | `workflow_run` on the publisher                             | Unchanged: they follow the publisher.                                                                                                                                            |

Two differences from today, neither a behaviour change for a consumer: the commit on main **is** the group commit, so the required checks are on the very commit main holds (today the squash commit is made at merge time and carries none); and a merge is performed by the queue's actor, not by the agent that queued it.

With `max_entries_to_merge` above 1 GitHub may move main by several commits in one push. The publisher would build only the last, which is what it deploys anyway, but "once per merged commit" would no longer hold for the push consumers. Not proposed.

## 6. The Later Step: Light Pull Requests, Heavy Groups

The queue alone saves nothing. With the queue on and nothing else changed, the heavy matrix runs on every push **and again** on every group commit.

The figures that motivate the step, measured by the pipeline investigation on 2026-12-31 and not re-measured here: a push runs 38 to 70 jobs (4 to 10 machine-hours); a pull request averages 2.3 runs; about 62% of runs are cancelled by a newer push.

The step: on `pull_request`, `ci.yml` runs what a draft runs today (what changed, compilation, repository checks, the small money proofs) plus the tests the change itself touches, and the four heavy required checks (client unit tests, server engine, production build, CSS Beat E2E) answer success with a notice that the full suites run in the queue. On `merge_group` everything due runs, once, on the exact commit that will land.

What it costs an agent:

- **Later bad news.** A heavy-suite failure arrives after queueing (15 to 60 minutes) instead of after each push, and removes the pull request from the queue. An on-demand full run on a pull request (a label or a dispatch) must exist so an agent can ask before queueing.
- **Failures cost the entries behind.** When an entry fails, GitHub rebuilds every entry behind it and their runs start again. One flaky required check near the front of a deep queue costs more machine time than it does today. The flaky-test rate has to be known before this step; it was not measured for this document.
- **Draft semantics change.** Today "ready" means "run everything". After the step it would mean "may be queued". `PUBLISHING.md` and the draft law (`tests/a-draft-is-tested-when-it-is-ready.law.test.ts`) change with it.

`max_entries_to_build` bounds how many group commits run at once and is the knob that caps runner use. This step is a separate change with its own laws. Nothing of it is in the 2026-12-31 work.

## 7. Rehearsal, Switch-On And Switch-Off

Nothing below was run. Every ruleset change needs a short-lived token with "Administration: Read and write" and is made by the ruleset writer, not by hand: a hand edit is how the writer and the live ruleset drifted apart in November and December.

### 7.1 Before Any Rehearsal

1. Decide section 4's open point (lead, or jump the queue).
2. Fix the money trigger's 300-file limit (section 8, first item), or accept that a deep queue will remove entries.
3. Done on 2026-12-31 (`tests/the-ruleset-writer-keeps-a-live-merge-queue.law.test.ts`): `scripts/ci/apply-main-ruleset.mjs` takes `--merge-queue=on|off`. Every run reads the live ruleset first and sends nothing when it cannot. Without the argument a live `merge_queue` rule is sent back unchanged, with its live parameters, so a later `--stage=2` no longer switches the queue off. `on` writes the rule below and is refused unless section 1's law passes on a tree whose workflows and CI scripts are main's. `off` removes the rule and needs neither. Every run prints the exact difference between the live ruleset and what it sends; `--dry-run` stops there. The repository variable of section 6 is an extension point in the writer (`MERGE_QUEUE_VARIABLE`, null until that step names it): once set, the rule and the variable change in one operation or not at all, the rule first when switching on and the variable first when switching off, so pull requests never run light without a queue behind them.

The rule (parameter names from GitHub's REST reference for repository rules):

```json
{
  "type": "merge_queue",
  "parameters": {
    "merge_method": "SQUASH",
    "grouping_strategy": "ALLGREEN",
    "max_entries_to_build": 5,
    "min_entries_to_merge": 1,
    "max_entries_to_merge": 1,
    "min_entries_to_merge_wait_minutes": 0,
    "check_response_timeout_minutes": 60
  }
}
```

`ALLGREEN` and `max_entries_to_merge: 1` are what sections 3 to 5 assume. `max_entries_to_build: 5` is a starting value to be set from the runner pool's measured headroom. `check_response_timeout_minutes` must stay above the longest required run and above the window keeper's 40 minutes.

### 7.2 Stage A: A Rehearsal Branch (No Effect On Main)

A ruleset scoped to a test branch cannot prove everything, and the reason should be known before time is spent on it: the four reporters and the money trigger answer only for main's queue branch (`gh-readonly-queue/main/`), by design, and `ci.yml` and the `pull_request_target` workflows start only for pull requests into main. Stage A therefore proves the event plumbing and the nine job-route checks, and Stage B proves the rest.

1. Create branch `merge-queue-rehearsal` from main. Create a second ruleset targeting only `refs/heads/merge-queue-rehearsal` with the `merge_queue` rule above and one required status, `rehearsal-gate`, that no workflow produces.
2. Open a small pull request into that branch (a docs line). Post `rehearsal-gate` success on its head by hand with the statuses API and add it to the queue.
3. On the group commit, read: that `ci.yml` started with event `merge_group`; that each of the nine job-route checks of section 2 appears on the group commit and ends green; that `Money Trigger Merge Group Request` ran; that the three listeners (`money-trigger-recovery.yml`, `window-migrations-install-before-merge.yml`, `migration-merge-window-merge-group.yml`) each started a `workflow_run` run whose jobs were skipped (branch not main's queue). A listener that did not start at all means GitHub raised no `workflow_run` for a merge-group run, and the reporter route does not work: stop.
4. Post `rehearsal-gate` success on the group commit and confirm the merge into the rehearsal branch: one push, one commit, the group commit's SHA.
5. Repeat with a pull request that changes a client file (full tier) and one that changes an engine test, so the heavy jobs run on a group commit once each.
6. Delete the rehearsal ruleset and the branch.

### 7.3 Stage B: Main, In A Quiet Hour, With The Switch-Off Ready

Pick an hour outside every engine window and install window, with few open ready pull requests, and say so in the coordination inbox beforehand. One person or agent watches for the whole stage.

1. Switch on: `node scripts/ci/apply-main-ruleset.mjs --stage=2 --merge-queue=on` (after 7.1 step 3 exists), first with `--dry-run`.
2. Queue one prepared pull request that changes only a docs file. On its group commit all 13 required checks must appear and pass, the three migration checks as written by `report-merge-group` (skipped jobs, success), `Migration merge window` as "No ordinary migration in this pull request", `Money trigger declaration authority` bound to the group's SHA. Confirm the merge, then one publisher run, one push, and no migration dispatch.
3. Queue one prepared pull request with a non-engine migration. The three rehearsals must run with the captures and pass on the group commit; the window status must be success without waiting; after the merge the dispatcher must fire once and the applier must install the file.
4. Queue two pull requests together, so one group carries an entry ahead. Both must merge, in order, one push each.
5. Queue a pull request that must fail (a failing test). It must be removed and the one behind it rebuilt and merged.
6. An engine migration inside its window, if section 4's open point is decided: green only inside the window, and failure at the close if its checks have not finished.
7. Check `gh pr merge <n> --squash --match-head-commit <sha>` from an agent's shell: whether it queues, and what it prints. `PUBLISHING.md` step 6 is rewritten from what is observed.

**Stop conditions (switch off at once):** a required check that never appears on a group commit; an entry removed for a reason the pull request did not cause; a second publisher run or migration dispatch for one merge; any merge outside an install window for an engine migration.

### 7.4 Switch-Off

`node scripts/ci/apply-main-ruleset.mjs --stage=2 --merge-queue=off`. The rule disappears, queued entries return to ordinary open pull requests, and merging works as it does today within seconds. Nothing built on 2026-12-31 needs to be reverted: without a queue none of it starts. Armed auto-merges must be re-armed by their owners (`dropped-auto-merge.mjs` does it inside install windows only).

### 7.5 After A Clean Stage B

Leave the queue on only if section 6's step is ready to follow; otherwise switch it off again, because the queue alone doubles the heavy runs. Then update `PUBLISHING.md` (how to queue, what a removal means, the draft rule), `AGENTS.md`, the shared merge instructions, and the helpers of section 4 that a queue makes unnecessary.

## 8. Not Established, Or Not Done

- **Done on 2026-12-31: the money trigger's merge-group route no longer reads a compare file list capped at 300 files.** It read one and refused 300 or more ("diff truncated"), so a deep queue would have removed every entry behind that point. The producer and the finishing reporter now read the two commits' migration trees through one reading (`scripts/ci/money-trigger-merge-group-files.mjs`), as `scripts/ci/merge-group.mjs` does; a tree cut short or unreadable, a head not strictly ahead of its fixed base, and bytes that are not the blob the head's tree names all fail closed. The pull-request route and the proof format are unchanged (`tests/the-money-trigger-reads-a-merge-groups-migration-trees.law.test.ts`, `docs/changelog/2026-12-31-the-money-trigger-reads-a-merge-groups-migration-trees.md`). Like everything else here it has not run on a real group commit.
- **No check has run on a real group commit here.** Everything in sections 2 to 5 is from reading the workflows, the scripts and GitHub's documentation, and from unit tests with a simulated GitHub.
- **Assumed about GitHub, to be confirmed in Stage A:** that a `merge_group` run raises `workflow_run` for its listeners (the 2026-11-11 money trigger route rests on the same assumption); that a queue entry's group commit under squash is exactly one commit on one parent (the new code refuses anything else); that the actor of the request run is not `github-actions[bot]` (the capture jobs refuse that actor); that the queue lists an entry by the time checks are requested (the window keeper allows 90 seconds); that a check run written with the job token satisfies a required check pinned to app 15368.
- **The engine-migration timing problem of section 4** is described, not solved.
- **`RELEASE FREEZE` and the queue.** Not established whether a green group is held or removed while that ruleset is active.
- **The live ruleset is not compared with the writer automatically.** They agreed on 2026-12-31 (read by hand). A check added by hand to the live ruleset is not seen by the new law.
- **The flaky-failure rate of the required checks** was not measured; section 6 depends on it.
- **Commit messages of group commits** (whether the "(#number)" suffix is kept) were not established; anything that parses a pull request number out of a main commit's subject should be checked in Stage B.
