# Light pull requests and heavy merge groups are built, and stay off until the queue is on

Owner approval for the merge queue: Dan, 2026-11-10 and 2026-11-11 (`docs/changelog/2026-11-11-merge-queue-required-checks-and-trusted-reporter.md`). Owner order for this work: Dan, 2026-12-31, the deployment pipeline ("find the bottle neck and fix any and all issues"), within his three limits of that day: no extra cost, nothing that works may break, nothing high risk.

**This change does not turn the merge queue on and does not set the switch it defines.** No ruleset, setting, secret, environment or variable is changed. While the repository variable `MAIN_MERGE_QUEUE` is not `on`, which is today, one new step of `ci.yml` is skipped and every pull request run is what it was. The design is `docs/MERGE-QUEUE-READINESS.md` section 6.

## What was missing, and why

The queue was made correct twice (2026-11-11 and 2026-12-31): every required check can answer on a merge-group commit. Neither change touched the pull request side. So the queue, switched on, would have run the heavy matrix of `ci.yml` (38 to 70 jobs, 4 to 10 machine-hours) on every push **and again** on every group commit. The reason to want a queue is a saturated runner pool, and the queue alone would have doubled its load. The readiness document said so in section 6 and named the step; nothing of it was built.

Why nothing forced it: with the queue off nothing ever runs on a merge group, so "twice" had no symptom, and no law asks how many times a suite runs for one change.

## What changed

- **The switch** is one repository variable, `MAIN_MERGE_QUEUE`, with the values `on` and `off`, written by the ruleset writer (`scripts/ci/apply-main-ruleset.mjs`, whose `--merge-queue=on|off` argument is another change) and by nothing else. Unset, empty or any other value is `off`.
- **The switch cannot claim a queue that is not there.** In the job "What changed" a new step, `mode`, starts only for a pull request while the variable is `on`. `scripts/ci/pull-request-run-mode.mjs` (new) then asks GitHub which rules apply to main and answers light only for a fully read yes: a `merge_queue` rule is among them, the pull request is open, finished, into main, still its head, and its description does not ask for the complete run. A variable left `on` without a queue costs a warning and every suite runs. A step that fails, hangs or cannot read GitHub leaves no answer, and no answer is a complete run.
- **A light run** holds back exactly the jobs a draft holds back: the light rule sits beside the draft rule in those 14 job conditions (`... draft != 'true' && needs.changes.outputs.light != 'true'`) and nowhere else. It runs what a draft runs: what changed, the credential scan, compilation and the repository checks, the native fixture, the three small money proofs.
- **The required checks answer.** A draft's are red where a suite was due. A light run's are green with the notice "FULL SUITES RUN IN THE MERGE QUEUE", so the pull request can be queued. The five gates that can excuse a held-back suite (TypeScript Check, Client Unit Tests, Server Engine, Production Build, CSS Beat E2E) hear of a light run through one expression, `LIGHT_DEFERRED`, which is true only on a pull request, with a checked diff, for the exact answer `true`, not a draft, not a superseded head. They excuse a job that was **skipped** and nothing else: failed and cancelled stay red.
- **The complete run on request:** the line `CI: full` on a line of its own in the pull request description, then a push or a re-run. Read fresh on every attempt. No label and no new trigger.
- **Switching off without leaving an untested green:** `scripts/ci/light-pull-request-heads.mjs` (new, read-only) names every open pull request whose head is green from a light run. The order is: variable to `off`, that script until it names none, the rule last.
- `scripts/ci/fixture-native-gate.mjs` takes the same answer for the two runtime probes. `PUBLISHING.md` and `docs/MERGE-QUEUE-READINESS.md` say what is built.

The heavy-slot ring (`scripts/ci/heavy-slots.mjs`), the superseded-head rule, affected-test selection and the publisher are not changed. Group runs take no slot, as their law already says; a light head has no "shard 8", so the publisher runs its own client shards, as it does today whenever the trees differ.

