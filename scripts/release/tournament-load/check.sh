#!/usr/bin/env bash
# THE TOURNAMENT LOAD CHECK: does this engine play a full-size tournament as fast
# as the one it would replace?
#
# 69 tables and 621 Horses on production's schema, dealt by the real engine image
# through PostgREST, with the round trip to the database put back in (link.mjs),
# up to and through one add-on break. The serving engine plays first, then the
# candidate, from the same frozen copy on the same machine. judge.mjs compares
# them. Reads and writes nothing outside this machine; holds no credential.
#
#   check.sh <bundle dir> <serving image> <candidate image> <out dir>
#
# <bundle dir> holds the Backup's schema.dump and seed/. Always writes
# <out dir>/verdict.json. Exit: 0 pass, 1 slow, 3 could not tell.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
HERE="$ROOT/scripts/release/tournament-load"
BUNDLE="${1:?bundle dir}"
SERVING_IMAGE="${2:?serving image}"
CANDIDATE_IMAGE="${3:?candidate image}"
OUT="${4:?out dir}"
mkdir -p "$OUT"
OUT="$(cd "$OUT" && pwd)"

TOURNAMENT="'10ad0000-0000-4000-8000-000000000001'"
# 1242 plays twice the field: about double an evening's tables.
PLAYERS="${PLAYERS:-621}"
# Production's engine is in Virginia and its database in Oregon.
ROUND_TRIP_MS="${ROUND_TRIP_MS:-75}"
DB=tournament-load-db
READY=tournament-load-ready
ENGINE=tournament-load-engine
REST=tournament-load-rest
REST_IMAGE="${REST_IMAGE:-postgrest/postgrest:v16.5}"
REST_PORT=55481
LINK_PORT=55480
ENGINE_PORT=55488
PLAY_SECONDS=780
BOOT_SECONDS=300
export REHEARSAL_DB_PASSWORD="${REHEARSAL_DB_PASSWORD:-rehearsal-only}"
JWT_SECRET="$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')"
LINK_PID=''

log() { echo "[tournament-load $(date -u +%T)] $*" >&2; }
finish() { # verdict json
  printf '%s\n' "$1" > "$OUT/verdict.json"
  log "verdict: $1"
  case "$(jq -r .verdict <<< "$1")" in pass) exit 0 ;; slow) exit 1 ;; *) exit 3 ;; esac
}
could_not_tell() { finish "$(jq -cn --arg why "$1" '{verdict: "could_not_tell", reasons: [$why]}')"; }
stop_play() {
  [ -z "$LINK_PID" ] || { kill "$LINK_PID" 2>/dev/null || true; wait "$LINK_PID" 2>/dev/null || true; LINK_PID=''; }
  docker rm -f "$ENGINE" "$REST" >/dev/null 2>&1 || true
}
cleanup() { stop_play; docker rm -f "$DB" >/dev/null 2>&1 || true; docker image rm "$READY" >/dev/null 2>&1 || true; }
trap cleanup EXIT
# Anything that breaks in the check itself is the check's own failure.
trap 'trap - ERR; could_not_tell "the check stopped at line $LINENO"' ERR

db() { docker exec -i -e PGPASSWORD="$REHEARSAL_DB_PASSWORD" "$DB" psql -X -q -v ON_ERROR_STOP=1 -v tournament="$TOURNAMENT" -v players="$PLAYERS" -U supabase_admin -d postgres "$@"; }
db_ready() { for _ in $(seq 1 90); do db -Atc 'select 1' >/dev/null 2>&1 && return 0; sleep 1; done; return 1; }

