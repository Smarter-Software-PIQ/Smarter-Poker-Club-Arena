# The fourth conflict marker

`operations/ops-mac/setup.sh` reached main in #14436 with a leftover base marker (seven pipes) and the old copy of
the line it replaced. The script stops there, so the second engine-outage probe could not be installed.

**Why.** The conflict was resolved by a script that handled the two-sided style. This repository's merges can also
write the base section. The pre-push check matched three of git's four markers, and no CI check looked at all.

**Fix.** The two lines are gone. The pre-push check matches all four. `tests/no-file-carries-a-conflict-marker.law.test.ts`
reads every tracked source file, so a marker is refused in CI whichever way it was pushed.

**Also here.** `tests/operations/push-lock-stall-guard.test.mjs` refused every push that runs it since #14510: Vitest now
prints the project name between the tick and the file, and the test expected the old line. The guard already read both
forms; the test now does too, and pins that a line with a project name counts as the same file.
