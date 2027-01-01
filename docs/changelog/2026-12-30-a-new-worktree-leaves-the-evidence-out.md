# A New Worktree Leaves The Evidence Out And Reads No Other Tree

## What Was Slow Or Wrong

Making an agent worktree on the Mac took over ten minutes, and every `git status` in one then read about 93,000 files from an external drive.

## Why It Broke

The checkout grew with every qualification run. `docs/evidence` holds 33,289 files and `server/release-evidence` 8,349: together 45% of the tree. Every agent got a copy, and almost no agent opens them.

The checkout was not the longest part. After it, `agent-workspace.sh` ran `check-unpushed-work.sh`, which runs `git status` in every worktree on the machine. That was cheap with 98 worktrees in August. With 575 on external drives, one claim took more than 24 minutes, and nine claims were in it at the same time on December 30, slowing the drives for every agent.

## What Changed

- A claim now counts the worktrees whose last commit is on no remote, in one read of the shared `.git`, and names the audit to run for the details. It reads no other worktree.
- `scripts/agent-workspace.sh` leaves those two folders out of a new worktree. Git keeps them in the index as "not checked out", so a commit carries them unchanged. The script names what it left out and the command that brings it back: `git sparse-checkout add <folder>`. `AGENT_FULL_CHECKOUT=1` makes a full tree.
- A local test run in such a worktree says once, before the first test, that the evidence is not there and how to get it. About sixty test files read it, and some answer "refused" rather than "missing file". Hosted CI is unchanged.
- New evidence is staged with `git add --sparse <file>`.

## Measured

On the Mac, one run each, about 20 agents working:

|                                       | Before                                        | After       |
| ------------------------------------- | --------------------------------------------- | ----------- |
| Claim, start to finish                | not finished after 6 minutes (24+ for others) | 121 seconds |
| The same claim with the full tree     |                                               | 125 seconds |
| `git status` in the finished worktree | over 20 seconds, twice (stopped there)        | 7.7 seconds |

So the time to make a worktree came from the audit, not from the evidence files. Leaving those out is what makes every later `git status` and commit in it cheaper.

## What Stops It Coming Back

`tests/unit/aNewWorktreeLeavesTheEvidenceOut.test.ts` runs the real script in a throwaway clone and commits there: no evidence file is deleted, `guard-mass-deletion.sh`, `check-canonical-clone.sh` and `guard-shared-clone.sh` agree, a real mass deletion is still refused, and both folders come back.
