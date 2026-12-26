# shellcheck shell=bash
# HOST-WIDE ADMISSION QUEUE FOR HEAVY LOCAL JOBS (Dan, 2026-11-19 17:26 Chicago).
#
# WHY. On 2026-11-19 dozens of agents on the 28-core Mac Studio each started
# their own pre-push suite, `npm ci` and vitest run at once. The 1-minute load
# sat between 60 and 90, pre-push gates waited fifteen minutes on the load and
# then failed tests on their 45-second timeouts: the content was fine, the
# machine was not. Nothing bounded how many heavy jobs ran together.
#
# WHAT. A FIFO ticket queue shared by every worktree on the machine. A heavy
# job takes a ticket, waits until fewer than SLOTS live tickets are ahead of
# it, runs, and gives the ticket back. The ticket files live on the external
# SSD the owner authorized for agent work (AGENT_SSD_USE_AUTHORIZED in the
# main clone's .env; this file reads the variable NAMES it needs and nothing
# else, it never sources the .env).
#
# WHAT IT NEVER DOES. It never skips, shortens or weakens a check: it only
# decides WHEN a check starts. If the queue itself is broken (no writable
# directory, a counter that cannot be taken), it prints one WARNING and the
# job runs at once, exactly as it did before the queue existed (fail open).
#
#   hq_acquire <label>   take a slot (blocks FIFO); always returns 0
#   hq_release           give the slot back (also safe when nothing is held)
#   hq_dir               print the queue directory (or fail)
#   hq_slots             print the number of concurrent heavy jobs
#
# Environment:
#   CA_HEAVY_QUEUE=off            do not queue (the job still runs every check)
#   CA_HEAVY_QUEUE_DIR=<dir>      queue directory (tests); default is ONE fixed
#                                 folder on the boot disk (see hq_dir)
#   CA_HEAVY_QUEUE_LOAD_CEILING=<n>  a free slot waits while the 1-minute load
#                                 is above n AND another heavy job runs
#                                 (default: the core count; 0 = off)
#   CA_HEAVY_QUEUE_LOAD_FILE=<f>  read the 1-minute load from file f (tests)
#   CA_HEAVY_QUEUE_MEMORY_GUARD=off  do not hold for memory pressure (default on)
#   CA_HEAVY_QUEUE_PRESSURE_FILE=<f> read the macOS memory pressure level
#                                 (1 normal, 2 warn, 4 critical) from file f (tests)
#   CA_HEAVY_QUEUE_SWAP_CEILING_MB=<n> hold a free slot while macOS swap used
#                                 reaches n MiB and another heavy job runs
#                                 (default: 24576 = 24 GiB; 0 = off)
#   CA_HEAVY_QUEUE_SWAP_FILE=<f>  read swap used MiB from file f (tests)
#   CA_HEAVY_QUEUE_LEGACY_DIRS=<d...>  old queue folders to read (tests; by
#                                 default the pre-2026-11-20 SSD folders)
#   CA_HEAVY_QUEUE_SLOTS=<n>      concurrent heavy jobs (default: cores / 7, min 2)
#   CA_HEAVY_QUEUE_MAX_WAIT=<s>   longest wait before running anyway (default 2700)
#   CA_HEAVY_QUEUE_POLL=<s>       poll interval (default 2)
#   CA_HEAVY_QUEUE_MAX_AGE=<s>    longest a ticket may hold a slot before it is
#                                 reaped (default max(7200, 10 x median run);
#                                 see "A SLOT IS NEVER HELD FOREVER" below)
#   HQ_LOCK_HOLDER=1              set ONLY by a caller that holds the clone push lock
#                                 (scripts/agent-push.sh): admitted at once, see
#                                 "THE CLONE PUSH LOCK HOLDER NEVER WAITS FOR A SLOT"
#   CA_HEAVY_QUEUE_LOCK_HOLDER_BYPASS=off  queue the lock holder like any job (tests)
#   HQ_CLASS=light                set ONLY per call (HQ_CLASS=light hq_acquire ...): the
#                                 LIGHT LINE, see "THE LIGHT LINE" below
#   CA_LIGHT_QUEUE_SLOTS=<n>      concurrent light pushes (default: cores / 4, min 2)
#   HQ_HELD_TICKET                set while a slot is held; a nested acquire in a
#                                 child (the pre-push hook under agent-push) is a
#                                 no-op, so one push never takes two slots.
# Bash 3.2 compatible (macOS /bin/bash).

# The lock-holder admission is asked for per call (HQ_LOCK_HOLDER=1 hq_acquire ...), never inherited.
unset HQ_LOCK_HOLDER 2>/dev/null || true
# So is the class: a hook or a test run under a light push still queues as heavy.
unset HQ_CLASS 2>/dev/null || true

