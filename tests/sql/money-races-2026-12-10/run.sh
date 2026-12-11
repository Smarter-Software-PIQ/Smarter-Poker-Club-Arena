#!/usr/bin/env bash
# Native proof of 20261211012506 (security lane W1-C, 2026-12-10): two real
# sessions race fn_promo_disburse with the same retry key against a real
# PostgreSQL. The function under test is production's own definition from the
# schema capture (the migration's md5 pin refuses to install unless the
# capture still equals what production served on 2026-12-10), with
# fn_caller_is_engine from the same capture.
#
#   PG_BIN=/usr/lib/postgresql/17/bin bash tests/sql/money-races-2026-12-10/run.sh
#
# The race: session A disburses 25 union promo chips to a player through club
# C1 under op X and holds its transaction open; session B starts the same op X
# through club C2 (the same player in another club of the union; a caller that
# omits the club gets whichever membership was updated last). Before the fix B
# read "no receipt" before any lock, waited on the union wallet row and then
# paid a second time. After it, B waits on the key and returns A's receipt.
# Exit 0 only when every case passes after the fix; the report shows the race
# case failing before it.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd); ROOT=$(cd "$HERE/../../.." && pwd)
PG_BIN=${PG_BIN:-/usr/lib/postgresql/17/bin}
WORK=$(mktemp -d /tmp/money-races-1210.XXXXXX); chmod 755 "$WORK"
AS=(); if [ "$(id -u)" = 0 ]; then chown postgres "$WORK"; AS=(runuser -u postgres --); fi
cleanup() { "${AS[@]}" "$PG_BIN/pg_ctl" -D "$WORK/data" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT
"${AS[@]}" "$PG_BIN/initdb" -D "$WORK/data" -A trust -U postgres >/dev/null
"${AS[@]}" "$PG_BIN/pg_ctl" -D "$WORK/data" -o "-c listen_addresses='' -k $WORK -c fsync=off" -l "$WORK/log.txt" -w start >/dev/null
P=(psql -h "$WORK" -U postgres -d postgres -v ON_ERROR_STOP=1 -q)
A=(psql -h "$WORK" -U authenticator -d postgres -v ON_ERROR_STOP=1 -q)
MIG="$ROOT/supabase/migrations/20261211012506_promo_disbursement_holds_its_retry_key_before_it_reads_the_r.sql"
SIG="public.fn_promo_disburse(text,uuid,text,uuid,numeric,text,uuid,uuid)"

"${P[@]}" -f "$HERE/fixture.sql"
python3 -I "$ROOT/tests/sql/access-rules-2026-12-08/tools/extract_fn.py" "$ROOT/supabase/bootstrap/pokeriq-20261203.sql" \
  fn_caller_is_engine fn_promo_disburse > "$WORK/prod_fns.sql"
( echo "SET check_function_bodies = off;"; cat "$WORK/prod_fns.sql" ) | "${P[@]}" -f -
"${P[@]}" -c "REVOKE ALL ON FUNCTION $SIG FROM PUBLIC" -c "GRANT EXECUTE ON FUNCTION $SIG TO authenticated, service_role" \
  -c "GRANT EXECUTE ON FUNCTION public.fn_caller_is_engine() TO PUBLIC"
echo "capture md5: $("${P[@]}" -Atc "SELECT md5(pg_get_functiondef('$SIG'::regprocedure))")"

SVC="SET ROLE service_role; SELECT set_config('request.jwt.claims', '{\"role\":\"service_role\"}', false);"
STRANGER="SET ROLE authenticated; SELECT set_config('request.jwt.claims', '{\"role\":\"authenticated\",\"sub\":\"b0000000-0000-0000-0000-00000000000b\"}', false);"
U="'fade0000-0000-0000-0000-000000000001'"; PL="'b0000000-0000-0000-0000-00000000000b'"
C1="'c1000000-0000-0000-0000-000000000001'"; C2="'c2000000-0000-0000-0000-000000000002'"
OPX="'0e000000-0000-0000-0000-0000000000e1'"; OPY="'0e000000-0000-0000-0000-0000000000e2'"
call() { echo "SELECT public.fn_promo_disburse('union', $U, 'player', $PL, $1, 'race', $2, $3)"; }
STATE="SELECT trim_scale((SELECT promo_wallet FROM public.union_wallets))::text || '/' ||
  (SELECT count(*) FROM public.chip_transactions WHERE transaction_type = 'promo_disbursement')::text || '/' ||
  trim_scale((SELECT sum(chip_balance) FROM public.club_members))::text"
RESET="DELETE FROM public.chip_transactions; DELETE FROM public.chip_ledger; DELETE FROM public.union_wallet_transactions;
  UPDATE public.union_wallets SET promo_wallet = 1000; UPDATE public.club_members SET chip_balance = 0"
expect() { "${P[@]}" -o /dev/null -c "SELECT t.expect('$1', \$n\$$2\$n\$, \$g\$$3\$g\$, \$w\$$4\$w\$)"; }

cases() {
  local phase=$1 got
  # RACE: the same key through two clubs at once. One payment, both sessions see it.
  ( "${A[@]}" -c "$SVC" -c "BEGIN" -c "$(call 25 "$C1" "$OPX")" -c "SELECT pg_sleep(1.5)" -c "COMMIT" >/dev/null 2>&1 || true ) &
  local pid=$!
  sleep 0.5
  "${A[@]}" -c "$SVC" -c "$(call 25 "$C2" "$OPX")" >/dev/null 2>&1 || true
  wait "$pid"
  got=$("${P[@]}" -Atc "$STATE")
  expect "$phase" "RACE one retry key through two clubs at once pays once (wallet/receipts/player chips)" "$got" "975/1/25"
  "${P[@]}" -c "$RESET"

  # Replay in sequence: the second call returns the first receipt.
  "${A[@]}" -c "$SVC" -c "$(call 25 "$C1" "$OPY")" >/dev/null
  got=$("${A[@]}" -Atc "$SVC" -c "SELECT ($(call 25 "$C1" "$OPY"))->>'replayed'" | tail -1)
  expect "$phase" "a repeated retry key is a replay" "$got/$("${P[@]}" -Atc "$STATE")" "true/975/1/25"
  "${P[@]}" -c "$RESET"

  # Distinct keys are distinct payments (the lock is per key, not per wallet).
  "${A[@]}" -c "$SVC" -c "$(call 25 "$C1" "$OPX")" -c "$(call 25 "$C1" "$OPY")" >/dev/null
  expect "$phase" "two different retry keys pay twice" "$("${P[@]}" -Atc "$STATE")" "950/2/50"
  "${P[@]}" -c "$RESET"

  # Amount and authority refusals.
  got=$("${A[@]}" -Atc "$SVC" -c "SELECT ($(call 0 "$C1" "$OPX"))->>'success'" | tail -1)
  expect "$phase" "a zero amount is refused" "$got/$("${P[@]}" -Atc "$STATE")" "false/1000/0/0"
  got=$("${A[@]}" -Atc "$SVC" -c "SELECT ($(call -5 "$C1" "$OPX"))->>'success'" | tail -1)
  expect "$phase" "a negative amount is refused" "$got/$("${P[@]}" -Atc "$STATE")" "false/1000/0/0"
  got=$("${A[@]}" -Atc "$SVC" -c "SELECT ($(call "'NaN'::numeric" "$C1" "$OPX"))->>'success'" | tail -1)
  expect "$phase" "NaN is refused" "$got/$("${P[@]}" -Atc "$STATE")" "false/1000/0/0"
  got=$("${A[@]}" -Atc "$STRANGER" -c "SELECT ($(call 25 "$C1" "$OPX"))->>'success'" | tail -1)
  expect "$phase" "a signed-in player who does not own the union cannot pay himself" "$got/$("${P[@]}" -Atc "$STATE")" "false/1000/0/0"
  "${P[@]}" -c "$RESET"
}

cases before
"${P[@]}" -f "$MIG"; echo "installed: $(basename "$MIG")"
cases after
# A second install is refused by the pin (the preimage moved), not applied twice.
if "${P[@]}" -f "$MIG" 2>"$WORK/again.err"; then echo "a second install was not refused"; exit 1; fi
grep -q MONEY_RACES_PREIMAGE_CHANGED "$WORK/again.err" || { cat "$WORK/again.err"; exit 1; }
cases again

psql -h "$WORK" -U postgres -d postgres -c "SELECT b.name, b.got AS before_fix, a.got AS after_fix,
  CASE WHEN b.ok THEN 'pass' ELSE 'FAIL' END AS before, CASE WHEN a.ok THEN 'pass' ELSE 'FAIL' END AS after
  FROM t.results a JOIN t.results b USING (name) WHERE a.phase = 'after' AND b.phase = 'before' ORDER BY name"
bad=$(psql -h "$WORK" -U postgres -d postgres -Atc "SELECT count(*) FROM t.results WHERE phase IN ('after', 'again') AND NOT ok")
open=$(psql -h "$WORK" -U postgres -d postgres -Atc "SELECT count(*) FILTER (WHERE NOT ok) || ' of ' || count(*) FROM t.results WHERE phase = 'before' AND name LIKE 'RACE%'")
total=$(psql -h "$WORK" -U postgres -d postgres -Atc "SELECT count(*) FROM t.results WHERE phase = 'after'")
echo "cases: $total; failures after the fix (first install and again): $bad; race cases that failed before the fix: $open"
[ "$bad" = 0 ] && [ "$open" = "1 of 1" ]
