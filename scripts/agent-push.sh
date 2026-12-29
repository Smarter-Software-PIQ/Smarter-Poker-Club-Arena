#!/usr/bin/env bash
# ONE WAY TO PUSH AN AGENT BRANCH, AND PROOF THAT IT LANDED (2026-11-05).
#
# USAGE (from your own worktree, on your own branch):
#   bash scripts/agent-push.sh [--body <file holding the pull request description>]
#   (AGENT_PUSH_PR_BODY=<file> says the same; see "WHAT GITHUB WILL REFUSE" below)
#
# WHY THIS EXISTS. Two failure modes cost agents real time on 2026-11-05:
#
#   1. SSH goes quiet, git exits 141. `.husky/pre-push` ran for minutes then (it
#      takes seconds since 2026-12-27) while SSH sat idle. After it PASSED, git died
#      with SIGPIPE (exit 141), no ref pushed and no error text. Twice.
#   2. A bare HTTPS URL is refused. `git push https://github.com/... HEAD:x`
#      gives the hook a literal URL instead of a remote, so it cannot find the
#      tracking main and stops with "[push baseline] UNKNOWN: Push destination
#      tracking main is unavailable".
#
# WHAT WORKS: keep the remote NAME (origin, so the hook resolves origin/main)
# and change only the transport, to HTTPS authenticated by `gh`. Then do not
# trust the exit code: ask the remote what the branch now points at.
#
# This helper never forces, never passes --no-verify and never skips a hook.
# The full pre-push hook runs exactly as it does for a plain `git push`.
#
# Exit codes: git's own code when fetch or push fail (141 included);
#             2 refused before pushing (shared clone, main, detached HEAD);
#             3 push reported success but the remote ref is not HEAD;
#             129/130/143 stopped by SIGHUP (or its parent going away; see
#             the detached-launch rule below), SIGINT or SIGTERM: the tree it
#             started is terminated and nothing further is pushed. A stop
#             during the push or verify phase cannot prove the remote ref did
#             not move: read it (git ls-remote) before reporting.
set -uo pipefail

REMOTE=${AGENT_PUSH_REMOTE:-origin}
SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
export AGENT_PUSH_ACTIVE=1

say() { printf '[agent-push] %s\n' "$*" >&2; }

# The pull request description, when there is one to read (the ownership check
# below reads its `Lane:` line). Nothing here stops a push: this helper took no
# arguments before 2026-12-26 and ignored any it was given, so an argument it
# does not know, or a description file that is not there, is said in one line
# and the push goes on as it always did.
PR_BODY_FILE=${AGENT_PUSH_PR_BODY:-}
while [ "$#" -gt 0 ]; do
  case "$1" in
    --body=*) PR_BODY_FILE=${1#--body=}; shift ;;
    --body)
      if [ "$#" -ge 2 ]; then PR_BODY_FILE=$2; shift 2; else say "WARNING: --body names no file; going on without a description."; shift; fi ;;
    *) say "WARNING: ignoring unknown argument '$1' (usage: bash scripts/agent-push.sh [--body <file>])."; shift ;;
  esac
done
if [ -n "$PR_BODY_FILE" ] && [ ! -f "$PR_BODY_FILE" ]; then
  say "WARNING: the pull request description file '$PR_BODY_FILE' does not exist; going on without a description."
  PR_BODY_FILE=
fi

# HOW LONG A PUSH WAITED IS WRITTEN DOWN (2026-12-25). For weeks one lock let one
# push through at a time; the head of the line had waited 66 minutes before
# anybody measured it. One line per push that got as far as asking for its turn:
# landed, failed or refused. `node scripts/push-to-live.mjs` prints it. A failed
# write never changes the push.
PUSH_STARTED=$(date +%s)
PUSH_ADMITTED=
PUSH_CLASS=unknown
push_time() {
  local file now admitted
  file="$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null)/agent-push-times.jsonl"
  now=$(date +%s)
  admitted=${PUSH_ADMITTED:-$now}
  printf '{"at":%s,"class":"%s","outcome":"%s","wait_s":%s,"push_s":%s}\n' \
    "$now" "$PUSH_CLASS" "$1" "$((admitted - PUSH_STARTED))" "$((now - admitted))" >> "$file" 2>/dev/null
  return 0
}

