#!/bin/bash
# Installs ca-shared-clone-guard and switches it on in the shared clone only
# (its own config.worktree; every other clone and worktree is left alone).
#   usage: operations/ops-mac/install-shared-clone-guard.sh [shared clone]
set -euo pipefail
SRC=$(cd "$(dirname "$0")" && pwd)
CLONE=${1:-$HOME/Documents/club-arena}
[ -d "$CLONE/.git" ] || { echo "no clone at $CLONE; nothing installed" >&2; exit 1; }
# Without this, --worktree writes the config every worktree shares.
[ "$(git -C "$CLONE" config --type=bool extensions.worktreeConfig || true)" = true ] ||
  { echo "$CLONE has no per-worktree config; nothing installed" >&2; exit 1; }
mkdir -p "$HOME/bin"
# Git starts it through a shell, so its path may hold no space.
case "$HOME" in *[[:space:]]*) echo "the home folder has a space in it; nothing installed" >&2; exit 1 ;; esac
GUARD=$HOME/bin/ca-shared-clone-guard
cp "$SRC/ca-shared-clone-guard" "$GUARD.new.$$" && chmod 755 "$GUARD.new.$$" && mv -f "$GUARD.new.$$" "$GUARD"
git -C "$CLONE" config --worktree core.fsmonitor "$GUARD"
echo "$CLONE: guarded by $(git -C "$CLONE" config --worktree --get core.fsmonitor)"
