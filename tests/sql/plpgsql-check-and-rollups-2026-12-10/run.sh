#!/usr/bin/env bash
# Native proof of 20261210223241 against a real PostgreSQL 16 with
# plpgsql_check 2.7 (apt package postgresql-16-plpgsql-check).
#
#   PG_BIN=/usr/lib/postgresql/16/bin bash tests/sql/plpgsql-check-and-rollups-2026-12-10/run.sh
#
# The cluster's superuser is supabase_admin and postgres is an ordinary role,
# as on Supabase. The migration is installed as supabase_admin: on Supabase,
# supautils runs DROP/CREATE EXTENSION of a privileged extension (plpgsql_check
# is one) as that superuser for postgres; the same DROP EXTENSION shape already
# installed from this repository (20261029181526, pg_net).
#
# It proves, in order:
#   1. every case BEFORE the fix (the restricted ones are open);
#   2. why a REVOKE is not the fix: postgres revoking the superuser's grant
#      leaves anon able to execute;
#   3. the file refuses a plpgsql_check whose members drifted;
#   4. every case AFTER the fix, then again after a second install (a no-op);
#   5. the schema-following lookup of smarter_private.fn_ca_unresolved_function_calls
#      still reaches the checker as postgres;
#   6. verify.sql reads true on every line.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd); ROOT=$(cd "$HERE/../../.." && pwd)
PG_BIN=${PG_BIN:-/usr/lib/postgresql/16/bin}
MIGRATION="$ROOT/supabase/migrations/20261210223241_plpgsql_check_leaves_the_api_schema_and_rake_rollup_markers_.sql"
WORK=$(mktemp -d /tmp/plpgsql-check-1210-proof.XXXXXX); chmod 755 "$WORK"
AS=(); if [ "$(id -u)" = 0 ]; then chown postgres "$WORK"; AS=(runuser -u postgres --); fi
cleanup() { "${AS[@]}" "$PG_BIN/pg_ctl" -D "$WORK/data" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT
"${AS[@]}" "$PG_BIN/initdb" -D "$WORK/data" -A trust -U supabase_admin >/dev/null
"${AS[@]}" "$PG_BIN/pg_ctl" -D "$WORK/data" -o "-c listen_addresses='' -k $WORK -c fsync=off -c shared_preload_libraries=plpgsql,plpgsql_check" -l "$WORK/log.txt" -w start >/dev/null
S=(psql -h "$WORK" -U supabase_admin -d postgres -v ON_ERROR_STOP=1 -q)
PG=(psql -h "$WORK" -U postgres -d postgres -v ON_ERROR_STOP=1 -q)
A=(psql -h "$WORK" -U authenticator -d postgres -v ON_ERROR_STOP=1 -q)

"${S[@]}" -f "$HERE/fixture.sql"
echo "members md5: $("${S[@]}" -Atc "SELECT md5(string_agg(pg_describe_object(classid, objid, objsubid), E'\n' ORDER BY pg_describe_object(classid, objid, objsubid) COLLATE \"C\")) FROM pg_depend WHERE refclassid = 'pg_extension'::regclass AND refobjid = (SELECT oid FROM pg_extension WHERE extname = 'plpgsql_check') AND deptype = 'e'")"

"${A[@]}" -v phase=before -f "$HERE/cases.sql"

# 2. A REVOKE by postgres cannot take back the superuser's grant.
"${PG[@]}" -c "REVOKE EXECUTE ON FUNCTION public.plpgsql_profiler_function_tb(regprocedure) FROM PUBLIC, anon, authenticated" 2>"$WORK/revoke.txt" || true
still=$("${S[@]}" -Atc "SELECT has_function_privilege('anon', 'public.plpgsql_profiler_function_tb(regprocedure)', 'EXECUTE')")
echo "after a REVOKE by postgres, anon can still execute: $still ($(tr '\n' ' ' < "$WORK/revoke.txt"))"
[ "$still" = t ] || { echo "the REVOKE premise no longer holds"; exit 1; }

# 3. Drifted members are refused, and nothing moves.
"${S[@]}" -c "CREATE FUNCTION public.plpgsql_drift_probe() RETURNS int LANGUAGE sql AS 'SELECT 1'; ALTER EXTENSION plpgsql_check ADD FUNCTION public.plpgsql_drift_probe()"
if "${S[@]}" -f "$MIGRATION" 2>"$WORK/drift.txt"; then echo "installed over drifted members"; exit 1; fi
grep -q PLPGSQL_CHECK_MEMBERS_CHANGED "$WORK/drift.txt" || { cat "$WORK/drift.txt"; exit 1; }
[ "$("${S[@]}" -Atc "SELECT has_table_privilege('authenticated', 'public.club_rake_rollup_complete', 'SELECT')")" = t ] || { echo "a refused install changed a grant"; exit 1; }
echo "drifted members: refused with PLPGSQL_CHECK_MEMBERS_CHANGED, nothing changed"
"${S[@]}" -c "ALTER EXTENSION plpgsql_check DROP FUNCTION public.plpgsql_drift_probe(); DROP FUNCTION public.plpgsql_drift_probe()"

# 4. Install, then install again.
"${S[@]}" -f "$MIGRATION"; echo "installed: $(basename "$MIGRATION")"
"${A[@]}" -v phase=after -f "$HERE/cases.sql"
"${S[@]}" -f "$MIGRATION" 2>/dev/null; echo "installed again (no-op)"
"${A[@]}" -v phase=again -f "$HERE/cases.sql"

# 5. The commit-time guard's lookup still reaches the checker, as postgres.
found=$("${PG[@]}" -Atc "DO \$d\$ DECLARE s text; n int; BEGIN SELECT nspname INTO s FROM pg_extension e JOIN pg_namespace ns ON ns.oid = e.extnamespace WHERE extname = 'plpgsql_check'; EXECUTE format('SELECT count(*) FROM %I.plpgsql_check_function_tb(%L::regprocedure)', s, 'public.a_private_rule()') INTO n; RAISE NOTICE 'checker in % answered (% findings)', s, n; END \$d\$" 2>&1)
echo "$found"; echo "$found" | grep -q "checker in extensions answered" || exit 1

psql -h "$WORK" -U supabase_admin -d postgres -c "SELECT b.name, b.got AS before_fix, a.got AS after_fix, CASE WHEN a.ok THEN 'pass' ELSE 'FAIL' END AS after FROM t.results a JOIN t.results b USING (name) WHERE a.phase = 'after' AND b.phase = 'before' ORDER BY name"
bad=$("${S[@]}" -Atc "SELECT count(*) FROM t.results WHERE phase IN ('after', 'again') AND NOT ok")
open=$("${S[@]}" -Atc "SELECT count(*) FILTER (WHERE NOT ok) || ' of ' || count(*) FROM t.results WHERE phase = 'before' AND name LIKE 'RESTRICTED%'")
total=$("${S[@]}" -Atc "SELECT count(*) FROM t.results WHERE phase = 'after'")
echo "cases: $total; failures after the fix (first and second install): $bad; restricted cases open before the fix: $open"
echo "verify.sql:"; "${S[@]}" -At -f "$HERE/verify.sql"
notok=$("${S[@]}" -At -f "$HERE/verify.sql" | grep -c '|f$' || true)
[ "$bad" = 0 ] && [ "$notok" = 0 ]