# IT OWNS THE PROCESS TREE IT STARTS (2026-11-15). Agents launch this helper
# detached (`screen -dmS name bash -c 'bash scripts/agent-push.sh > log 2>&1'`)
# and "stopped" it with `screen -S name -X quit`. That killed the screen and the
# outer shell, but this script, git push, the pre-push hook and its vitest
# workers ran on for up to 40 minutes on the shared Mac, and a run that went
# green would still have PUSHED a branch its agent believed it had stopped.
# Three times on 2026-11-15. Bash runs a trap only after its foreground child
# returns, and the hook's own HUP trap waits on vitest the same way, so a
# hangup reached nothing that could act on it.
#
# So every step that can take time runs as a background job, and this shell
# waits on it with `wait`, which a trapped signal interrupts at once. The job
# stays in THIS shell's process group (no `set -m`): whoever kills the group
# with SIGKILL, which no trap can see, takes git push, the hook and its workers
# with it, exactly as before this helper owned anything (review of 6016f5d6,
# B1: a separate step group survived such a kill and pushed later).
#
# Stops, and what each does:
#   SIGHUP, SIGINT, SIGTERM: the trap terminates the step and every process
#     descended from it (SIGKILL after five seconds, re-checking each pid's
#     start time first, so a pid reused in a later second is not hit; ps start
#     times have one-second resolution), prints one STOPPED line and exits
#     129, 130 or 143.
#   The parent went away (see the rule below): a one-second watcher signals
#     this shell, which stops the same way (exit 129).
#   This shell itself is killed outright (SIGKILL of its pid alone): the
#     watcher, which outlives it, terminates the step it was running.
#   SIGKILL of the whole process group: the kernel takes everything at once.
# The step is always the real command (git, node, sleep), never a shell
# function, so the recorded pid is git itself: a stop that kills this
# script's shells by name (pkill -f agent-push.sh matches this shell and its
# watcher, never git) cannot leave git push running unrecorded (review of
# b18e25b7, finding 1). The watcher also keeps a snapshot of the step's whole
# tree, so its workers are still found after the step's own pid is gone.
#
# THE DETACHED-LAUNCH RULE (deterministic, never by timing): the helper stops
# when its parent process goes away, from its first instant (started with
# parent pid 1 counts as gone), UNLESS SIGHUP was ignored on entry (it was
# launched with `nohup`) or AGENT_PUSH_DETACHED=1 is set; it prints one line
# when the rule is off. Those two launches are not stopped when their parent
# goes away, but they stay in the launcher's process group, so a launcher that
# kills its whole group takes them too. The launch that outlives the tool call
# is the `screen -dmS` line above (PUBLISHING.md, "Push and protected merge").
# The rule reads an orphan as reparented to pid 1 (macOS, where the shared
# lanes run). Under a Linux child subreaper, a helper whose launcher exited
# before it started records the subreaper as its parent and is not stopped by
# this rule; a later change of parent still stops it.
STEP_PID=
STEP_START=
PHASE=before
MAIN_PID=$$
ORIG_PPID=$PPID
MAIN_PGID=$(ps -o pgid= -p "$MAIN_PID" 2>/dev/null | tr -d ' ')
# This shell leads its own process group (setsid, a terminal job): its
# orphaned group members are part of what it stops.
SWEEP=0
if [ -n "$MAIN_PGID" ] && [ "$MAIN_PGID" = "$MAIN_PID" ]; then
  SWEEP=1
fi
WATCHER=
STATE_FILE=
STARTING=
PENDING_REASON=
PENDING_CODE=

# Was SIGHUP ignored on entry? Signals ignored on entry cannot be trapped in a
# non-interactive shell, and `trap -p` shows them in bash 5 but not in bash
# 3.2, so ask directly: trap it and send it to this shell alone.
HUP_LIVE=
trap 'HUP_LIVE=1' HUP
kill -HUP "$MAIN_PID"
:
trap - HUP
# The same question for SIGTERM. Ignored on entry, the TERM trap below cannot
# be set and every step inherits the ignore, so a SIGTERM, or a SIGTERM to the
# whole group, cannot stop this run: say so (review of 73cdaaa9, note 2).
TERM_LIVE=
trap 'TERM_LIVE=1' TERM
kill -TERM "$MAIN_PID"
:
trap - TERM
if [ -z "$TERM_LIVE" ]; then
  say "SIGTERM was ignored when this helper started: a SIGTERM cannot stop this run or its steps. Stop it with SIGHUP or SIGINT where those are live, or SIGKILL its process group, and read the remote ref before reporting."
fi
WATCH_PARENT=1
if [ "${AGENT_PUSH_DETACHED:-}" = 1 ]; then
  WATCH_PARENT=0
  say "the lost-parent stop is off: AGENT_PUSH_DETACHED=1 is set."
elif [ -z "$HUP_LIVE" ]; then
  WATCH_PARENT=0
  say "the lost-parent stop is off: SIGHUP was ignored on entry (nohup, or an ancestor that ignores it)."
fi

# "pid|start" for each listed pid that exists, from one ps call. The start is
# ps's lstart with its spacing normalised: it tells a process from a later one
# that reused its pid. On Linux the start is the kernel's own counter instead:
# lstart there moves with a clock correction (hq_pid_start in
# scripts/lib/heavy-queue.sh, 2026-12-25), and a live step would read as gone.
starts_of() {
  [ "$#" -gt 0 ] || return 0
  if [ -r "/proc/$$/stat" ]; then
    local p stat
    for p in "$@"; do
      stat=$(cat "/proc/$p/stat" 2>/dev/null) && [ -n "$stat" ] || continue
      printf '%s\n' "${stat##*) }" | awk -v p="$p" '{ print p "|ticks " $20 }'
    done
    return 0
  fi
  local IFS=,
  ps -o pid= -o lstart= -p "$*" 2>/dev/null |
    awk '{ p = $1; $1 = ""; sub(/^ /, ""); print p "|" $0 }'
}

