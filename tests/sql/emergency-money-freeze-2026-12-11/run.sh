#!/usr/bin/env bash
# Native proof of 20261211141935 (owner emergency money freeze) on a real
# PostgreSQL. A throwaway cluster gets fixture.sql plus production's own
# fn_platform_frozen, fn_refuse_while_frozen and fn_freeze_bypass_active (from
# supabase/bootstrap/pokeriq-20261203.sql) and the zz_freeze_guard trigger on a
# money table. Every case then runs BEFORE the migration, AFTER it, and AFTER
# a second install, as PostgREST does: connected as "authenticator", SET ROLE,
# JWT claims in request.jwt.claims.
#
#   PG_BIN=/usr/lib/postgresql/16/bin bash tests/sql/emergency-money-freeze-2026-12-11/run.sh
#
# Exit 0 only when every AFTER and AGAIN case passes and each case marked
# (fails before) did fail before the migration.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd); ROOT=$(cd "$HERE/../../.." && pwd)
PG_BIN=${PG_BIN:-/usr/lib/postgresql/16/bin}
MIG="$ROOT/supabase/migrations/20261211141935_an_owner_can_freeze_every_chip_and_seat_movement_on_demand.sql"
BASE_TMP="${TMPDIR:-/tmp}"
WORK=$(mktemp -d "$BASE_TMP/emf.XXXXXX"); chmod 755 "$WORK"
# Unix domain socket paths must stay short (<= 104 bytes on macOS).
if [ "${#WORK}" -le 75 ]; then
  SOCK="$WORK"
else
  SOCK=$(mktemp -d /tmp/pgs.XXXXXX); chmod 755 "$SOCK"
