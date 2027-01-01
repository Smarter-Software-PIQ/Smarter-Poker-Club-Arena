#!/bin/bash
# save-agent-work.sh: keep a copy of uncommitted agent work off the external drives.
#
# WHY. The Mac's two external SSDs hold every agent worktree and both have dropped
# off the bus many times since November 27, 2026. A COMMIT already survives that: a
# linked worktree's objects and refs live in the shared clone's .git, which is on
# the internal disk. Uncommitted files do not. This writes them there the way a
# commit would, without touching the worktree, its index, HEAD, its branch or the
# stash list: a temporary index, write-tree, commit-tree, and one ref per worktree,
# refs/agent-saves/<worktree id>. Each save's parent is the save before it.
#
# NEVER PUSHED, ON PURPOSE. The repository is PUBLIC and this is unreviewed work,
# untracked files included. The credential scan knows key shapes; it does not know a
# player's name, a hand history or a database reply. So nothing here contacts a remote.
# No branch, no pull request and no workflow can come from it.
#
# BOUNDED. Telling what changed costs one stat per tracked file: 8 to 12 seconds or
# more for a tree of 91,000 files on these drives while agents work (December 30,
# 2026). So a pass takes trees one at a time, the longest unvisited first, stops
# starting new ones after BUDGET seconds, and gives up on any git call after 60.
#
# Not saved: ignored files, .env files, files over 20 MB, nested repositories, and
# any file the repository's credential scan refuses. Restoring: docs/ops/agent-saves.md
#
#   save-agent-work.sh                 one bounded pass over recently used worktrees
#   save-agent-work.sh --tree <path>   save one worktree now
#   save-agent-work.sh --list          what is saved
set -uo pipefail
export PATH="$PATH:/opt/homebrew/bin:/usr/local/bin"
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_COMMON_DIR GIT_PREFIX
export GIT_OPTIONAL_LOCKS=0 GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.fsmonitor GIT_CONFIG_VALUE_0=false
export GIT_AUTHOR_NAME=Smarter-Poker GIT_COMMITTER_NAME=Smarter-Poker
export GIT_AUTHOR_EMAIL=254329056+Smarter-Poker@users.noreply.github.com
export GIT_COMMITTER_EMAIL=$GIT_AUTHOR_EMAIL

CLONE="${CA_CLONE:-$HOME/Documents/club-arena}"
BUDGET="${BUDGET:-90}"            # seconds in which a pass may start another tree
ACTIVE_MINUTES="${ACTIVE_MINUTES:-360}"
KEEP_DAYS="${KEEP_DAYS:-14}"
MAX_BYTES=$((20 * 1024 * 1024))
SCAN="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/../ci/live-credential-scan.mjs"

say() { printf '%s [save-agent-work] %s\n' "$(date '+%Y-%m-%d %H:%M:%S %Z')" "$*"; }
die() { say "REFUSED: $*"; exit 1; }
limited() { perl -e 'alarm shift; exec @ARGV or exit 127' 60 "$@"; }

