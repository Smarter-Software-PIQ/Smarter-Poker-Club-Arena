#!/bin/bash
# ─────────────────────────────────────────────────────────────────────────────
# prune-stale-worktrees.sh — remove agent worktrees whose work is safely on
# origin, so stale trees stop re-fighting settled wars.
#
# Added 2026-09-01 (cost + regression audit). This machine had 381 worktrees
# of Club Arena, median ~800 commits behind main. Stale trees carry stale
# CLAUDE.md laws, and agents reading them re-revert current work — that is
# exactly how the hamburger-menu revert war (#2321/#2401/#2429/#2432)
# sustained itself for two days. They also each hold a full node_modules.
#
# A worktree is removed ONLY when ALL of these hold:
#   1. `git status --porcelain` is empty (nothing uncommitted), and
#   2. its HEAD is reachable from some remote ref (the branch was pushed —
#      the commits live on origin whatever happens to this directory), and
#   3. its last commit, and the last move of its HEAD, are older than IDLE_HOURS
#      (default 72).
#
# and nobody holds a `git worktree lock` on it. A lock is a person's "keep this";
# it is never taken off here, only counted, by reason and age (2026-12-30). The one
# exception is git's own: `git worktree add` locks a tree as "initializing" while it
# is being made, and a killed one leaves that lock for good.
#
# Anything else is REPORTED, never touched, and `git worktree remove` without
# --force is the final safety: it refuses a dirty tree even if the checks
# above were wrong. Nothing is ever deleted with rm.
#
# Usage:
#   bash scripts/prune-stale-worktrees.sh --dry-run     # report only
#   bash scripts/prune-stale-worktrees.sh               # prune
#   IDLE_HOURS=168 bash scripts/prune-stale-worktrees.sh
# ─────────────────────────────────────────────────────────────────────────────
set -euo pipefail

IDLE_HOURS="${IDLE_HOURS:-72}"
DRY_RUN=0
[ "${1:-}" = "--dry-run" ] && DRY_RUN=1

REPO_ROOT="$(git rev-parse --show-toplevel 2>/dev/null || true)"
if [ -z "$REPO_ROOT" ]; then
  # 2026-09-07. This refusal was correct and useless: it named the ONE cause it
  # was not, and stayed silent about the one it was. `core.bare` had been set
  # true on the canonical clone, so every work-tree git command there failed,
  # this script refused on every run, and 224 worktrees accumulated until the
  # disk hit 100%. Say which of the two it is.
  if [ "$(git config --local --get core.bare 2>/dev/null)" = "true" ] \
     && [ -e "$(git rev-parse --git-dir 2>/dev/null)/../package.json" ]; then
    cat >&2 <<'BARE'
This clone has core.bare=true but a working tree on disk beside it, so every
git command that needs files refuses here - including this script, which is
why nothing has been pruned. Nothing is damaged; the flag is simply wrong:

    git -C "$(pwd)" config --local core.bare false

Then run this script again.
BARE
    exit 1
  fi
  echo "Run from inside the canonical clone (e.g. ~/Documents/club-arena)." >&2
  exit 1
fi
cd "$REPO_ROOT"

# EVERY REMOVAL IS CHECKED BY THE GUARD FIRST (2026-12-08). Clean, pushed and
# idle says nothing about whether a service runs from the tree, a symlink in
# ~/.config points into it, or a process has its cwd there (the Counselors
# terminal server's folder was deleted on 2026-12-07 for exactly that reason).
# Every tree this pass would remove is asked about in ONE call to
# operations/ops-mac/guarded-delete.py --check; only the trees it answers CLEAR
# for are removed (by git), and every refusal is logged with its reason.
# Without the helper nothing is removed (fail closed).
GUARDED_DELETE="${GUARDED_DELETE:-$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/../operations/ops-mac/guarded-delete.py}"
GUARD_LOG="${GUARDED_DELETE_LOG:-$HOME/Library/Logs/smarter-guarded-delete.log}"
# The safe pruner beside this script (never "$REPO_ROOT/scripts/ops/...", see the end of this file). It also
# answers whether a tree carries a keep marker, so it is resolved before the loop.
SAFE_PRUNE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/ops/safe-worktree-prune.mjs"
# Never start a long-lived fsmonitor daemon in a tree this pass only looks at.
export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.fsmonitor GIT_CONFIG_VALUE_0=false
CANDIDATES=$(mktemp "${TMPDIR:-/tmp}/prune-candidates.XXXXXX")
trap 'unlink "$CANDIDATES" 2>/dev/null; unlink "$CANDIDATES.out" 2>/dev/null; true' EXIT