fi
AS=(); if [ "$(id -u)" = 0 ]; then chown postgres "$WORK" "$SOCK"; AS=(runuser -u postgres --); fi
cleanup() { "${AS[@]}" "$PG_BIN/pg_ctl" -D "$WORK/data" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$WORK"; [ "$SOCK" = "$WORK" ] || rm -rf "$SOCK"; }
trap cleanup EXIT
"${AS[@]}" "$PG_BIN/initdb" -D "$WORK/data" -A trust -U postgres >/dev/null
"${AS[@]}" "$PG_BIN/pg_ctl" -D "$WORK/data" -o "-c listen_addresses='' -k $SOCK -c fsync=off" -l "$WORK/log.txt" -w start >/dev/null
P=(psql -h "$SOCK" -U postgres -d postgres -v ON_ERROR_STOP=1 -q)
"${P[@]}" -f "$HERE/fixture.sql"
python3 -I "$ROOT/tests/sql/access-rules-2026-12-08/tools/extract_fn.py" "$ROOT/supabase/bootstrap/pokeriq-20261203.sql" \
  fn_freeze_bypass_active fn_platform_frozen fn_refuse_while_frozen > "$WORK/prod_fns.sql"
"${P[@]}" -f "$WORK/prod_fns.sql"
"${P[@]}" -f "$HERE/after_guard.sql"
"${P[@]}" -f "$HERE/sessions.sql"
python3 -I "$ROOT/tests/sql/access-rules-2026-12-08/tools/extract_fn.py" "$ROOT/supabase/bootstrap/pokeriq-20261203.sql" \
  fn_caller_is_engine fn_ca_player_session_live fn_caller_session_is_live > "$WORK/session_fns.sql"
# The schema capture predates 20261208201517 (F2.6); production runs that definition.
python3 -I "$ROOT/tests/sql/access-rules-2026-12-08/tools/extract_fn.py" \
  "$ROOT/supabase/migrations/20261208201517_a_signed_out_session_is_not_alive.sql" fn_ca_player_session_live >> "$WORK/session_fns.sql"
( echo "SET check_function_bodies = off;"; cat "$WORK/session_fns.sql" ) | "${P[@]}" -f -
"${P[@]}" -c "GRANT EXECUTE ON FUNCTION public.fn_caller_session_is_live(), public.fn_ca_player_session_live(uuid, uuid) TO authenticated, service_role"
# The proof is only about production if these are production's bodies. md5 of
# pg_get_functiondef read from production on 2026-12-11 (execute_sql, no rows).
declare -A PROD_MD5=(
  [fn_platform_frozen]=ec683805e052fceeae74789e82dce4cc
  [fn_refuse_while_frozen]=a8dd811942377b0e67fa219ba039681e
  [fn_freeze_bypass_active]=2bfad412c70b965fd9d2c72b2ad83310
  [fn_ca_player_session_live]=c20abcbf4eb7b6e6e8457e353144fe2b
  [fn_caller_session_is_live]=23ffeea99f9d9e76102ecbf6185222c0
)
for fn in "${!PROD_MD5[@]}"; do
  got=$("${P[@]}" -At -c "SELECT md5(pg_get_functiondef(p.oid)) FROM pg_proc p WHERE p.proname = '$fn' AND p.pronamespace = 'public'::regnamespace")
  if [ "$got" != "${PROD_MD5[$fn]}" ]; then echo "scratch $fn is not production's body ($got != ${PROD_MD5[$fn]})"; exit 1; fi
done
echo "loaded bodies match production: ${!PROD_MD5[*]}"

GOD='{"role":"authenticated","sub":"00000000-0000-0000-0000-00000000000a"}'
ADMIN='{"role":"authenticated","sub":"00000000-0000-0000-0000-00000000000b"}'
PLAYER='{"role":"authenticated","sub":"00000000-0000-0000-0000-00000000000c"}'
SVC='{"role":"service_role"}'
ANON='{"role":"anon"}'

# q ROLE CLAIMS SQL -> prints the single value, or ERR:<sqlstate> on error.
q() {
  local role=$1 claims=$2 sql=$3 out
  if out=$(psql -h "$SOCK" -U authenticator -d postgres -At -q -v ON_ERROR_STOP=1 -v VERBOSITY=sqlstate \
      -c "SET ROLE $role" -c "SELECT set_config('request.jwt.claims', '$claims', false)" -c "$sql" 2>&1); then
    printf '%s' "$out" | tail -n 1
  else
    printf 'ERR:%s' "$(printf '%s' "$out" | grep -oE '[0-9A-Z]{5}' | tail -n 1)"
  fi
}
# db SQL -> as the postgres login, no claims (SQL editor, psql, the MCP).
db() { "${P[@]}" -At -c "$1" 2>&1 | tail -n 1 || true; }

pass=0; fail=0; before_fail=0; before_expected=0
check() { # phase name got want [fails-before]
  local phase=$1 name=$2 got=$3 want=$4 fb=${5:-}
  if [ "$got" = "$want" ]; then ok=1; else ok=0; fi
  if [ "$phase" = before ]; then
    if [ -n "$fb" ]; then before_expected=$((before_expected+1)); [ $ok = 0 ] && before_fail=$((before_fail+1)); fi
    printf '%-6s %-4s %s (got %s)\n' before "$([ $ok = 1 ] && echo pass || echo FAIL)" "$name" "$got"
    return
  fi
  if [ $ok = 1 ]; then pass=$((pass+1)); printf '%-6s pass %s\n' "$phase" "$name"
  else fail=$((fail+1)); printf '%-6s FAIL %s: got [%s] want [%s]\n' "$phase" "$name" "$got" "$want"; fi
}
J() { python3 -c "import json,sys; d=json.loads(sys.argv[1]); print(d.get(sys.argv[2]))" "$1" "$2" 2>/dev/null || printf '%s' "$1"; }

cases() {
  local ph=$1 r sfx
  case $ph in before) sfx=d1;; after) sfx=d2;; *) sfx=d3;; esac
  db "UPDATE public.club_members SET chip_balance = 100" >/dev/null
  check "$ph" "no freeze: a player's money door moves chips" "$(q authenticated "$PLAYER" "SELECT public.fn_move_chips('00000000-0000-0000-0000-00000000000c', 5)")" "105"
  check "$ph" "anon cannot execute the open function" \
    "$(q anon "$ANON" "SELECT public.fn_ca_emergency_money_freeze_open('anon tries to freeze')")" "ERR:42501"
  r=$(q authenticated "$PLAYER" "SELECT public.fn_ca_emergency_money_freeze_open('a player tries to freeze')")
  check "$ph" "a player is refused not_owner" "$(J "$r" refused_reason)" "not_owner" fb
  r=$(q authenticated "$ADMIN" "SELECT public.fn_ca_emergency_money_freeze_open('an admin tries to freeze')")
  check "$ph" "a platform admin who is not the owner is refused not_owner" "$(J "$r" refused_reason)" "not_owner" fb
  r=$(q authenticated "$GOD" "SELECT public.fn_ca_emergency_money_freeze_open('short')")
  check "$ph" "the owner with a short reason is refused" "$(J "$r" refused_reason)" "reason_too_short" fb
  r=$(q authenticated "$GOD" "SELECT public.fn_ca_emergency_money_freeze_open('incident drill: leaked key')")
  check "$ph" "the owner opens the freeze" "$(J "$r" already_open)" "False" fb
  r=$(q authenticated "$GOD" "SELECT public.fn_ca_emergency_money_freeze_open('incident drill: second press')")
  check "$ph" "a second open returns the open freeze" "$(J "$r" already_open)" "True" fb
  check "$ph" "fn_platform_frozen() is true for a browser" "$(q authenticated "$PLAYER" "SELECT public.fn_platform_frozen()")" "t" fb
  check "$ph" "fn_platform_frozen() is true for anon" "$(q anon "$ANON" "SELECT public.fn_platform_frozen()")" "t" fb
  check "$ph" "a player's money door is refused PLATFORM_FROZEN (55006)" \
    "$(q authenticated "$PLAYER" "SELECT public.fn_move_chips('00000000-0000-0000-0000-00000000000c', 5)")" "ERR:55006" fb
  check "$ph" "a direct browser write to a balance is refused (55006)" \
    "$(q authenticated "$PLAYER" "UPDATE public.club_members SET chip_balance = 1 WHERE user_id = '00000000-0000-0000-0000-00000000000c' RETURNING chip_balance")" "ERR:55006" fb
  check "$ph" "onboarding a zero-balance member still works" \
    "$(q authenticated "$PLAYER" "INSERT INTO public.club_members VALUES ('00000000-0000-0000-0000-0000000000$sfx', 0) ON CONFLICT DO NOTHING RETURNING 'in'")" "in"
  check "$ph" "the balance did not move while frozen" "$(db "SELECT chip_balance FROM public.club_members WHERE user_id = '00000000-0000-0000-0000-00000000000c'")" "105" fb
  check "$ph" "the service role (engine) still writes: documented limit" \
    "$(q service_role "$SVC" "SELECT public.fn_move_chips('00000000-0000-0000-0000-00000000000c', 0)")" "105"
  check "$ph" "a browser cannot read the freeze table" "$(q authenticated "$GOD" "SELECT count(*) FROM public.ca_emergency_money_freeze")" "ERR:42501"
  check "$ph" "one critical alert was raised for the open" \
    "$(db "SELECT count(*) FROM public.financial_alerts WHERE source = 'ca_emergency_money_freeze' AND severity = 'critical' AND message LIKE 'EMERGENCY FREEZE OPENED%'")" "1" fb
  r=$(q authenticated "$ADMIN" "SELECT public.fn_ca_emergency_money_freeze_clear('admin tries to thaw')")
  check "$ph" "a non-owner cannot clear" "$(J "$r" refused_reason)" "not_owner" fb
  r=$(q authenticated "$GOD" "SELECT public.fn_ca_emergency_money_freeze_clear('drill over, keys rotated')")
  check "$ph" "the owner clears" "$(J "$r" ok)" "True" fb
  check "$ph" "fn_platform_frozen() is false again" "$(q authenticated "$PLAYER" "SELECT public.fn_platform_frozen()")" "f"
  check "$ph" "the money door moves chips again" "$(q authenticated "$PLAYER" "SELECT public.fn_move_chips('00000000-0000-0000-0000-00000000000c', 5)")" "110"
  r=$(q authenticated "$GOD" "SELECT public.fn_ca_emergency_money_freeze_clear('nothing is open now')")
  check "$ph" "clearing when nothing is open says not_open" "$(J "$r" refused_reason)" "not_open" fb
  r=$(db "SELECT public.fn_ca_emergency_money_freeze_open('database session opens it')")
  check "$ph" "a postgres session (SQL editor / psql) can open" "$(J "$r" ok)" "True" fb
  check "$ph" "the open row names the database actor" "$(db "SELECT opened_by_label FROM public.ca_emergency_money_freeze WHERE cleared_at IS NULL")" "database:postgres" fb
  r=$(q service_role "$SVC" "SELECT public.fn_ca_emergency_money_freeze_clear('service role clears it')")
  check "$ph" "the service role (owner-only route back end) can clear" "$(J "$r" ok)" "True" fb
  check "$ph" "the original-inventory proof list still matches (its pin moved)" \
    "$(db "SELECT smarter_private.original_inventory_proof_sources_match()")" "t"
  check "$ph" "the proof list names the new fn_platform_frozen md5" \
    "$(db "SELECT strpos(pg_get_functiondef('smarter_private.original_inventory_proof_sources_match()'::regprocedure), md5(pg_get_functiondef('public.fn_platform_frozen()'::regprocedure))) > 0 AND smarter_private.original_inventory_basis_generation() LIKE 'original-inventory-245-v1:%'")" "t"
  check "$ph" "only one freeze can be open at a time (index)" \
    "$(db "SELECT count(*) FROM pg_indexes WHERE indexname = 'ca_emergency_money_freeze_one_open'")" "1" fb
  db "DELETE FROM public.financial_alerts" >/dev/null
}

