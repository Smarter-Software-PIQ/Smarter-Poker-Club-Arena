# The Ruleset Writer Keeps A Live Merge Queue, And Can Switch It On And Off

Owner order: Dan, 2026-12-31, the deployment pipeline, within his three limits of that day (no extra cost, nothing that works may break, nothing high risk). Design: `docs/MERGE-QUEUE-READINESS.md`, section 7.1 step 3.

**The merge queue is still off.** No ruleset, branch protection, setting, secret, environment or variable was changed. The writer was run against GitHub only with `--dry-run`, which reads and never writes.

## What Was Wrong

`scripts/ci/apply-main-ruleset.mjs` writes ruleset 21163380 ("main protection"). It built its rule list from its own constants and sent it without reading what was live, and it had no notion of a `merge_queue` rule. A ruleset update replaces the whole rule list. So the first `--stage=2` after a switch-on, for a new required check say, would have switched the merge queue off without a word. Queued pull requests would have dropped back to ordinary open ones and merging would have gone back to racing, with nothing to say why.

Why it was possible: the writer treated the ruleset as something it owns outright. The same assumption nearly removed three required checks on 2026-12-18 (they had been added live by hand and not in the file). That repair covered required checks only, by comparing one list. A rule type the file does not write was still invisible to it.

## What Changed

- **Every run reads the live ruleset first.** A run that cannot read it (the list or the ruleset unreadable, no answer, an answer without its rules) sends nothing and says so. A dry run reads it too.
- **Without `--merge-queue` the queue is left exactly as it is live.** A live queue rule is sent back unchanged with its live parameters, not with this file's values. `--stage=1` over a live queue is refused, because it removes the pull request gate the queue stands on.
- **`--merge-queue=on`** writes the design's rule (`MERGE_QUEUE_RULE`: squash, all green, 5 built at once, 1 merged at a time, no wait, 60 minute answer limit). The parameter names were checked against GitHub's REST reference for repository rules on 2026-12-31. It is refused unless the repository's own law "every required check answers on a merge group" passes, run with the same function the law test runs, on a tree whose workflows and CI scripts are main's (read from GitHub and compared with git). A law that could not be run is a refusal, never a pass.
- **`--merge-queue=off`** removes the rule. It needs neither the law nor main: switching off must work when everything else is broken.
- **Every run prints the exact difference** between the live ruleset and what it would send, then stops there with `--dry-run`. Values GitHub fills in itself and this file never sends are listed apart, not as changes.
- **After a write the answer is read**: GitHub answering with another queue state than was sent is an error.
- **The repository variable that tells CI the queue is on** is an extension point, `MERGE_QUEUE_VARIABLE`, null today. The step that needs it (light pull requests, heavy merge groups) was being built the same day and the design did not yet name the variable. The mechanism is complete and tested with a simulated GitHub: the rule and the variable change in one operation or not at all, the rule first when switching on and the variable first when switching off, each put back if the second write fails. The other order would leave pull requests running light with no queue behind them.

The file no longer reads the command line or the token when it is imported (`scripts/ci/migration-merge-window-group.mjs` imports its required list).

## Tests

`tests/the-ruleset-writer-keeps-a-live-merge-queue.law.test.ts` (55), against a simulated GitHub that holds one ruleset and one variable and records every call: kept unchanged, on, off, every way the live state can be unreadable, the dry run and its difference, every refusal of `on`, the tree comparison on a real temporary git repository, and the variable's order and roll-back.

Fails on the code before this change: the test file cannot load against the old writer (it exports no `run`), and the case "what the writer sent before 2026-12-31" pins the mechanism: the old payload, sent over a live queue, shows `- rule merge_queue` as its one difference.

The laws that read the writer still pass unchanged: `the-main-ruleset-file-never-drops-a-live-check`, `every-required-check-answers-on-a-merge-group`, `no-merge-gate-without-a-producer`, `every-guard-has-a-reader`, `the-css-beat-gate-requires-both-halves`, `superseded-ci-stops-at-the-push`, `ordinary-migrations-apply-probe-and-prove-before-merge`, `ci-tells-the-truth-faster`, `the-migration-merge-window-holds-on-a-merge-group`, `a-merge-group-is-rehearsed-by-mains-code`.

Read-only dry run against GitHub on 2026-12-31, `--stage=2 --dry-run`: the live ruleset 21163380 has no merge queue and the difference is "none"; the four values listed as not sent are GitHub's own defaults on the pull request and required status check rules.

## Not Done

- The queue was not switched on and no rehearsal was run.
- No variable is written: the design does not name it yet.
- The writer still does not send `bypass_actors`, as before.
- A rule of another type added to the live ruleset by hand is shown in the difference as removed, and is not refused. Only the merge queue and the required checks are kept.
