#!/usr/bin/env bash
# HORSE OPTION PREFLIGHT, the shell entry (2026-12-11): runs scripts/ops/horse-option-preflight.mjs gently and in
# the environment the pre-push hook needs on the Mac. It changes nothing; read docs/ops/horse-option-preflight.md.
#
#   scripts/ops/horse-option-preflight.sh <option> [--base origin/main] [any flag of the .mjs]
#
# - nice -n 10: the targeted laws run beside other lanes' replays on one Mac.
# - GNU coreutils first on PATH on macOS when Homebrew has them (the security-headers law uses chown --reference).
# - an 8 GB heap for node, as for agent-push.sh.
set -euo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
if [ "$(uname -s)" = Darwin ]; then
  for d in /opt/homebrew/opt/coreutils/libexec/gnubin /usr/local/opt/coreutils/libexec/gnubin; do
    if [ -d "$d" ]; then PATH="$d:$PATH"; break; fi
  done
  case ":$PATH:" in *:/opt/homebrew/bin:*) ;; *) [ -d /opt/homebrew/bin ] && PATH="$PATH:/opt/homebrew/bin" ;; esac
  export PATH
fi
export NODE_OPTIONS="${NODE_OPTIONS:-} --max-old-space-size=8192"
exec nice -n 10 node "$HERE/horse-option-preflight.mjs" "$@"
