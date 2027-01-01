#!/usr/bin/env bash
# WHAT IS ABOUT TO STOP EVERY AGENT ON THIS MACHINE.
#
# 2026-09-07: the Mac reached 100% of a 926 GiB disk with 224 registered
# worktrees. The symptom was not "disk full" - it was vitest dying with
# "No space left on device" mid-run, git behaving strangely, and a push hook
# failing for a reason that had nothing to do with the diff.
#
# Nothing in CI can see this: the worktrees are on the Mac and the runners are
# not. So the reader has to be the person pushing, which is every agent, on
# every push. This WARNS and never blocks - a full disk is bad, a hook that
# refuses to let you save your work because the disk is nearly full is worse.
#
# IT SAID NOTHING FOR FIVE DAYS (2027-01-01). The pre-push rewrite of 2026-12-27
# (#14771) took out the only line that ran this file. From December 31 new trees
# of 1.7 to 2.1 GiB each went to ~/ca-agent-trees on the boot disk, which fell
# from 117 to 27 GiB free in about a day, and no push said so. The call is back and
# tests/worktree-pressure-measures-the-worktree-disk.law.test.ts runs the hook.
#
# IT SPEAKS ONLY WHEN SOMETHING IS WRONG. It used to speak on every push above
# 150 registered trees; there were 643, so it could never be quiet, and a
# warning that is always there is not read. The count that matters is trees on
# the boot disk, where the storage rule allows none.
set -uo pipefail

# One floor per kind of disk. A tree is about 2 GiB and agents make dozens a
# day, so 25 GiB is hours. The boot disk also holds macOS, its swap and every
# app, and had not been under 100 GiB in the month before December 31.
FREE_GIB_FLOOR="${WORKTREE_FREE_GIB_FLOOR:-25}"
BOOT_GIB_FLOOR="${WORKTREE_BOOT_FREE_GIB_FLOOR:-100}"

# THE DISKS THE WORKTREES ARE REALLY ON (2026-09-19): one answer about $HOME
# hid a full SSD. One df call for every tree and $HOME (it was one call per
# tree, 5.6 seconds for 643), deduped by the mount df names. Mount names here
# hold spaces ("/Volumes/SmarterWork 1"). Prints "<free GiB>\t<trees>\t<mount>"
# per disk; the disk holding $HOME is first and $HOME is not counted as a tree.
disks() {
  {
    printf '%s\0' "$HOME"
    git worktree list --porcelain 2>/dev/null | sed -n 's/^worktree //p' |
      while IFS= read -r wt; do [ -d "$wt" ] && printf '%s\0' "$wt"; done
  } | xargs -0 df -Pk 2>/dev/null | awk '
    $1 == "Filesystem" || $4 !~ /^[0-9]+$/ { next }
    {
      m = $6; for (i = 7; i <= NF; i++) m = m " " $i
      if (!(m in free)) { free[m] = int($4 / 1048576); order[++n] = m; trees[m] = 0 }
      if (seen++) trees[m]++
    }
    END { for (i = 1; i <= n; i++) printf "%d\t%d\t%s\n", free[order[i]], trees[order[i]], order[i] }'
}

DISKS="$(disks)"
# "Could not tell" is its own outcome and is never reported as healthy.
if [ -z "$DISKS" ]; then
  echo "[worktree-pressure] could not read free space or the worktree list; not judging." >&2
  exit 0
fi

BOOT="$(printf '%s\n' "$DISKS" | head -1 | cut -f3)"
LOW=""; BOOT_LOW=0
while IFS=$'\t' read -r free trees mount; do
  floor="$FREE_GIB_FLOOR"; [ "$mount" = "$BOOT" ] && floor="$BOOT_GIB_FLOOR"
  [ "$free" -lt "$floor" ] || continue
  [ "$mount" = "$BOOT" ] && BOOT_LOW=1
  LOW="${LOW}[worktree-pressure] ${free} GiB free on ${mount} (floor ${floor}), ${trees} worktrees on it.
"
done <<< "$DISKS"

# WHERE THIS TREE LIVES (2026-09-29). Asked of df, not of the path: a folder
# under /Volumes can be a stand-in on the boot disk (docs/agent-policy/OWNER-POLICY.md).
THIS_TREE="$(git rev-parse --show-toplevel 2>/dev/null || true)"
if [ -n "$THIS_TREE" ] && [ -d /Volumes/SmarterWork/agent-work ] &&
  [ "$(df -Pk "$THIS_TREE" 2>/dev/null | awk 'NR == 2 { m = $6; for (i = 7; i <= NF; i++) m = m " " $i; print m }')" = "$BOOT" ]; then
  echo "[worktree-pressure] this tree is on the boot disk ($THIS_TREE). Make the next one with scripts/agent-workspace.sh, which puts it on an external drive." >&2
fi

[ -n "$LOW" ] || exit 0
printf '%s' "$LOW" >&2
cat >&2 <<'MSG'
  A full disk does not announce itself: it arrives as a test runner that cannot
  write a temp file, or a git command that fails for no reason you can see.

    bash scripts/prune-stale-worktrees.sh --dry-run   # clean, pushed, idle 72h
    bash scripts/agent-tree-janitor.sh                # build folders in idle trees, and
                                                      # trees git has lost track of
  Finished with a tree of your own? git worktree remove <path>
MSG
if [ "$BOOT_LOW" = 1 ]; then
  cat >&2 <<'MSG'
  Make no new tree on the boot disk. A tree idle three days moves to an external
  drive, copied and verified first: ~/Documents/ssd-tools/ssd-move.sh --dry-run <tree> <folder on that drive>
MSG
fi
exit 0
