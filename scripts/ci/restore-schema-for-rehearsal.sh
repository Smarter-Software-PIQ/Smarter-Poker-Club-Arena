#!/usr/bin/env bash
# Restore production's schema-only archive into a THROWAWAY supabase/postgres
# container on this runner, for the window-migration rehearsal. It follows the
# Backup standby's own restore (server/standby/standby-engine.sh cmd_restore):
# the same application schemas, extensions, expected roles, referenced-role
# pre-creation, table-of-contents filter and production ownership. No seed,
# no player data, no production connection: the archive is the only input,
# plus, when given, the few code-pinning rows a migration's own guard reads
# (scripts/ci/rehearsal-reference-rows.json; 2026-12-18 a schema-only copy
# refused smarter_private.heads_up_rematch_rederive() for want of its pins).
#
# Usage: restore-schema-for-rehearsal.sh <schema.dump> <container-name> [reference-rows.json]
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
DUMP="${1:?schema.dump}"
NAME="${2:?container name}"
REFERENCE_ROWS="${3:-}"
IMAGE='supabase/postgres:17.6.1.063'
WORKDIR="${RUNNER_TEMP:-/tmp}/rehearsal-restore"
mkdir -p "$WORKDIR"
# The image's own init (migrations/db/migrate.sh, copied to
# /docker-entrypoint-initdb.d) runs ALTER USER supabase_admin WITH PASSWORD
# '$POSTGRES_PASSWORD', and its pg_hba.conf asks supabase_admin for that
# password on the local socket ("local all supabase_admin scram-sha-256"),
# while every other role on the socket is peer-mapped. Every supabase_admin
# call below therefore carries it. Until 2026-11-18 none did: psql_db (from
# the standby, whose host supplies the password itself) prompted, the
# readiness loop swallowed "fe_sendauth: no password supplied" for 120 s and
# the first real call failed, so every rehearsal since 13:03 UTC exited 2
# (incident 075013fd).
REHEARSAL_DB_PASSWORD="${REHEARSAL_DB_PASSWORD:-rehearsal-only}"

# The standby's pure helpers (role parsing and pre-creation), pointed at this container.
# shellcheck source=../../server/standby/standby-engine.sh
. "$ROOT/server/standby/standby-engine.sh"
DB_CONTAINER="$NAME"
LOG_DIR="$WORKDIR"
STATE_DIR="$WORKDIR"
log() { echo "[rehearsal-restore] $*" >&2; }
# A step that fails says which one it was (a bare psql exit 3 names nothing).
trap 'rc=$?; log "failed (exit $rc) at line $LINENO: $BASH_COMMAND"' ERR
# This copy's own psql_db: the standby's, with this container's password.
# The standby's definition is untouched on the Backup host.
psql_db() { docker exec -i -e PGPASSWORD="$REHEARSAL_DB_PASSWORD" "$DB_CONTAINER" psql -v ON_ERROR_STOP=1 -U supabase_admin -d postgres "$@"; }
admin_exec() { docker exec -e PGPASSWORD="$REHEARSAL_DB_PASSWORD" "$NAME" "$@"; }

# The image's own command (Dockerfile-17: postgres -D /etc/postgresql), with
# room in the lock table for the owner step, which alters production's ~11,000
# functions and ~2,000 relations in one transaction ("out of shared memory" at
# the default 64 on 2026-11-18).
docker run -d --name "$NAME" -e POSTGRES_PASSWORD="$REHEARSAL_DB_PASSWORD" "$IMAGE" \
  postgres -D /etc/postgresql -c max_locks_per_transaction=1024 >/dev/null
for _ in $(seq 1 90); do
  docker exec "$NAME" pg_isready -U postgres -h 127.0.0.1 >/dev/null 2>&1 && break
  sleep 2
done
docker exec "$NAME" pg_isready -U postgres -h 127.0.0.1 >/dev/null
# The image's init scripts run after the first ready answer; wait for its roles.
# A refused connection is not "not ready yet" forever: the last answer is kept
# and printed if the roles never appear, so the real error reaches the log.
ready=''
answer=''
for _ in $(seq 1 60); do
  if answer=$(psql_db -Atc "select 1 from pg_roles where rolname='service_role'" 2>"$WORKDIR/ready.err") \
     && [ "$answer" = 1 ]; then
    ready=1
    break
  fi
  sleep 2
done
if [ -z "$ready" ]; then
  log "the copy never answered as supabase_admin with its roles in place; last answer: ${answer:-} $(cat "$WORKDIR/ready.err" 2>/dev/null)"
  exit 1
fi

for s in "${APP_SCHEMAS[@]}"; do psql_db -qc "DROP SCHEMA IF EXISTS \"$s\" CASCADE" >/dev/null; done
psql_db -qc 'CREATE SCHEMA public; GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;' >/dev/null
for ext in "pg_trgm SCHEMA public" "vector SCHEMA public" "postgis SCHEMA extensions" "dblink SCHEMA extensions" \
           "pgstattuple SCHEMA extensions" "plpgsql_check SCHEMA extensions" "http SCHEMA extensions"; do
  psql_db -qc "CREATE EXTENSION IF NOT EXISTS ${ext%% *} WITH ${ext#* }" >/dev/null
done
psql_db -qc 'CREATE EXTENSION IF NOT EXISTS pg_cron' >/dev/null
for role in "${EXPECTED_RESTORE_ROLES[@]}"; do
  psql_db -qc "DO \$\$ BEGIN CREATE ROLE $role NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END \$\$" >/dev/null
