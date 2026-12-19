#!/usr/bin/env bash
# A LIGHTNING PRIME-TIME EVENING IS PLAYED BEFORE MERGE (2026-12-18; #13646 and
# #13648 each proved themselves and together left prime time unmeetable). Plays
# scripts/ci/sql/lightning-prime-time-evening.sql for every production row of
# public.cash_lightning_prime_time on a THROWAWAY copy of production's schema
# that already holds the queue ahead of this pull request and its migrations.
#
#   REHEARSAL_ADMIN_PSQL  superuser psql argv prefix for the throwaway database
#   MIG_DIR               main's migrations overlaid with the pull request's files
#   CHANGED               file of migration names the pull request adds or modifies
#   ROWS                  the capture's lightning-prime-time-rows.json
#   EVIDENCE              output directory
# A pull request whose migrations touch what the evening reads
# (lightning-prime-time-evening.mjs PRIME_TIME_PATHS, or a CHECK on cash_games)
# fails when the evening fails or cannot be played. Any other pull request
# only reports it: a failing evening there is main's, not the pull request's.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
: "${REHEARSAL_ADMIN_PSQL:?}" "${MIG_DIR:?}" "${CHANGED:?}" "${ROWS:?}" "${EVIDENCE:?}"
read -r -a ADMIN_PSQL <<<"$REHEARSAL_ADMIN_PSQL"
TOOL="$ROOT/scripts/ci/lightning-prime-time-evening.mjs"
mkdir -p "$EVIDENCE"
SUMMARY="$EVIDENCE/summary.md"
: > "$SUMMARY"
say() { echo "$*" | tee -a "$SUMMARY" >&2; echo "$*" >> "${GITHUB_STEP_SUMMARY:-/dev/null}"; }

say "### A Lightning prime-time evening on production's schema"
say ""
if [ "${EVENING_ALWAYS_GATED:-0}" = 1 ]; then
  # The afternoon rehearsal (schedule): tonight's build, so the evening is its own.
  GATED=1
  say "- the afternoon rehearsal of tonight's build: a failing evening fails this run and reaches the lightning alerts."
elif touching="$(node "$TOOL" touches "$MIG_DIR" "$CHANGED")"; then
  GATED=1
  say "- this pull request changes what the evening reads: $(echo "$touching" | sed 's/^/`/;s/$/`/' | paste -sd, - | sed 's/,/, /g')"
else
  GATED=0
  say "- this pull request's migrations do not touch what the evening reads; the evening is reported, not charged to it."
fi

verdict() {
  if [ "$GATED" = 1 ]; then
    say ""
    say "**REFUSED**: $1 A Lightning game ruled in public.cash_lightning_prime_time must convert at its floor, fill its pool and pass its in-window floor check with the queue ahead and this pull request installed."
    exit 1
  fi
  say ""
  say "NOTE (not this pull request's): $1"
  echo "::warning title=Lightning prime-time evening::$1"
  exit 0
}

if [ ! -s "$ROWS" ] || [ "$(jq '.prime_time | length' "$ROWS" 2>/dev/null || echo 0)" -eq 0 ]; then
  verdict "production's prime-time rows were not captured; the evening is UNKNOWN, not passed."
fi
if node "$TOOL" sql "$ROWS" | "${ADMIN_PSQL[@]}" -X -q > "$EVIDENCE/evening.log" 2>&1; then
  grep -oE 'pte\|.*' "$EVIDENCE/evening.log" | sed 's/^pte|/- /;s/|/: /' | while IFS= read -r l; do say "$l"; done
  if ! grep -q 'pte|ALL|' "$EVIDENCE/evening.log"; then
    verdict "the evening did not report its end; see evening.log."
  fi
  say ""
  say "OK: every prime-time row converts at its floor with nobody present, fills to its target, passes the in-window floor check and returns to normal after its window."
  exit 0
fi
grep -oE 'pte\|.*' "$EVIDENCE/evening.log" | sed 's/^pte|/- /;s/|/: /' | while IFS= read -r l; do say "$l"; done || true
verdict "$(grep -m1 -E 'ERROR' "$EVIDENCE/evening.log" | sed 's/^ERROR: *//' | cut -c1-400)"
