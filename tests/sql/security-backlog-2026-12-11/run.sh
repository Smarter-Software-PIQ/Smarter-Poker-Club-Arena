#!/usr/bin/env bash
# Native proof of 20261211141644 (private bankroll files, messenger phone
# types, the cashier second-factor row, actor-attributed BBJ and invoices)
# against a real PostgreSQL. Every case in cases.sql runs BEFORE and AFTER the
# migration (and after a second install), as the browser roles.
#
#   PG_BIN=/usr/lib/postgresql/16/bin bash tests/sql/security-backlog-2026-12-11/run.sh
#
# Exit 0 only when every case passes after the fix and verify.sql is all true.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd); ROOT=$(cd "$HERE/../../.." && pwd)
PG_BIN=${PG_BIN:-/usr/lib/postgresql/16/bin}
MIG="$ROOT/supabase/migrations/20261211141644_private_bankroll_files_messenger_types_cashier_second_factor.sql"
WORK=$(mktemp -d /tmp/security-backlog-proof.XXXXXX); chmod 755 "$WORK"
AS=(); if [ "$(id -u)" = 0 ]; then chown postgres "$WORK"; AS=(runuser -u postgres --); fi
cleanup() { "${AS[@]}" "$PG_BIN/pg_ctl" -D "$WORK/data" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT
"${AS[@]}" "$PG_BIN/initdb" -D "$WORK/data" -A trust -U postgres >/dev/null
"${AS[@]}" "$PG_BIN/pg_ctl" -D "$WORK/data" -o "-c listen_addresses='' -k $WORK -c fsync=off" -l "$WORK/log.txt" -w start >/dev/null
P=(psql -h "$WORK" -U postgres -d postgres -v ON_ERROR_STOP=1 -q)
A=(psql -h "$WORK" -U authenticator -d postgres -v ON_ERROR_STOP=1 -q)
"${P[@]}" -f "$HERE/fixture.sql"
"${P[@]}" -f "$HERE/../access-rules-2026-12-08/helpers.sql"
"${P[@]}" -c "CREATE OR REPLACE FUNCTION t.raises(p_sql text) RETURNS text LANGUAGE plpgsql AS \$f\$ BEGIN EXECUTE p_sql; RETURN 'no error'; EXCEPTION WHEN OTHERS THEN RETURN SQLSTATE; END \$f\$;"
"${A[@]}" -v phase=before -v own_rows=0 -f "$HERE/cases.sql" >/dev/null
"${P[@]}" -f "$MIG"; echo "installed: $(basename "$MIG")"
# One receipt the owner already holds in the private bucket (service-written).
"${P[@]}" -c "INSERT INTO storage.objects (bucket_id, name, owner) VALUES ('bankroll-private', 'a0000000-0000-4000-8000-000000000001/bankroll/held.jpg', NULL)"
"${A[@]}" -v phase=after -v own_rows=1 -f "$HERE/cases.sql" >/dev/null
"${P[@]}" -f "$MIG"   # installs twice without error
"${A[@]}" -v phase=again -v own_rows=1 -f "$HERE/cases.sql" >/dev/null
Q=(psql -h "$WORK" -U postgres -d postgres)
"${Q[@]}" -c "SELECT b.name, b.got AS before_fix, a.got AS after_fix, CASE WHEN a.ok THEN 'pass' ELSE 'FAIL' END AS after FROM t.results a JOIN t.results b USING (name) WHERE a.phase='after' AND b.phase='before' ORDER BY name"
bad=$("${Q[@]}" -Atc "SELECT count(*) FROM t.results WHERE phase IN ('after', 'again') AND NOT ok")
total=$("${Q[@]}" -Atc "SELECT count(*) FROM t.results WHERE phase='after'")
echo "cases: $total; failures after the fix (first and second install): $bad"
"${Q[@]}" -f "$HERE/verify.sql"
notok=$("${Q[@]}" -At -f "$HERE/verify.sql" | grep -Ec '\|(f|)$' || true)
[ "$bad" = 0 ] && [ "$notok" = 0 ]
