#!/usr/bin/env bash
# ═══════════════════════════════════════════════════════════════════════════
# LIGHTNING PRIME TIME CALLS ITS PLAYERS, PROVEN BY EXECUTION (2026-12-18)
# ═══════════════════════════════════════════════════════════════════════════
#
# 20261219003307's promises are SQL, and a string match cannot execute one.
# This stands up a THROWAWAY Postgres, builds the relations the alert reads in
# production's shape (scripts/ci/sql/lightning-prime-time-alert/01-fixture.sql),
# applies the migration, and plays one evening with fixed instants (02-proof):
#   T1 nothing before 16:55 Chicago          T6 once a day, again the next day
#   T2 a game not running is never announced T7 the timer reaches 16:55 CST + CDT
#   T3 the rule switched off: nothing due    T8 only the engine runs it
#   T4 exactly the eligible real players     T9 the lobby read, 17:00-23:00 only
#   T5 a retry never sends twice             T10 a player's own switch holds
#
# It NEVER touches production: a local cluster in a temp directory, removed on
# exit. Requires initdb / pg_ctl / psql on PATH; skips with 0 and says so when
# there is none (the workflow treats SKIPPED as a failure).
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
SQLDIR="$HERE/sql/lightning-prime-time-alert"
MIG="$ROOT/supabase/migrations/20261219003307_lightning_prime_time_calls_its_players.sql"

for bin in initdb pg_ctl psql; do
  if ! command -v "$bin" >/dev/null 2>&1; then
    echo "SKIPPED: no local postgres ($bin not on PATH). This proof did not run."
    exit 0
  fi
done
[ -f "$MIG" ] || { echo "FAIL: migration not found at $MIG"; exit 1; }

export LC_ALL=C LANG=C
TMP="$(mktemp -d)"
cleanup() { pg_ctl -D "$TMP/pgd" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$TMP"; }
trap cleanup EXIT

mkdir -p "$TMP/pgd" "$TMP/sock"
initdb -D "$TMP/pgd" -U postgres -A trust >/dev/null 2>&1 || { echo "FAIL: initdb"; exit 1; }
PORT=$(( 50000 + (RANDOM % 10000) ))
pg_ctl -D "$TMP/pgd" -o "-k $TMP/sock -p $PORT -c listen_addresses=" -l "$TMP/pg.log" start >/dev/null 2>&1
for _ in $(seq 1 20); do
  psql -h "$TMP/sock" -p "$PORT" -U postgres -c 'select 1' >/dev/null 2>&1 && break
  sleep 1
done
PSQL=(psql -h "$TMP/sock" -p "$PORT" -U postgres -q -v ON_ERROR_STOP=1)
"${PSQL[@]}" -c 'select 1' >/dev/null 2>&1 || { echo "FAIL: cluster did not start"; tail -5 "$TMP/pg.log"; exit 1; }

"${PSQL[@]}" -c "CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;" >/dev/null || exit 1
"${PSQL[@]}" -f "$SQLDIR/01-fixture.sql" >/dev/null || { echo "FAIL: fixture"; exit 1; }
if ! OUT="$("${PSQL[@]}" -f "$MIG" 2>&1)"; then
  echo "FAIL  the migration did not apply in one transaction"; echo "$OUT" | grep -iE 'error|exception' | head -5; exit 1
fi
echo "PASS  the migration applies in one transaction and its probes hold"

RC=0
OUT="$("${PSQL[@]}" -f "$SQLDIR/02-proof.sql" 2>&1)" || RC=1
echo "$OUT" | sed -n 's/.*NOTICE:  \(T[0-9]* PASS.*\)/PASS  \1/p'
if echo "$OUT" | grep -qiE 'ERROR|EXCEPTION'; then
  echo "$OUT" | grep -iE 'ERROR|EXCEPTION' | head -5
  RC=1
fi
if [ "$(echo "$OUT" | grep -c 'NOTICE:  T[0-9]* PASS')" -lt 11 ]; then RC=1; fi
if [ "$RC" -ne 0 ]; then echo "FAIL  the Lightning prime-time alert proof did not hold"; exit 1; fi
echo "PASS  every Lightning prime-time alert assertion held"
exit 0
