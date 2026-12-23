# tests/an-agent-cannot-pop-the-shared-stash.law.test.ts

Every worktree of the shared clone shares one stash list; on 2026-12-18 two agents popped another lane's stash@{0} into their own trees. A Claude Code PreToolUse hook on Bash (scripts/agent-hooks/refuse-git-stash.sh, wired in .claude/settings.json) refuses every `git stash` but `list` and `show`, with or without git's global options and inside compound commands, before git runs; anything it cannot read passes.