done

# The auth schema as production's objects use it (see rehearsal-auth-schema.sql).
if ! auth_out=$(psql_db -q -v VERBOSITY=verbose < "$ROOT/scripts/ci/rehearsal-auth-schema.sql" 2>&1); then
  log "the auth schema could not be brought to production's shape:"
  grep -v 'already exists, skipping' <<<"$auth_out" >&2
  exit 1
fi
docker cp "$DUMP" "$NAME:/tmp/schema.dump"
docker exec "$NAME" pg_restore --list /tmp/schema.dump > "$WORKDIR/toc.list"
awk '$4 == "SCHEMA" && $5 == "-" && $6 == "public" { print ";" $0; found++; next }
     { print } END { if (found != 1) exit 1 }' "$WORKDIR/toc.list" > "$WORKDIR/restore.list"
awk '!/^;/ && ($4 == "ACL" || ($4 == "DEFAULT" && $5 == "ACL") || $4 == "POLICY")' "$WORKDIR/restore.list" > "$WORKDIR/roles.list"
: > "$WORKDIR/roles.sql"
if [ -s "$WORKDIR/roles.list" ]; then
  docker cp "$WORKDIR/roles.list" "$NAME:/tmp/roles.list"
  docker exec "$NAME" pg_restore --use-list /tmp/roles.list --schema-only -f - /tmp/schema.dump > "$WORKDIR/roles.sql"
fi
precreate_referenced_roles "$WORKDIR/roles.sql"
docker cp "$WORKDIR/restore.list" "$NAME:/tmp/restore.list"
if ! admin_exec pg_restore -U supabase_admin -d postgres --no-owner --exit-on-error \
  --use-list /tmp/restore.list --schema-only /tmp/schema.dump > "$WORKDIR/restore.log" 2>&1; then
  # The first error alone hides the rest, so one run names them all.
  log "the restore stopped at its first error:"
  grep -m1 -A2 -E 'ERROR:' "$WORKDIR/restore.log" >&2 || tail -20 "$WORKDIR/restore.log" >&2
  # Everything before the stop is already in place; carry on past every error
  # and list the ones that are not a re-run of what is already there.
  admin_exec pg_restore -U supabase_admin -d postgres --no-owner \
    --use-list /tmp/restore.list --schema-only /tmp/schema.dump > "$WORKDIR/restore-diagnosis.log" 2>&1 || true
  grep -E 'ERROR:' "$WORKDIR/restore-diagnosis.log" | grep -vE 'already exists|multiple primary keys' \
    | sed -E 's/^.*ERROR: +//' | sort | uniq -c | sort -rn > "$WORKDIR/restore-errors.txt" || true
  log "every other error in a full restore ($(wc -l < "$WORKDIR/restore-errors.txt") distinct):"
  head -60 "$WORKDIR/restore-errors.txt" >&2
  exit 1
fi
docker cp "$ROOT/server/standby/standby-owners.sql" "$NAME:/tmp/owners.sql"
if ! admin_exec psql -v ON_ERROR_STOP=1 -U supabase_admin -d postgres -q -f /tmp/owners.sql > "$WORKDIR/owners.log" 2>&1; then
  log "production's owners could not be set on the copy:"
  grep -v '^NOTICE' "$WORKDIR/owners.log" | tail -20 >&2
  exit 1
fi
if [ -n "$REFERENCE_ROWS" ]; then
  REHEARSAL_DB_PASSWORD="$REHEARSAL_DB_PASSWORD" python3 "$ROOT/scripts/ci/rehearsal_reference_rows.py" load "$REFERENCE_ROWS" "$NAME" >&2
fi
psql_db -qc "DELETE FROM cron.job" >/dev/null
# The system catalogs carry planner statistics, as production's do (autovacuum
# analyzes pg_proc there). A restore writes some 12,000 functions into pg_proc
# with none, so a catalog read planned blind: on 2026-12-23 the settlement lane
# doctrine (a walk over every function body) took 22 s on the fresh copy and
# 0.66 s once pg_proc was analyzed, and the registration door was refused for
# a statement timeout production would never hit.
if ! psql_db -qc "DO \$a\$ DECLARE r record; BEGIN FOR r IN SELECT c.oid::regclass AS t FROM pg_catalog.pg_class c WHERE c.relnamespace = 'pg_catalog'::regnamespace AND c.relkind = 'r' LOOP EXECUTE format('ANALYZE %s', r.t); END LOOP; END \$a\$" > "$WORKDIR/analyze.log" 2>&1; then
  log "the copy's system catalogs could not be analyzed: $(tail -3 "$WORKDIR/analyze.log")"
  exit 1
fi
unanalyzed=$(psql_db -Atc "select count(*) from pg_catalog.pg_stat_sys_tables where schemaname = 'pg_catalog' and relname in ('pg_proc','pg_class','pg_attribute','pg_namespace','pg_depend') and last_analyze is null")
[ "$unanalyzed" = 0 ] || { log "the copy's system catalogs are still unanalyzed ($unanalyzed)"; exit 1; }
tables=$(psql_db -Atc "select count(*) from pg_tables where schemaname='public'")
functions=$(psql_db -Atc "select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where nspname='public'")
log "restored: $tables public tables, $functions public functions"
[ "$tables" -gt 100 ] && [ "$functions" -gt 100 ] || { log 'restore produced an implausibly small schema'; exit 1; }
