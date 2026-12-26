#!/usr/bin/env bash
# THE PATHS A PLAYER WAITS ON, BEFORE AND AFTER A PULL REQUEST'S MIGRATIONS, ON A FULL-SIZE LEDGER (2026-12-26).
#
# Runs against a THROWAWAY database that already holds production's schema (restore-schema-for-rehearsal.sh):
#   1. what main holds and production has not installed yet goes in, so none of it is charged to this pull request;
#   2. the invented world is loaded (world.sql, fill.sql) and every path is played: BEFORE;
#   3. this pull request's migrations go in, each one's own reads counted, and every path is played again: AFTER;
#   4. the two are compared (measure.py), and the double save race is run on the hand save now in force (race.py).
#
#   REHEARSAL_PSQL / REHEARSAL_ADMIN_PSQL   psql prefixes for the throwaway database, as `postgres` and as a superuser
#   MIG_DIR INSTALLED CHANGED EVIDENCE TABLE_STATS   as in rehearse-window-queue.sh
#
# Prints and writes to $EVIDENCE/verdict one of: fine, slower, unknown. Exit 0, 1 or 3, never one for another.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../../.." && pwd)"
: "${REHEARSAL_PSQL:?}" "${REHEARSAL_ADMIN_PSQL:?}" "${MIG_DIR:?}" "${INSTALLED:?}" "${CHANGED:?}" "${EVIDENCE:?}" "${TABLE_STATS:?}"
read -r -a PSQL <<<"$REHEARSAL_PSQL"
read -r -a ADMIN_PSQL <<<"$REHEARSAL_ADMIN_PSQL"
QUEUE="$ROOT/scripts/ci/window-queue-rehearsal.mjs"
mkdir -p "$EVIDENCE"
say() { echo "$*"; echo "$*" >> "${GITHUB_STEP_SUMMARY:-/dev/null}"; }
finish() {
  echo "$1" > "$EVIDENCE/verdict"
  case "$1" in fine) exit 0 ;; slower) exit 1 ;; *) exit 3 ;; esac
}
unknown() { say "COULD NOT TELL: $*"; finish unknown; }
# A step that stops this script for a reason nobody foresaw is "could not tell", and never a slower path.
trap 'say "COULD NOT TELL: line $LINENO stopped the measurement"; finish unknown' ERR

say "### The paths a player waits on, on a full-size ledger"
say '```'
ORDINARY="$(node "$ROOT/scripts/ci/ordinary-migration-proofs.mjs" plan "$MIG_DIR" "$INSTALLED" "$CHANGED")"
WINDOW="$(node "$QUEUE" plan "$MIG_DIR" "$INSTALLED" "$CHANGED")"
mapfile -t MINE < <(jq -r '.changed[]' <<<"$ORDINARY")
mapfile -t MY_WINDOW < <(jq -r '.changedWindow[]' <<<"$WINDOW")
# Some migrations arm a guard that refuses by who is connected, which would refuse everything after it here.
disarm() { node "$QUEUE" disarm-session-guards | "${ADMIN_PSQL[@]}" -X -q > /dev/null 2>&1 || true; }

while IFS= read -r f; do
  [ -n "$f" ] || continue
  "${PSQL[@]}" -X -q -v ON_ERROR_STOP=1 < "$MIG_DIR/$f" > "$EVIDENCE/$f.log" 2>&1 || say "note: main's queued $f did not install here"
  disarm
done < <(jq -r '.prerequisites[]' <<<"$ORDINARY")
while IFS= read -r f; do
  [ -n "$f" ] || continue
  node "$QUEUE" sql "$MIG_DIR" "$f" | "${PSQL[@]}" -X -q -v ON_ERROR_STOP=1 > "$EVIDENCE/$f.log" 2>&1 || say "note: main's queued window file $f did not install here"
  disarm
done < <(jq -r '.window - .changedWindow | .[]' <<<"$WINDOW")

if [ $(( ${#MINE[@]} + ${#MY_WINDOW[@]} )) -eq 0 ]; then
  say "FINE: production already holds every migration this pull request changes; there is nothing to measure."
  say '```'
  finish fine
fi

python3 "$HERE/measure.py" load "$TABLE_STATS" | tee "$EVIDENCE/load.txt" || unknown "$(tail -1 "$EVIDENCE/load.txt")"
# A deferred rule runs at COMMIT, after the function that caused it has returned. With the caller's rights it then runs
# as whoever is connected, and on the engine's own database lane that login may read nothing: on December 26 one such
# rule rolled back every hand save that emptied a seat (20261226222605). No pull request adds another.
at_commit() {
  "${PSQL[@]}" -X -qAt -v ON_ERROR_STOP=1 -c "SELECT t.tgrelid::regclass || '.' || t.tgname FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
    WHERE t.tgdeferrable AND NOT t.tgisinternal AND NOT p.prosecdef ORDER BY 1"
}
at_commit > "$EVIDENCE/at-commit-before.txt"
echo "Before:"
python3 "$HERE/measure.py" paths "$EVIDENCE/before.json"
INSTALLS=()
for f in "${MINE[@]}" "${MY_WINDOW[@]}"; do
  cp "$MIG_DIR/$f" "$EVIDENCE/$f"
  python3 "$HERE/measure.py" install "$EVIDENCE/$f" "$EVIDENCE/$f.json"
  INSTALLS+=("$EVIDENCE/$f.json")
  disarm
done
python3 "$HERE/measure.py" analyze-new
echo "With this pull request:"
python3 "$HERE/measure.py" paths "$EVIDENCE/after.json"

answer=0
python3 "$HERE/measure.py" compare "$EVIDENCE/before.json" "$EVIDENCE/after.json" "${INSTALLS[@]}" --accepted "$EVIDENCE"/*.sql > "$EVIDENCE/answer.txt" || answer=$?
say "$(cat "$EVIDENCE/answer.txt")"
race=0
python3 "$HERE/race.py" > "$EVIDENCE/race.txt" || race=$?
say ""
say "The double save race. $(cat "$EVIDENCE/race.txt")"
say '```'
at_commit > "$EVIDENCE/at-commit-after.txt"
added="$(LC_ALL=C comm -13 <(LC_ALL=C sort "$EVIDENCE/at-commit-before.txt") <(LC_ALL=C sort "$EVIDENCE/at-commit-after.txt") | paste -sd' ' -)"
if [ -n "$added" ]; then
  say "REFUSED: these rules run at COMMIT with the caller's rights: $added. Make their functions SECURITY DEFINER."
  finish slower
fi
if [ "$answer" = 1 ] || [ "$race" = 1 ]; then finish slower; fi
if [ "$answer" = 0 ] && [ "$race" = 0 ]; then finish fine; fi
finish unknown
