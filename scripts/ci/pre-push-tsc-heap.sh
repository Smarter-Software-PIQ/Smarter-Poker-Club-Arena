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
