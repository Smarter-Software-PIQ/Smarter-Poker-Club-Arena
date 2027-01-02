# Merge Queue Readiness

State on 2026-12-31: **the merge queue is off, and this document does not turn it on.** No ruleset, setting, secret, environment or variable was changed to write it. It records what the repository needs before the queue can be switched on, what was built on 2026-12-31 to get there, what is still open, and the exact steps to rehearse, switch on and switch off.

Owner approval for the queue: Dan, 2026-11-10 18:26 Chicago, re-confirmed 2026-11-11 00:03 Chicago (`docs/changelog/2026-11-11-merge-queue-required-checks-and-trusted-reporter.md`). The 2026-12-31 work is recorded in `docs/changelog/2026-12-31-every-required-check-answers-on-a-merge-group.md`.

Added later on 2026-12-31: section 6, light pull requests and heavy merge groups, is built and is inert while the queue is off (`docs/changelog/2026-12-31-light-pull-requests-heavy-merge-groups.md`). That work also changed no ruleset, setting, secret, environment or variable, and did not set the switch it defines.

Added last on 2026-12-31: the ruleset writer moves the rule and that switch together, and its `off` does not remove the rule while an open pull request is green only from a light run (`docs/changelog/2026-12-31-the-ruleset-writer-moves-the-rule-and-the-variable-together.md`). Again nothing was changed on GitHub: the writer was run against it with `--dry-run` only, and the variable still does not exist.

Added on 2027-01-01: Stage A (section 7.2) was rehearsed once, between 05:03 and 05:50 UTC, on a throwaway branch and ruleset that were both removed afterwards. Main's ruleset 21163380 was not changed, main has no `merge_queue` rule, and `MAIN_MERGE_QUEUE` still does not exist. What it confirmed, what it showed wrong and what is still unknown is section 7.2.1; three defects it exposed are repaired (`docs/changelog/2027-01-01-a-listener-run-for-another-queue-is-not-about-main.md`, `docs/changelog/2027-01-01-a-listener-starts-nothing-for-a-queue-that-is-not-mains.md`, `docs/changelog/2027-01-01-a-queue-branch-is-never-proposed-as-a-pull-request.md`).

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

The rule (`scripts/ci/migration-merge-window.mjs`, `release-freeze-admission.mjs`): an engine migration or a release-control change merges only while the applier admits an install, about 10 to 22 minutes after each three-hourly engine cycle and 4:15 to 4:27 AM Chicago, or under a written outage override. On a pull request the status follows the clock and auto-merge lands the pull request the minute it turns green.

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

| Consumer                                                                                                                                                               | Trigger                                                     | With the queue                                                                                                                                                                                                                                                                                         |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `publish-club-arena.yml` (client publisher)                                                                                                                            | push to main                                                | One push per merged commit, building `github.sha`. Unchanged.                                                                                                                                                                                                                                          |
| `dispatch-merged-migrations.yml`                                                                                                                                       | `pull_request_target` closed and merged                     | Fires once per merged pull request as today. `merged_by` stays the account that queued the pull request (observed 2027-01-01: REST `merged_by` on the three rehearsal entries is the enqueuer, not a queue actor); the script only prints it. It reads the pull request's files, not the merge commit. |
| `engine-release-prequalification.yml`, `backup-engine.yml`, `stage-engine-release.yml`, `owner-window-ready.yml`                                                       | push to main (path filters)                                 | Unchanged: each reads `github.sha` and the push's own range.                                                                                                                                                                                                                                           |
| `migration-merge-window.yml`, `laws-on-current-main.yml`, `a-red-main-is-paged.yml`, `migration-ledger-reconciled.yml`, `main-rewind-guard.yml`, `source-bindings.yml` | push to main                                                | Unchanged.                                                                                                                                                                                                                                                                                             |
| `a-machine-without-the-code.yml`, `agent-autopilot.yml` (disabled), `laws-on-current-main.yml`, `a-red-main-is-paged.yml`                                              | `workflow_run` on `ci.yml` completed                        | Each also starts once per group run and does nothing: their conditions require the source event `pull_request` or `schedule`. Cost: a run whose jobs are all skipped.                                                                                                                                  |
| `laws-on-current-main.yml`                                                                                                                                             | `workflow_run` on the rehearsal and money trigger workflows | Same: requires the source event `pull_request` or `pull_request_target`.                                                                                                                                                                                                                               |
| `post-deploy-e2e.yml`, `push-to-live-record.yml`, `scoped-proofs-after-publish.yml`, `club-create-certification.yml`, `indexnow-public-routes.yml`                     | `workflow_run` on the publisher                             | Unchanged: they follow the publisher.                                                                                                                                                                                                                                                                  |