## The guard

`tests/a-light-pull-request-is-tested-in-the-merge-queue.law.test.ts`, 116 tests. It evaluates every job condition and runs every gate script of `ci.yml` as written, over ten kinds of change.

- **Switch off is today.** The light rule may reach a job condition only in the one form beside the draft rule, and each such condition is evaluated against the same text with the light rule taken out, over every event, kind of change, draft and head answer, classifier result and every `light` answer but `true` (more than 10,000 evaluations): always equal. A gate may hear of a light run only through the one pinned expression, a script may only ask whether it is the word `true`, and every job and gate answers the same for any `light` but `true`.
- **Switch on never hides a failure.** A light run starts exactly the jobs a draft starts; every required check answers green; each quick job forced to fail, and each held-back job forced to failed, cancelled or timed out where it was due, leaves its required check as red as on a complete run.
- **Nothing else gets lighter.** A draft, a superseded head, a merge group, the schedule and a classifier without an answer, each with a forced `light` answer that the step can never give them.
- **The switch.** Light only for the one fully read yes; nothing is asked of GitHub until a light run is possible; the variable is named in no workflow or script but `ci.yml`, the two new scripts and the writer.

## Evidence

- **The new law on the code before.** With the workflow, the compile gate and the two documents of main at `a2fbaf8ba68` and the new scripts in place: 21 of 116 fail. With this change: 116 pass.
- **The guard catches what it is for.** Seven edits were made to `ci.yml` one at a time and the law run on each: a gate excusing any result, a heavy job losing the light rule, a required job that does its own work held back, the gates' expression forgetting the draft, the step starting without the switch, the light rule in another spelling, a gate excusing a cancelled matrix. All seven fail the law (1, 5, 38, 12, 2, 28 and 1 tests).
- **Switch off, against the workflow of the commit before.** A one-off comparison simulated every job and ran every gate script of `ci.yml` at `a2fbaf8ba68` and of this change with no `light` answer: every kind of change on a pull request (draft and finished, current and superseded) and on a merge group, the schedule, a classifier that failed or was cancelled, and every job but the classifier forced to failed and to cancelled, one at a time, for five kinds of change on both events. 815 simulated runs of 39 jobs: the results, the text each gate printed and each evaluated job name were the same in all of them. The job list and everything about each job except its condition, steps and outputs are the same text.
- **Read once against GitHub, read-only, 2026-12-31:** the rules of main came back as six rules, none a `merge_queue`; the new listing script read four open pull requests with nine requests and named none.
- **After the merge** real pull request runs of other branches were compared with runs before it; the pull request records them.

## Pins moved in the same commit

Each for the light rule beside the draft rule, or for the one new input of a gate script, and for nothing else: the held-back condition of a browser half in `tests/the-css-beat-gate-requires-both-halves.law.test.ts` and `tests/the-css-beat-runs-on-main-daily.law.test.ts`; the condition of the two runtime probes in `tests/unit/fixtureNativeCi.test.ts`; the inputs of the CSS Beat gate in `tests/unit/browserDeliveryParallel.test.ts`; and `tests/unit/supersededCiRetirement.test.ts`, which still refuses `head_current` anywhere in the fast gates except in that one input of the compile gate's script. Thirteen source pins that record `ci.yml` were restamped under `lightPullRequestsHeavyMergeGroups20261231` (`scripts/ci/restamp-source-bindings.py`); no accounting step or input differs.

## Not done, on purpose

- The queue is not on, the variable is not set, and the writer does not set it yet. No run has been light and no merge group has run.
- The affected tests do not run on a light pull request: their plan is a list of whole machines, not a small set. `CI: full` is the way to see the suites before queueing.
- Group runs take no heavy slot; `max_entries_to_build` is the bound.
- The publisher does not read a group commit's own checks, so it runs its client shards after a queued merge.
- The flaky-failure rate of the required checks is still unmeasured; a flaky check costs more in a queue.
