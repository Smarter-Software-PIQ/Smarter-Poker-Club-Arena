#!/usr/bin/env bash
# The migrations a candidate adds that the Backup's copy does not hold yet.
#
# Such a build would be judged on a database it will never meet, so it is not
# played. A file that waits for the daily maintenance window, or that says it was
# superseded, is different: production does not hold it either, and the candidate
# is deployed without it. Counted as missing, one waiting file kept every build of
# December 26 from being played until 4 AM.
#
# Usage: missing-migrations.sh <serving sha> <candidate sha> <schema-evidence.json>
set -euo pipefail
serving="$1" candidate="$2" evidence="$3"
git diff --name-only --diff-filter=A "$serving" "$candidate" -- supabase/migrations | while read -r file; do
  version="$(grep -oE '[0-9]{14}' <<< "${file##*/}" | head -1 || true)"
  [ -n "$version" ] || continue
  jq -e --arg v "$version" 'any(.migrations[]; .[0] == $v)' "$evidence" > /dev/null && continue
  sql="$(git show "$candidate:$file")"
  grep -qiE '^--[[:space:]]*(@install-window:|SUPERSEDED BY([^[:alnum:]_]|$))' <<< "$sql" && continue
  echo "$version"
done | paste -sd' ' -