# THE LIGHT LINE (2026-12-25). Until this date every push to GitHub held the
# one clone push lock (scripts/ops/push-lock.mjs) for the whole of `git push`,
# hook included, so the 28-core Mac admitted ONE push at a time: 6 to 8 an
# hour against about 17 an hour arriving. At 1:25 PM Chicago 18 pushes stood
# in line, the head had waited 66 minutes, and pushes were being refused at
# the 3600 s budget (exit 4). A push that changed one stylesheet waited behind
# pushes running the engine suite. The lock protected nothing but CPU, and
# this queue already bounds CPU, so scripts/agent-push.sh no longer takes it:
#   - a HEAVY push (engine, database or dependency paths) takes a slot here,
#     exactly as before: slots = cores / 7, FIFO, load and memory guards;
#   - a LIGHT push (static guards and directly related tests) takes a slot in
#     a second line of its own, the folder `light` inside the queue directory:
#     slots = cores / 4 (seven on the Mac), FIFO, the same reaping of dead,
#     worktree-less and over-age tickets, the memory guard, and no load
#     ceiling (its hook is short; holding it for load bought nothing, see "ONLY
#     A HEAVY LOCAL STAGE IS WORTH WAITING FOR" in scripts/agent-push.sh).
# The two lines never read each other's tickets, so A LIGHT PUSH NEVER WAITS
# FOR A HEAVY ONE. A light ticket is not exported as HQ_HELD_TICKET: when the
# hook under it decides it must run a full suite after all, the hook still
# takes its own heavy slot. Pinned by
# tests/a-light-push-never-waits-for-a-heavy-one.law.test.ts; the record is
# docs/ops/push-gate-width.md.
hq_class() {
  case "${HQ_CLASS:-}" in light) echo light ;; *) echo heavy ;; esac
}

hq_say() { printf '[heavy-queue] %s\n' "$*" >&2; }

# The main clone's .env, found from any worktree through the common git dir;
# from another repository on the Mac (World Hub), the Club Arena main clone's,
# so every repository on the machine waits in the same line.
hq_env_file() {
  local common
  common=$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null)
  if [ -n "$common" ] && [ -f "$common/../.env" ] && grep -q '^SSD1_WORK_SHARED_DIR=' "$common/../.env" 2>/dev/null; then
    printf '%s\n' "$common/../.env"
    return 0
  fi
  if [ -f "${HOME:-}/Documents/club-arena/.env" ]; then
    printf '%s\n' "${HOME}/Documents/club-arena/.env"
    return 0
  fi
  return 1
}

# Value of ONE named variable from that .env (never sourced, never printed whole).
hq_env_value() {
  local file
  file=$(hq_env_file) || return 1
  sed -n "s/^$1=//p" "$file" 2>/dev/null | head -n 1 | sed -e 's/^["'\'']//' -e 's/["'\'']$//'
}

hq_dir_writable() {
  [ -n "$1" ] || return 1
  mkdir -p "$1/tickets" 2>/dev/null || return 1
  [ -w "$1" ] && [ -w "$1/tickets" ] || return 1
  local probe
  probe=$(mktemp "$1/.probe.XXXXXX" 2>/dev/null) || return 1
  rm -f "$probe"
}

# The queue directory (Horse SWITCH lane, 2026-11-20): ONE fixed folder on the
# boot disk, whatever drives are attached. The tickets are a few hundred bytes
# each; a queue that follows the SSD splits when a drive drops or returns. On
# 2026-11-20 SSD1 dropped at 5:53 PM Chicago: waiters moved to a queue on SSD2,
# the SSD1 tickets (the math-core gate held #121) were stranded, and once SSD1
# came back new jobs queued there while SSD2's still ran - two queues of four
# slots, so up to eight gates at once on a machine that fails tests at four.
# CA_HEAVY_QUEUE_DIR still overrides it (tests).
HQ_STABLE_DIR="${HOME:-/tmp}/.cache/club-arena-heavy-queue"
hq_dir() {
  local base=${CA_HEAVY_QUEUE_DIR:-$HQ_STABLE_DIR}
  hq_dir_writable "$base" || return 1
  if [ "$(hq_class)" = light ]; then
    # The light line lives inside the heavy queue's folder: one place on the
    # boot disk, and a tickets folder of its own that the heavy line never reads.
    base="$base/light"
    hq_dir_writable "$base" || return 1
  fi
  printf '%s\n' "$base"
}

# The queue folders the code before 2026-11-20 used (SSD1 shared work area,
# SSD2 work area). A job an older checkout admitted there still loads the
# machine, so its live RUNNING tickets count against the slots here until those
# checkouts are gone. Read only: nothing is written or reaped in them.
hq_legacy_dirs() {
  local base
  if [ -n "${CA_HEAVY_QUEUE_DIR:-}" ] || [ -n "${CA_HEAVY_QUEUE_LEGACY_DIRS+set}" ]; then
    for base in ${CA_HEAVY_QUEUE_LEGACY_DIRS:-}; do printf '%s\n' "$base"; done
    return 0
  fi
  for base in "$(hq_env_value SSD1_WORK_SHARED_DIR)" "$(hq_env_value SSD2_WORK_DIR)"; do
    [ -n "$base" ] && [ -d "$base/heavy-queue/tickets" ] && printf '%s\n' "$base/heavy-queue"
  done
  return 0
}

