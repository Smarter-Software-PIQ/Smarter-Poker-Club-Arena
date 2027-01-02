#!/usr/bin/env bash
# THE FREEZE REHEARSAL: a real tournament is stopped and left to the platform.
#
# Restores production's schema-only capture into a throwaway PostgreSQL, enters a
# field through production's own door, builds the engine of a tree, and plays the
# cases of rehearse.mjs. Nothing here reaches production or the Backup host, and
# it holds no credential. Runbook: docs/runbooks/freeze-rehearsal.md
#
#   rehearse.sh <schema.dump> <out dir> [--engine <server dir>] [--case <name>]...
#
# <server dir> needs node_modules (npm ci). Exit: 0 passed, 1 a case failed, 3 could not tell.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
HERE="$ROOT/scripts/ci/freeze-rehearsal"
DUMP="$(realpath "${1:?schema.dump}")"
mkdir -p "${2:?out dir}"
OUT="$(realpath "$2")"
shift 2
ENGINE="$ROOT/server"
if [ "${1:-}" = --engine ]; then ENGINE="$(realpath "$2")"; shift 2; fi
export REHEARSAL_DB_PASSWORD="${REHEARSAL_DB_PASSWORD:-rehearsal-only}"
SEED=freeze-rehearsal-seed
IMAGE=freeze-rehearsal-ready
# As tests/monitoring is run (scripts/ci/test-slo-stall-duration.sh).
PROMETHEUS='quay.io/prometheus/prometheus@sha256:2659f4c2ebb718e7695cb9b25ffa7d6be64db013daba13e05c875451cf51b0d3'

could_not_tell() { echo "COULD NOT TELL: $*" >&2; exit 3; }
trap 'could_not_tell "the rehearsal stopped at line $LINENO"' ERR
trap 'docker rm -f "$SEED" freeze-rehearsal-promtool >/dev/null 2>&1 || true' EXIT
log() { echo "[freeze-rehearsal $(date -u +%T)] $*" >&2; }

log 'building the clock and the engine'
gcc -shared -fPIC -O2 -Wall -Werror -o "$OUT/faster-clock.so" "$HERE/faster-clock.c" -ldl -lpthread
(cd "$ENGINE" && node scripts/emit-engine.mjs --project tsconfig.emit.json) >&2
docker rm -f "$SEED" freeze-rehearsal-promtool >/dev/null 2>&1 || true
docker create --name freeze-rehearsal-promtool "$PROMETHEUS" >/dev/null
docker cp -q freeze-rehearsal-promtool:/bin/promtool "$OUT/promtool"

log "restoring production's schema"
RUNNER_TEMP="$OUT" bash "$ROOT/scripts/ci/restore-schema-for-rehearsal.sh" "$DUMP" "$SEED" > "$OUT/restore.log" 2>&1 \
  || { tail -20 "$OUT/restore.log" >&2; could_not_tell 'the schema did not restore'; }
log 'entering the field'
python3 - "$ROOT/scripts/ci/cancel-chain/reference-rows.json" > "$OUT/reference.sql" <<'PY'
import json, sys
print("SET session_replication_role = replica;")
for table, rows in sorted(json.load(open(sys.argv[1])).items()):
    if rows:
        body = json.dumps(rows).replace("'", "''")
        print(f"INSERT INTO {table} SELECT * FROM jsonb_populate_recordset(NULL::{table}, '{body}'::jsonb) ON CONFLICT DO NOTHING;")
print("SET session_replication_role = origin;")
PY
docker cp -q "$HERE" "$SEED:/tmp/freeze-rehearsal"
docker cp -q "$OUT/reference.sql" "$SEED:/tmp/reference.sql"
docker cp -q "$ROOT/scripts/ci/cancel-chain/base.sql" "$SEED:/tmp/base.sql"
db() { docker exec -i -e PGPASSWORD="$REHEARSAL_DB_PASSWORD" "$SEED" psql -X -q -At -v ON_ERROR_STOP=1 -U supabase_admin -d postgres "$@"; }
{
  db -v mode=off -f /tmp/freeze-rehearsal/guard.sql
  db -f /tmp/reference.sql
  db -f /tmp/base.sql
  db -v players=30 -v tournament="'f0000000-0000-4000-8000-0000000000f1'" -v club="'a41434bb-8d0c-400a-8f0d-e8b3d65afed4'" \
    -f /tmp/freeze-rehearsal/seed.sql
} > "$OUT/seed.log" 2>&1 || { grep -v WARNING "$OUT/seed.log" | tail -20 >&2; could_not_tell 'the field could not enter'; }
[ "$(grep -cx ok "$OUT/seed.log")" = 30 ] || { sort "$OUT/seed.log" | uniq -c | sort -rn | head >&2; could_not_tell 'the field did not all enter'; }
docker stop -t 60 "$SEED" >/dev/null
docker commit "$SEED" "$IMAGE" >/dev/null
docker rm "$SEED" >/dev/null

trap - ERR
node "$HERE/rehearse.mjs" --image "$IMAGE" --engine "$ENGINE" --clock "$OUT/faster-clock.so" --promtool "$OUT/promtool" --out "$OUT" "$@"
