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

# NODE_OPTIONS for a type check: the caller's options, with the heap raised to CA_TSC_HEAP_MB unless the caller
# already asked for more. Never lowers a larger heap the caller set.
ca_tsc_node_options() {
  local cur="${NODE_OPTIONS:-}" have
  have=$(printf '%s' "$cur" | sed -n 's/.*--max-old-space-size=\([0-9][0-9]*\).*/\1/p')
  if [ -n "$have" ] && [ "$have" -ge "$CA_TSC_HEAP_MB" ]; then
    printf '%s' "$cur"
    return 0
  fi
  cur=$(printf '%s' "$cur" | sed 's/--max-old-space-size=[0-9]*//g; s/^ *//; s/ *$//')
  printf '%s' "${cur:+$cur }--max-old-space-size=$CA_TSC_HEAP_MB"
}
