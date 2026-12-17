#!/usr/bin/env bash
# HORSE FLAG-OFF CHECK: does <head-ref> change any Horse decision that <base-ref> makes, with the option switches
# exactly as they are in production?
#
#   scripts/ops/horse-flag-off-check.sh <base-ref> <head-ref> --scratch <dir on the external SSD>
#        [--set quick|full] [--options <file>] [--variant +option=on]... [--memory some|off|all]
#        [--node-modules <installed server/node_modules>] [--json <report.json>] [--keep]
#
# What it does: makes two throwaway worktrees (base, head) in its own new folder under --scratch, generates the
# seeded decision states on the head build, runs them through HorseLogic.decide on both builds with the production
# switch snapshot (docs/horse-option-switch-state.json of THIS checkout), and compares every decision.
#
# Prints "0 differences" (exit 0) or the differing decisions grouped by receipt (exit 1). Exit 3 (UNKNOWN): it
# could not run, or the two replays cannot be compared; that is never a pass AND never a difference. The last line
# on stdout is always "HORSE-FLAG-OFF VERDICT=CLEAN|DIFFERENCES|UNKNOWN exit=<n> ...", and --json always gets a
# "verdict" field, so a caller never has to guess from a missing file or a bare exit code.
#
# It reads nothing from production and writes nothing outside its own folder under --scratch, which it removes
# when it ends (with both worktrees) unless --keep is given. --scratch must be on an external volume, never the
# boot drive (owner direction, September 29, 2026). It is NOT a required check and proves less than it sounds like:
# read "What this does not cover" in docs/ops/horse-flag-off-check.md before quoting a 0.
set -uo pipefail

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
REPO=$(cd "$SCRIPT_DIR/../.." && pwd)
TOOL="$SCRIPT_DIR/horse-decision-crossbuild-replay.mjs"

say() { printf '[horse-flag-off-check] %s\n' "$*" >&2; }
usage() { sed -n '2,21p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//' >&2; }

# THREE ANSWERS, NEVER TWO (2026-12-17, harden21; CLAUDE.md 10.86 rule 1). A refusal used to exit 2 with one
# stderr line and no report, and a lane grader that read "exit is not 0" as a failed bar recorded a missing scratch
# folder as a behaviour change (prize2 bar B1a, 2026-12-17: "scratch dir .../prize2/tmp/fo does not exist"). Every
# way this script can fail to answer now goes through unknown(): exit 3, a VERDICT=UNKNOWN line on stdout naming
# the reason, and the same verdict in --json. Pinned by tests/unit/horseDecisionCrossbuildReplay.test.ts.
EXIT_UNKNOWN=3
JSON=""
verdict_json() { # verdict exit reason [merge]: write (or, with merge, add to the diff's own report) the verdict
  [ -n "$JSON" ] || return 0
  node -e '
    const fs = require("fs"); const [f, verdict, code, reason, merge] = process.argv.slice(1);
    let o = {};
    if (merge === "merge") { try { o = JSON.parse(fs.readFileSync(f, "utf8")); } catch { o = {}; } }
    Object.assign(o, { verdict, ran: verdict !== "UNKNOWN", exit: Number(code), reason: reason || null });
    if (verdict === "UNKNOWN") o.differences = null;
    fs.writeFileSync(f, JSON.stringify(o, null, 1) + "\n");
  ' "$JSON" "$1" "$2" "${3:-}" "${4:-}" 2>/dev/null || say "could not write the verdict to $JSON"
}
unknown() { # reason [merge]
  say "UNKNOWN: $1"
  say "This is NOT a pass and NOT a difference: the flag-off check gave no answer (exit $EXIT_UNKNOWN). Fix the cause and run it again."
  printf 'HORSE-FLAG-OFF VERDICT=UNKNOWN exit=%s reason=%s\n' "$EXIT_UNKNOWN" "$1"
  verdict_json UNKNOWN "$EXIT_UNKNOWN" "$1" "${2:-}"
  exit "$EXIT_UNKNOWN"
}

