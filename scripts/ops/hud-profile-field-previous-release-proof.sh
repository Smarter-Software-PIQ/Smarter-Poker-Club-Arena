#!/bin/bash
# Proves on ANOTHER release's real engine code that a lifetime profile carrying a field that release does not know
# is loaded (never read as an empty player), counted into and saved with the field unchanged.
#
#   bash scripts/ops/hud-profile-field-previous-release-proof.sh --release <commit> --scratch <dir> [--plan]
#
# Makes a detached git worktree of <commit> under <dir> (removed afterwards), links this tree's node_modules into it
# and runs server/scripts/shown-jam-tiers/unknown-field-probe.mts against its OpponentHudStore and
# OpponentHudProfile. Reads no database and writes nothing outside <dir>. Exit 0 = every shape of the field passed.
set -euo pipefail
REL=""; SCRATCH=""; PLAN=0
while [ $# -gt 0 ]; do
  case "$1" in
    --release) REL="${2:-}"; shift 2 ;;
    --scratch) SCRATCH="${2:-}"; shift 2 ;;
    --plan) PLAN=1; shift ;;
    *) echo "hud-profile-field-previous-release-proof: unknown argument $1" >&2; exit 2 ;;
  esac
done
[ -n "$REL" ] && [ -n "$SCRATCH" ] || { echo "usage: $0 --release <commit> --scratch <dir> [--plan]" >&2; exit 2; }
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
SHA="$(git -C "$ROOT" rev-parse --verify --quiet "$REL^{commit}")" || { echo "not a commit here: $REL" >&2; exit 2; }
TREE="$SCRATCH/release-$SHA"
if [ "$PLAN" = 1 ]; then
  echo "PLAN: worktree of $SHA at $TREE; link $ROOT/node_modules and $ROOT/server/node_modules; run the probe; remove the worktree"
  exit 0
fi
[ -d "$ROOT/server/node_modules" ] || { echo "run npm ci in $ROOT/server first" >&2; exit 2; }
mkdir -p "$SCRATCH"
git -C "$ROOT" worktree add --quiet --detach "$TREE" "$SHA"
cleanup() { rm -f "$TREE/node_modules" "$TREE/server/node_modules"; git -C "$ROOT" worktree remove --force "$TREE" >/dev/null 2>&1 || true; }
trap cleanup EXIT
ln -s "$ROOT/node_modules" "$TREE/node_modules"
ln -s "$ROOT/server/node_modules" "$TREE/server/node_modules"
echo "release $SHA: $(git -C "$ROOT" log -1 --format=%s "$SHA" | cut -c1-90)"
cd "$ROOT/server"
npx tsx scripts/shown-jam-tiers/unknown-field-probe.mts "$TREE"