# The start time of pid $1 (empty when it is gone).
pid_start() {
  local line
  line=$(starts_of "$1")
  [ -n "$line" ] && printf '%s\n' "${line#*|}"
}

# The listed pids and every pid descended from them, read from one process
# table (pid and ppid only).
# shellcheck disable=SC2329 # reached from the signal traps and the watcher
tree_of() {
  [ "$#" -gt 0 ] || return 0
  ps -A -o pid= -o ppid= 2>/dev/null | awk -v roots="$*" '
    BEGIN { n = split(roots, r, " "); for (i = 1; i <= n; i++) found[r[i]] = 1 }
    { parent[$1] = $2; order[NR] = $1 }
    END {
      grew = 1
      while (grew) {
        grew = 0
        for (i = 1; i <= NR; i++) {
          p = order[i]
          if (!(p in found) && (parent[p] in found)) { found[p] = 1; grew = 1 }
        }
      }
      for (p in found) print p
    }'
}

# True while any pid in the list $1 is still running (a zombie awaiting its
# parent does not count).
# shellcheck disable=SC2329 # reached from the signal traps below
tree_running() {
  ps -A -o pid= -o stat= 2>/dev/null | awk -v list=" $1 " '
    $2 !~ /^Z/ && index(list, " " $1 " ") { found = 1 }
    END { exit !found }'
}

# Is pid $1 still the process this run started? $2 is its start time as
# recorded. Without one (ps failed when it was recorded) it is accepted only as
# this shell's own child or as an orphan (parent pid 1) in this shell's process
# group; anything else is not signalled (review of b18e25b7, finding 4a).
# shellcheck disable=SC2329 # reached from the signal traps and the watcher
ours() {
  local now ppid_pgid pgid excl="${3:-${WATCHER_SELF:-${WATCHER:-0}}}"
  [ -n "${1:-}" ] || return 1
  if [ "$1" = "$MAIN_PID" ] || [ "$1" = "$excl" ]; then return 1; fi
  now=$(pid_start "$1")
  [ -n "$now" ] || return 1
  if [ -n "${2:-}" ]; then
    # explicit status: a bare return inside a signal trap returns the status
    # of the command the trap interrupted (bash 5.2), not this test's
    [ "$now" = "$2" ]
    return $?
  fi
  [ -n "$MAIN_PGID" ] || return 1
  ppid_pgid=$(ps -o ppid= -o pgid= -p "$1" 2>/dev/null | awk '{ print $1 " " $2 }')
  case "$ppid_pgid" in
    "$MAIN_PID $MAIN_PGID" | "1 $MAIN_PGID") return 0 ;;
  esac
  pgid=${ppid_pgid#* }
  if [ "${SWEEP:-0}" = 1 ] && [ "$pgid" = "$MAIN_PGID" ]; then
    if ! kill -0 "$MAIN_PID" 2>/dev/null; then
      return 0
    fi
    case "$(ps -o stat= -p "$MAIN_PID" 2>/dev/null)" in
      *Z*) return 0 ;;
    esac
    if [ -n "${MAIN_START:-}" ]; then
      now=$(pid_start "$MAIN_PID")
      [ -n "$now" ] && [ "$now" != "$MAIN_START" ] && return 0
    fi
  fi
  return 1
}

# Terminate the step $1 (start time $2) and every process descended from it,
# every process the watcher saw in the step's tree that is still the same
# process, and, when $3 is 1 (this shell leads its own process group), the
# members of that group other than this shell and its watcher ($4, and when
# $5 is 1 because the helper is gone, any member including Linux child-subreaper
# orphans whose ppid is not 1). SIGTERM to all, then after five seconds SIGKILL
# to each that is still the same process. Returns 1 when there was nothing to
# signal.
# shellcheck disable=SC2329 # reached from the signal traps and the watcher
stop_tree() {
  local roots='' tree pid line snap tries=0 excl="${4:-${WATCHER:-0}}" gone_sweep="${5:-0}"
  if ours "${1:-}" "${2:-}" "$excl"; then roots=$1; fi
  if [ -n "$STATE_FILE" ] && [ -s "$STATE_FILE.tree" ]; then
    # shellcheck disable=SC2046 # one pid per word
    roots="$roots $(starts_of $(cut -d'|' -f1 "$STATE_FILE.tree") |
      awk -F'|' -v seen="$STATE_FILE.tree" '
        BEGIN { while ((getline l < seen) > 0) { split(l, a, "|"); was[a[1]] = a[2] } }
        ($1 in was) && was[$1] != "" && was[$1] == $2 { print $1 }' | tr '\n' ' ')"
  fi
  if [ "${3:-}" = 1 ]; then
    roots="$roots $(ps -A -o pid= -o ppid= -o pgid= 2>/dev/null |
      awk -v g="$MAIN_PID" -v w="$excl" -v gone="$gone_sweep" '
        { parent[$1] = $2; pgid[$1] = $3; order[NR] = $1 }
        END {
          if (w > 0) {
            wtree[w] = 1
            grew = 1
            while (grew) {
              grew = 0
              for (i = 1; i <= NR; i++) {
                p = order[i]
                if (!(p in wtree) && (parent[p] in wtree)) { wtree[p] = 1; grew = 1 }
              }
            }
          }
          for (i = 1; i <= NR; i++) {
            p = order[i]
            if (pgid[p] != g || p == g || (p in wtree)) continue
            if (gone == 1 || parent[p] == 1) print p
          }
        }' | tr '\n' ' ')"
  fi
  [ -n "${roots// /}" ] || return 1
  # shellcheck disable=SC2086 # one pid per word
  tree=$(tree_of $roots | tr '\n' ' ')
  # shellcheck disable=SC2086 # one pid per word
  snap=$(starts_of $tree)
  [ -n "$snap" ] || return 1
  for pid in $tree; do kill -TERM "$pid" 2>/dev/null; done
  while tree_running "$tree"; do
    if [ "$tries" -ge 20 ]; then
      while IFS='|' read -r pid line; do
        [ -n "$pid" ] && [ -n "$line" ] || continue
        [ "$(pid_start "$pid")" = "$line" ] && kill -KILL "$pid" 2>/dev/null
      done <<SNAP
$snap
SNAP
      break
    fi
    sleep 0.25
    tries=$((tries + 1))
  done
  return 0
}