Two differences from today, neither a behaviour change for a consumer: the commit on main **is** the group commit, so the required checks are on the very commit main holds (today the squash commit is made at merge time and carries none); and the queue, not the agent, decides the moment of the merge. The REST API still names the account that queued the pull request as `merged_by` (observed 2027-01-01; this document first said it would be the queue's actor). The queue's own branches are pushed by `github-merge-queue[bot]`.

With `max_entries_to_merge` above 1 GitHub may move main by several commits in one push. The publisher would build only the last, which is what it deploys anyway, but "once per merged commit" would no longer hold for the push consumers. Not proposed.

## 6. Light Pull Requests, Heavy Groups

**Built on 2026-12-31, and inert: while the queue is off nothing of it starts.** The law is `tests/a-light-pull-request-is-tested-in-the-merge-queue.law.test.ts`.

The queue alone saves nothing. With the queue on and nothing else changed, the heavy matrix runs on every push **and again** on every group commit.

The figures that motivate the step, measured by the pipeline investigation on 2026-12-31 and not re-measured here: a push runs 38 to 70 jobs (4 to 10 machine-hours); a pull request averages 2.3 runs; about 62% of runs are cancelled by a newer push.

### 6.1 The Switch

One repository variable, written by the ruleset writer and by nothing else:

| Name               | Value         | Meaning                                                                                           |
| ------------------ | ------------- | ------------------------------------------------------------------------------------------------- |
| `MAIN_MERGE_QUEUE` | `on`          | Main has a merge queue. A finished pull request runs the quick part; the group runs the rest.     |
| `MAIN_MERGE_QUEUE` | `off`         | Main has no merge queue. Every pull request run is complete, as it has always been.               |
| `MAIN_MERGE_QUEUE` | anything else | Read as `off`: unset (today), empty, `ON`, `true`, `1`, a value with a space. Only `on` is a yes. |

`scripts/ci/apply-main-ruleset.mjs --merge-queue=on` sets it to `on` after the `merge_queue` rule is in place, and `--merge-queue=off` sets it to `off` before the rule is removed (section 6.2 has the order). That is the whole interface between the writer and `ci.yml`: the name and the two values. Nobody sets it by hand, and no workflow writes it (the law reads every workflow and script for the name).

**The writer does not hold a copy of the name or the values.** Its `MERGE_QUEUE_VARIABLE` is `{ name: SWITCH, on: ON, off: OFF }`, built from the constants `scripts/ci/pull-request-run-mode.mjs` exports, which are the ones the light law holds `ci.yml` to. `tests/the-ruleset-writer-keeps-a-live-merge-queue.law.test.ts` fails if the writer spells the name itself, or if the step condition in `ci.yml` is not exactly that name and that value. Why this needed saying: the two sides were built in parallel on 2026-12-31 (pull requests #15576 and #15584) and met only at a name written in this section. The writer's constant stayed `null` for some hours, so `--merge-queue=on` wrote the rule alone and `--merge-queue=off` removed it without looking at a pull request.

**`on` proves the token before it touches the rule.** Writing a variable needs "Variables: Read and write" on the writer's token, beside "Administration: Read and write". GitHub has no way to ask whether a token may write a variable, so the first thing `on` sends is a variable write that changes nothing a run can read: the value the variable already has, or, when it does not exist, `off`, which `ci.yml` reads exactly as unset. Refused there, the ruleset was never sent and nothing is changed. Then the rule, then the variable to `on`. If the rule fails, a variable made for the proof is removed again; if the variable fails, the ruleset is put back as it was read.

**The switch cannot claim a queue that is not there.** A light run is green without the heavy suites, which is safe only because the queue runs them before anything lands. So `on` is not believed by itself. In the job "What changed", the step `mode` starts only for a pull request while the variable is `on` (GitHub compares without regard to case, so the script checks the exact spelling again); `scripts/ci/pull-request-run-mode.mjs` then asks GitHub which rules apply to main (`GET /repos/{owner}/{repo}/rules/branches/main`, readable by the job's read-only token) and answers light only when a `merge_queue` rule is among them. A variable left `on` after the queue was removed by hand, or set before a ruleset write that failed, costs a warning on every run ("MAIN_MERGE_QUEUE IS ON BUT MAIN HAS NO MERGE QUEUE") and nothing else: every suite runs on the pull request.

**No answer is not yes.** The step failed, timed out, was skipped, GitHub did not answer, the answer was not a list of rules, the pull request could not be read: the run is complete. The other direction does not exist: nothing in the step can make a draft, a superseded head, a merge-group run or a scheduled run lighter than it was, and the law runs every condition and gate to show it.

With the variable unset, as today, the step is skipped, the job output `light` is empty, and every job condition and gate evaluates to what it evaluated to before the step existed. That is the first thing the law proves, and it was measured against the workflow of the commit before (changelog).

### 6.2 What A Light Run Is

While the switch is on and main has a queue, a `pull_request` run of `ci.yml` for a finished (not draft) pull request:

- **runs what a draft runs**: what changed, the credential scan, compilation and the repository checks, the native fixture when the change touches it, and the three small money proofs (weekly refusal cover, promo play-through, incident class proofs). The law holds "a light run starts exactly the jobs a draft starts" for ten kinds of change.
- **holds back what a draft holds back**: the client unit shards, the engine shards and repository readers, PostgreSQL accounting, the native qualification image, the Dockerfile smoke, the two engine runtime probes, the client build and every browser suite. The light rule sits beside the draft rule in each of those job conditions (`needs.changes.outputs.draft != 'true' && needs.changes.outputs.light != 'true'`) and nowhere else.
- **answers every required check**, so the pull request can be queued. A draft's required checks are red where a suite was due ("DRAFT: NOT TESTED YET"); a light run's are green with the notice "FULL SUITES RUN IN THE MERGE QUEUE". Five required checks can carry that notice: TypeScript Check (the two runtime probes), Client Unit Tests, Server Engine, Production Build and CSS Beat E2E. Only a job that was **skipped** is excused, only on a light run. A quick job that failed, or any job that failed or was cancelled, is as red as on a complete run; the law forces each one and runs the gates.

On `merge_group` the step never starts, `light` is empty, and everything the change makes due runs once, on the exact commit that lands. A draft is still a draft: the draft rule is asked first and a light answer is never given for one.

**The complete run on request.** Put the line `CI: full` on a line of its own in the pull request description, then push or re-run the run (`env -u GH_TOKEN -u GITHUB_TOKEN gh run rerun <run-id>`). The description is read again on every attempt, and a pull request that carries the line runs everything on its head, exactly as today. No label, and no new trigger: adding a `labeled` trigger would have started a run for every label on every pull request while the queue is off.

**Switching off, in this order.** A light green must not outlive the queue: without a queue, a head that went green from a light run would merge directly on checks that never ran its tests.

1. Set `MAIN_MERGE_QUEUE` to `off`. Every run that starts from now on is complete.
2. Run `node scripts/ci/light-pull-request-heads.mjs` (read-only: one request lists the open pull requests, one or two more read each finished one). It names every open pull request whose head is green from a light run, with the re-run command. Re-run each; run the script again until it prints none and exits 0. Exit 3 is "could not tell", not "none".
3. Only then remove the `merge_queue` rule.

Between 1 and 3 the queue is still on, so nothing merges without the heavy suites. Switching on has no such order: until the variable is `on` and the rule is live, every run is complete.

**The writer does all three (2026-12-31, last change of the day).** `node scripts/ci/apply-main-ruleset.mjs --stage=2 --merge-queue=off`:

1. reads the open pull requests and their checks before it writes anything. A token that cannot read them is refused there, with nothing sent ("Pull requests: Read" and "Checks: Read");
2. sets `MAIN_MERGE_QUEUE` to `off`;
3. reads every finished open pull request again, with the reading the script above uses (`lightHeadsAsync`, the same code as `lightHeads` for a reader that answers later). This second reading decides, because a run could have gone light between the first one and the write;
4. while one is green only from a light run, or cannot be told, **leaves the rule in place and exits 2**. It prints each pull request with the command that re-runs its run, and one line that re-runs them all. The variable stays `off` on purpose: that is the in-between state of the list above, slow and never unsafe, and putting it back to `on` would make more light heads;
5. removes the rule only when none is left. Run the same command again after the re-runs: it writes nothing but the rule.

No argument skips step 4, and the law drives seven likely spellings of one to show it. With the variable already `off`, a light head refuses the run before any write.

**A check that has not finished is not "complete".** The notice that marks a light run is written by a step of "What changed", so a check that is queued or running has none yet, whatever it is about to decide. The first version of the script read such a head as complete. A run that had read the variable as `on` a second before it went `off` would have been passed over and gone green from a light run afterwards. Such a head is now `pending`: the script exits 3 for it, and the writer waits for it (8 readings, 15 seconds apart) and holds the rule if it still cannot tell.

**What switching off costs.** While the queue is on, every finished open pull request is green from a light run, so every one of them is named. Each re-run is a complete run on its head. The rule can go about a minute after the re-runs start, once each "What changed" has finished without the notice: from then on the head's required checks are those of a complete run, pending or decided. That a re-run replaces the earlier green answers of the same checks at once is how GitHub documents check runs of one name on one commit; it is to be confirmed in Stage B (section 8).

### 6.3 What It Costs An Agent

- **Later bad news.** A heavy-suite failure arrives after queueing (15 to 60 minutes) instead of after each push, and removes the pull request from the queue. `CI: full` is how an agent asks first.
- **Failures cost the entries behind.** When an entry fails, GitHub rebuilds every entry behind it and their runs start again. One flaky required check near the front of a deep queue costs more machine time than it does today. The failure rate has to be low before switch-on; it was 23% of finished full runs on 2027-01-01 (section 8).
- **"Ready" means "may be queued".** Today "ready" means "run everything". With the switch on it means the quick part passed and the pull request may enter the queue. `PUBLISHING.md` says so in the paragraph that describes drafts.

### 6.4 What Was Not Built

- **The tests the change itself touches do not run on a light pull request.** The first design of this section had the light run also execute the affected tests (`scripts/ci/affected-tests.mjs`). The plan it produces is a list of whole machines (shards), not a small set, so it would have kept most of the heavy matrix on the pull request. A light run is the draft tier and nothing more; `CI: full` is the way to see the suites before queueing.
- **Group runs take no heavy slot.** `scripts/ci/heavy-slots.mjs` gives slots to pull request runs only, and its law says a queued merge never waits (`tests/a-burst-leaves-machines-for-publishing.law.test.ts`). With the queue on, `max_entries_to_build` is what bounds how many heavy matrices run at once. Unchanged.
- **The publisher's shortcut does not see a group run.** `publish-club-arena.yml` skips its own client shards only when the merged tree equals the pull request head's tree and that head has a green "Client Unit Tests shard 8". A light head has no shard 8, so the publisher runs its shards: correct, and no faster than today. Reading the group commit's own checks there is a later change to the publisher.

`max_entries_to_build` bounds how many group commits run at once and is the knob that caps runner use.

## 7. Rehearsal, Switch-On And Switch-Off

Stage A (section 7.2) was run once, on 2027-01-01; its results are section 7.2.1. Nothing from section 7.3 on was run. Every ruleset change needs a short-lived token with "Administration: Read and write" and is made by the ruleset writer, not by hand: a hand edit is how the writer and the live ruleset drifted apart in November and December.

### 7.1 Before Any Rehearsal

1. Decide section 4's open point (lead, or jump the queue).
2. Fix the money trigger's 300-file limit (section 8, first item), or accept that a deep queue will remove entries.
3. Done on 2026-12-31 (`tests/the-ruleset-writer-keeps-a-live-merge-queue.law.test.ts`): `scripts/ci/apply-main-ruleset.mjs` takes `--merge-queue=on|off`. Every run reads the live ruleset first and sends nothing when it cannot. Without the argument a live `merge_queue` rule is sent back unchanged, with its live parameters, so a later `--stage=2` no longer switches the queue off. `on` writes the rule below and is refused unless section 1's law passes on a tree whose workflows and CI scripts are main's. `off` removes the rule and needs neither. Every run prints the exact difference between the live ruleset and what it sends; `--dry-run` stops there. The repository variable of section 6 moves with the rule (`MERGE_QUEUE_VARIABLE`, the reader's own constants since the last change of 2026-12-31): the rule and the variable change in one operation or not at all, the rule first when switching on and the variable first when switching off, so pull requests never run light without a queue behind them. `on` first proves the token can write variables (section 6.1); `off` does not remove the rule while a pull request is green only from a light run (section 6.2). Exit codes: 0 done, 1 refused or failed, 2 held by light pull requests.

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

A ruleset scoped to a test branch cannot prove everything, and the reason should be known before time is spent on it: the four reporters and the money trigger answer only for main's queue branch (`gh-readonly-queue/main/`), by design, and `ci.yml` and the `pull_request_target` workflows start only for pull requests into main. Stage A therefore proves the event plumbing and the job-route checks that do not build the client, and Stage B proves the rest. Two of the nine job-route checks cannot end green on a rehearsal queue when a client build is due (step 3).

1. Create branch `merge-queue-rehearsal` from main. Create a second ruleset targeting only `refs/heads/merge-queue-rehearsal` with the `merge_queue` rule above and one required status, `rehearsal-gate`, that no workflow produces.
2. Open a small pull request into that branch (a docs line). Post `rehearsal-gate` success on its head by hand with the statuses API and add it to the queue.
3. On the group commit, read:
   - that `ci.yml` started with event `merge_group` and that each of the nine job-route checks of section 2 appears on the group commit;
   - that each one ends green, **except Production Build and CSS Beat E2E when the entry makes a client build due**. Those two build the client, and `scripts/stamp-build-provenance.mjs` refuses a merge-group build whose ref is not `refs/heads/gh-readonly-queue/main/...` ("Invalid merge group build validation identity"), by design: a validation build is stamped only for main's queue. On a rehearsal queue they are red for a client change and green or skipped for a change that needs no client build. This document first said all nine end green; the rehearsal showed otherwise (section 7.2.1);
   - that `Money Trigger Merge Group Request` ran;
   - that **no run** of the three listeners (`money-trigger-recovery.yml`, `window-migrations-install-before-merge.yml`, `migration-merge-window-merge-group.yml`) started for it. Since 2027-01-01 each listens with `branches: ['gh-readonly-queue/main/**']`, a filter on the request's branch, so the request of a rehearsal queue should start none. That GitHub raises `workflow_run` for a merge-group run at all was confirmed on 2027-01-01, before the filter existed: each listener started once per entry.

   **A listener run is a run on main.** GitHub runs a `workflow_run` listener on the default branch whichever branch's queue asked, so any listener run a rehearsal does start carries `head_branch: main` and main's head commit. The 2027-01-01 rehearsal left nine there. If the filter is not honoured and listener runs appear again: their jobs are all skipped (the three required jobs of the window migrations workflow no longer run and fail for another queue), nothing is written on any commit, and the hourly check "Nothing is silently red on main" ties each run to its request, sets it aside by name in its output and does not read it as a verdict on main (`scripts/ci/lib/workflowVerdicts.mjs`, `tests/a-listener-run-for-another-queue-is-not-about-main.law.test.ts`). Read that job's next log after any rehearsal and confirm it reached a verdict.

4. Post `rehearsal-gate` success on the group commit and confirm the merge into the rehearsal branch: one push, one commit, the group commit's SHA.
5. Repeat with a pull request that changes a client file (full tier) and one that changes an engine test, so the heavy jobs run on a group commit once each.
6. Delete the rehearsal ruleset and the branch.

Queue the rehearsal entries with subjects that begin `wip:` or carry `[do-not-ship]`, as on 2027-01-01. Since that day a queue branch is no longer proposed as a pull request at all (`tests/a-queue-branch-is-never-proposed-as-a-pull-request.law.test.ts`); the subject is the second line of defence.

### 7.2.1 Stage A Results, 2027-01-01

Run once between 05:03 and 05:50 UTC on the branch `merge-queue-rehearsal` with three entries: #15619 (a docs line, group commit `4ff35ea4`), #15627 (a client file, `70475d4a`) and #15626 (an engine test, `8ece3e5b`). The ruleset and the branches are gone. The run objects quoted below are kept as test fixtures in `tests/fixtures/merge-queue-rehearsal-2027-01-01/`.

**Confirmed about GitHub.**

- A `merge_group` run raises `workflow_run` for its listeners. Each of the three request runs (53092417493, 53093618299, 53093620330) started one run of each listener within two seconds.
- A group commit under squash is one commit on one parent: `4ff35ea4` on the branch head, `70475d4a` on `4ff35ea4`, `8ece3e5b` on `70475d4a`. The merge is the group commit itself: each pull request's `merge_commit_sha` is its group commit.
- The actor of the request run is the account that queued the entry, not `github-actions[bot]`.
- The group commit's subject keeps the pull request's title and the "(#number)" suffix.
- REST `merged_by` is the account that queued the entry (section 5).
- `gh pr merge <n> --squash --match-head-commit <sha>` puts the pull request in the queue and exits 0. Reported by the session that ran the rehearsal; no transcript of the command was kept.
- GitHub raises `push` for each queue branch, with the actor `github-merge-queue[bot]`.

**Shown wrong, and repaired.**

- The listeners did not all skip. For a queue that is not main's, `scope` in `window-migrations-install-before-merge.yml` was skipped, and `rehearse`, `ordinary` and `guards` read "skipped" as "the list never ran": they ran, failed ("could not be listed (skipped)") and wrote three failed check runs under three required names on main's head commit `b621f3a4` (runs 53092420667, 53093621433, 53093624128). The other two listeners skipped as written.
- The nine listener runs were runs on main, and the hourly check "Nothing is silently red on main" could no longer tell (run 53093607113, 05:19 UTC).
- The three queue branches were offered to Agent Branch Proposal and Agent Open PR (runs 53092418083, 53093618737, 53093621838); only the `wip:` subjects stopped a pull request into main.
- Production Build and CSS Beat E2E were red on the client entry (step 3). That one is by design and is a correction to this document, not a repair.

**Still unknown after Stage A.**

- Whether a check run written with the job token satisfies a required check pinned to app 15368: nothing wrote one on a group commit, because every reporter refuses a queue that is not main's.
- The four reporter routes end to end (section 2, checks 6, 8, 9, 12 and 13).
- A real client build on a group commit (the two checks above were refused before they built for the queue).
- Light runs (section 6): the switch was never set.
- `RELEASE FREEZE` with a green group.
- A failing entry being removed and the entries behind it rebuilt: the rehearsal's one required status was posted by hand, so nothing failed an entry.
- Whether the `branches` filter added to the three listeners on 2027-01-01 stops their runs for another branch's queue. GitHub documents the filter as applying to the branch of the run that raised `workflow_run`, and `migration-merge-window.yml` has used one on `workflow_run` since 2026-12-08, but it has not been seen on a queue branch. The job conditions and the reader do not depend on it.

### 7.3 Stage B: Main, In A Quiet Hour, With The Switch-Off Ready

Pick an hour outside every engine window and install window, with few open ready pull requests, and say so in the coordination inbox beforehand. One person or agent watches for the whole stage.

1. Switch on: `node scripts/ci/apply-main-ruleset.mjs --stage=2 --merge-queue=on`, first with `--dry-run`, from a checkout of main with `npm ci` done. The dry run must print one added rule (`+ rule merge_queue`) and the line `Repository variable MAIN_MERGE_QUEUE: not set -> "on"`, and nothing else as a change. The token for the real run needs "Administration: Read and write" and "Variables: Read and write" (and "Pull requests: Read" and "Checks: Read" for the switch-off). This one command sets section 6's switch too: from its last line on, finished pull requests run light.
2. Queue one prepared pull request that changes only a docs file. On its group commit all 13 required checks must appear and pass, the three migration checks as written by `report-merge-group` (skipped jobs, success), `Migration merge window` as "No ordinary migration in this pull request", `Money trigger declaration authority` bound to the group's SHA. Confirm the merge, then one publisher run, one push, and no migration dispatch.
3. Queue one prepared pull request with a non-engine migration. The three rehearsals must run with the captures and pass on the group commit; the window status must be success without waiting; after the merge the dispatcher must fire once and the applier must install the file.
4. Queue two pull requests together, so one group carries an entry ahead. Both must merge, in order, one push each.
5. Queue a pull request that must fail (a failing test). It must be removed and the one behind it rebuilt and merged.
6. An engine migration inside its window, if section 4's open point is decided: green only inside the window, and failure at the close if its checks have not finished.
7. Check `gh pr merge <n> --squash --match-head-commit <sha>` from an agent's shell: whether it queues, and what it prints. In Stage A it queued and exited 0 (section 7.2.1); what it prints was not kept. `PUBLISHING.md` step 6 is rewritten from what is observed.

**Stop conditions (switch off at once):** a required check that never appears on a group commit; an entry removed for a reason the pull request did not cause; a second publisher run or migration dispatch for one merge; any merge outside an install window for an engine migration.

### 7.4 Switch-Off

`node scripts/ci/apply-main-ruleset.mjs --stage=2 --merge-queue=off`, until it exits 0.

- **Exit 2** means held: `MAIN_MERGE_QUEUE` is `off`, the rule is still on, and the pull requests that are green only from a light run are printed with their re-run commands. Run the commands (one line re-runs them all), wait about a minute, and run the same switch-off again. From the first run on, every run that starts is complete, so nothing new goes light while you do this.
- **Exit 0** means the rule is gone. Queued entries return to ordinary open pull requests and merging works as it does today within seconds. Nothing built on 2026-12-31 needs to be reverted: without a queue none of it starts. Armed auto-merges must be re-armed by their owners (`dropped-auto-merge.mjs` does it inside install windows only).
- **Exit 1** is a refusal or a failed write; the message says whether anything is changed.

The writer has no way to remove the rule first, in an emergency or otherwise. Removing it by hand in GitHub's settings is the one way around the hold, and it is the unsafe one: a head that is green only from a light run can then merge. If that was done, every later run is complete whatever the variable says (the step asks GitHub for the rule itself), so run `node scripts/ci/light-pull-request-heads.mjs` at once, re-run every run it names, and let none of them merge before its re-run has finished. Then run the writer's `--merge-queue=off` so the variable is `off` as well.

### 7.5 After A Clean Stage B

Leave the queue on only with section 6's switch on as well (`MAIN_MERGE_QUEUE` = `on`); otherwise switch it off again, because the queue alone doubles the heavy runs. Section 6 is built but has never run against a real queue: its first light run and first group run are part of this stage, and the notice "LIGHT RUN: THE FULL SUITES RUN IN THE MERGE QUEUE" on "What changed" is how to see one. Then update `PUBLISHING.md` (how to queue, what a removal means, the draft rule), `AGENTS.md`, the shared merge instructions, and the helpers of section 4 that a queue makes unnecessary.

## 8. Not Established, Or Not Done

- **Done on 2026-12-31: the money trigger's merge-group route no longer reads a compare file list capped at 300 files.** It read one and refused 300 or more ("diff truncated"), so a deep queue would have removed every entry behind that point. The producer and the finishing reporter now read the two commits' migration trees through one reading (`scripts/ci/money-trigger-merge-group-files.mjs`), as `scripts/ci/merge-group.mjs` does; a tree cut short or unreadable, a head not strictly ahead of its fixed base, and bytes that are not the blob the head's tree names all fail closed. The pull-request route and the proof format are unchanged (`tests/the-money-trigger-reads-a-merge-groups-migration-trees.law.test.ts`, `docs/changelog/2026-12-31-the-money-trigger-reads-a-merge-groups-migration-trees.md`). Like everything else here it has not run on a real group commit.
- **No check has run on a group commit of main's queue.** On 2027-01-01 the job-route checks ran on three group commits of a rehearsal queue (section 7.2.1). The reporter routes have run on none. Everything else in sections 2 to 5 is from reading the workflows, the scripts and GitHub's documentation, and from unit tests with a simulated GitHub.
- **Assumed about GitHub.** Confirmed in Stage A on 2027-01-01 (section 7.2.1): a `merge_group` run raises `workflow_run` for its listeners; a queue entry's group commit under squash is exactly one commit on one parent; the actor of the request run is not `github-actions[bot]`. Still assumed: that the queue lists an entry by the time checks are requested (the window keeper allows 90 seconds; no reporter ran, so nothing read the queue); that a check run written with the job token satisfies a required check pinned to app 15368.
- **The engine-migration timing problem of section 4** is described, not solved.
- **`RELEASE FREEZE` and the queue.** Not established whether a green group is held or removed while that ruleset is active.
- **The live ruleset is not compared with the writer automatically.** They agreed on 2026-12-31 (read by hand). A check added by hand to the live ruleset is not seen by the new law.
- **The failure rate of full runs was measured on 2027-01-01, and it keeps the queue off.** Of the last 60 completed scheduled full runs of `ci.yml` on main (back to December 19 or earlier), 40 passed, 12 failed and 8 were cancelled: 12 of 52 finished runs, 23%. It is an upper bound for a queue entry, because a scheduled run executes every suite and some of those failures were real faults on main, not chance. Three of the failures read were speed limits missed on a busy machine (`aTurnCallAgainstAnAllInIsFinalHasNoSlowTail`, `HorseHoldemEliteOverhaul`, `aStrangerIsGuessedToPlayLikePeople`). With `ALLGREEN` and five entries building, each such failure removes an entry and rebuilds those behind it. Measure it again before Stage B.
- **Section 6 has never run light.** The switch is unset, so no run has been light and no merge group has run the heavy matrix. What is proven is by evaluating every condition and running every gate script of `ci.yml` as written (the law), by the workflow of the commit before giving the same answers with the switch off, and by real pull request runs after the merge starting the same jobs as before. That the job token can read main's rules was read once against GitHub with a read-only token on 2026-12-31; in a run it is first exercised when the variable is `on`, and a refusal there is a complete run.
- **Done on 2026-12-31: the writer sets `MAIN_MERGE_QUEUE` with the rule, and waits for the light greens.** Sections 6.1 and 6.2. `MAIN_MERGE_QUEUE` is still not set: nothing was written to GitHub.
- **The writer's two new kinds of request have never met the real GitHub.** The variable writes (create, update, delete) and the readings of pull requests, check runs and annotations inside the writer were driven against a simulated GitHub only. The real one was asked with `--dry-run`, which reads the ruleset, main's head and the variable. The permission names ("Variables", "Pull requests", "Checks") are from GitHub's REST reference and were not exercised with a fine-grained token.
- **What the switch-off hold assumes about GitHub, to be confirmed in Stage B:** that a run reads the variable no earlier than its own creation, so a run created after the variable is `off` is complete; that a "What changed" check which has finished will gain no notice later; and that re-running a run replaces the green answers of its earlier attempt on the same commit at once. The hold does not depend on the first: a check that has not finished is never read as complete.
- **The hold is in the writer, not in GitHub.** A `merge_queue` rule removed by hand in the settings is not held by anything (section 7.4). Only a re-run of the whole run clears a light head; `gh run rerun --failed` does not run "What changed" again.
- **Commit messages of group commits** keep the pull request's title and the "(#number)" suffix (observed on the three Stage A group commits, 2027-01-01).
- **A rehearsal on a queue that is not main's can leave listener runs on main** (section 7.2, step 3). The nine of 2027-01-01 stay in the run history; nothing deleted them.

## January 1, 2027: Two Green Pull Requests Broke Main

#15662 and #15723 merged one minute apart. Each was green alone. Together they failed a law about a job's name, and client pull requests that ran it were red from 11:23 AM to 12:14 PM Central, when #15740 repaired it. This is the fault a merge queue prevents. It stays off while about one finished full run in four fails, because each failure would hold everybody behind it. Measure again before you turn it on. Where the machines go: `docs/ops/where-the-test-machines-go.md`.
