# The Money Trigger Reads A Merge Group's Migration Trees, Not A List Capped At 300 Files

Owner order: Dan, 2026-12-31, the deployment pipeline, within his three limits of that day (no extra cost, nothing that works may break, nothing high risk). Design: `docs/MERGE-QUEUE-READINESS.md`, section 8, first item, and section 7.1 step 2. Owner approval for the merge queue and the trusted reporter: `docs/changelog/2026-11-11-merge-queue-required-checks-and-trusted-reporter.md`.

**The merge queue is still off, and the pull-request route is not changed.** No workflow, ruleset, setting, secret, environment or variable is changed. The merge-group route starts only when a merge group exists, so nothing in this change runs today.

## What Was Wrong

"Money trigger declaration authority" is a required check. For a pull request its trusted verifier reads the pull request's own file list, paged to the end. For a merge group (since 2026-11-11) it read a GitHub compare of main against the group, and later of the group's fixed base against the group. A compare's file list stops at 300 files. The code knew that and refused a list of 300 or more: "diff truncated".

A group commit holds main plus every entry ahead of it in the queue. In a deep queue the compare passes 300 changed files, and from that entry on every group would have failed this required check and been removed from the queue, whatever it changed. Safe, and wrong for the pull requests removed.

Why it was written that way: on 2026-11-11 the reading was built around the compare because a compare also gives the base and says whether the group is ahead of it. The cap was seen and handled by refusing, which is the right answer to a cut list and the wrong source to read from. It had no symptom because the queue was never switched on.

A second finding: `tests/money-trigger-merge-group.test.mjs`, the 20 cases that pin this route, ran in no workflow. Vitest collects `*.test.ts` only, and the required CI step names one file, `tests/money-trigger-ci-caller.test.mjs`, which imported three sibling files and not this one.

## What Changed

- **One reading for the merge-group route** (`scripts/ci/money-trigger-merge-group-files.mjs`): the migration set a group adds over its fixed base is read from the two commits' own listings of `supabase/migrations` (`git/trees/<commit>:supabase/migrations`), which have no file cap. This is how `scripts/ci/merge-group.mjs` reads them for the three migration rehearsals since #15560. The producer (`produce-money-trigger-recovery.mjs`, the `workflow_run` branch only) and the finishing reporter (`money-trigger-check-report.mjs`, `finish-group` only) share it, so the set proven at the start is still the set re-read at the finish.
- **Every refusal is kept or made stricter.**
  - The group must be strictly ahead of main with nothing behind (producer), and strictly ahead of its fixed base (producer and reporter). The compare is still asked for that, with `per_page=1`; its file list is never read.
  - A tree GitHub cut short, or an answer that does not say whether it was cut, is refused: an unread list is never an empty one. So is an entry that is not a plain name, mode and id, and a path listed twice.
  - New: the bytes verified for a changed migration, read by path at the head as before, must be the very blob the head's tree names.
  - Unchanged: the fork rule, the queue liveness read, the protection read and its revocation, the fixed base recorded in the proof, the five-minute catalogue window.
- **The proof format is unchanged**: `mergeGroup: { branch, baseSha, removed }`, `results` with path and hash.
- **One deliberate difference in what is bound.** The compare classification bound the source of a _copied_ migration as "removed" although the file is still there. The tree reading binds what the head no longer holds and nothing else. Both ends use the same reading, so they still agree; no consumer reads the removal list but the finishing reporter.
- **The merge-group cases now run in CI**: `tests/money-trigger-ci-caller.test.mjs` imports them, as it imports its other siblings.

## The Pull-Request Route Is Unchanged

The only line outside the `workflow_run` branch of the producer that differs is the import of the shared reading. Proven three ways:

1. The existing cases pass untouched: `tests/producer-boundary.test.mjs` (the real producer on the pull-request route against a closed transport that refuses any request it does not expect), `tests/money-trigger-closed-pr.test.mjs`, `tests/revision-boundaries.test.mjs`, `tests/protection-applicability.test.mjs`, all inside `tests/money-trigger-ci-caller.test.mjs`.
2. A new case pins the exact requests the pull-request route makes, in order, for added, modified, renamed, removed and copied files over two pages, and the proof it writes; and a hash pins the text of the pull-request and dispatch branches.
3. Run once by hand on 2026-12-31: the producer of main `c3fbd9439c4` and the new one, driven through eight pull-request scenarios against the same closed model (one added file; every file status over two pages; no migration; a migration that creates a money trigger; a merged pull request; a base other than main; an unreadable file; five pages). Exit codes, output, every request and every proof (the production time masked, stack line numbers masked) were identical, byte for byte: one 16,106 byte record, the same for both.

## Tests

- `tests/money-trigger-merge-group.test.mjs`: 50 cases (20 before). The real scripts run against a closed recorded model of GitHub (`tests/fixtures/money-trigger-route-stub-fetch.mjs`): a group whose compare lists 350 changed files; a group that changes 320 migrations; an empty set; added, modified, renamed, removed, copied and mode-changed migrations against the compare classification; twelve ways the start fails closed (a cut tree, a tree that does not say, an unreadable tree, a malformed entry, main moved on, a bad base, a head not ahead of its base, bytes that are not the tree's blob, an unreadable file); eight ways a proven group is still failure at the finish.
- `tests/the-money-trigger-reads-a-merge-groups-migration-trees.law.test.ts` (5).
- `tests/money-trigger-ci-caller.test.mjs` as CI runs it: 188 cases (138 before).

Fails on the code before this change: the old producer, given a group whose compare lists 300 or 350 changed files with one added migration, exits 1 with "diff truncated"; the new one verifies it. With 299 both verify it.

Read once against GitHub itself, read-only, on 2026-12-31: the new reading over 400 commits of main (`a62e78f68137` to `5d54cd398afc`, 3,023 files changed, ten times the cap) returned 174 changed migrations and none removed, exactly what `git diff` gives for the same range; both trees were listed whole (8,533 entries). No write path has run against GitHub.

## Not Done

- The queue is not on. This route has never run on a real group commit.
- The rate of GitHub requests for a very large group (one content read per changed migration) was not measured.
