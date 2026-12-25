#!/usr/bin/env bash
# Native proof of 20261210154224 and 20261210154229 against a real PostgreSQL.
# The scratch database carries production's definitions, policies and grants
# for the objects involved (read 2026-12-10); every case runs BEFORE and AFTER
# the two migrations, installed in order, as the browser roles PostgREST uses
# (connected as "authenticator", SET ROLE, JWT claims), then again after a
# second install of both.
#
#   PG_BIN=/usr/lib/postgresql/16/bin bash tests/sql/browser-roles-2026-12-10/run.sh
#
# Exit 0 only when every case passes after the fix and verify.sql reads t.
# Prints the installed md5 of fn_spin_tier_availability (its @live-proof value).
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd); ROOT=$(cd "$HERE/../../.." && pwd)
PG_BIN=${PG_BIN:-/usr/lib/postgresql/16/bin}
WORK=$(mktemp -d /tmp/browser-roles-1210-proof.XXXXXX); chmod 755 "$WORK"
AS=(); if [ "$(id -u)" = 0 ]; then chown postgres "$WORK"; AS=(runuser -u postgres --); fi
cleanup() { "${AS[@]}" "$PG_BIN/pg_ctl" -D "$WORK/data" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT
"${AS[@]}" "$PG_BIN/initdb" -D "$WORK/data" -A trust -U postgres >/dev/null
"${AS[@]}" "$PG_BIN/pg_ctl" -D "$WORK/data" -o "-c listen_addresses='' -k $WORK -c fsync=off" -l "$WORK/log.txt" -w start >/dev/null
P=(psql -h "$WORK" -U postgres -d postgres -v ON_ERROR_STOP=1 -q)
A=(psql -h "$WORK" -U authenticator -d postgres -v ON_ERROR_STOP=1 -q)
MIG="$ROOT/supabase/migrations"
OURS=("$MIG/20261210154224_money_and_private_rows_leave_the_browser_roles.sql"
      "$MIG/20261210154229_spin_pool_open_read_policy_is_dropped.sql")

"${P[@]}" -f "$HERE/fixture.sql"
"${P[@]}" -f "$HERE/../access-rules-2026-12-08/helpers.sql"
echo "pre-image: view md5 $("${P[@]}" -Atc "SELECT md5(pg_get_viewdef('public.v_spin_tier_availability'::regclass, true))"), owner fn md5 $("${P[@]}" -Atc "SELECT md5(pg_get_functiondef('public.fn_spin_reserve_owner(uuid)'::regprocedure))")"

"${A[@]}" -v phase=before -f "$HERE/cases.sql" >/dev/null
# The window file refuses to run before the ordinary file has closed the grants.
if "${P[@]}" -f "${OURS[1]}" 2>/dev/null; then echo "the window file installed before its prerequisite"; exit 1; fi
for f in "${OURS[@]}"; do "${P[@]}" -f "$f"; echo "installed: $(basename "$f")"; done
"${A[@]}" -v phase=after -f "$HERE/cases.sql" >/dev/null
for f in "${OURS[@]}"; do "${P[@]}" -f "$f"; done
"${A[@]}" -v phase=again -f "$HERE/cases.sql" >/dev/null

psql -h "$WORK" -U postgres -d postgres -c "SELECT b.name, b.got AS before_fix, a.got AS after_fix, CASE WHEN b.ok THEN 'pass' ELSE 'FAIL' END AS before, CASE WHEN a.ok THEN 'pass' ELSE 'FAIL' END AS after FROM t.results a JOIN t.results b USING (name) WHERE a.phase='after' AND b.phase='before' ORDER BY name"
bad=$(psql -h "$WORK" -U postgres -d postgres -Atc "SELECT count(*) FROM t.results WHERE phase IN ('after', 'again') AND NOT ok")
open=$(psql -h "$WORK" -U postgres -d postgres -Atc "SELECT count(*) FILTER (WHERE NOT ok) || ' of ' || count(*) FROM t.results WHERE phase='before' AND name LIKE '%RESTRICTED%'")
total=$(psql -h "$WORK" -U postgres -d postgres -Atc "SELECT count(*) FROM t.results WHERE phase='after'")
echo "cases: $total; failures after the fix (first and second install): $bad; restricted cases that failed before the fix: $open"
echo "post-image: fn_spin_tier_availability md5 $(psql -h "$WORK" -U postgres -d postgres -Atc "SELECT md5(pg_get_functiondef('public.fn_spin_tier_availability()'::regprocedure))")"
echo "verify.sql:"; psql -h "$WORK" -U postgres -d postgres -At -f "$HERE/verify.sql"
notok=$(psql -h "$WORK" -U postgres -d postgres -At -f "$HERE/verify.sql" | grep -c '|f$' || true)
[ "$bad" = 0 ] && [ "$notok" = 0 ]
