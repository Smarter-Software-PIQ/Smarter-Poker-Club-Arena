#!/usr/bin/env bash
# Type-check by hand without running the machine out of memory.
#   bash scripts/dev/typecheck.sh [client|server|all]   (default: all)
# The same compiler, heap and line the pre-push hook uses
# (scripts/ci/pre-push-tsc-heap.sh, "TYPE CHECKS FIT THE MEMORY").
set -uo pipefail
top=$(git rev-parse --show-toplevel) || exit 2
. "$top/scripts/ci/pre-push-tsc-heap.sh"
what=${1:-all}
case "$what" in client | server | all) ;; *) echo "usage: $0 [client|server|all]" >&2; exit 2 ;; esac
rc=0
for part in client server; do
  [ "$what" = all ] || [ "$what" = "$part" ] || continue
  dir=$top
  [ "$part" = server ] && dir=$top/server
  echo "[typecheck] $part"
  (cd "$dir" && NODE_OPTIONS="$(ca_tsc_node_options)" ca_tsc_in_line "$dir/node_modules/.bin/tsc" --noEmit) || rc=1
done
exit "$rc"
