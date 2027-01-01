# The Shared Clone Is Never Switched By A Tool

## What Was Slow Or Wrong

On 2026-12-30 an agent switched the branch of `~/Documents/club-arena`, the clone every agent on the Mac shares, without meaning to.

## Why It Broke

The agent terminal on the Mac (`host_terminal`) started every command in the shared clone unless told otherwise. A `cd` to the agent's own worktree failed, the shell stayed where it had started, and the `git switch` after it ran in the shared clone. `guard-shared-clone.sh` refuses commits and pushes there, but nothing speaks before a switch.

## What Changed

- `host_terminal` starts in the home folder, which is not a git checkout. After a failed `cd`, git now answers "not a git repository". It takes effect once `operations/ops-mac/setup.sh` has run and the Claude desktop app has restarted.
- A Claude Code hook before the Bash tool refuses `git switch`, `git checkout <branch>` and `gh pr checkout` when they would run in the shared clone. `git switch main` stays allowed, to put the clone back.

Two git hooks were looked at and not built. A `reference-transaction` refusal leaves the files on the other branch while HEAD says `main` (measured again on Apple git 2.50.1). `.husky/post-checkout` was retired on 2026-09-11 and a test keeps it retired.

An explicit `cd ~/Documents/club-arena && git switch x` typed into `host_terminal` is still not refused: that server may load nothing but its own file.

## What Stops It Coming Back

`tests/the-shared-clone-is-never-switched-by-a-tool.law.test.ts` runs the hook against a real clone and a real linked worktree, and holds the terminal's starting folder.
