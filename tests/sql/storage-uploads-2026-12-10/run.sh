#!/usr/bin/env bash
# Native proof of 20261211030014 (storage uploads stay in the uploader's own
# folder) against a real PostgreSQL. fixture.sql is production's storage
# surface as read on 2026-12-10; every case in cases.sql runs BEFORE and AFTER
# the migration (and after a second install), as the browser roles PostgREST
# and the storage API use (connected as "authenticator", SET ROLE, JWT claims).
#
#   PG_BIN=/usr/lib/postgresql/16/bin bash tests/sql/storage-uploads-2026-12-10/run.sh
#
# Exit 0 only when every case passes after the fix and verify.sql is all true.
# A case named RESTRICTED is a caller the fix refuses; the report shows which
# of them were open before it. Needs initdb/pg_ctl/psql. As root it starts the
# cluster as "postgres".
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd); ROOT=$(cd "$HERE/../../.." && pwd)
PG_BIN=${PG_BIN:-/usr/lib/postgresql/16/bin}
MIG="$ROOT/supabase/migrations/20261211030014_storage_uploads_stay_in_the_uploaders_own_folder.sql"
WORK=$(mktemp -d /tmp/storage-uploads-proof.XXXXXX); chmod 755 "$WORK"
AS=(); if [ "$(id -u)" = 0 ]; then chown postgres "$WORK"; AS=(runuser -u postgres --); fi
cleanup() { "${AS[@]}" "$PG_BIN/pg_ctl" -D "$WORK/data" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT
"${AS[@]}" "$PG_BIN/initdb" -D "$WORK/data" -A trust -U postgres >/dev/null
"${AS[@]}" "$PG_BIN/pg_ctl" -D "$WORK/data" -o "-c listen_addresses='' -k $WORK -c fsync=off" -l "$WORK/log.txt" -w start >/dev/null
P=(psql -h "$WORK" -U postgres -d postgres -v ON_ERROR_STOP=1 -q)
A=(psql -h "$WORK" -U authenticator -d postgres -v ON_ERROR_STOP=1 -q)
"${P[@]}" -f "$HERE/fixture.sql"
"${P[@]}" -f "$HERE/../access-rules-2026-12-08/helpers.sql"
"${A[@]}" -v phase=before -f "$HERE/cases.sql" >/dev/null
"${P[@]}" -f "$MIG"; echo "installed: $(basename "$MIG")"
"${A[@]}" -v phase=after -f "$HERE/cases.sql" >/dev/null
"${P[@]}" -f "$MIG"   # installs twice without error
"${A[@]}" -v phase=again -f "$HERE/cases.sql" >/dev/null
Q=(psql -h "$WORK" -U postgres -d postgres)
"${Q[@]}" -c "SELECT b.name, b.got AS before_fix, a.got AS after_fix, CASE WHEN b.ok THEN 'pass' ELSE 'FAIL' END AS before, CASE WHEN a.ok THEN 'pass' ELSE 'FAIL' END AS after FROM t.results a JOIN t.results b USING (name) WHERE a.phase='after' AND b.phase='before' ORDER BY name"
bad=$("${Q[@]}" -Atc "SELECT count(*) FROM t.results WHERE phase IN ('after', 'again') AND NOT ok")
open=$("${Q[@]}" -Atc "SELECT count(*) FILTER (WHERE NOT ok) || ' of ' || count(*) FROM t.results WHERE phase='before' AND name LIKE '%RESTRICTED%'")
total=$("${Q[@]}" -Atc "SELECT count(*) FROM t.results WHERE phase='after'")
echo "cases: $total; failures after the fix (first and second install): $bad; restricted cases open before the fix: $open"
"${Q[@]}" -f "$HERE/verify.sql"
notok=$("${Q[@]}" -At -f "$HERE/verify.sql" | grep -c '|f$' || true)
[ "$bad" = 0 ] && [ "$notok" = 0 ]