COMMON=$(git -C "$CLONE" rev-parse --path-format=absolute --git-common-dir 2>/dev/null) || die "no clone at $CLONE"
case "$COMMON" in /Volumes/*) die "the shared .git is on an external drive ($COMMON); a save there protects nothing" ;; esac
[ -f "$SCAN" ] && command -v node >/dev/null || die "the credential scan cannot run; nothing saved"

if [ "${1:-}" = --list ]; then
  git -C "$CLONE" for-each-ref --sort=-committerdate \
    --format='%(committerdate:format-local:%Y-%m-%d %H:%M)  %(refname)  %(contents:subject)' refs/agent-saves
  exit 0
fi

STATE="$COMMON/agent-saves"
mkdir -p "$STATE" || die "cannot create $STATE"
WORK=$(mktemp -d "$STATE/.work.XXXXXX") || die "cannot create a scratch folder in $STATE"
LOCK="$STATE/.running"
trap 'rm -rf "$WORK"; [ "$(cat "$LOCK" 2>/dev/null)" = "$$" ] && rm -f "$LOCK"' EXIT
trap 'exit 1' HUP INT TERM
# One pass at a time. Creating the file under noclobber names one winner; a holder that
# no longer runs is removed and the next pass takes it. No git lock is involved.
if ! (set -C; echo $$ > "$LOCK") 2>/dev/null; then
  HOLDER=$(cat "$LOCK" 2>/dev/null)
  if [ -n "$HOLDER" ] && kill -0 "$HOLDER" 2>/dev/null; then say "pass $HOLDER is still running"; exit 0; fi
  rm -f "$LOCK"
  say "cleared a lock left by ${HOLDER:-nobody}; the next pass runs"; exit 0
fi

# usage: save_tree <registration folder in .git/worktrees>
save_tree() {
  local reg="$1" id tree ref ix head base new prev bad f size n
  id=$(basename "$reg"); ref="refs/agent-saves/$id"; ix="$WORK/index"
  tree=$(sed 's#/\.git$##' "$reg/gitdir" 2>/dev/null)
  touch "$STATE/$id"
  # An unplugged drive, or a tree git is still creating.
  [ -e "$tree/.git" ] && [ -f "$reg/index" ] || return 0
  head=$(git -C "$tree" rev-parse --verify -q HEAD) || return 0
  # -p: git finds an edit made in the second the index was written by the age of the index.
  rm -f "$ix" "$ix.lock"; cp -p "$reg/index" "$ix" || return 1

  # The two lists a commit of everything would carry, minus what must not be saved.
  GIT_INDEX_FILE="$ix" limited git -C "$tree" diff-files --name-only -z > "$WORK/names" \
    && GIT_INDEX_FILE="$ix" limited git -C "$tree" ls-files -o --exclude-standard -z >> "$WORK/names" \
    || { say "SKIPPED (slow drive or git error)  $id"; return 1; }
  : > "$WORK/take"
  while IFS= read -r -d '' f; do
    case "$f" in */) continue ;; esac                       # a nested repository
    case "${f##*/}" in .env | .env.*) continue ;; esac
    if [ -f "$tree/$f" ] && [ ! -L "$tree/$f" ]; then
      size=$(wc -c < "$tree/$f" 2>/dev/null) || continue
      [ "$size" -le "$MAX_BYTES" ] || { say "not saved (over 20 MB)  $id  $f"; continue; }
    fi
    printf '%s\0' "$f" >> "$WORK/take"
  done < "$WORK/names"
  GIT_INDEX_FILE="$ix" limited git -C "$tree" update-index --add --remove -z --stdin < "$WORK/take" \
    || { say "SKIPPED (git could not read the files)  $id"; return 1; }

  # A file the scan refuses goes back to its committed state in the save, then the
  # scan must pass. It names files and never prints a value.
  for n in 1 2; do
    bad=$(cd "$tree" && GIT_INDEX_FILE="$ix" node "$SCAN" --staged 2>&1 >/dev/null) && break
    [ "$n" = 1 ] || { say "SKIPPED (credential scan)  $id"; return 1; }
    printf '%s\n' "$bad" | sed -nE 's/^  (.+):[0-9]+  [a-z].*/\1/p' | sort -u > "$WORK/bad"
    [ -s "$WORK/bad" ] || { say "SKIPPED (credential scan did not run)  $id"; return 1; }
    while IFS= read -r f; do
      say "not saved (credential scan)  $id  $f"
      GIT_INDEX_FILE="$ix" git -C "$tree" update-index --force-remove -- "$f"
      GIT_INDEX_FILE="$ix" git -C "$tree" ls-tree -z "$head" -- "$f" \
        | GIT_INDEX_FILE="$ix" git -C "$tree" update-index -z --index-info
    done < "$WORK/bad"
  done

  new=$(GIT_INDEX_FILE="$ix" git -C "$tree" write-tree) || { say "SKIPPED (write-tree)  $id"; return 1; }
  base=$(git -C "$tree" rev-parse "$head^{tree}")
  prev=$(git -C "$CLONE" rev-parse --verify -q "$ref" || true)
  [ "$new" = "$base" ] && return 0
  [ -n "$prev" ] && [ "$new" = "$(git -C "$CLONE" rev-parse "$prev^{tree}")" ] && return 0
  # The agent's HEAD is named, not a parent: a save must never make commits look
  # reachable to .husky/reference-transaction.
  new=$(git -C "$CLONE" commit-tree "$new" ${prev:+-p "$prev"} \
    -m "base $head $(git -C "$tree" branch --show-current)" -m "worktree $tree") \
    && git -C "$CLONE" update-ref "$ref" "$new" "${prev:-}" \
    && say "saved  $ref  $(git -C "$CLONE" diff --name-only "$head" "$new" | wc -l | tr -d ' ') file(s)  $tree"
}

if [ "${1:-}" = --tree ]; then
  REG=$(git -C "${2:?--tree takes a worktree}" rev-parse --absolute-git-dir) || exit 1
  case "$REG" in "$COMMON"/worktrees/*) save_tree "$REG"; exit $? ;; *) die "$2 is not a worktree of $CLONE" ;; esac
fi

START=$SECONDS; N=0; LEFT=0
# Recently used: git wrote the tree's index or HEAD in the last ACTIVE_MINUTES.
find "$COMMON/worktrees" -mindepth 2 -maxdepth 2 \( -name index -o -name HEAD \) -mmin "-$ACTIVE_MINUTES" 2>/dev/null \
  | sed 's#/[^/]*$##' | sort -u > "$WORK/active"
while IFS= read -r R; do
  S="$STATE/$(basename "$R")"
  printf '%s\t%s\n' "$(stat -c %Y "$S" 2>/dev/null || stat -f %m "$S" 2>/dev/null || echo 0)" "$R"
done < "$WORK/active" | sort -n | cut -f2- > "$WORK/order"
while IFS= read -r R <&3; do
  if [ $((SECONDS - START)) -ge "$BUDGET" ]; then LEFT=$((LEFT + 1)); continue; fi
  save_tree "$R"; N=$((N + 1))
done 3< "$WORK/order"

CUTOFF=$(($(date +%s) - KEEP_DAYS * 86400))
git -C "$CLONE" for-each-ref --format='%(committerdate:unix) %(refname) %(objectname)' refs/agent-saves \
  | while read -r T REF SHA; do
      [ "$T" -lt "$CUTOFF" ] && git -C "$CLONE" update-ref -d "$REF" "$SHA" && say "expired after $KEEP_DAYS days  $REF"
    done
say "looked at $N worktree(s) in $((SECONDS - START)) s; $LEFT left for the next pass"