# Signal the watcher only while it is still this shell's child (it exits by
# itself after a lost-parent stop; its pid may be reused after that).
# shellcheck disable=SC2329 # reached from the signal traps below
stop_watcher() {
  if [ -n "$WATCHER" ] &&
    [ "$(ps -o ppid= -p "$WATCHER" 2>/dev/null | tr -d ' ')" = "$MAIN_PID" ]; then
    # SIGKILL, not SIGTERM: a watcher that inherited an ignored SIGTERM would
    # outlive a SIGTERM and the wait would never return (review of 73cdaaa9).
    kill -KILL "$WATCHER" 2>/dev/null
    wait "$WATCHER" 2>/dev/null
  fi
  WATCHER=
}

# shellcheck disable=SC2329 # reached from the signal traps below
on_stop() {
  trap '' HUP INT TERM USR1 USR2
  local outcome='nothing was pushed' what='terminated the process tree this run started'
  [ "$PHASE" = push ] && outcome='git push was interrupted and may or may not have updated the remote ref'
  [ "$PHASE" = verify ] && outcome='git push had already returned; the remote ref was not verified'
  stop_tree "$STEP_PID" "$STEP_START" "$SWEEP" || what='found no process of this run still running'
  STEP_PID=
  stop_watcher
  say "STOPPED: $1; $what; $outcome."
  say "Before reporting this run stopped, read the remote ref: git ls-remote $REMOTE refs/heads/<branch>."
  exit "$2"
}

# A stop that lands while a step is being started and recorded is held until
# the record exists, then acted on (review of 6016f5d6, N3).
# shellcheck disable=SC2329 # reached from the signal traps below
request_stop() {
  if [ -n "$STARTING" ]; then
    PENDING_REASON=$1
    PENDING_CODE=$2
    return 0
  fi
  on_stop "$1" "$2"
}
AGENT_PUSH_PUSH_TIMEOUT_SECONDS=${AGENT_PUSH_PUSH_TIMEOUT_SECONDS:-1800}
trap 'request_stop "received SIGHUP" 129' HUP
trap 'request_stop "received SIGINT" 130' INT
trap 'request_stop "received SIGTERM" 143' TERM
trap 'request_stop "its parent process went away" 129' USR1
trap 'request_stop "push step exceeded ${AGENT_PUSH_PUSH_TIMEOUT_SECONDS}s timeout" 124' USR2
PUSH_LOCK_JS="$SCRIPT_DIR/ops/push-lock.mjs"
trap 'stop_watcher; [ -n "$STATE_FILE" ] && rm -f "$STATE_FILE" "$STATE_FILE.tmp" "$STATE_FILE.tree" "$STATE_FILE.tree.new" "$STATE_FILE.deadline"; if [ -n "${HQ_TICKET:-}" ]; then hq_release; fi' EXIT

if [ "$WATCH_PARENT" = 1 ] && [ "$ORIG_PPID" -le 1 ]; then
  say "STOPPED: its parent process went away before it started (launched in the background without nohup or AGENT_PUSH_DETACHED=1); nothing was pushed."
  exit 129
fi