hq_legacy_running() {
  local d t n=0
  # The light line began on 2026-12-25: no older folder ever held its tickets.
  if [ "$(hq_class)" = light ]; then echo 0; return 0; fi
  while IFS= read -r d; do
    [ -n "$d" ] && [ "$d" != "${HQ_STABLE_DIR:-}" ] || continue
    for t in "$d"/tickets/*; do
      case "$t" in *.run | *'*') continue ;; esac
      [ -f "$t" ] && [ -f "$t.run" ] && ! hq_ticket_stale "$t" >/dev/null && n=$((n + 1))
    done
  done <<EOF
$(hq_legacy_dirs)
EOF
  printf '%s\n' "$n"
}

hq_cores() {
  local n
  n=$(sysctl -n hw.ncpu 2>/dev/null || getconf _NPROCESSORS_ONLN 2>/dev/null || echo 4)
  case "$n" in '' | *[!0-9]*) n=4 ;; esac
  printf '%s\n' "$n"
}

# Concurrent heavy jobs. One vitest run spreads over about seven cores of this
# machine (its worker pool plus node and esbuild), so cores / 7: four on the
# 28-core Mac Studio, never fewer than two.
hq_slots() {
  local s=${CA_HEAVY_QUEUE_SLOTS:-}
  if [ "$(hq_class)" = light ]; then
    # A light push is one tsc and a handful of tests, about four cores at its
    # widest: cores / 4, seven on the 28-core Mac Studio, never fewer than two.
    s=${CA_LIGHT_QUEUE_SLOTS:-}
    case "$s" in '' | *[!0-9]*) s=$(( $(hq_cores) / 4 )) ;; esac
    [ "$s" -ge 1 ] 2>/dev/null || s=1
    if [ -z "${CA_LIGHT_QUEUE_SLOTS:-}" ] && [ "$s" -lt 2 ]; then s=2; fi
    printf '%s\n' "$s"
    return 0
  fi
  case "$s" in '' | *[!0-9]*) s=$(( $(hq_cores) / 7 )) ;; esac
  [ "$s" -ge 1 ] 2>/dev/null || s=1
  if [ -z "${CA_HEAVY_QUEUE_SLOTS:-}" ] && [ "$s" -lt 2 ]; then s=2; fi
  printf '%s\n' "$s"
}

# The 1-minute load average (macOS vm.loadavg, Linux /proc/loadavg); fails when unknown.
hq_load1() {
  local l=
  if [ -n "${CA_HEAVY_QUEUE_LOAD_FILE:-}" ]; then
    l=$(head -n 1 "$CA_HEAVY_QUEUE_LOAD_FILE" 2>/dev/null | tr -d ' ')
  else
    l=$(sysctl -n vm.loadavg 2>/dev/null | tr -d '{}' | awk '{ print $1 }')
    [ -n "$l" ] || l=$(awk '{ print $1 }' /proc/loadavg 2>/dev/null)
  fi
  case "$l" in '' | *[!0-9.]*) return 1 ;; esac
  printf '%s\n' "$l"
}

# Above this 1-minute load a free slot is held while another heavy job runs.
# Default: one runnable process per core. Measured 2026-11-20: four admitted
# gates kept the load at 23-53 on 28 cores and each run failed a different
# 30-second harness timeout; slots alone cannot see the load other work adds.
hq_load_ceiling() {
  local c=${CA_HEAVY_QUEUE_LOAD_CEILING:-}
  # The light line has no load ceiling (see "THE LIGHT LINE").
  if [ "$(hq_class)" = light ]; then echo 0; return 0; fi
  case "$c" in '' | *[!0-9]*) c=$(hq_cores) ;; esac
  printf '%s\n' "$c"
}

# True when the ceiling is off, the load is unknown, or the load is at or under it.
hq_load_ok() {
  local c l
  c=$(hq_load_ceiling)
  [ "$c" -gt 0 ] 2>/dev/null || return 0
  l=$(hq_load1) || return 0
  awk -v l="$l" -v c="$c" 'BEGIN { exit !(l + 0 <= c + 0) }'
}

# MEMORY PRESSURE HOLDS A FREE SLOT TOO (2026-12-11). On 2026-12-10 07:48-07:59Z
# macOS killed processes under memory pressure while 121 node processes held
# ~135 GiB on this 96 GiB Mac; the load reached 231, diskutil timed out (false
# SSD alerts, incident 126cb728) and the heartbeat went silent (100b050f). The
# load ceiling sees the thrash only after it starts. A free slot is now also
# held while the kernel reports warn (2) or critical (4) pressure and another
# heavy job runs. An unknown level never holds (fail open), the first job always
# starts, and CA_HEAVY_QUEUE_MAX_WAIT still bounds the wait.
hq_pressure_level() {
  local p=
  if [ -n "${CA_HEAVY_QUEUE_PRESSURE_FILE:-}" ]; then
    p=$(head -n 1 "$CA_HEAVY_QUEUE_PRESSURE_FILE" 2>/dev/null | tr -d ' ')
  else
    p=$(sysctl -n kern.memorystatus_vm_pressure_level 2>/dev/null)
  fi
  case "$p" in '' | *[!0-9]*) return 1 ;; esac
  printf '%s\n' "$p"
}

hq_swap_used_mb() {
  local s=
  if [ -n "${CA_HEAVY_QUEUE_SWAP_FILE:-}" ]; then
    s=$(head -n 1 "$CA_HEAVY_QUEUE_SWAP_FILE" 2>/dev/null | tr -d ' ')
  else
    s=$(sysctl -n vm.swapusage 2>/dev/null | sed -n 's/.*used = \([0-9][0-9]*\).*/\1/p')
  fi
  case "$s" in '' | *[!0-9]*) return 1 ;; esac
  printf '%s\n' "$s"
}

