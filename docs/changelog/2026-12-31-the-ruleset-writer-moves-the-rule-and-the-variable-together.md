# The Ruleset Writer Moves The Rule And The Variable Together, And Never Removes The Queue Under A Light Green

Owner order: Dan, 2026-12-31, the deployment pipeline, within his three limits of that day (no extra cost, nothing that works may break, nothing high risk). Design: `docs/MERGE-QUEUE-READINESS.md`, sections 6.1, 6.2, 7.4 and 8.

**The merge queue is still off and `MAIN_MERGE_QUEUE` still does not exist.** No ruleset, branch protection, setting, secret, environment or variable was changed. The writer was run against GitHub only with `--dry-run`, which reads and never writes.

## What Was Wrong

Two halves were built the same day, in parallel:

- #15576 gave `scripts/ci/apply-main-ruleset.mjs` the argument `--merge-queue=on|off` and a tested mechanism for moving a repository variable with the rule, with the variable's name left open (`MERGE_QUEUE_VARIABLE = null`).
- #15584 made `ci.yml` read the repository variable `MAIN_MERGE_QUEUE`: while it is `on` and main really has a merge queue rule, a finished pull request runs the quick part only and its required checks are green without the heavy suites, which run once on the merge-group commit.

They met only at a name written in the design. Nothing in the code joined them, so on main:

1. `--merge-queue=on` wrote the rule alone. Pull requests stayed complete and the queue ran the heavy matrix a second time: safe, and twice the load the queue was meant to remove.
2. `--merge-queue=off` removed the rule without looking at one pull request. With the variable set by hand to get the benefit, every finished open pull request would at that moment be green from a light run, and with the queue gone each could merge directly on checks that never ran its tests. The design named this gap (sections 6.2 and 8) and left the cure to a script a person had to remember to run after the fact.
3. The script that finds those pull requests read a "What changed" check that was queued or still running as complete, because the notice that marks a light run is written by a step of that job. A run that read the variable as `on` a second before it went `off` would have been passed over.

Why the gap existed: each half was correct on its own terms and each was tested against a simulated other half. A name agreed in prose is not a dependency, so neither law could fail when the two were never connected, and "run the script afterwards" is a step the next person under pressure skips.

## What Changed

- **One switch.** `MERGE_QUEUE_VARIABLE` is `{ name: SWITCH, on: ON, off: OFF }`, built from the constants `scripts/ci/pull-request-run-mode.mjs` exports. The writer spells the name nowhere in its code. `--merge-queue=on|off` now moves the rule and the variable in one operation or not at all.
- **`on` proves the token first.** Before the rule is touched it sends a variable write that changes nothing a run can read (the value it already has, or `off` when it does not exist, which `ci.yml` reads exactly as unset). A token without "Variables: Read and write" is refused there and the ruleset is never sent. Then the rule, then the variable. The rule failing removes a variable made for the proof; the variable failing puts the ruleset back as it was read.
- **`off` waits for the light greens.** It reads the open pull requests before any write (a token that cannot read them is refused with nothing sent), sets the variable to `off`, reads them again, and removes the rule only when no finished open pull request is green only from a light run. Otherwise it leaves the rule in place, exits 2, and prints each pull request with the command that re-runs it and one line that re-runs them all. The variable stays `off`: the queue still tests every merge and every new run is complete. Running the same command again after the re-runs writes the rule and nothing else. No argument skips this.
- **A check that has not finished is `pending`, not complete**, in `scripts/ci/light-pull-request-heads.mjs`. The script exits 3 for it. The writer waits for it, 8 readings 15 seconds apart, and holds if it still cannot tell.
- **One reading, two readers.** The script's reading is written once as a sequence of questions; `lightHeads` answers them at once (the script, through `gh`) and `lightHeadsAsync` answers them later (the writer, through its own requests). The writer has no copy of the logic.
- Everything the writer did before is as it was: a live queue rule is kept when the argument is absent, the printed difference, `--dry-run`, every earlier refusal. Without `--merge-queue` no variable and no pull request is read.

## Tests

`tests/the-ruleset-writer-keeps-a-live-merge-queue.law.test.ts` (82, was 55) against the simulated GitHub of that law, which now also holds open pull requests with the "What changed" check of each head: on and off with the variable; a token without variable write, for a variable that is unset, off or something else; each half failing, with the other put back; the hold and its release; the variable already off; a head that goes light between the two readings; a check that finishes while the writer waits, one that finishes light, one that never finishes; a token that cannot read the list, the checks or the notices; seven arguments that might be mistaken for a way past the hold; the dry run printing both changes. A law of its own holds the writer's name and values to the reader's and to the step condition in `ci.yml`.

`tests/a-light-pull-request-is-tested-in-the-merge-queue.law.test.ts` (116): the fixtures say whether a check has finished, and a queued or running check is pending.

Fails on the code before this change: with the writer and the script of main in place, 32 of the 198 tests in the two files fail (30 in the writer's law, 2 in the light law) and 166 pass. Among the 30: every hold and release case, the token proof, the shipped variable, the name law, and the dry run that prints both.

The laws that read the writer still pass: `the-main-ruleset-file-never-drops-a-live-check`, `every-required-check-answers-on-a-merge-group`, `no-merge-gate-without-a-producer`, `every-guard-has-a-reader`, `ci-tells-the-truth-faster`, `the-migration-merge-window-holds-on-a-merge-group`, `a-merge-group-is-rehearsed-by-mains-code`, `the-css-beat-gate-requires-both-halves`, `superseded-ci-stops-at-the-push`, `ordinary-migrations-apply-probe-and-prove-before-merge`.

## Not Done

- The queue was not switched on, the variable was not created and no rehearsal was run.
- The writer's variable writes and its readings of pull requests, check runs and annotations have run against a simulated GitHub only. The permission names are from GitHub's REST reference.
- The hold is in the writer. A rule removed by hand in GitHub's settings is held by nothing; `docs/MERGE-QUEUE-READINESS.md` section 7.4 says what to do then.
- Switching off costs a complete run for every finished open pull request, because while the queue is on each of them is green from a light run. That is what makes it safe, and it is not made cheaper here.