# The engine takes its own five minute break at 1, 4, 7 and 10 o'clock Chicago
# time. A play that would meet one waits for it to pass.
wait_for_a_clear_quarter() {
  local wait
  wait=$(python3 - "$((BOOT_SECONDS / 2 + PLAY_SECONDS + 260))" <<'PY'
import sys, time
from datetime import datetime
from zoneinfo import ZoneInfo
now, need = int(time.time()), int(sys.argv[1])
hours = (1, 4, 7, 10, 13, 16, 19, 22)
wait = 0
for start in (now // 3600 * 3600 + 3600 * k for k in range(0, 2)):
    if datetime.fromtimestamp(start, ZoneInfo("America/Chicago")).hour in hours and now < start + 420 and now + need > start - 180:
        wait = start + 420 - now
print(wait)
PY
)
  [ "$wait" -eq 0 ] || { log "the engine's own break is near; waiting ${wait}s"; sleep "$wait"; }
}

# After the event is measured: lose a third of the database's answers for twelve
# seconds, wait four minutes, and count the tables that stopped dealing. An engine
# that freezes tables when answers are lost does not ship (judge.mjs).
practice_a_stall() { # label
  local label="$1" stalled_at reading table
  stalled_at="$(date +%s)"
  kill -USR2 "$LINK_PID" 2>/dev/null || return 0
  sleep 240
  reading="$(db -At -v stalled_at="$stalled_at" < "$HERE/stall.sql" 2>/dev/null)" || return 0
  jq -e . >/dev/null 2>&1 <<< "$reading" || return 0
  # What the engine said about each table that stopped, at most five of them.
  for table in $(jq -r '.stallFrozenTables[:5][].id' <<< "$reading"); do
    log "$label: table $table stopped: $(jq -c --arg id "$table" '.stallFrozenTables[] | select(.id == $id)' <<< "$reading")"
    { docker logs --since "$((stalled_at - 60))" "$ENGINE" 2>&1 || true; } | { grep -F -e "$table" -e "${table:0:8}" || true; } | cut -c1-400 | tail -40
  done
  reading="$(jq -c 'del(.stallFrozenTables)' <<< "$reading")"
  jq -c --argjson stall "$reading" '. + $stall' "$OUT/$label.json" > "$OUT/$label.next" && mv "$OUT/$label.next" "$OUT/$label.json"
}

play() { # image, label
  local image="$1" label="$2" address key deadline fault=''
  wait_for_a_clear_quarter
  log "$label engine: $image"
  stop_play
  docker rm -f "$DB" >/dev/null 2>&1 || true
  docker run -d --name "$DB" --shm-size 1g "$READY" postgres -D /etc/postgresql \
    -c max_locks_per_transaction=1024 -c shared_buffers=2GB -c fsync=off -c max_connections=200 >/dev/null
  db_ready
  db -v starts_in='30 minutes' < "$HERE/start.sql"
  address="$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$DB")"
  docker run -d --name "$REST" --network host \
    -e PGRST_DB_URI="postgres://authenticator:$REHEARSAL_DB_PASSWORD@$address:5432/postgres" \
    -e PGRST_DB_SCHEMAS=public -e PGRST_DB_ANON_ROLE=anon -e PGRST_DB_EXTRA_SEARCH_PATH=public,extensions \
    -e PGRST_DB_MAX_ROWS=1000 -e PGRST_DB_POOL=40 -e PGRST_JWT_SECRET="$JWT_SECRET" \
    -e PGRST_SERVER_PORT="$REST_PORT" "$REST_IMAGE" >/dev/null
  node "$HERE/link.mjs" "$LINK_PORT" "http://127.0.0.1:$REST_PORT" "$ROUND_TRIP_MS" > "$OUT/$label-link.log" 2>&1 &
  LINK_PID=$!
  key="$(JWT_SECRET="$JWT_SECRET" node -e '
    const { createHmac } = require("node:crypto");
    const part = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
    const body = `${part({ alg: "HS256", typ: "JWT" })}.${part({ role: "service_role", iss: "tournament-load", exp: 4102444800 })}`;
    console.log(`${body}.${createHmac("sha256", process.env.JWT_SECRET).update(body).digest("base64url")}`);')"
  for _ in $(seq 1 90); do
    curl -fsS -m 3 -o /dev/null -H "Authorization: Bearer $key" "http://127.0.0.1:$LINK_PORT/rest/v1/clubs?select=id&limit=1" 2>/dev/null && break
    sleep 1
  done
  curl -fsS -m 5 -o /dev/null -H "Authorization: Bearer $key" "http://127.0.0.1:$LINK_PORT/rest/v1/clubs?select=id&limit=1"
  docker run -d --name "$ENGINE" --network host --no-healthcheck \
    -e PORT="$ENGINE_PORT" -e NODE_ENV=production -e INTEGRITY_FEED=on -e ENGINE_TOURNAMENT_LEASE_ENFORCE=on \
    -e SUPABASE_URL="http://127.0.0.1:$LINK_PORT" -e SUPABASE_ANON_KEY="$key" -e SUPABASE_PUBLISHABLE_KEY="$key" \
    -e SUPABASE_SERVICE_ROLE_KEY="$key" -e INTERNAL_API_KEY=tournament-load -e ENGINE_STANDBY_CLONE=1 \
    -e ALERT_WEBHOOK_URL=http://127.0.0.1:9/nowhere -e ALERT_WEBHOOK_SECRET=tournament-load \
    "$image" >/dev/null
  deadline=$((SECONDS + BOOT_SECONDS))
  until curl -fsS -m 4 "http://127.0.0.1:$ENGINE_PORT/health" 2>/dev/null | jq -e '.liveness == "ok"' >/dev/null 2>&1; do
    [ "$SECONDS" -lt "$deadline" ] || { fault='it was never live'; break; }
    sleep 2
  done
  if [ -z "$fault" ]; then
    sleep 20
    db -v starts_in='15 seconds' < "$HERE/start.sql"
    deadline=$((SECONDS + PLAY_SECONDS))
    # Until 20 s after the break: every late add-on is in by then.
    until [ "$(db -Atc "select count(*) from public.tournaments where id = $TOURNAMENT and addon_period_ends_at < now() - interval '20 seconds'")" = 1 ]; do
      [ "$SECONDS" -lt "$deadline" ] || break
      kill -0 "$LINK_PID" 2>/dev/null || { fault='the link to the database stopped'; break; }
      [ "$(docker inspect -f '{{.State.Running}}' "$REST")" = true ] || { fault='PostgREST stopped'; break; }
      sleep 5
    done
  fi
  db -At < "$HERE/measure.sql" | jq -c --arg fault "$fault" 'if $fault == "" then . else . + {harnessError: $fault} end' > "$OUT/$label.json"
  [ -n "$fault" ] || practice_a_stall "$label"
  docker logs "$ENGINE" > "$OUT/$label-engine.log" 2>&1 || true
  log "$label: $(cat "$OUT/$label.json")"
  stop_play
}