# True when the guard is off, or both kernel pressure and swap usage are below
# their ceilings (unknown measurements fail open).
hq_memory_ok() {
  local p s c
  [ "${CA_HEAVY_QUEUE_MEMORY_GUARD:-on}" = off ] && return 0
  if p=$(hq_pressure_level); then
    [ "$p" -lt 2 ] 2>/dev/null || return 1
  fi
  c=${CA_HEAVY_QUEUE_SWAP_CEILING_MB:-24576}
  if [ "$c" -gt 0 ] 2>/dev/null && s=$(hq_swap_used_mb); then
    [ "$s" -lt "$c" ] 2>/dev/null || return 1
  fi
  return 0
}

hq_pressure_name() {
  local p s c
  p=$(hq_pressure_level 2>/dev/null || true)
  case "$p" in
    2) echo warn; return 0 ;;
    4) echo critical; return 0 ;;
  esac
  c=${CA_HEAVY_QUEUE_SWAP_CEILING_MB:-24576}
  if [ "$c" -gt 0 ] 2>/dev/null && s=$(hq_swap_used_mb 2>/dev/null) && [ "$s" -ge "$c" ] 2>/dev/null; then
    echo "swap=${s}MiB>=${c}MiB"
    return 0
  fi
  case "$p" in 1) echo normal ;; *) echo unknown ;; esac
}

# Run lengths (seconds) of the last finished heavy jobs, for the waiting ETA.
hq_record_run() {
  local t=$1 began q h
  began=$(cat "$t.run" 2>/dev/null)
  case "$began" in '' | *[!0-9]*) return 0 ;; esac
  q=$(dirname "$(dirname "$t")")
  h="$q/history"
  # A run longer than the maximum ticket age was a hang that got reaped, not a
  # heavy job: recording it would drag the median (and so the bound) upward.
  # On 2026-12-17 two hung pushes recorded 423737 s and 425314 s here.
  [ "$(( $(date +%s) - began ))" -le "$(hq_max_age "$q")" ] 2>/dev/null || return 0
  printf '%s\n' "$(( $(date +%s) - began ))" >> "$h" 2>/dev/null || return 0
  if [ "$(wc -l < "$h" 2>/dev/null | tr -d ' ')" -gt 60 ] 2>/dev/null; then
    tail -n 40 "$h" > "$h.$$" 2>/dev/null && mv -f "$h.$$" "$h" 2>/dev/null
  fi
  return 0
}

# Median recorded run length in seconds; fails when none is recorded. A line
# over six hours is a hang recorded by older code, never a typical job.
hq_typical_run() {
  [ -s "$1/history" ] || return 1
  sort -n "$1/history" 2>/dev/null | awk '/^[0-9]+$/ && $1 <= 21600 { a[n++] = $1 } END { if (n == 0) exit 1; print a[int((n - 1) / 2)] }'
}

# A SLOT IS NEVER HELD FOREVER (2026-12-17). Two `agent-push` tickets held two
# of the four slots for 4.9 days while `status` said "stale 0": their holder
# pids were alive (each wedged in its exit path on an unbounded push-lock
# release, one in a worktree that had been deleted), and a live pid was the
# only staleness rule, so every other push queued behind them. A running
# ticket is now stale when ANY of these holds:
#   - its holder pid is gone or now belongs to a later process (as before);
#   - the worktree it recorded (cwd=) no longer exists;
#   - it has held the slot longer than the maximum ticket age.
# The maximum age is CA_HEAVY_QUEUE_MAX_AGE, else max(7200, 10 x the median
# recorded run). 7200 s covers the longest legitimate agent-push hold: load
# wait 900 + push-lock wait 3600 + git push deadline 1800 = 6300 s.
hq_max_age() {
  local m=${CA_HEAVY_QUEUE_MAX_AGE:-} typ
  case "$m" in '' | *[!0-9]*) m= ;; esac
  if [ -z "$m" ]; then
    m=7200
    if [ -n "${1:-}" ] && typ=$(hq_typical_run "$1"); then
      [ $((typ * 10)) -gt "$m" ] && m=$((typ * 10))
    fi
  fi
  printf '%s\n' "$m"
}

