#!/usr/bin/env bash
# Native proof of 20261212001820 (a club bank check never answers unknown) on a
# real PostgreSQL, with production's own fn_can_use_club_bank,
# fn_club_bank_role, fn_cashier_member_is_active, fn_club_bank_ledger and
# fn_arena_name (from supabase/bootstrap/pokeriq-20261203.sql). Every case runs
# BEFORE the migration, AFTER it and AFTER a second install, as PostgREST does.
#
#   PG_BIN=/usr/lib/postgresql/16/bin bash tests/sql/club-bank-check-2026-12-11/run.sh
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd); ROOT=$(cd "$HERE/../../.." && pwd)
PG_BIN=${PG_BIN:-/usr/lib/postgresql/16/bin}
MIG="$ROOT/supabase/migrations/20261212001820_a_club_bank_check_never_answers_unknown_so_a_non_member_is_r.sql"
WORK=$(mktemp -d /tmp/club-bank-check-proof.XXXXXX); chmod 755 "$WORK"
AS=(); if [ "$(id -u)" = 0 ]; then chown postgres "$WORK"; AS=(runuser -u postgres --); fi
cleanup() { "${AS[@]}" "$PG_BIN/pg_ctl" -D "$WORK/data" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT
"${AS[@]}" "$PG_BIN/initdb" -D "$WORK/data" -A trust -U postgres >/dev/null
"${AS[@]}" "$PG_BIN/pg_ctl" -D "$WORK/data" -o "-c listen_addresses='' -k $WORK -c fsync=off" -l "$WORK/log.txt" -w start >/dev/null
P=(psql -h "$WORK" -U postgres -d postgres -v ON_ERROR_STOP=1 -q)
"${P[@]}" -f "$HERE/fixture.sql"
python3 -I "$ROOT/tests/sql/access-rules-2026-12-08/tools/extract_fn.py" "$ROOT/supabase/bootstrap/pokeriq-20261203.sql" \
  fn_arena_name fn_cashier_member_is_active fn_club_bank_role fn_can_use_club_bank fn_club_bank_ledger > "$WORK/prod_fns.sql"
( echo "SET check_function_bodies = off;"; cat "$WORK/prod_fns.sql" ) | "${P[@]}" -f -
"${P[@]}" -c "GRANT EXECUTE ON FUNCTION public.fn_can_use_club_bank(uuid), public.fn_club_bank_ledger(uuid, integer, integer, text[]) TO authenticated"
# md5 of pg_get_functiondef on a restore of the Backup host's schema bundle
# (exported from production 2026-12-11 22:30Z).
declare -A PROD_MD5=(
  [fn_can_use_club_bank]=df7501979b239698403f40d970feeb43
  [fn_club_bank_role]=36d48c9e935b77e4410075a482194dab
  [fn_cashier_member_is_active]=2cabb4a5d0eb8e1cbb32d25cf4c4fa34
  [fn_club_bank_ledger]=cb7edf507b92e7c22535d6fed10a416b
)
for fn in "${!PROD_MD5[@]}"; do
  got=$("${P[@]}" -At -c "SELECT md5(pg_get_functiondef(p.oid)) FROM pg_proc p WHERE p.proname = '$fn' AND p.pronamespace = 'public'::regnamespace")
  if [ "$got" != "${PROD_MD5[$fn]}" ]; then echo "scratch $fn is not production's body ($got != ${PROD_MD5[$fn]})"; exit 1; fi
done
echo "loaded bodies match production: ${!PROD_MD5[*]}"

B=bbbbbbbb-0000-4000-8000-00000000000b
OWNER='{"role":"authenticated","sub":"00000000-0000-0000-0000-0000000000b0"}'
MEMBER='{"role":"authenticated","sub":"00000000-0000-0000-0000-0000000000b1"}'
ADMIN='{"role":"authenticated","sub":"00000000-0000-0000-0000-0000000000b2"}'
STRANGER='{"role":"authenticated","sub":"00000000-0000-0000-0000-0000000000c5"}'
q() {
  local role=$1 claims=$2 sql=$3 out
  if out=$(psql -h "$WORK" -U authenticator -d postgres -At -q -v ON_ERROR_STOP=1 -v VERBOSITY=sqlstate \
      -c "SET ROLE $role" -c "SELECT set_config('request.jwt.claims', '$claims', false)" -c "$sql" 2>&1); then
    printf '%s' "$out" | tail -n 1
  else
    printf 'ERR:%s' "$(printf '%s' "$out" | grep -oE '[0-9A-Z]{5}' | tail -n 1)"
  fi
}
pass=0; fail=0; before_fail=0; before_expected=0
check() {
  local phase=$1 name=$2 got=$3 want=$4 fb=${5:-} ok
  if [ "$got" = "$want" ]; then ok=1; else ok=0; fi
  if [ "$phase" = before ]; then
    if [ -n "$fb" ]; then before_expected=$((before_expected+1)); [ $ok = 0 ] && before_fail=$((before_fail+1)); fi
    printf '%-6s %-4s %s (got %s)\n' before "$([ $ok = 1 ] && echo pass || echo FAIL)" "$name" "$got"
    return
  fi
  if [ $ok = 1 ]; then pass=$((pass+1)); printf '%-6s pass %s\n' "$phase" "$name"
  else fail=$((fail+1)); printf '%-6s FAIL %s: got [%s] want [%s]\n' "$phase" "$name" "$got" "$want"; fi
}
can() { q authenticated "$1" "SELECT coalesce(public.fn_can_use_club_bank('$B')::text, 'null')"; }
ledger() { q authenticated "$1" "SELECT (public.fn_club_bank_ledger('$B'))->>'authorized'"; }
cases() {
  local ph=$1
  check "$ph" "a stranger is answered false, not unknown" "$(can "$STRANGER")" "false" fb
  check "$ph" "a stranger cannot read the club's bank ledger" "$(ledger "$STRANGER")" "false" fb
  check "$ph" "a stranger sees no ledger rows" "$(q authenticated "$STRANGER" "SELECT coalesce(jsonb_array_length((public.fn_club_bank_ledger('$B'))->'rows'), 0)")" "0" fb
  check "$ph" "a plain member is refused" "$(ledger "$MEMBER")" "false"
  check "$ph" "the owner reads the ledger" "$(ledger "$OWNER")" "true"
  check "$ph" "an admin reads the ledger" "$(ledger "$ADMIN")" "true"
  check "$ph" "the owner sees the mint row" "$(q authenticated "$OWNER" "SELECT jsonb_array_length((public.fn_club_bank_ledger('$B'))->'rows')")" "1"
  check "$ph" "a caller with no identity is false" "$(q authenticated '{"role":"authenticated"}' "SELECT coalesce(public.fn_can_use_club_bank('$B')::text, 'null')")" "false"
}
cases before
"${P[@]}" -f "$MIG"
cases after
"${P[@]}" -f "$MIG"
cases again
echo "after/again: $pass passed, $fail failed; fails-before cases that failed before: $before_fail of $before_expected"
[ "$fail" = 0 ] && [ "$before_fail" = "$before_expected" ]
