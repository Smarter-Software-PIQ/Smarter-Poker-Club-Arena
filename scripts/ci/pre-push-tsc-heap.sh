#!/usr/bin/env bash
# THE PRE-PUSH TYPE CHECKS CARRY THEIR OWN HEAP (2026-12-17, harden21). Sourced by .husky/pre-push.
#
# WHAT BROKE. The hook ran `tsc --noEmit` for server/ with Node's default heap (about 4.2 GB on this Mac).
# The server program outgrew it: measured 2026-12-17 on main 9c3290e8, `server/node_modules/.bin/tsc --noEmit`
# aborted with "JavaScript heap out of memory" (exit 134) at the default heap, after 60 s, on main itself, so
# EVERY push that touched server/ was refused for a reason that was not the change. Agents worked around it by
# exporting NODE_OPTIONS=--max-old-space-size=12000 by hand, which nothing recorded and nothing checked.
# Hosted CI never saw it: its server type check (`npm run build`) and engine lint already set 6144 MB.
#
# MEASURED (2026-12-17, --extendedDiagnostics, 5,396 files):
#   server tsc: Memory used 5,922,767 K with a 12 GB heap (RSS 6.3 GB); OOM at the default heap.
#   root tsc:   Memory used 2,626,576 K (RSS 3.1 GB); passes at the default heap.
# SIZE: 10240 MB, about 1.7x the server peak. The Mac Studio has 96 GB and the heavy queue runs 4 jobs at once.
# Re-measure and raise this number (never lower it below the measured peak) when the server program grows;
# tests/the-pre-push-type-checks-carry-their-own-heap.law.test.ts pins it.
CA_TSC_HEAP_MB=10240

# A HEAP THE MACHINE DOES NOT HAVE IS NO HEAP (2026-12-24). A cloud agent's container has 8 GB. Told it may use
# 10 GB, V8 put off collecting until the kernel killed the compiler, and the hook said "the server does not
# type-check" about code that does: three pushes were refused that way. The same check passes there in 192 s with
# 6600 MB. So the heap is the smaller of the size above and 82% of the machine's memory. A machine whose memory
# cannot be read, and any with more than 12.5 GB, keeps the size above.
ca_machine_memory_mb() {
  if [ -r /proc/meminfo ]; then
    awk '/^MemTotal:/ { print int($2 / 1024) }' /proc/meminfo
  else
    sysctl -n hw.memsize 2>/dev/null | awk '{ print int($1 / 1048576) }'
  fi
}
ca_exceeds_machine() {
  local machine
  machine=$(ca_machine_memory_mb)
  printf '%s' "$machine" | grep -qE '^[1-9][0-9]{3,}$' && [ "$1" -ge "$machine" ]
}
ca_tsc_heap_mb() {
  local machine
  machine=$(ca_machine_memory_mb)
  if printf '%s' "$machine" | grep -qE '^[1-9][0-9]{3,}$' && [ $((machine * 82 / 100)) -lt "$CA_TSC_HEAP_MB" ]; then
    printf '%s' $((machine * 82 / 100))
  else
    printf '%s' "$CA_TSC_HEAP_MB"
  fi
}

# NODE_OPTIONS for a type check: the caller's options, with the heap raised to ca_tsc_heap_mb unless the caller
# already asked for more. Never lowers a larger heap the caller set.
ca_tsc_node_options() {
  local cur="${NODE_OPTIONS:-}" have want
  want=$(ca_tsc_heap_mb)
  have=$(printf '%s' "$cur" | sed -n 's/.*--max-old-space-size=\([0-9][0-9]*\).*/\1/p')
  # A preset larger than the whole machine is not a larger heap: the cloud image exports 8192 on 8023 MB.
  if [ -n "$have" ] && [ "$have" -ge "$want" ] && ! ca_exceeds_machine "$have"; then
    printf '%s' "$cur"
    return 0
  fi
  cur=$(printf '%s' "$cur" | sed 's/--max-old-space-size=[0-9]*//g; s/^ *//; s/ *$//')
  printf '%s' "${cur:+$cur }--max-old-space-size=$want"
}

# TYPE CHECKS FIT THE MEMORY (2026-12-26). At 11:21 PM Chicago on December 25 the Mac Studio (96 GB) restarted.
# macOS had been killing programs for want of memory since 11:07: fourteen node processes of 7 to 10 GB, started
# within four minutes of each other, on top of one 28.5 GB Python job. The push queue counts processors (4 heavy and
# 7 light pushes at once) and looks at memory only when it lets a job in, before that job has grown. Eleven type
# checks at the size above are 110 GB.
#
# So a type check also waits in a line of its own, as long as the machine's memory: 45% of it, over the heap one
# check may use (four on the Mac Studio, one on a small machine). It is the same queue code in a folder of its own,
# so a dead or over-age holder is reaped the same way. Nothing in this line waits for any other line, so it cannot
# deadlock, and no check is skipped. scripts/dev/typecheck.sh runs a check by hand through the same line.
ca_tsc_at_once() {
  local machine n=0
  machine=$(ca_machine_memory_mb)
  if printf '%s' "$machine" | grep -qE '^[1-9][0-9]{3,}$'; then n=$((machine * 45 / 100 / CA_TSC_HEAP_MB)); fi
  [ "$n" -ge 1 ] || n=1
  printf '%s' "$n"
}
CA_TSC_QUEUE_LIB="${BASH_SOURCE[0]%/*}/../lib/heavy-queue.sh"
ca_tsc_in_line() {
  if { [ "$(uname -s)" != Darwin ] && [ -z "${CA_TSC_QUEUE_DIR:-}" ]; } || [ ! -r "$CA_TSC_QUEUE_LIB" ]; then
    "$@"
    return $?
  fi
  (
    # shellcheck source=scripts/lib/heavy-queue.sh
    . "$CA_TSC_QUEUE_LIB" || exec "$@"
    # The push's own slot is another line's: hold it and wait here as well.
    unset HQ_HELD_TICKET
    HQ_STATE='' HQ_TICKET=''
    export CA_HEAVY_QUEUE_DIR="${CA_TSC_QUEUE_DIR:-$HQ_STABLE_DIR/type-checks}"
    CA_HEAVY_QUEUE_SLOTS=$(ca_tsc_at_once)
    export CA_HEAVY_QUEUE_SLOTS CA_HEAVY_QUEUE_LOAD_CEILING=0
    # Not the subshell's: a signal must give the place back too.
    trap hq_release EXIT
    trap 'exit 129' HUP
    trap 'exit 130' INT
    trap 'exit 143' TERM
    hq_acquire 'type check'
    "$@"
  )
}
