# The Pruner Takes Finished Trees

## What Was Slow Or Wrong

575 worktrees were registered on the Mac on December 30, 2026, although a janitor runs twice a day. A run took more than an hour and removed almost none.

## Why It Broke

- **Locks.** 423 of the 575 were locked, nearly all by a lane that wrote "lane worktree: keep" when it made the tree. A git lock has no end date, so a finished lane's tree is kept for good. About 25 of the locks were git's own "initializing", left by a `git worktree add` that was killed.
- **Squashes.** The pruner recognised a merged branch by the patch of each commit. A branch of several commits lands as one commit, so none matched. 108 of the 328 commits it was asked about were in `main` as one squash and were called "unpushed".
- **Order.** It ran `git status`, which reads every file of a tree, before anything else and on every tree, the locked ones included. One tree took more than 14 minutes while agents were working.

## What Changed

`scripts/prune-stale-worktrees.sh` now:

- asks the shared `.git` first (lock, age, is it on origin) and reads the files only of a tree that passed all of it;
- also compares a branch as the one commit its squash would be;
- treats an "initializing" lock older than the idle limit as no lock;
- counts the last move of HEAD as recent use, so a tree made today on an old commit is kept;
- keeps a tree whose status fails or does not finish, which used to read as clean;
- prints how many trees are locked and how many of those locks are two weeks old. The janitor log shows it.

It still never takes off a lock a person wrote. Those trees are the largest group left, and whoever wrote the lock removes it with `git worktree unlock`. A tree that must be kept until a date should carry a keep marker instead, which ends by itself: `node scripts/ops/safe-worktree-prune.mjs --mark-keep <tree> --until <day> --reason <why>`.

## What Stops It Coming Back

`tests/unit/thePrunerTakesFinishedTreesOnly.test.ts` runs the pruner against a real clone with eight worktrees. It takes the squashed one and the abandoned one, and keeps the partly landed, unpushed, dirty, locked, recent and being-created ones.
