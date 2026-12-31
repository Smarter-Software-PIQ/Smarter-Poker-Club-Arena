#!/usr/bin/env bash
# REFUSE A BRANCH SWITCH IN THE SHARED CLONE, BEFORE GIT RUNS (2026-12-30).
#
# A Claude Code PreToolUse hook (.claude/settings.json, matcher Bash). Why it is
# not a git hook, and the rule itself: shared-clone-switch.mjs beside this file.
# Exit 2 blocks the call and tells the agent why. Anything it cannot read passes,
# and a call that names neither switch nor checkout never starts node.
set -u
input=$(cat)
case "$input" in *switch* | *checkout*) ;; *) exit 0 ;; esac
PATH="$PATH:/opt/homebrew/bin:/usr/local/bin"
command -v node >/dev/null 2>&1 || exit 0
here=$(cd "$(dirname "$0")" && pwd)
printf '%s' "$input" | node --input-type=module -e '
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
try {
  const { sharedCloneSwitch, refusal } = await import(pathToFileURL(process.argv[1]).href);
  const call = JSON.parse(readFileSync(0, "utf8"));
  const hit = sharedCloneSwitch(call.tool_input?.command ?? "", call.cwd || process.cwd());
  if (hit) {
    console.error(refusal(hit));
    process.exitCode = 2;
  }
} catch {
  // Unreadable call or missing module: never block unrelated work.
}
' "$here/shared-clone-switch.mjs"
