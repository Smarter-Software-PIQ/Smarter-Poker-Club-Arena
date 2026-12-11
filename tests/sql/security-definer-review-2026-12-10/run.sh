#!/usr/bin/env bash
# Native proof of 20261211013933 against a real PostgreSQL 16.
#
#   PG_BIN=/usr/lib/postgresql/16/bin bash tests/sql/security-definer-review-2026-12-10/run.sh
#
# The cluster's superuser is supabase_admin and postgres is an ordinary role
# that owns the functions, as on Supabase. It proves, in order:
#   1. BEFORE: authenticated (and anon where granted) can execute the fixtures;
#   2. the file installs as postgres inside the 12 s ordinary budget, closes
#      the three listed fixtures that exist and skips the other 211 as absent;
#   3. AFTER: verify.sql reads t on every line (closed, service_role kept or
#      not widened, the PUBLIC default closed, an unlisted definer untouched);
#   4. a second install is a no-op that still passes.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd); ROOT=$(cd "$HERE/../../.." && pwd)
PG_BIN=${PG_BIN:-/usr/lib/postgresql/16/bin}
MIGRATION="$ROOT/supabase/migrations/20261211013933_browser_roles_lose_unreferenced_security_definer_functions.sql"
WORK=$(mktemp -d /tmp/secdef-review-1210-proof.XXXXXX); chmod 755 "$WORK"
AS=(); if [ "$(id -u)" = 0 ]; then chown postgres "$WORK" 2>/dev/null || true; AS=(runuser -u postgres --); fi
cleanup() { "${AS[@]}" "$PG_BIN/pg_ctl" -D "$WORK/data" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT
"${AS[@]}" "$PG_BIN/initdb" -D "$WORK/data" -A trust -U supabase_admin >/dev/null
"${AS[@]}" "$PG_BIN/pg_ctl" -D "$WORK/data" -o "-c listen_addresses='' -k $WORK -c fsync=off" -l "$WORK/log.txt" -w start >/dev/null
S=(psql -h "$WORK" -U supabase_admin -d postgres -v ON_ERROR_STOP=1 -q)
PG=(psql -h "$WORK" -U postgres -d postgres -v ON_ERROR_STOP=1 -q)

"${S[@]}" -f "$HERE/fixture.sql"

before=$("${S[@]}" -Atc "SELECT has_function_privilege('authenticated','public.fn_ca_club_user_reporting_scope(uuid, uuid)','EXECUTE')
  AND has_function_privilege('anon','public.get_home_group_public_detail(text, uuid, integer)','EXECUTE')
  AND has_function_privilege('authenticated','public.fn_spin_owner_kind(uuid)','EXECUTE')")
[ "$before" = t ] || { echo "BEFORE: fixtures are not open: $before"; exit 1; }
echo "before: listed fixtures open to the browser roles"

for pass in 1 2; do
  start=$(date +%s%N)
  "${PG[@]}" -f "$MIGRATION" 2>"$WORK/notice-$pass.txt" || { cat "$WORK/notice-$pass.txt"; exit 1; }
  ms=$(( ($(date +%s%N) - start) / 1000000 ))
  grep -q "browser roles closed on 4 definers, 210 not present" "$WORK/notice-$pass.txt" \
    || { cat "$WORK/notice-$pass.txt"; echo "unexpected install summary"; exit 1; }
  [ "$ms" -lt 12000 ] || { echo "install took ${ms} ms"; exit 1; }
  out=$("${S[@]}" -At -f "$HERE/verify.sql")
  if echo "$out" | grep -qv '^t$'; then echo "$out"; echo "verify.sql read false on pass $pass"; exit 1; fi
  echo "install $pass: ${ms} ms, verify.sql $(echo "$out" | wc -l | tr -d ' ') lines true"
done
echo "PASS"