cases before
"${P[@]}" -f "$MIG"; echo "installed: $(basename "$MIG")"
cases after
"${P[@]}" -f "$MIG"; echo "installed again"
db "TRUNCATE public.ca_emergency_money_freeze" >/dev/null
cases again
# ---- Step B: sign every user out (INCIDENT-RUNBOOK.md) ----------------------
LIVE='{"role":"authenticated","sub":"00000000-0000-0000-0000-00000000000c","session_id":"5e000000-0000-0000-0000-00000000000c"}'
check signout "a signed-in player's session is live at a money door" "$(q authenticated "$LIVE" "SELECT public.fn_caller_session_is_live()")" "t"
check signout "the engine's per-player liveness read agrees" "$(db "SELECT public.fn_ca_player_session_live('00000000-0000-0000-0000-00000000000c', '5e000000-0000-0000-0000-00000000000c')")" "t"
db "DELETE FROM auth.sessions" >/dev/null   # the runbook's exact statement
check signout "every session row is gone" "$(db "SELECT count(*) FROM auth.sessions")" "0"
check signout "every refresh token went with it (cascade)" "$(db "SELECT count(*) FROM auth.refresh_tokens")" "0"
check signout "every MFA claim went with it (cascade)" "$(db "SELECT count(*) FROM auth.mfa_amr_claims")" "0"
check signout "the same still-unexpired JWT is refused at a money door" "$(q authenticated "$LIVE" "SELECT public.fn_caller_session_is_live()")" "f"
check signout "the engine refuses that player's session too" "$(db "SELECT public.fn_ca_player_session_live('00000000-0000-0000-0000-00000000000c', '5e000000-0000-0000-0000-00000000000c')")" "f"
NOSID='{"role":"authenticated","sub":"00000000-0000-0000-0000-00000000000c"}'
db "INSERT INTO public.ca_player_session_revocations (user_id, revoked_before, op_id, updated_at) SELECT id, now(), 'emergency-signout-drill', now() FROM public.profiles ON CONFLICT (user_id) DO UPDATE SET revoked_before = GREATEST(public.ca_player_session_revocations.revoked_before, EXCLUDED.revoked_before), op_id = EXCLUDED.op_id, updated_at = EXCLUDED.updated_at" >/dev/null
check signout "a legacy token with no session_id is refused once revocations are written" "$(db "SELECT public.fn_ca_player_session_live('00000000-0000-0000-0000-00000000000c', NULL)")" "f"
check signout "a token with no session_id is never live at a browser money door" "$(q authenticated "$NOSID" "SELECT public.fn_caller_session_is_live()")" "f"

echo "after/again: $pass passed, $fail failed; cases marked fails-before that failed before: $before_fail of $before_expected"
[ "$fail" = 0 ] && [ "$before_fail" = "$before_expected" ]