# Run "$@" as a job of this shell and wait for it. "$@" is a real command, not
# a shell function, so the job's pid is the command itself. Returns its exit
# code; a stop signal interrupts the wait and on_stop takes the job's tree
# down. The pid is written to the state file at once and its start time right
# after, so a helper killed between the two still leaves a record (review of
# b18e25b7, finding 5).
owned() {
  STARTING=1
  "$@" &
  STEP_PID=$!
  if [ -n "$STATE_FILE" ]; then
    printf '%s|\n' "$STEP_PID" > "$STATE_FILE.tmp" && mv -f "$STATE_FILE.tmp" "$STATE_FILE"
  fi
  STEP_START=$(pid_start "$STEP_PID")
  [ -n "$STEP_START" ] || STEP_START=$(pid_start "$STEP_PID")
  if [ -n "$STATE_FILE" ]; then
    printf '%s|%s\n' "$STEP_PID" "$STEP_START" > "$STATE_FILE.tmp" && mv -f "$STATE_FILE.tmp" "$STATE_FILE"
  fi
  if [ -n "$STATE_FILE" ]; then
    if [ "$PHASE" = push ] && [ "${AGENT_PUSH_PUSH_TIMEOUT_SECONDS:-0}" -gt 0 ] 2>/dev/null; then
      printf '%s\n' "$(( $(date +%s) + AGENT_PUSH_PUSH_TIMEOUT_SECONDS ))" > "$STATE_FILE.deadline"
    else
      rm -f "$STATE_FILE.deadline"
    fi
  fi
  STARTING=
  if [ -n "$PENDING_REASON" ]; then on_stop "$PENDING_REASON" "$PENDING_CODE"; fi
  wait "$STEP_PID"
  local rc=$?
  STEP_PID=
  STEP_START=
  # A step that ended on its own with a failure (killed by name, crashed) can
  # leave its workers orphaned: stop what of its snapshot is still the same
  # process (second review of 4550cae7, note 3).
  if [ "$rc" -ne 0 ]; then stop_tree "" "" "$SWEEP"; fi
  if [ -n "$STATE_FILE" ]; then
    : > "$STATE_FILE.tmp" && mv -f "$STATE_FILE.tmp" "$STATE_FILE"
    : > "$STATE_FILE.tree"
    rm -f "$STATE_FILE.deadline"
  fi
  return "$rc"
}

# Keep agent-push's own state file and child TMPDIR off the macOS boot drive
# (/tmp or /var/folders symlink) when an external SmarterWork scratch root is
# writable. Matches .husky/pre-push's external-SSD scratch policy: verify the
# path's df -P mountpoint is an actual mounted volume under /Volumes (not `/`),
# skipping boot-disk scaffolds in favor of SSD2 extreme-capacity/.t, and never
# clobber an exported TMPDIR to "" if no external candidate is available.
if [ "$(uname -s)" = Darwin ]; then
  ca_is_external_mount() {
    local p="$1" m volumes="${CA_VOLUMES:-/Volumes}"
    while [ ! -e "$p" ] && [ "$p" != / ]; do p=$(dirname -- "$p"); done
    m=$(df -P -- "$p" 2>/dev/null | awk 'END { m = $NF; for (i = 1; i < NF; i++) if ($i ~ /%$/) { m = $(i + 1); for (j = i + 2; j <= NF; j++) m = m " " $j; break } print m }')
    [ -n "$m" ] && [ "$m" != / ] || return 1
    case "$m" in
      "$volumes"/?*) return 0 ;;
    esac
    return 1
  }
  ca_selected_tmp=""
  case "${TMPDIR:-}" in
    "${CA_VOLUMES:-/Volumes}"/?*)
      if [ -d "$TMPDIR" ] && [ -w "$TMPDIR" ] && ca_is_external_mount "$TMPDIR"; then
        ca_selected_tmp=$(cd "$TMPDIR" 2>/dev/null && pwd -P) || ca_selected_tmp="$TMPDIR"
      fi
      ;;
  esac
  if [ -z "$ca_selected_tmp" ]; then
    for ca_tmp_root in ${CA_PUSH_TMP_ROOT:-/Volumes/SmarterWork/agent-work/.t /Volumes/SmarterWork/agent-work/extreme-capacity/.t}; do
      if ca_is_external_mount "$ca_tmp_root" && mkdir -p "$ca_tmp_root" 2>/dev/null && [ -w "$ca_tmp_root" ]; then
        ca_selected_tmp=$(cd "$ca_tmp_root" 2>/dev/null && pwd -P) || ca_selected_tmp="$ca_tmp_root"
        break
      fi
    done
  fi
  if [ -n "$ca_selected_tmp" ]; then
    TMPDIR="$ca_selected_tmp"
    export TMPDIR
  fi
fi