for needed in "$BUNDLE/schema.dump" "$BUNDLE/seed/public.profiles.csv"; do
  [ -s "$needed" ] || could_not_tell "the Backup's copy lacks $(basename "$needed")"
done
docker rm -f "$DB" >/dev/null 2>&1 || true
log 'restoring the schema'
bash "$ROOT/scripts/ci/restore-schema-for-rehearsal.sh" "$BUNDLE/schema.dump" "$DB" > "$OUT/restore.log" 2>&1 \
  || could_not_tell "the schema did not restore: $(tail -1 "$OUT/restore.log")"
log 'loading the Horses'
python3 -B "$HERE/load-seed.py" "$BUNDLE/seed" "$ROOT/server/standby/standby-placeholders.sql" -- \
  docker exec -i -e PGPASSWORD="$REHEARSAL_DB_PASSWORD" "$DB" psql -U supabase_admin -d postgres > "$OUT/seed.log" 2>&1 \
  || { cat "$OUT/seed.log" >&2; could_not_tell "the seed did not load: $(tail -1 "$OUT/seed.log")"; }
log 'seating the field'
db -c "ALTER ROLE authenticator LOGIN PASSWORD '$REHEARSAL_DB_PASSWORD'"
db -At < "$HERE/fixture.sql" > "$OUT/fixture.log" 2>&1 || could_not_tell "the event could not be made: $(grep -m1 ERROR "$OUT/fixture.log")"
entered="$(db -Atc "select count(*) from public.tournament_players where tournament_id = $TOURNAMENT")"
[ "$entered" = "$PLAYERS" ] || sort "$OUT/fixture.log" | uniq -c | sort -rn | head -20 >&2
[ "$entered" = "$PLAYERS" ] || could_not_tell "only $entered of $PLAYERS Horses entered: $(grep -m1 ERROR "$OUT/fixture.log")"
db -c CHECKPOINT
docker stop -t 60 "$DB" >/dev/null
docker commit "$DB" "$READY" >/dev/null

play "$SERVING_IMAGE" serving
play "$CANDIDATE_IMAGE" candidate
verdict="$(node "$HERE/judge.mjs" "$OUT/serving.json" "$OUT/candidate.json")"
if [ "$(jq -r .verdict <<< "$verdict")" = slow ]; then
  log "read slow once: $verdict; playing both again, the other way round"
  play "$CANDIDATE_IMAGE" candidate-2
  play "$SERVING_IMAGE" serving-2
  verdict="$(node "$HERE/judge.mjs" "$OUT/serving.json" "$OUT/candidate.json" "$OUT/serving-2.json" "$OUT/candidate-2.json")"
fi
finish "$(jq -c --slurpfile s "$OUT/serving.json" --slurpfile c "$OUT/candidate.json" '. + {serving: $s[0], candidate: $c[0]}' <<< "$verdict")"
