# Git Itself Keeps The Shared Clone On main (2026-12-31)

**What happened.** #15238 stopped Claude Code's Bash tool from switching branches in `~/Documents/club-arena`, the clone every agent on the Mac shares. The Mac's `host_terminal`, a script, or any other shell could still `cd` there and run `git switch`, `git checkout`, `git reset --hard` or `git stash`.

**Why it was still open.** The first guard reads the text of one tool's command. Any other route never passes through it, and a text reader cannot follow a script or a variable. CLAUDE.md said no git hook could help, because a hook on HEAD runs after the tree is rewritten. That is true of hooks. It is not true of `core.fsmonitor`: git starts that program while it refreshes the index, which `switch`, `checkout`, `reset --hard` and `stash` do before they touch a file.

**The fix.** `operations/ops-mac/ca-shared-clone-guard` is that program. It is set in the shared clone's own `config.worktree` and nowhere else. When the git that started it is about to move the clone or drop edits, it says so and ends that git, which removes its own lock. A new branch on the commit already checked out changes no file, so git does not ask; `.husky/reference-transaction` refuses that one, where a refusal is clean.

**What still passes.** `git merge --ff-only origin/main` and `git pull --ff-only` (how the clone is updated; its reflog shows nothing else since December 27), `git switch main`, file checkouts, `reset` without `--hard`, `git worktree add`, and everything in a linked worktree. The scheduled janitor and git maintenance already run with fsmonitor forced off and never move this clone. A deliberate repair writes `git -c core.fsmonitor=false reset --hard ...` after the inventory in CLAUDE.md 10.87 rule 2.

**What stops it returning.** `tests/git-itself-keeps-the-shared-clone-on-main.law.test.ts` runs real git on a throwaway clone, compares tree, index, HEAD, stash list and lock before and after each refused command, and drives it through `cd`, `-C`, a variable and a script. `install-mac-housekeeping.sh` installs the guard with the Mac's other housekeeping.

**Limits.** It is a seatbelt for accidents. `git -c core.fsmonitor=false` passes on purpose, and a git command that names files with spaces is read word by word, which can only let it pass.