# The watcher outlives this shell. It stops the running step when this shell
# is gone (killed outright), keeps a once-a-second snapshot of the step's whole
# tree, and, under the detached-launch rule above, tells this shell to stop
# when its parent goes away. "Gone" is decided by kill -0 (no fork), so a
# failed ps on a loaded Mac does not read as a dead helper (finding 3).
STATE_FILE=$(mktemp "${TMPDIR:-/tmp}/agent-push-step.XXXXXX" 2>/dev/null) || STATE_FILE=
MAIN_START=$(pid_start "$MAIN_PID")
(
  trap '' HUP INT
  WATCHER_SELF=${BASHPID:-$(exec sh -c 'echo $PPID')}
  while :; do
    gone=
    if ! kill -0 "$MAIN_PID" 2>/dev/null; then
      gone=1
    else
      # a killed helper that its parent has not reaped yet is a zombie
      case "$(ps -o stat= -p "$MAIN_PID" 2>/dev/null)" in *Z*) gone=1 ;; esac
      if [ -z "$gone" ] && [ -n "$MAIN_START" ]; then
        now=$(pid_start "$MAIN_PID")
        [ -n "$now" ] && [ "$now" != "$MAIN_START" ] && gone=1
      fi
    fi
    step=
    [ -n "$STATE_FILE" ] && step=$(cat "$STATE_FILE" 2>/dev/null)
    if [ -n "$gone" ]; then
      if [ -n "$step" ] || { [ -n "$STATE_FILE" ] && [ -s "$STATE_FILE.tree" ]; }; then
        if stop_tree "${step%%|*}" "${step#*|}" "$SWEEP" "$WATCHER_SELF" 1; then
          say "STOPPED: the helper itself was killed; its watcher terminated the step it was running. Read the remote ref before reporting."
        else
          say "STOPPED: the helper itself was killed; nothing of the step it was running was left. Read the remote ref before reporting."
        fi
      elif [ "$SWEEP" = 1 ]; then
        if stop_tree "" "" 1 "$WATCHER_SELF" 1; then
          say "STOPPED: the helper itself was killed; its watcher terminated the step it was running. Read the remote ref before reporting."
        fi
      fi
      [ -n "$STATE_FILE" ] && rm -f "$STATE_FILE" "$STATE_FILE.tmp" "$STATE_FILE.tree" "$STATE_FILE.tree.new" "$STATE_FILE.deadline"
      exit 0
    fi
    if [ -n "$step" ] && [ -n "${step#*|}" ] &&
      [ "$(pid_start "${step%%|*}")" = "${step#*|}" ]; then
      # shellcheck disable=SC2046 # one pid per word
      starts_of $(tree_of "${step%%|*}") > "$STATE_FILE.tree.new" 2>/dev/null &&
        mv -f "$STATE_FILE.tree.new" "$STATE_FILE.tree"
      if [ -n "$STATE_FILE" ] && [ -s "$STATE_FILE.deadline" ]; then
        deadline=$(cat "$STATE_FILE.deadline" 2>/dev/null)
        if [ -n "$deadline" ] && [ "$(date +%s)" -ge "$deadline" ] 2>/dev/null; then
          rm -f "$STATE_FILE.deadline"
          [ "$(pid_start "$MAIN_PID")" = "$MAIN_START" ] && kill -USR2 "$MAIN_PID" 2>/dev/null
          exit 0
        fi
      fi
    fi
    if [ "$WATCH_PARENT" = 1 ]; then
      now=$(ps -o ppid= -p "$MAIN_PID" 2>/dev/null | tr -d ' ')
      if [ -n "$now" ] && [ "$now" != "$ORIG_PPID" ]; then
        [ "$(pid_start "$MAIN_PID")" = "$MAIN_START" ] && kill -USR1 "$MAIN_PID" 2>/dev/null
        exit 0
      fi
    fi
    sleep 1
  done
) </dev/null &
WATCHER=$!

# HTTPS instead of SSH for github.com, credentials from `gh`, and no ambient
# GH_TOKEN/GITHUB_TOKEN (they override gh's own login with whatever a parent
# process exported). On a non-GitHub remote (tests use a local bare repo) the
# rewrite simply never matches.
#
# ONLY WHEN gh HAS A LOGIN OF ITS OWN (2026-11-06). In a cloud agent session
# the ambient GH_TOKEN IS the configured identity and gh has no stored login:
# stripping it left the pre-push merged-branch guard unable to ask GitHub
# anything, so every push from a cloud session was BLOCKED ("GitHub did not
# identify the trusted destination repository"). Keep the token there.
AMBIENT_TOKEN_STRIP=()
if env -u GH_TOKEN -u GITHUB_TOKEN gh auth status >/dev/null 2>&1; then
  AMBIENT_TOKEN_STRIP=(-u GH_TOKEN -u GITHUB_TOKEN)
fi
REMOTE_GIT=(env ${AMBIENT_TOKEN_STRIP[@]+"${AMBIENT_TOKEN_STRIP[@]}"} git
  -c url.https://github.com/.insteadOf=git@github.com:
  -c url.https://github.com/.insteadOf=ssh://git@github.com/
  -c credential.helper=
  -c 'credential.helper=!gh auth git-credential'
  -c agentpush.helper=agent-push.sh)
# The quick reads (ls-remote) call this in the foreground. The long steps
# (fetch, push) run "${REMOTE_GIT[@]}" through owned, so the job is git itself.
# The inert agentpush.helper setting puts this script's name in git's own
# arguments, so a stop or a check by name (pkill -f / pgrep -f agent-push.sh)
# also reaches git push (second review of 4550cae7, note 4).
remote_git() {
  "${REMOTE_GIT[@]}" "$@" </dev/null
}

if ! git rev-parse --git-dir >/dev/null 2>&1; then
  say "REFUSED: not inside a git repository."
  exit 2
fi