# Prints why ticket $1 is stale and returns 0, or returns 1 for a healthy one.
# $2 is the maximum age (computed once by callers that scan many tickets).
hq_ticket_stale() {
  local t=$1 max=${2:-} cwd began age
  if ! hq_ticket_alive "$t"; then
    printf 'has no live holder\n'
    return 0
  fi
  cwd=$(hq_field "$t" cwd)
  if [ -n "$cwd" ] && [ ! -d "$cwd" ]; then
    printf 'is stale: its worktree %s no longer exists\n' "$cwd"
    return 0
  fi
  [ -f "$t.run" ] || return 1
  began=$(cat "$t.run" 2>/dev/null)
  case "$began" in '' | *[!0-9]*) return 1 ;; esac
  [ -n "$max" ] || max=$(hq_max_age "$(dirname "$(dirname "$t")")")
  age=$(( $(date +%s) - began ))
  if [ "$age" -gt "$max" ]; then
    printf 'is stale: it has held the slot %ss, over the %ss maximum ticket age (CA_HEAVY_QUEUE_MAX_AGE)\n' "$age" "$max"
    return 0
  fi
  return 1
}

# A TICKET WAITING FOR THE PUSH LOCK HOLDS NO SLOT (2026-12-17). Pushes from
# branches cut before #13548 still run their own copy of agent-push.sh, which
# takes a heavy slot FIRST and then waits up to an hour in
# `push-lock.mjs wait-acquire` while holding it. Current code takes the clone
# push lock first and the slot second. The two orders deadlock: at 12:33
# Chicago on 2026-12-17 all seven RUNNING tickets were old-order pushes idling
# in wait-acquire, and the push-lock holder (current order) sat WAITING behind
# them for a slot, so no push moved until CA_HEAVY_QUEUE_MAX_WAIT (45 min)
# expired. A holder that is waiting for the push lock is doing no heavy work
# and cannot proceed until the lock moves, so its ticket is IDLE: it is never
# counted ahead of a waiter and never counted as running for the load gate.
# It is not reaped (its holder is alive and within its limits); it simply
# stops blocking the line.
# Prints the --pid values of every live `push-lock.mjs wait-acquire`, one per
# line. CA_HEAVY_QUEUE_LOCK_WAITERS_FILE overrides the ps scan (tests).
hq_push_lock_waiters() {
  if [ -n "${CA_HEAVY_QUEUE_LOCK_WAITERS_FILE:-}" ]; then
    grep -E '^[0-9]+$' "$CA_HEAVY_QUEUE_LOCK_WAITERS_FILE" 2>/dev/null
    return 0
  fi
  ps -A -o command= 2>/dev/null | awk '
    /push-lock\.mjs wait-acquire/ {
      for (i = 1; i < NF; i++) if ($i == "--pid" && $(i + 1) ~ /^[0-9]+$/) print $(i + 1)
    }'
  return 0
}

# Is ticket $1 IDLE (its holder pid is in the waiter list $2, newline separated)?
hq_ticket_idle() {
  local pid
  pid=$(hq_field "$1" pid)
  case "$pid" in '' | *[!0-9]*) return 1 ;; esac
  case "
${2:-}
" in *"
$pid
"*) return 0 ;; esac
  return 1
}

# ", about N min (a heavy job typically runs M min)" for place $2 with $3 slots; empty without history.
hq_eta_note() {
  local typ waves
  typ=$(hq_typical_run "$1") || return 0
  waves=$(( ($2 + $3 - 1) / $3 ))
  printf ', about %s min (a heavy job typically runs %s min)' "$(( (typ * waves + 59) / 60 ))" "$(( (typ + 59) / 60 ))"
}

# When process $1 started, as something that never changes while it lives.
# On Linux that is the kernel's own counter (field 22 of /proc/<pid>/stat,
# ticks since boot). `ps -o lstart` there is the wall clock worked out again at
# every call from the boot time, so a clock correction moves it: a live holder
# read one second "later" was taken for a new process, declared dead and lost
# its slot (2026-12-25). macOS stores the wall-clock start with the process.
hq_pid_start() {
  local stat
  if stat=$(cat "/proc/$1/stat" 2>/dev/null) && [ -n "$stat" ]; then
    # The command name (field 2) may hold spaces and parentheses: read after it.
    printf '%s\n' "${stat##*) }" | awk '{ print "ticks " $20 }'
    return 0
  fi
  hq_pid_lstart "$1"
}
hq_pid_lstart() {
  ps -o lstart= -p "$1" 2>/dev/null | awk '{ $1 = $1; print }'
}

# The start of process $1 in the form recorded start $2 was written in.
hq_pid_start_like() {
  case "$2" in 'ticks '*) hq_pid_start "$1" ;; *) hq_pid_lstart "$1" ;; esac
}

hq_field() {
  sed -n "s/^$2=//p" "$1" 2>/dev/null | head -n 1
}

# Is the ticket's holder still the process that took it? Dead when the pid is
# gone, or when it now belongs to a later process (start time differs). A ps
# that prints nothing for a live pid (a loaded Mac) counts as alive.
hq_ticket_alive() {
  local pid start now
  pid=$(hq_field "$1" pid)
  start=$(hq_field "$1" start)
  case "$pid" in '' | *[!0-9]*) return 1 ;; esac
  kill -0 "$pid" 2>/dev/null || {
    # EPERM (another user's live process) is alive; ESRCH is gone.
    ps -p "$pid" >/dev/null 2>&1 || return 1
  }
  now=$(hq_pid_start_like "$pid" "$start")
  if [ -n "$start" ] && [ -n "$now" ] && [ "$now" != "$start" ]; then return 1; fi
  return 0
}

