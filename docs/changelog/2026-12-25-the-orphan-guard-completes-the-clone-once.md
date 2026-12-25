# The orphan guard completes the clone once

Every push from the Mac ran `git fetch --deepen 250 origin` inside the pre-push
hook, for every branch, because the shared clone was marked shallow by one
commit from August. One push spent about five of its seven and a half minutes
there. The fetch left the clone shallow, so the next push paid again, and
`check-no-orphaned-work.mjs` still reported five of its six protected commits as
"not present" and skipped them. All six are on main.

**Cause.** Every worktree of a clone shares one `.git/shallow`. Deepening by 250
commits never reaches a boundary's far side for good, and the guard asked for
every branch when its question is only about main.

**Fix.** The guard fetches main alone and completes its history. The clone is
then not shallow, the six commits are really checked, and later pushes fetch
nothing. The shared clone was completed by hand with the same command at 3:03 PM
Chicago: 4.5 seconds, and the guard then ran in under a second.

**So it does not come back.** `haveCommit` in `check-alert-rules-match.mjs`
fetched a missing commit with `--depth=1`, which marks a complete clone shallow.
It now does that only in a checkout that is already shallow. Which command
marked the shared clone in the first place is not known.

Pinned by `tests/config/orphanedWorkGuard.test.ts`.
