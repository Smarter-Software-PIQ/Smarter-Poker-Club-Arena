# Uncommitted Work Can Be Saved Off The External Drives

## What Was Slow Or Wrong

The Mac's two external drives have dropped many times since November 27, 2026. Uncommitted work in the worktrees on them was out of reach each time.

## Why It Broke

Every worktree lives on an external drive. A commit does not: its objects go to the shared clone's `.git` on the internal disk. Files that were never committed existed only on the drive.

## What Changed

`scripts/ops/save-agent-work.sh` writes a worktree's uncommitted files into that same internal `.git`, as `refs/agent-saves/<worktree id>`. It never touches the worktree, its index, HEAD, its branch or the stash list. It pushes nothing: this repository is public and the work is unreviewed. `docs/ops/agent-saves.md` has the restore steps, what is left out, and the reasons.

It can be run by hand for one worktree. A launchd template for a bounded pass every five minutes is included and nothing installs it: the page above gives the measured cost, which should be read before it is loaded.

## What Stops It Coming Back

`tests/unit/uncommittedWorkIsSavedWithoutTouchingIt.test.ts` runs the script against a throwaway clone: the worktree and its index stay byte for byte the same, a lost worktree is restored, a credential is refused and never printed, a sparse checkout is not taken for deletions, and no remote is contacted.