# A clone whose shared config says core.bare=true breaks every worktree and
# makes the hook below fail obscurely; refuse up front with the repair.
if ! bash "$SCRIPT_DIR/guard-bare-flip.sh"; then
  exit 2
fi

# The repository's own rule: no push from the shared clone. Reuse the guard so
# the rule lives in one place.
if ! bash "$SCRIPT_DIR/guard-shared-clone.sh" push; then
  say "REFUSED: push from your own worktree (scripts/agent-workspace.sh)."
  exit 2
fi

BRANCH=$(git symbolic-ref --quiet --short HEAD 2>/dev/null || true)
if [ -z "$BRANCH" ]; then
  say "REFUSED: detached HEAD. Check out a named branch first."
  exit 2
fi
if [ "$BRANCH" = "main" ] || [ "$BRANCH" = "master" ]; then
  say "REFUSED: $BRANCH is protected. Push a branch and open a PR."
  exit 2
fi
HEAD_SHA=$(git rev-parse HEAD)

# A HOOK THAT IS NOT WIRED IN SAYS NOTHING (2026-12-26). `npm ci --ignore-scripts`
# skips the script that points git at .husky, so in a clone made by hand, every
# cloud session among them, git ran no hook at all and this helper announced a
# pre-push check that never happened. Wire it, prove it, or do not push.
if [ -f "$SCRIPT_DIR/ensure-hooks.sh" ] && [ -f .husky/pre-push ]; then
  if ! HOOKS_SAID=$(bash "$SCRIPT_DIR/ensure-hooks.sh" 2>&1); then
    say "REFUSED: git would run no hooks here, and they could not be wired in:"
    printf '%s\n' "$HOOKS_SAID" >&2
    exit 1
  fi
fi

say "fetching $REMOTE main (the pre-push hook compares against it)"
rc=0
for fetch_attempt in 1 2 3; do
  owned "${REMOTE_GIT[@]}" fetch "$REMOTE" main
  rc=$?
  [ "$rc" -eq 0 ] && break
  [ "$rc" -ge 128 ] && break
  if [ "$fetch_attempt" -lt 3 ]; then
    say "git fetch $REMOTE main exited $rc (transient ref lock?); retrying ($fetch_attempt/3)..."
    sleep 1
  fi
done
if [ "$rc" -ne 0 ]; then
  say "FAILED: git fetch $REMOTE main exited $rc."
  exit "$rc"
fi
# A plain `git fetch <remote> main` updates refs/remotes/<remote>/main only
# when a fetch refspec exists for it; make sure the hook sees the fresh tip.
# Retry briefly if a sibling worktree is updating the same shared remote ref.
ref_rc=0
for ref_attempt in 1 2 3; do
  git update-ref "refs/remotes/$REMOTE/main" FETCH_HEAD && { ref_rc=0; break; }
  ref_rc=$?
  [ "$ref_attempt" -lt 3 ] && sleep 1
done
if [ "$ref_rc" -ne 0 ]; then
  say "FAILED: git update-ref refs/remotes/$REMOTE/main exited $ref_rc."
  exit "$ref_rc"
fi

# A repeated request for the exact already-pushed source needs no new push or
# hook execution. Read back the remote outcome first; never infer it from a
# prior command's acknowledgement. New source still follows all normal hooks.
if ! git diff --quiet HEAD --; then
  say "REFUSED: commit tracked working edits before pushing the candidate."
  exit 2
fi
EXISTING_LINE=$(remote_git ls-remote "$REMOTE" "refs/heads/$BRANCH")
rc=$?
if [ "$rc" -ne 0 ]; then
  say "UNKNOWN: could not read the remote branch before push ($rc)."
  exit "$rc"
fi
EXISTING_SHA=$(printf '%s\n' "$EXISTING_LINE" | awk -v ref="refs/heads/$BRANCH" '$2 == ref { print $1 }')
if [ "$EXISTING_SHA" = "$HEAD_SHA" ]; then
  say "ALREADY PRESENT: $REMOTE refs/heads/$BRANCH = $HEAD_SHA; no new push required."
  exit 0
fi

TREE_TOP=$(git rev-parse --show-toplevel)
MAIN_BASE=$(git merge-base HEAD "refs/remotes/$REMOTE/main" 2>/dev/null || true)