# Is pid $1 this shell or one of its ancestors? Never terminate those.
hq_is_self_or_ancestor() {
  local p=$$ n=0
  while [ -n "$p" ] && [ "$p" -gt 1 ] 2>/dev/null && [ "$n" -lt 64 ]; do
    [ "$p" = "$1" ] && return 0
    p=$(ps -o ppid= -p "$p" 2>/dev/null | tr -d ' ')
    n=$((n + 1))
  done
  return 1
}

# Can the live holder of ticket $1 be POSITIVELY identified as the heavy-queue
# job that took it? Its recorded start time must match (same process, not a
# reused pid), and its command line must equal the one recorded at acquire
# (cmd=), or, for a ticket older code wrote without cmd=, be one of the queue's
# own entry points. Anything else is never signalled.
hq_is_queue_job() {
  local t=$1 pid start now cmd rec
  pid=$(hq_field "$t" pid)
  start=$(hq_field "$t" start)
  case "$pid" in '' | *[!0-9]*) return 1 ;; esac
  [ -n "$start" ] || return 1
  now=$(hq_pid_start_like "$pid" "$start")
  [ -n "$now" ] && [ "$now" = "$start" ] || return 1
  hq_is_self_or_ancestor "$pid" && return 1
  cmd=$(ps -o command= -p "$pid" 2>/dev/null | awk '{ $1 = $1; print }')
  [ -n "$cmd" ] || return 1
  rec=$(hq_field "$t" cmd)
  if [ -n "$rec" ]; then
    [ "$rec" = "$cmd" ] || return 1
  fi
  case "$cmd" in
    *agent-push.sh* | *heavy-queue.sh* | *pre-push*) return 0 ;;
  esac
  return 1
}

# SIGTERM pid $1 and every descendant (a hung exit trap waits on a foreground
# child, so the shell alone would never act on it), then SIGKILL whatever of
# that tree is still running five seconds later.
hq_terminate_tree() {
  local root=$1 tree p tries=0
  tree=$(ps -A -o pid= -o ppid= 2>/dev/null | awk -v r="$root" '
    { parent[$1] = $2; order[NR] = $1 }
    END {
      found[r] = 1; grew = 1
      while (grew) {
        grew = 0
        for (i = 1; i <= NR; i++) { p = order[i]; if (!(p in found) && (parent[p] in found)) { found[p] = 1; grew = 1 } }
      }
      for (p in found) print p
    }' | tr '\n' ' ')
  [ -n "${tree// /}" ] || tree=$root
  for p in $tree; do kill -TERM "$p" 2>/dev/null; done
  while [ "$tries" -lt 20 ]; do
    local alive=
    for p in $tree; do kill -0 "$p" 2>/dev/null && alive=1; done
    [ -n "$alive" ] || return 0
    sleep 0.25
    tries=$((tries + 1))
  done
  for p in $tree; do kill -KILL "$p" 2>/dev/null; done
  return 0
}

# Remove a stale ticket (stale-slot recovery), say whose it was and why, and
# log it to <queue>/reaped.log. A holder that is still running (worktree gone,
# over the maximum age) is terminated only when hq_is_queue_job identifies it.
hq_reap() {
  local t=$1 why=${2:-has no live holder} pid label q extra=''
  pid=$(hq_field "$t" pid)
  label=$(hq_field "$t" label)
  q=$(dirname "$(dirname "$t")")
  if [ "$why" != 'has no live holder' ] && hq_ticket_alive "$t"; then
    if hq_is_queue_job "$t"; then
      hq_terminate_tree "$pid"
      extra="; terminated its process tree (pid $pid)"
    else
      extra="; pid $pid was left running (not positively identified as a heavy-queue job)"
    fi
  fi
  hq_say "recovered a stale slot: ticket $(basename "$t") ($label, pid $pid) $why$extra."
  printf '%s ticket=%s pid=%s label=%s reason=%s%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$(basename "$t")" "$pid" "$label" "$why" "$extra" >> "$q/reaped.log" 2>/dev/null
  rm -f "$t" "$t.run" 2>/dev/null
}

# A short mutex around the ticket counter. A mutex older than 30 seconds
# belongs to a holder that died inside the critical section.
# MKDIR DOES NOT NAME THE WINNER (2026-12-25). Ubuntu 26.04 ships the Rust
# coreutils, whose mkdir answers 0 to several callers that race for one folder
# (23 of 400 tries of four callers; GNU and macOS 0). Two pushes then took the
# same ticket. The winner is whoever creates mutex/owner under noclobber,
# which is open(O_EXCL) in the kernel. The folder stays: checkouts from before
# this change wait on it.
hq_lock() {
  local q=$1 tries=0 age
  while ! { mkdir "$q/mutex" 2>/dev/null && (set -C; : > "$q/mutex/owner") 2>/dev/null; }; do
    if [ -d "$q/mutex" ]; then
      age=$(stat -c %Y "$q/mutex" 2>/dev/null || stat -f %m "$q/mutex" 2>/dev/null)
      case "$age" in '' | *[!0-9]*) age=$(date +%s) ;; esac
      age=$(( $(date +%s) - age ))
      if [ "$age" -gt 30 ]; then
        hq_unlock "$q"
        continue
      fi
    elif ! [ -d "$q" ] || ! [ -w "$q" ]; then
      return 1
    fi
    # No mutex now, in a usable queue: its holder released it between our
    # mkdir and this look (2026-11-29). Try again; reading that as a broken
    # queue made the job run unqueued, beside the one it was waiting for.
    tries=$((tries + 1))
    [ "$tries" -gt 300 ] && return 1
    sleep 0.1
  done
  return 0
}

