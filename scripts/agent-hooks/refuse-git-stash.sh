#!/usr/bin/env bash
# REFUSE `git stash` WRITES FROM AN AGENT (2026-12-18).
#
# Every worktree of ~/Documents/club-arena shares ONE stash list (refs/stash
# lives in the common git directory). .husky/reference-transaction already
# refuses a new entry and `stash clear`, but it cannot refuse pop, apply or
# the drop of one entry among several: those rewrite the working tree or the
# stash log before any ref transaction runs. On 2026-12-18 two agents popped
# stash@{0} (another lane's 2026-11-21 PLO work) into their own trees by
# accident. This is the guard that runs BEFORE git does: a Claude Code
# PreToolUse hook (.claude/settings.json, matcher Bash) that reads the tool
# call on stdin and refuses any `git stash` that is not `list` or `show`.
# Exit 2 blocks the call and tells the agent why. Anything else passes.
set -u
input=$(cat)
cmd=$(printf '%s' "$input" | python3 -c 'import json,sys
try:
    d=json.load(sys.stdin)
except Exception:
    sys.exit(0)
ti=d.get("tool_input") or {}
print(ti.get("command") or "")' 2>/dev/null || true)
[ -n "$cmd" ] || exit 0

# Split on shell separators and look at every `git ... stash ...` segment.
verdict=$(printf '%s' "$cmd" | python3 -c 'import re,shlex,sys
cmd=sys.stdin.read()
for seg in re.split(r"(?:&&|\|\||;|\||\n|\$\(|`)", cmd):
    try:
        w=shlex.split(seg, posix=True)
    except ValueError:
        w=seg.split()
    for i,t in enumerate(w):
        if t=="git" or t.endswith("/git"):
            j=i+1
            # skip git global options such as -C <dir>, -c k=v, --no-pager
            while j < len(w) and w[j].startswith("-"):
                j += 2 if w[j] in ("-C","-c","--git-dir","--work-tree") else 1
            if j < len(w) and w[j]=="stash":
                sub = w[j+1] if j+1 < len(w) else "push"
                if sub not in ("list","show"):
                    print(sub); sys.exit(0)
print("")')
[ -n "$verdict" ] || exit 0
{
  echo "BLOCKED: \`git stash $verdict\` is refused in this repository."
  echo "Every worktree of the clone shares ONE stash list, so a pop, apply or drop"
  echo "takes another agent's work (2026-12-18: stash@{0}, the PLO lane's, was popped twice)."
  echo "Commit to your own branch in your own worktree, or copy files to your own folder."
  echo "\`git stash list\` and \`git stash show\` are allowed. CLAUDE.md 10.87 rule 5."
} >&2
exit 2
