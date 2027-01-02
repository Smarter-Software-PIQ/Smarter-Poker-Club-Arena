# 2027-01-01: the push says the disk is filling

The Mac's boot disk fell from 117 GiB free (8 AM Central, December 31) to 27 GiB
(10:43 AM, January 1). `~/ca-agent-trees` held 78 GiB of worktrees at 1.7 to
2.1 GiB each, most of them made in those two days.

## Why nobody was told

- `scripts/worktree-pressure.sh` warns every agent on every push. The pre-push
  rewrite of 2026-12-27 (#14771) removed the only line that ran it.
- Before that it also spoke whenever more than 150 trees were registered. With
  643 it always spoke, so it told nobody anything.
- The `HostDiskNearlyFull` alert did fire, five times from 2:17 PM on December
  31, and went to a cloud lane that recorded "missing: access to the Mac".

## Why the janitor did not help

- It ran on time, twice a day, and freed what it may. Trees under three days old
  are not idle, so none of the new ones qualified.
- It starts from `git worktree list`. Trees whose registration is gone are in no
  list, so neither it nor the pruner had ever looked at them again.

## What changed

- `.husky/pre-push` runs the warning again, cut off after ten seconds. It never
  refuses a push.
- The warning speaks only when a disk is short: 100 GiB on the boot disk, 25 on
  the others. One `df` for every tree instead of one each. Mount names with a
  space are read whole.
- The janitor names every tree git has lost track of. It does not touch them.
- The janitor's free-space lines read the work drives at their own mounts.

Tests: `tests/worktree-pressure-measures-the-worktree-disk.law.test.ts`,
`tests/a-push-runs-no-tests.law.test.ts`,
`tests/unit/aPruneNeverDeletesWhatItCannotSee.test.ts`.