hq_unlock() {
  rm -f "$1/mutex/owner" 2>/dev/null
  rmdir "$1/mutex" 2>/dev/null
}

hq_failopen() {
  hq_say "WARNING: the heavy-job queue is unavailable ($1); running now without it, exactly as before the queue existed. No check is skipped."
  HQ_STATE=failopen
  HQ_TICKET=
}

# THE CLONE PUSH LOCK HOLDER NEVER WAITS FOR A SLOT (2026-12-17, harden21).
#
# WHAT BROKE. #13548 made scripts/agent-push.sh take the clone push lock
# (scripts/ops/push-lock.mjs) BEFORE its heavy slot, so a lock holder could
# wait here; pushes from worktrees that had not merged it still took a slot
# FIRST and then waited for the lock. On 2026-12-17 the holder of the lock
# (agent/plo-lead21/determinism-inputs, from 11:53 AM Chicago) waited here for
# a slot while every running slot was a push waiting for that lock: a cycle,
# broken only when the waiters ran out their 3600 s lock budget, one by one.
#
# THE RULE. The lock is single, so the push holding it is the one push that
# can make progress; every other push is waiting for it. It is admitted at
# once, above the slot count, and the cycle cannot form whatever order an
# older checkout takes the two in. At most ONE such admission exists at a time
# (the ticket carries lockholder=1; a second live one queues normally), so the
# Mac runs at most slots + 1 heavy jobs. Every check still runs.
# Pinned by tests/a-push-holding-the-clone-lock-never-waits-for-a-slot.law.test.ts.
hq_live_lockholder() { # $1 queue dir, $2 own ticket: is another live ticket admitted as the lock holder?
  local other maxage
  maxage=$(hq_max_age "$1")
  for other in "$1"/tickets/*; do
    case "$other" in *.run | *'*') continue ;; esac
    [ "$other" = "$2" ] && continue
    [ -f "$other" ] && [ -f "$other.run" ] || continue
    [ "$(hq_field "$other" lockholder)" = 1 ] || continue
    hq_ticket_stale "$other" "$maxage" >/dev/null && continue
    return 0
  done
  return 1
}

hq_acquire() {
  local label=${1:-heavy job} q seq slots t other ahead running legacy pos waited=0 last_note=-1 max poll began maxage why idle class noun
  class=$(hq_class)
  noun=heavy-job
  [ "$class" = light ] && noun=light-push
  HQ_STATE=
  HQ_TICKET=
  if [ "${CA_HEAVY_QUEUE:-on}" = off ]; then
    hq_say "queue off (CA_HEAVY_QUEUE=off): $label runs now; every check still runs."
    HQ_STATE=off
    return 0
  fi
  if [ -n "${HQ_HELD_TICKET:-}" ] && [ -f "$HQ_HELD_TICKET" ] && hq_ticket_alive "$HQ_HELD_TICKET"; then
    HQ_STATE=nested
    return 0
  fi
  q=$(hq_dir) || { hq_failopen "no writable queue directory"; return 0; }
  [ -n "${HQ_DIR_NOTE:-}" ] && hq_say "note: $HQ_DIR_NOTE"
  hq_lock "$q" || { hq_failopen "could not take the counter mutex in $q"; return 0; }
  seq=$(cat "$q/seq" 2>/dev/null)
  case "$seq" in '' | *[!0-9]*) seq=0 ;; esac
  seq=$((10#$seq + 1))
  t=$(printf '%s/tickets/%012d' "$q" "$seq")
  if ! printf '%s\n' "$seq" > "$q/seq.new" 2>/dev/null || ! mv -f "$q/seq.new" "$q/seq" 2>/dev/null ||
    ! {
      printf 'pid=%s\n' "${HQ_OWNER_PID:-$$}"
      printf 'start=%s\n' "$(hq_pid_start "${HQ_OWNER_PID:-$$}")"
      printf 'label=%s\n' "$label"
      printf 'cwd=%s\n' "$PWD"
      printf 'cmd=%s\n' "$(ps -o command= -p "${HQ_OWNER_PID:-$$}" 2>/dev/null | awk '{ $1 = $1; print }')"
      printf 'enqueued=%s\n' "$(date +%s)"
    } > "$t" 2>/dev/null; then
    hq_unlock "$q"
    rm -f "$t" 2>/dev/null
    hq_failopen "could not write a ticket in $q"
    return 0
  fi
  hq_unlock "$q"
  HQ_TICKET=$t
  if [ "$class" = heavy ] && [ "${HQ_LOCK_HOLDER:-}" = 1 ] && [ "${CA_HEAVY_QUEUE_LOCK_HOLDER_BYPASS:-on}" != off ] && ! hq_live_lockholder "$q" "$t"; then
    printf 'lockholder=1\n' >> "$t" 2>/dev/null
    date +%s > "$t.run" 2>/dev/null
    HQ_STATE=admitted
    HQ_HELD_TICKET=$t
    export HQ_HELD_TICKET
    hq_say "admitted $label at once: it holds the clone push lock, and the pushes waiting for that lock may hold every slot (one extra slot at most; no check is skipped)."
    return 0
  fi
  slots=$(hq_slots)
  max=${CA_HEAVY_QUEUE_MAX_WAIT:-2700}
  poll=${CA_HEAVY_QUEUE_POLL:-2}
  case "$max" in '' | *[!0-9]*) max=2700 ;; esac
  began=$(date +%s)
  while :; do
    if [ ! -f "$t" ]; then
      # Another waiter judged this holder dead (a ps that failed under load).
      # Take a fresh ticket rather than run unqueued.
      hq_say "this ticket was reclaimed; taking a new one."
      hq_acquire "$label"
      return 0
    fi
    ahead=0
    running=0
    maxage=$(hq_max_age "$q")
    idle=$(hq_push_lock_waiters)
    for other in "$q"/tickets/*; do
      case "$other" in *.run | *'*') continue ;; esac
      [ "$other" = "$t" ] && break
      [ -f "$other" ] || continue
      # A dead holder, a deleted worktree or a ticket past the maximum age is
      # stale: its slot is free (see "A SLOT IS NEVER HELD FOREVER").
      if why=$(hq_ticket_stale "$other" "$maxage"); then
        hq_reap "$other" "$why"
      elif hq_ticket_idle "$other" "$idle"; then
        # Waiting for the push lock: no heavy work, holds no slot (see "A
        # TICKET WAITING FOR THE PUSH LOCK HOLDS NO SLOT").
        :
      else
        ahead=$((ahead + 1))
        [ -f "$other.run" ] && running=$((running + 1))
      fi
    done
    legacy=$(hq_legacy_running)
    ahead=$((ahead + legacy))
    running=$((running + legacy))
    # A slot is free, and either nothing heavy runs (never a deadlock: the
    # first job always starts) or the machine is under its load ceiling.
    if [ "$ahead" -lt "$slots" ] && { [ "$running" -eq 0 ] || { hq_load_ok && hq_memory_ok; }; }; then
      date +%s > "$t.run" 2>/dev/null
      HQ_STATE=admitted
      if [ "$class" = heavy ]; then
        HQ_HELD_TICKET=$t
        export HQ_HELD_TICKET
      fi
      [ "$waited" -gt 0 ] && hq_say "admitted $label after ${waited}s."
      return 0
    fi
    if [ "$waited" -ge "$max" ]; then
      date +%s > "$t.run" 2>/dev/null
      HQ_STATE=timeout
      if [ "$class" = heavy ]; then
        HQ_HELD_TICKET=$t
        export HQ_HELD_TICKET
      fi
      hq_say "WARNING: waited ${waited}s (CA_HEAVY_QUEUE_MAX_WAIT) for a slot; running $label now. No check is skipped."
      return 0
    fi
    if [ "$last_note" -lt 0 ] || [ $((waited - last_note)) -ge 60 ]; then
      if [ "$ahead" -lt "$slots" ] && ! hq_memory_ok; then
        hq_say "a slot is free for $label, but macOS reports $(hq_pressure_name) memory pressure while $running $noun(s) run; holding until the pressure is normal or one finishes (CA_HEAVY_QUEUE_MEMORY_GUARD)."
      elif [ "$ahead" -lt "$slots" ]; then
        hq_say "a slot is free for $label, but the 1-minute load $(hq_load1 2>/dev/null || echo '?') is above the ceiling $(hq_load_ceiling) while $running heavy job(s) run; holding until the load drops or one finishes (CA_HEAVY_QUEUE_LOAD_CEILING)."
      else
        pos=$((ahead - slots + 1))
        hq_say "waiting for a $noun slot for $label: $ahead live jobs ahead of it, $slots run at once; place $pos in the waiting line$(hq_eta_note "$q" "$pos" "$slots") (bash scripts/heavy-queue.sh status)."
      fi
      last_note=$waited
    fi
    sleep "$poll" 2>/dev/null || sleep 2
    waited=$(( $(date +%s) - began ))
  done
}

hq_release() {
  case "${HQ_STATE:-}" in
    admitted | timeout)
      if [ -n "${HQ_TICKET:-}" ]; then
        hq_record_run "$HQ_TICKET"
        rm -f "$HQ_TICKET" "$HQ_TICKET.run" 2>/dev/null
      fi
      if [ "${HQ_HELD_TICKET:-}" = "${HQ_TICKET:-}" ]; then unset HQ_HELD_TICKET; fi
      ;;
  esac
  HQ_STATE=
  HQ_TICKET=
  return 0
}