# WHAT GITHUB WILL REFUSE FOR OWNERSHIP IS SAID HERE (2026-12-26). #14541 was
# pushed on 2026-12-25 with a change to scripts/release/soak-duration-for-commit.py,
# a LOCKED release-custody file. The hosted ownership check refused it an hour
# later and every engine pull request of that lane waited on it overnight. The
# check needs no network to say so: scripts/ci/ownership-check.mjs reads
# ops/ownership.json and the description's `Lane:` line, and it is run here on
# the files this branch changes since main, exactly as ownership-map.yml runs
# it. The description comes from --body <file> or AGENT_PUSH_PR_BODY; with
# neither it is empty, as it is for a pull request opened without one.
#
# IT SAYS, IT NEVER STOPS THE PUSH. The release custodian's own pushes change
# LOCKED files, and scripts/release/draft-revert-bad-commit.py plans a revert
# as a bare `bash scripts/agent-push.sh`: a revert during a cutover must not be
# held here for a line GitHub lets the description add a minute later. So a
# LOCKED finding is a loud warning with the hosted check's own words, and the
# push goes on; GitHub's check stays the one that refuses. What stays hosted
# too: the comparison with other OPEN pull requests. A check that cannot run
# here says so and changes nothing.
if [ -n "$MAIN_BASE" ] && [ -f "$TREE_TOP/ops/ownership.json" ] && [ -f "$SCRIPT_DIR/ci/ownership-check.mjs" ]; then
  pr_paths=$(git diff --name-only -M "$MAIN_BASE" HEAD 2>/dev/null | paste -sd, -)
  pr_body=
  [ -n "$PR_BODY_FILE" ] && pr_body=$(cat "$PR_BODY_FILE")
  if [ -n "$pr_paths" ]; then
    ownership=$(cd "$TREE_TOP" && env -u GITHUB_TOKEN -u GH_TOKEN -u GITHUB_REPOSITORY -u PR_NUMBER -u PR_BODY \
      -u PR_HEAD_SHA -u OWNERSHIP_COMMENT -u GITHUB_STEP_SUMMARY \
      node "$SCRIPT_DIR/ci/ownership-check.mjs" --files "$pr_paths" --body "$pr_body" 2>&1)
    ownership_rc=$?
    locked=$(printf '%s\n' "$ownership" | sed -n 's/^::error title=Ownership map:://p')
    if [ -n "$locked" ]; then
      printf '%s\n' "$locked" | while IFS= read -r line; do say "WARNING: LOCKED: $line"; done
      lanes=$(printf '%s\n' "$locked" | sed -n 's/.*does not declare Lane: \([a-z0-9-]*\).*/\1/p' | sort -u | paste -sd, -)
      say "WARNING: GitHub's ownership check will refuse this pull request unless the description declares Lane: ${lanes:-<its lane>}. The push goes on."
      say "  If this is that lane's own work, put that line in the description (and here: --body <file>). Otherwise take the locked file out of the branch and hand that change to its lane."
      ownership_rc=0
    fi
    if [ "$ownership_rc" -ne 0 ]; then
      say "WARNING: the ownership check could not run here (exit $ownership_rc); GitHub still runs it on the pull request."
    else
      printf '%s\n' "$ownership" | sed -n 's/^::warning title=Ownership map:://p' |
        while IFS= read -r line; do say "ownership: $line"; done
    fi
  fi
fi

# Preview conservatively. Only CI decides which simulations can be omitted.
owned node "$SCRIPT_DIR/ci/execution-preview.mjs" --push
rc=$?
if [ "$rc" -ne 0 ]; then
  say "FAILED: execution preview could not inspect this candidate ($rc)."
  exit "$rc"
fi

# A PUSH WAITS FOR NOTHING (2026-12-27, owner order). This helper used to wait up
# to an hour for another lane's gate, then for a slot in one of two lines, then up
# to 15 minutes for the Mac's load to fall. All of it existed because the hook ran
# test suites. The hook runs none now, so there is nothing to take turns for.
# Law: tests/a-push-runs-no-tests.law.test.ts.
PUSH_CLASS=light
PUSH_ADMITTED=$(date +%s)
say "pushing $BRANCH ($HEAD_SHA) to $REMOTE"
PHASE=push
owned "${REMOTE_GIT[@]}" push -u "$REMOTE" "refs/heads/$BRANCH:refs/heads/$BRANCH"
rc=$?
PHASE=verify
if [ "$rc" -ne 0 ]; then
  if [ "$rc" -eq 141 ]; then
    say "FAILED: git push died with SIGPIPE (exit 141); the connection closed under it."
  else
    say "FAILED: git push exited $rc."
  fi
  push_time failed
  exit "$rc"
fi

# Exit 0 is not proof. Ask the remote.
REMOTE_LINE=$(remote_git ls-remote "$REMOTE" "refs/heads/$BRANCH")
rc=$?
if [ "$rc" -ne 0 ]; then
  say "FAILED: could not verify the push; git ls-remote exited $rc."
  exit "$rc"
fi
REMOTE_SHA=$(printf '%s\n' "$REMOTE_LINE" | awk -v ref="refs/heads/$BRANCH" '$2 == ref { print $1 }')
if [ "$REMOTE_SHA" != "$HEAD_SHA" ]; then
  say "NOT PUSHED: git push said success but $REMOTE refs/heads/$BRANCH is '${REMOTE_SHA:-missing}', HEAD is $HEAD_SHA."
  say "Nothing landed. Run this helper again; do not open or merge a PR for this commit yet."
  exit 3
fi

push_time landed
say "VERIFIED: $REMOTE refs/heads/$BRANCH = $HEAD_SHA"
if [ -f "$SCRIPT_DIR/ci/pr-metadata-advisory.mjs" ] && command -v node >/dev/null 2>&1; then
  node "$SCRIPT_DIR/ci/pr-metadata-advisory.mjs" "$REMOTE/main" || true
fi
exit 0