BASE_REF=""; HEAD_REF=""; SCRATCH="${HORSE_FLAG_OFF_SCRATCH:-}"; SET="quick"; OPTIONS=""; MEMORY=""; NODE_MODULES=""; JSON=""; KEEP=no
VARIANTS=()
while [ $# -gt 0 ]; do
  case "$1" in
    -h|--help) usage; exit 0 ;;
    --scratch) SCRATCH="${2:-}"; shift 2 ;;
    --set) SET="${2:-}"; shift 2 ;;
    --options) OPTIONS="${2:-}"; shift 2 ;;
    --variant) VARIANTS+=("${2:-}"); shift 2 ;;
    --memory) MEMORY="${2:-}"; shift 2 ;;
    --node-modules) NODE_MODULES="${2:-}"; shift 2 ;;
    --json) JSON="${2:-}"; shift 2 ;;
    --keep) KEEP=yes; shift ;;
    --*) usage; unknown "usage: unknown option $1" ;;
    *) if [ -z "$BASE_REF" ]; then BASE_REF="$1"; elif [ -z "$HEAD_REF" ]; then HEAD_REF="$1"; else usage; unknown "usage: unexpected argument $1"; fi; shift ;;
  esac
done
if [ -z "$BASE_REF" ] || [ -z "$HEAD_REF" ]; then usage; unknown "usage: give <base-ref> <head-ref>"; fi
if [ -z "$SCRATCH" ]; then unknown "REFUSING: give --scratch <dir on the external SSD> (or HORSE_FLAG_OFF_SCRATCH). No default: it never guesses a place on the boot drive."; fi
if [ ! -d "$SCRATCH" ] || [ ! -w "$SCRATCH" ]; then unknown "REFUSING: scratch dir $SCRATCH does not exist or is not writable"; fi
SCRATCH=$(cd "$SCRATCH" && pwd -P)

# NEVER THE BOOT DRIVE. On macOS the scratch dir must sit on a different device from "/" and from the user's home
# (the Data volume). /Volumes/SmarterWork itself can be an internal scaffold with an external volume mounted
# inside it, so the device of the exact directory is compared, not its path. Elsewhere (a Linux runner has one
# disk) the caller's choice is taken as given.
device_of() { df -P "$1" 2>/dev/null | awk 'NR==2 {print $1}'; }
if [ "$(uname -s)" = "Darwin" ]; then
  SCRATCH_DEV=$(device_of "$SCRATCH")
  if [ -z "$SCRATCH_DEV" ] || [ "$SCRATCH_DEV" = "$(device_of /)" ] || [ "$SCRATCH_DEV" = "$(device_of "$HOME")" ]; then
    unknown "REFUSING: $SCRATCH is on the boot drive (${SCRATCH_DEV:-unknown device}). Use a directory on the external SSD."
  fi
fi

BASE_SHA=$(git -C "$REPO" rev-parse --verify "${BASE_REF}^{commit}" 2>/dev/null) || unknown "REFUSING: base ref $BASE_REF is not a commit here"
HEAD_SHA=$(git -C "$REPO" rev-parse --verify "${HEAD_REF}^{commit}" 2>/dev/null) || unknown "REFUSING: head ref $HEAD_REF is not a commit here"
[ -n "$OPTIONS" ] || OPTIONS="$REPO/docs/horse-option-switch-state.json"
[ -f "$OPTIONS" ] || unknown "REFUSING: options file $OPTIONS not found"
[ -n "$NODE_MODULES" ] || NODE_MODULES="$REPO/server/node_modules"
[ -d "$NODE_MODULES/tsx" ] || unknown "REFUSING: $NODE_MODULES has no tsx. Give --node-modules <an installed server/node_modules>."
NODE_MODULES=$(cd "$NODE_MODULES" && pwd -P)

