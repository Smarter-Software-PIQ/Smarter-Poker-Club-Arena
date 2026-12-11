#!/usr/bin/env bash
# Native proof of 20261211015845 (every money and role door asks for a live
# session) against a real PostgreSQL 16.
#
#   PG_BIN=/usr/lib/postgresql/16/bin bash tests/sql/sessions-2026-12-10/run.sh
#
# The cluster's superuser is supabase_admin and postgres is an ordinary role
# that owns the functions, as on Supabase. It proves, in order:
#   1. BEFORE: a browser token whose session row is gone still moves money at
#      every fixture door (the hole);
#   2. the file installs as postgres, gates the five ungated fixture doors,
#      leaves the one that already asks alone, skips the 76 absent doors, and
#      its own probe passes; a second install changes nothing;
#   3. AFTER: the dead session is refused at every door with SQLSTATE 28000
#      and SESSION_REVOKED, and nothing is written; a live session, the
#      engine (service_role) and a no-context caller (pg_cron, psql) still
#      pass; the ACL, owner and SECURITY DEFINER are unchanged;
#   4. a door whose top-level BEGIN cannot be placed refuses the whole
#      install and leaves every other door exactly as it was.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd); ROOT=$(cd "$HERE/../../.." && pwd)
PG_BIN=${PG_BIN:-/usr/lib/postgresql/16/bin}
MIGRATION="$ROOT/supabase/migrations/20261211015845_every_money_and_role_door_asks_for_a_live_session.sql"
WORK=$(mktemp -d /tmp/sessions-1210-proof.XXXXXX); chmod 755 "$WORK"
AS=(); if [ "$(id -u)" = 0 ]; then chown postgres "$WORK" 2>/dev/null || true; AS=(runuser -u postgres --); fi
cleanup() { "${AS[@]}" "$PG_BIN/pg_ctl" -D "$WORK/data" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT
"${AS[@]}" "$PG_BIN/initdb" -D "$WORK/data" -A trust -U supabase_admin >/dev/null
"${AS[@]}" "$PG_BIN/pg_ctl" -D "$WORK/data" -o "-c listen_addresses='' -k $WORK -c fsync=off" -l "$WORK/log.txt" -w start >/dev/null
S=(psql -h "$WORK" -U supabase_admin -v ON_ERROR_STOP=1 -q)
PG=(psql -h "$WORK" -U postgres -d postgres -v ON_ERROR_STOP=1 -q)

"${S[@]}" -d postgres -f "$HERE/fixture.sql"
"${S[@]}" -d postgres -c "CREATE DATABASE refusal TEMPLATE postgres"

LIVE=11111111-1111-1111-1111-111111111111
DEAD=22222222-2222-2222-2222-222222222222
USER_ID=33333333-3333-3333-3333-333333333333
"${S[@]}" -d postgres -c "INSERT INTO auth.sessions (id, user_id) VALUES ('$LIVE', '$USER_ID')"

claims() { printf '{"role":"%s","sub":"%s","session_id":"%s"}' "$1" "$USER_ID" "$2"; }

# call <db> <role or ''> <claims json or ''> <sql>: one door call as that caller.
call() {
  local db=$1 role=$2 cl=$3 sql=$4
  local pre=""
  [ -n "$role" ] && pre="SET ROLE $role; "
  [ -n "$cl" ] && pre="$pre SELECT set_config('request.jwt.claims', '$cl', false);"
  psql -h "$WORK" -U postgres -d "$db" -v ON_ERROR_STOP=1 -q -At -v VERBOSITY=verbose \
    -c "$pre" -c "$sql" 2>&1
}
writes() { "${S[@]}" -d "${1:-postgres}" -Atc "SELECT count(*) FROM public.door_writes"; }
mapfile -t CALLS < <(grep -v '^--' "$HERE/calls.sql")

# 1. BEFORE: the hole.
for c in "${CALLS[@]}"; do call postgres authenticated "$(claims authenticated $DEAD)" "$c" >/dev/null; done
[ "$(writes)" = 5 ] || { echo "BEFORE: expected 5 writes by a signed-out session, got $(writes)"; exit 1; }
echo "before: a signed-out session moved money at all 5 ungated fixture doors"
"${S[@]}" -d postgres -c "TRUNCATE public.door_writes"
acl_before=$("${S[@]}" -d postgres -Atc "SELECT string_agg(p.proname || ':' || p.proowner::regrole || ':' || p.prosecdef || ':' || coalesce(p.proacl::text,'') || ':' || coalesce(p.proconfig::text,''), '|' ORDER BY p.proname) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname <> 'fn_caller_session_is_live' AND p.proname <> 'fn_caller_is_engine'")

# 2. Install, twice.
for pass in 1 2; do
  "${PG[@]}" -f "$MIGRATION" 2>"$WORK/notice-$pass.txt" || { cat "$WORK/notice-$pass.txt"; exit 1; }
done
grep -q "5 doors gated, 1 already asked, 76 not present" "$WORK/notice-1.txt" || { cat "$WORK/notice-1.txt"; echo "unexpected first install summary"; exit 1; }
grep -q "live-session probe: 6 doors refused a signed-out session" "$WORK/notice-1.txt" || { cat "$WORK/notice-1.txt"; echo "probe did not run"; exit 1; }
grep -q "0 doors gated, 6 already asked, 76 not present" "$WORK/notice-2.txt" || { cat "$WORK/notice-2.txt"; echo "second install was not a no-op"; exit 1; }
[ "$(writes)" = 0 ] || { echo "the install's probe left $(writes) writes"; exit 1; }
echo "install: 5 doors gated, 1 left alone, 76 absent skipped, probe passed; second install a no-op"

# 3. AFTER.
for c in "${CALLS[@]}"; do
  out=$(call postgres authenticated "$(claims authenticated $DEAD)" "$c" || true)
  echo "$out" | grep -q "28000" && echo "$out" | grep -q "SESSION_REVOKED" \
    || { echo "AFTER: a signed-out session was not refused by name: $c"; echo "$out"; exit 1; }
done
out=$(call postgres authenticated "$(printf '{"role":"authenticated","sub":"%s"}' $USER_ID)" "${CALLS[0]}" || true)
echo "$out" | grep -q "SESSION_REVOKED" || { echo "AFTER: a token with no session_id was not refused"; echo "$out"; exit 1; }
[ "$(writes)" = 0 ] || { echo "AFTER: a refused call wrote $(writes) rows"; exit 1; }
echo "after: a signed-out session (and a token naming no session) is refused at every door, nothing written"

for c in "${CALLS[@]}"; do call postgres authenticated "$(claims authenticated $LIVE)" "$c" >/dev/null || { echo "LIVE refused: $c"; call postgres authenticated "$(claims authenticated $LIVE)" "$c"; exit 1; }; done
[ "$(writes)" = 5 ] || { echo "AFTER: a live session was refused somewhere ($(writes) of 5 writes)"; exit 1; }
for c in "${CALLS[@]}"; do call postgres service_role "$(claims service_role '')" "$c" >/dev/null; done
for c in "${CALLS[@]}"; do call postgres '' '' "$c" >/dev/null; done
[ "$(writes)" = 15 ] || { echo "AFTER: the engine or a no-context caller was refused ($(writes) of 15 writes)"; exit 1; }
echo "after: a live session, the engine and a no-context caller all pass"

acl_after=$("${S[@]}" -d postgres -Atc "SELECT string_agg(p.proname || ':' || p.proowner::regrole || ':' || p.prosecdef || ':' || coalesce(p.proacl::text,'') || ':' || coalesce(p.proconfig::text,''), '|' ORDER BY p.proname) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname <> 'fn_caller_session_is_live' AND p.proname <> 'fn_caller_is_engine'")
[ "$acl_before" = "$acl_after" ] || { echo "owner, ACL, security or settings changed"; echo "$acl_before"; echo "$acl_after"; exit 1; }
first=$("${S[@]}" -d postgres -Atc "SELECT substring(prosrc from '^\s*begin\s*([^\n]*\n[^\n]*)') FROM pg_proc WHERE proname = 'fn_crash_cashout'")
echo "$first" | grep -q "IF NOT public.fn_caller_session_is_live() THEN" || { echo "the guard is not the first statement: $first"; exit 1; }
echo "after: owner, ACL, SECURITY DEFINER and settings unchanged; the guard is the first statement"

# 4. A door the installer cannot place refuses the whole install.
"${S[@]}" -d refusal -c "SET ROLE postgres; CREATE OR REPLACE FUNCTION public.fn_crash_cashout(p_round uuid, p_mult integer) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS \$function\$
DECLARE
  /* the first BEGIN here is not the block */
  v integer;
BEGIN
  insert into public.door_writes (door) values ('crash_cashout');
end;
\$function\$"
if psql -h "$WORK" -U postgres -d refusal -v ON_ERROR_STOP=1 -q -f "$MIGRATION" >"$WORK/refusal.txt" 2>&1; then
  echo "an unplaceable door did not refuse the install"; exit 1
fi
grep -q "cannot place the guard in public.fn_crash_cashout" "$WORK/refusal.txt" || { cat "$WORK/refusal.txt"; exit 1; }
untouched=$("${S[@]}" -d refusal -Atc "SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND prosrc LIKE '%SESSION_REVOKED%'")
[ "$untouched" = 0 ] || { echo "a refused install left $untouched doors changed"; exit 1; }
echo "refusal: an unplaceable door refuses the whole install by name; nothing else changed"
echo "PASS"