NOW=$(date +%s)
CUTOFF=$(( NOW - IDLE_HOURS * 3600 ))
REMOVED=0; KEPT_ACTIVE=0; KEPT_UNPUSHED=0; KEPT_DIRTY=0; KEPT_LOCKED=0

git fetch -q origin || echo "warn: fetch failed; using last-known remote refs" >&2

# The ref squashed work lands on. If it cannot be resolved we must NOT fall
# through to pruning on a bad comparison, so the squash-aware path is disabled
# and every unmatched worktree takes the loud KEEP instead.
UPSTREAM_REF="origin/main"
if ! git rev-parse --verify -q "$UPSTREAM_REF" >/dev/null; then
  echo "warn: $UPSTREAM_REF is unresolvable; keeping every unmatched worktree" >&2
  UPSTREAM_REF=""
fi

# Every linked worktree (skips the main clone itself, which has no "worktree"
# prefix ambiguity: the first block is the main clone).
MAIN_WT="$(git rev-parse --path-format=absolute --git-common-dir | sed 's|/\.git$||')"
COMMON="$(git rev-parse --path-format=absolute --git-common-dir)"

# Trees whose `git worktree add` died more than IDLE_HOURS ago: still "initializing".
STALE_INIT=""
for LOCKED in "$COMMON"/worktrees/*/locked; do
  [ -f "$LOCKED" ] && [ "$(cat "$LOCKED")" = initializing ] || continue
  [ -n "$(find "$LOCKED" -mmin +$((IDLE_HOURS * 60)) 2>/dev/null)" ] || continue
  WT=$(sed 's#/\.git$##' "${LOCKED%/locked}/gitdir" 2>/dev/null) || continue
  STALE_INIT="$STALE_INIT|$WT|"
  # No folder left: take git's lock off and let the safe pruner below judge it (it
  # keeps a registration whose drive is not mounted).
  [ -e "$WT" ] || [ "$DRY_RUN" = 1 ] || git worktree unlock "$WT" 2>/dev/null || true
done

# CHEAP QUESTIONS FIRST, THE DISK LAST (2026-12-30). `git status` reads every file of
# a tree, minutes each on the external drives while agents work. It used to be asked
# first, of every tree: that evening a pass spent over 14 minutes on ONE tree, and 423
# of the 575 trees were locked, so git would have refused to remove them whatever the
# answer was. Lock, age and "is it on origin" are read from the shared .git. Only a
# tree that passes all three is worth a status, and a status that takes over ten
# minutes keeps the tree.
while IFS=$'\t' read -r WT LOCK; do
  [ "$WT" = "$MAIN_WT" ] && continue
  [ -d "$WT" ] || continue

  if [ "$LOCK" != "-" ]; then
    case "$STALE_INIT" in
      *"|$WT|"*) ;;
      *) echo "KEEP  (locked)    $WT   <- $LOCK"
         KEPT_LOCKED=$((KEPT_LOCKED+1)); continue ;;
    esac
  fi

  # 3. Recent work: keep. (Checked before the remote test — cheap first.)
  # A tree made today on an old commit is recent too: ask when its HEAD last moved.
  LAST=$(git -C "$WT" log -1 --format=%ct 2>/dev/null || echo 0)
  MOVED="$(git -C "$WT" rev-parse --absolute-git-dir 2>/dev/null)/logs/HEAD" || MOVED=""
  # GNU first: GNU's `stat -f` prints other things and fails, BSD's `stat -c` prints nothing.
  MOVED=$(stat -c %Y "$MOVED" 2>/dev/null || stat -f %m "$MOVED" 2>/dev/null || echo 0)
  case "$MOVED" in '' | *[!0-9]*) MOVED=0 ;; esac
  [ "$MOVED" -gt "$LAST" ] && LAST=$MOVED
  if [ "$LAST" -gt "$CUTOFF" ]; then
    echo "KEEP  (active)    $WT"
    KEPT_ACTIVE=$((KEPT_ACTIVE+1)); continue
  fi

  # 2. Is this work safely on origin?
  #
  # THE FAST PATH: HEAD reachable from a remote ref. Correct, but it only ever
  # answers "yes" for a branch that was merged with a MERGE COMMIT.
  #
  # THIS REPO SQUASH-MERGES. A squash lands the CONTENT on main under a brand
  # new SHA, and the branch's own commits are never ancestors of main, so
  # `branch -r --contains` is empty forever for work that shipped weeks ago.
  # Every one of those worktrees was therefore filed "unpushed!" and kept for
  # good. Measured 2026-09-02: of 62 worktrees this check called unpushed,
  # 54 were already upstream in full and only 8 held anything new. That is
  # the whole reason the worktree count only ever grows, and why this machine
  # reached 92% full with ~110 GB of duplicated node_modules.
  #
  # THE SLOW PATH, only when the fast one says no: `git cherry` compares
  # PATCH IDs rather than SHAs, so it recognises a squashed commit by its
  # content. It prints '-' for a commit that already has an equivalent
  # upstream and '+' for one that does not. Zero '+' lines means every commit
  # here is already on main under another SHA - safe to prune.
  #
  # This can only ever move a worktree from KEEP to PRUNE when git itself says
  # the content is upstream. A branch with even one genuinely new commit still
  # takes the loud KEEP below, and `git worktree remove` without --force
  # remains the final refusal.
  if [ -z "$(git -C "$WT" branch -r --contains HEAD 2>/dev/null | head -1)" ]; then
    if [ -z "$UPSTREAM_REF" ]; then
      echo "KEEP  (unpushed!) $WT   <- push this branch or it exists only here"
      KEPT_UNPUSHED=$((KEPT_UNPUSHED+1)); continue
    fi
    # ONE SQUASH OF MANY COMMITS (2026-12-30). A patch ID belongs to one commit. A
    # branch of two or more lands as one commit whose patch is none of theirs, so
    # cherry called every one of those branches unpushed: 108 of the 328 heads it was
    # asked about on 2026-12-30. So the branch is also asked about as the ONE commit
    # its squash would be (same tree, on the merge base; the object belongs to no ref).
    # cherry that cannot answer prints nothing, which must not read as "no new commit".
    CHERRY="$(git -C "$WT" cherry "$UPSTREAM_REF" HEAD 2>/dev/null || echo '+ unknown')"
    if printf '%s' "$CHERRY" | grep -q '^+'; then
      BASE_SHA="$(git -C "$WT" merge-base "$UPSTREAM_REF" HEAD 2>/dev/null || true)"
      if [ -n "$BASE_SHA" ] && AS_ONE="$(git -C "$WT" -c user.name=prune -c user.email=prune@invalid \
          commit-tree 'HEAD^{tree}' -p "$BASE_SHA" -m squash 2>/dev/null)"; then
        case "$(git -C "$WT" cherry "$UPSTREAM_REF" "$AS_ONE" 2>/dev/null || true)" in "- "*) CHERRY="" ;; esac
      fi
    fi
    NEW_COMMITS="$(printf '%s' "$CHERRY" | grep -c '^+' || true)"
    NEW_COMMITS="${NEW_COMMITS:-0}"
    if ! [ "$NEW_COMMITS" -eq 0 ] 2>/dev/null; then
      echo "KEEP  (unpushed!) $WT   <- ${NEW_COMMITS} commit(s) exist only here; push this branch"
      KEPT_UNPUSHED=$((KEPT_UNPUSHED+1)); continue
    fi
    echo "SQUASHED          $WT   <- content already on ${UPSTREAM_REF} under another sha"
  fi

  # KEEP MARKER (2026-12-18): clean, pushed and idle is also exactly how a tree pinned for a later grade
  # looks. A fresh keep marker on its registration keeps it; only exit 3 means "no marker", and a helper
  # that is missing or cannot tell keeps the tree (fail closed).
  node "$SAFE_PRUNE" --is-kept "$WT" >/dev/null 2>&1 && MARK=0 || MARK=$?
  if [ "$MARK" != 3 ]; then
    echo "KEEP  (marker)    $WT"
    KEPT_ACTIVE=$((KEPT_ACTIVE+1)); continue
  fi

  # 1. Uncommitted work: keep, and say so. Asked last (see above), and a status that
  # fails or does not finish is not a clean one.
  if ! DIRT="$(perl -e 'alarm 600; exec @ARGV' git -C "$WT" status --porcelain 2>/dev/null)"; then
    echo "KEEP  (unread)    $WT   <- git status failed or took over 10 minutes"
    KEPT_DIRTY=$((KEPT_DIRTY+1)); continue
  fi
  if [ -n "$DIRT" ]; then
    echo "KEEP  (dirty)     $WT"
    KEPT_DIRTY=$((KEPT_DIRTY+1)); continue
  fi

  if [ "$DRY_RUN" = "1" ]; then
    echo "PRUNE (dry-run)   $WT"
    REMOVED=$((REMOVED+1))
  else
    printf '%s\n' "$WT" >> "$CANDIDATES"
  fi
done < <(git worktree list --porcelain | awk '
  /^worktree /{ if (p != "") print p "\t" l; p = substr($0, 10); l = "-" }
  /^locked/{ l = substr($0, 8); if (l == "") l = "no reason given" }
  END{ if (p != "") print p "\t" l }')

if [ "$DRY_RUN" != "1" ] && [ -s "$CANDIDATES" ]; then
  if [ ! -f "$GUARDED_DELETE" ] || ! command -v python3 >/dev/null 2>&1; then
    while IFS= read -r WT; do
      echo "KEEP  (no guard)  $WT   <- $GUARDED_DELETE is missing; nothing removed"
    done < "$CANDIDATES"
  else
    python3 "$GUARDED_DELETE" --check --allow-worktree --log "$GUARD_LOG" \
      --from-file "$CANDIDATES" > "$CANDIDATES.out" 2>/dev/null || true
    while IFS= read -r LINE; do
      case "$LINE" in
        "CLEAR "*)
          WT=${LINE#CLEAR }
          WT=${WT%%: already absent}
          case "$STALE_INIT" in *"|$WT|"*) git worktree unlock "$WT" 2>/dev/null || true ;; esac
          if git worktree remove "$WT" 2>/dev/null; then
            echo "PRUNED            $WT"
            REMOVED=$((REMOVED+1))
          else
            echo "KEEP  (refused)   $WT   <- git refused; inspect by hand"
          fi ;;
        "REFUSED "*) echo "KEEP  (guarded)   ${LINE#REFUSED }" ;;
      esac
    done < "$CANDIDATES.out"
  fi
fi

# 2026-11-24: never a bare prune. A worktree on a drive that is not mounted looks
# exactly like a deleted one, and on 2026-11-22 a prune during a 30-minute SSD1
# drop deleted the registrations of every tree on that drive. The helper keeps
# every registration whose drive is not mounted, and a dry run prunes nothing
# (it used to prune for real). `|| true`: a refused prune is reported by the
# helper and must not fail a run whose removals above already succeeded.
#
# 2026-11-26: the helper is the one beside this script, never
# "$REPO_ROOT/scripts/ops/...": the janitor runs this file (from origin/main)
# against clones that have no such helper or an old checkout of it. Missing
# helper: nothing is pruned, and it says so.
if [ ! -f "$SAFE_PRUNE" ]; then
  echo "PRUNE REFUSED: $SAFE_PRUNE is missing; registrations left untouched (fail closed)"
elif [ "$DRY_RUN" = "1" ]; then
  node "$SAFE_PRUNE" --repo "$REPO_ROOT" --dry-run || true
else
  node "$SAFE_PRUNE" --repo "$REPO_ROOT" || true
fi
echo "---"
echo "idle>${IDLE_HOURS}h+pushed+clean: ${REMOVED} pruned$( [ "$DRY_RUN" = "1" ] && echo ' (dry run)') | kept: ${KEPT_ACTIVE} active, ${KEPT_DIRTY} dirty, ${KEPT_UNPUSHED} unpushed, ${KEPT_LOCKED} locked"
if [ "$KEPT_LOCKED" -gt 0 ]; then
  # A lock never expires, so this is where finished trees pile up. A keep marker does:
  # node scripts/ops/safe-worktree-prune.mjs --mark-keep <tree> --until <day> --reason <why>
  echo "locked> 14 days ago or more: $(find "$COMMON"/worktrees/*/locked -mtime +13 2>/dev/null | wc -l | tr -d ' ') of ${KEPT_LOCKED}. Whoever wrote a lock takes it off: git worktree unlock <tree>"
fi