# Both builds run on clones of ONE installed node_modules. Say so when a lockfile says they should not.
LOCK_HERE=$(git -C "$REPO" rev-parse "HEAD:server/package-lock.json" 2>/dev/null || echo unknown)
for pair in "base:$BASE_SHA" "head:$HEAD_SHA"; do
  LOCK=$(git -C "$REPO" rev-parse "${pair#*:}:server/package-lock.json" 2>/dev/null || echo missing)
  [ "$LOCK" = "$LOCK_HERE" ] || say "WARNING: the ${pair%%:*} build's server/package-lock.json differs from this checkout's; both builds still run on $NODE_MODULES"
done

RUN=$(mktemp -d "$SCRATCH/horse-flag-off.XXXXXXXX") || unknown "REFUSING: could not create a folder under $SCRATCH"
ADDED=()
cleanup() {
  if [ "$KEEP" = yes ]; then say "kept $RUN (remove its worktrees with: git -C $REPO worktree remove --force <dir>)"; return; fi
  for wt in ${ADDED[@]+"${ADDED[@]}"}; do git -C "$REPO" worktree remove --force "$wt" >/dev/null 2>&1 || say "could not remove worktree $wt"; done
  # only this run's own folder, made by mktemp above
  case "$RUN" in "$SCRATCH"/horse-flag-off.*) rm -rf "$RUN" ;; esac
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

export TMPDIR="$RUN/tmp"; mkdir -p "$TMPDIR"
for pair in "base:$BASE_SHA" "head:$HEAD_SHA"; do
  wt="$RUN/${pair%%:*}"
  git -C "$REPO" worktree add --detach "$wt" "${pair#*:}" >/dev/null 2>&1 || unknown "could not create the ${pair%%:*} worktree at ${pair#*:}"
  ADDED+=("$wt")
  # The tree owns its node_modules: a copy-on-write clone (APFS: no extra disk),
  # else a plain copy. Never a symlink: npm writes through one, so an npm ci in
  # this throwaway tree would empty the installed source (2026-11-26).
  cp -Rc "$NODE_MODULES" "$wt/server/node_modules" 2>/dev/null \
    || { rm -rf "$wt/server/node_modules"; cp -R "$NODE_MODULES" "$wt/server/node_modules"; } \
    || unknown "could not copy $NODE_MODULES into the ${pair%%:*} tree"
done

COMMON=(--options "$OPTIONS")
for v in ${VARIANTS[@]+"${VARIANTS[@]}"}; do COMMON+=(--variant "$v"); done
REPLAY=("${COMMON[@]}")
[ -z "$MEMORY" ] || REPLAY+=(--memory "$MEMORY")

say "base $BASE_SHA ($BASE_REF)"
say "head $HEAD_SHA ($HEAD_REF)"
say "node $(node --version), state set: $SET, options: $OPTIONS"
node "$TOOL" capture --build "$RUN/head" --out "$RUN/states" --set "$SET" "${COMMON[@]}" >&2 || unknown "capture failed on the head build"
node "$TOOL" replay --build "$RUN/head" --states "$RUN/states" --out "$RUN/replay-head" "${REPLAY[@]}" >&2 || unknown "replay on the head build failed"
node "$TOOL" replay --build "$RUN/base" --states "$RUN/states" --out "$RUN/replay-base" "${REPLAY[@]}" >&2 || unknown "replay on the base build failed"
DIFF=(--head "$RUN/replay-head" --base "$RUN/replay-base" --states "$RUN/states")
[ -z "$JSON" ] || DIFF+=(--json "$JSON")
node "$TOOL" diff "${DIFF[@]}"
rc=$?
case "$rc" in
  0) echo "HORSE-FLAG-OFF VERDICT=CLEAN exit=0 (0 differences)"; verdict_json CLEAN 0 "" merge; exit 0 ;;
  1) echo "HORSE-FLAG-OFF VERDICT=DIFFERENCES exit=1"; verdict_json DIFFERENCES 1 "" merge; exit 1 ;;
  *) unknown "the two replays cannot be compared (diff exit $rc)" merge ;;
esac
