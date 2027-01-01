#!/usr/bin/env bash
# Owner-ordered emergency restart of the SAME sealed release, run only by
# .github/workflows/engine-owner-restart.yml.
#
# 2026-12-30, 21:25 Chicago: the Nightly 35K was stuck in a restart loop and the
# owner ordered "emergency hard reset now". An agent ran
# `docker restart -t 30 club-arena-engine` over SSH. It cured the loop, and it
# was everything a hand restart is: no engine lock, no look at a release in
# flight or at the next cycle, a stop ten seconds shorter than the engine's own
# shutdown deadline, no proof afterwards, and one line in a side file nobody
# reads. This script is the one route for that order.
#
#   who, when, why                 --order-b64 (the owner's words, who ordered,
#                                  the reason, the sender, the run); written to
#                                  the release audit the seal writes
#                                  (engine-release-audit.jsonl) before anything
#                                  is touched and again at the outcome, and to
#                                  one receipt per run
#   only the sealed image          the expected SHA must be the seal's desired
#                                  release, and the container must already be
#                                  that image; the SAME container is stopped
#                                  and started, so no other image can come up.
#                                  If that does not prove healthy, the existing
#                                  forced desired-runtime restore converges on
#                                  the sealed image, exactly as a failed
#                                  release does
#   hands in flight                `docker stop` sends SIGTERM: the engine parks
#                                  every table after its current hand (12 s),
#                                  releases its ownership and exits inside its
#                                  own 40 s deadline (server/src/index.ts,
#                                  GameServer.stop). The grace is 45 s, the one
#                                  engine-up.sh gives. An engine whose /health
#                                  does not answer cannot run that drain, so it
#                                  gets a 10 s bounded stop
#   proof afterwards               a NEW instance of the sealed release on local
#                                  and public /health, the database leader with
#                                  a fresh heartbeat, and hands dealt by the new
#                                  process
#   never against a release        refuses while a release or intake unit is
#                                  live, while the seal has a pending cutover
#                                  and while a maintenance break is active;
#                                  holds the SAME engine mutation lock a
#                                  release holds
#   the clock alone never refuses  the first version refused every order from 30
#                                  minutes before a cycle to 10 minutes after
#                                  it, 40 of every 180 minutes, whether or not
#                                  a release existed: an emergency then had no
#                                  route at all. A cycle now holds an order
#                                  only on facts (the three above), plus one
#                                  bound a restart cannot meet: an engine that
#                                  answers is not stopped once its own
#                                  last-hand drain is too near for the restart
#                                  to prove itself first, until that break
#                                  ends. An engine that does not answer runs no
#                                  drain and is never held by the clock
#
# THE ONE MUTATION is stop-then-start of the serving container. Nothing is
# built, pulled, created, removed or re-labelled here, and the seal is read,
# never written.
#
# Exit 0: completed. Exit 1: refused (nothing touched) or failed (see receipt).
set -euo pipefail

CONTROL_DIR="${ENGINE_CONTROL_DIR:-/usr/local/lib/club-arena/engine-control}"
RELEASE_SEAL="$CONTROL_DIR/engine-release-seal.py"
DATABASE_PROOF="$CONTROL_DIR/engine-release-database-proof.py"
SUPERVISOR="$CONTROL_DIR/engine-supervisor.sh"
ENV_FILE="${ENV_FILE:-/opt/club-arena/server/.env}"
ENGINE_LOCK="${ENGINE_LOCK_FILE:-/var/lock/club-arena-engine-up.lock}"
RESTART_LOCK="${ENGINE_OWNER_RESTART_LOCK_FILE:-/var/lock/club-arena-engine-owner-restart.lock}"
STATE_DIR="${ENGINE_OWNER_RESTART_STATE_DIR:-/var/lib/club-arena/engine-owner-restarts}"
RELEASE_STATE_DIR="${ENGINE_RELEASE_STATE_DIR:-/var/lib/club-arena}"
RELEASE_AUDIT="${ENGINE_RELEASE_AUDIT_FILE:-$RELEASE_STATE_DIR/engine-release-audit.jsonl}"
RELEASE_STATE_FILE="${ENGINE_RELEASE_STATE_FILE:-$RELEASE_STATE_DIR/engine-release-seal.json}"
CONTAINER=club-arena-engine
LOCAL_HEALTH=http://127.0.0.1:8080/health
PUBLIC_URL=https://engine.smarter.poker

# engine-up.sh stops the outgoing engine with `docker stop -t 45`: five seconds
# past the engine's own 40 s shutdown deadline, so a draining engine is never
# cut off by Docker. The December 30 hand restart used 30.
RESPONSIVE_STOP_SECONDS=45
# An engine that cannot answer /health cannot run its drain either.
UNRESPONSIVE_STOP_SECONDS=10
# The release transaction gives a fresh process 36 x 5 s of local health.
HEALTH_RECOVERY_SECONDS="${ENGINE_OWNER_RESTART_HEALTH_SECONDS:-180}"
[[ "$HEALTH_RECOVERY_SECONDS" =~ ^[0-9]+$ ]] && [ "$HEALTH_RECOVERY_SECONDS" -ge 5 ] \
  && [ "$HEALTH_RECOVERY_SECONDS" -le 180 ] \
  || { echo '[engine-owner-restart] FATAL: the health wait may only be shortened (5-180 seconds)' >&2; exit 1; }
# After leadership: tables must be dealt by the new process.
DEALING_SECONDS="${ENGINE_OWNER_RESTART_DEALING_SECONDS:-300}"
[[ "$DEALING_SECONDS" =~ ^[0-9]+$ ]] && [ "$DEALING_SECONDS" -ge 5 ] && [ "$DEALING_SECONDS" -le 300 ] \
  || { echo '[engine-owner-restart] FATAL: the dealing wait may only be shortened (5-300 seconds)' >&2; exit 1; }
MIN_HANDS_AFTER_RESTART=5
POLL_SECONDS="${ENGINE_OWNER_RESTART_POLL_SECONDS:-5}"
[[ "$POLL_SECONDS" =~ ^[1-5]$ ]] || { echo '[engine-owner-restart] FATAL: poll interval must be 1-5 seconds' >&2; exit 1; }
# THE CLOCK ALONE NEVER REFUSES AN ORDER (2026-12-31). A cycle that has a
# release shows it on the host (a live release or intake unit, a pending
# cutover on the seal), and release_lane_is_free refuses on that, before the
# lock and again under it. What the clock still decides is the engine's OWN
# break, which every cycle runs with or without a release: the last-hand drain
# opens two minutes before the cycle and the break lasts five
# (MaintenanceBreak.LAST_HAND_LEAD_MS, BREAK_DURATION_MS). A restart that could
# still be proving itself when the drain opens would come up into a parked
# floor and report a failure that is not one, so an engine that answers is
# held from RESTART_RESERVE_SECONDS before the drain to the end of the break:
# 12.5 of every 180 minutes instead of 40.
CYCLE_LAST_HAND_LEAD_SECONDS=120
CYCLE_BREAK_SECONDS=300
# The longest this script holds the engine before its own forced restore: the
# stop bound (45 + 30), the start bound (60) and the health wait (180), plus 15.
RESTART_RESERVE_SECONDS=330
# server/src/maintenance/maintenanceSchedulePolicy.json startHours, used only
# when the engine cannot say its own schedule (the law test keeps them equal).
CYCLE_START_HOURS='1 4 7 10 13 16 19 22'

PHASE=preflight
MUTATED=0
LOCK_HELD=0
RESTORE_ATTEMPTED=0
RUN_ID=''
RECEIPT=''
ORDER_JSON='{}'
DESIRED_SHA=''
DESIRED_IMAGE=''

log() { echo "[engine-owner-restart] $*" >&2; }

record() {
  # record <event> <json-object>: merge into this run's receipt. The events an
  # operator must be able to find later (requested, and the outcome) are also
  # appended to the release audit, in the seal's own record shape.
  [ -n "$RECEIPT" ] || return 0
  python3 - "$RECEIPT" "$RUN_ID" "$1" "$2" "$ORDER_JSON" "$RELEASE_AUDIT" "$RELEASE_STATE_FILE" \
    "$DESIRED_SHA" "$DESIRED_IMAGE" <<'PY'
import json, os, sys, time
receipt, run, event, payload, order, audit, state_file, sha, image = sys.argv[1:]
data = json.loads(payload)
order = json.loads(order)
entry = {"at": int(time.time() * 1000), "run": run, "event": event, "data": data}
try:
    with open(receipt, encoding="utf-8") as fh: doc = json.load(fh)
except FileNotFoundError:
    doc = {"schema": 1, "run": run, "order": order, "events": []}
doc["events"].append(entry)
if event in {"refused", "failed", "completed"}:
    doc["result"] = event
tmp = receipt + ".tmp"
with open(tmp, "w", encoding="utf-8") as fh:
    json.dump(doc, fh, indent=2, sort_keys=True); fh.flush(); os.fsync(fh.fileno())
os.replace(tmp, receipt)
if event not in {"requested", "refused", "failed", "completed"}:
    raise SystemExit(0)
# The release audit: one whole JSON object per line, appended in one write and
# fsynced, the way engine-release-seal.py audit() does. Its readers match on
# "commit" and on eventKey; these events carry neither.
generation = None
try:
    with open(state_file, encoding="utf-8") as fh:
        value = json.load(fh).get("generation")
    if isinstance(value, int) and not isinstance(value, bool): generation = value
except (OSError, ValueError, AttributeError):
    pass
line = {
    "at": int(time.time()),
    "event": "owner_restart_" + event,
    "generation": generation,
    "actor": order.get("actor"),
    "runId": run,
    "runUrl": order.get("runUrl"),
    "ownerOrder": order.get("order"),
    "orderedBy": order.get("orderedBy"),
    "reason": order.get("reason"),
    "detail": data,
}
if sha and image:
    line["sealed"] = {"sha": sha, "imageId": image}
raw = (json.dumps(line, separators=(",", ":"), sort_keys=True) + "\n").encode()
fd = os.open(audit, os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600)
try:
    if os.write(fd, raw) != len(raw): raise OSError("short audit append")
    os.fsync(fd)
finally:
    os.close(fd)
dfd = os.open(os.path.dirname(audit) or ".", os.O_RDONLY | getattr(os, "O_DIRECTORY", 0))
try: os.fsync(dfd)
finally: os.close(dfd)
PY
}

json_reason() { python3 -c 'import json,sys; print(json.dumps({"phase": sys.argv[1], "reason": sys.argv[2]}))' "$PHASE" "$1"; }

refuse() {
  # Nothing was touched. Say why, keep the receipt and the audit line, exit 1.
  log "REFUSED ($PHASE): $1"
  record refused "$(json_reason "$1")" || true
  echo 'ENGINE_OWNER_RESTART_RESULT=refused'
  echo "ENGINE_OWNER_RESTART_REASON=$1"
  exit 1
}

forced_restore() {
  # The existing desired-runtime recovery, exactly as the release transaction
  # and the crash drill call it: caller-held lock, force desired, exact health,
  # bounded deadline. It can only bring up the sealed desired image.
  log 'invoking the forced desired-runtime restore (300s)'
  timeout --signal=TERM --kill-after=1s 300s env \
    ENGINE_SUPERVISOR_LOCK_HELD=1 ENGINE_SUPERVISOR_FORCE_DESIRED=1 \
    ENGINE_SUPERVISOR_REQUIRE_EXACT_HEALTH=1 \
    ENGINE_RECOVERY_DEADLINE_EPOCH="$(( $(date +%s) + 300 ))" \
    ENGINE_CONTROL_DIR="$CONTROL_DIR" CONTAINER="$CONTAINER" ENGINE_URL="$PUBLIC_URL" \
    "$SUPERVISOR"
}

fail() {
  # The engine was stopped and the restart did not prove itself. While the lock
  # is still held, restore the sealed desired runtime; then record and exit 1.
  local restored=not_attempted
  log "FAILED ($PHASE): $1"
  if [ "$MUTATED" = 1 ] && [ "$RESTORE_ATTEMPTED" = 0 ] && [ "$LOCK_HELD" = 1 ]; then
    RESTORE_ATTEMPTED=1
    if forced_restore; then restored=true; else restored=false; fi
  fi
  record failed "$(python3 -c 'import json,sys; print(json.dumps({"phase": sys.argv[1], "reason": sys.argv[2], "forcedRestore": sys.argv[3]}))' "$PHASE" "$1" "$restored")" || true
  echo 'ENGINE_OWNER_RESTART_RESULT=failed'
  echo "ENGINE_OWNER_RESTART_REASON=$1"
  exit 1
}

on_exit() {
  local status=$?
  if [ "$status" -ne 0 ] && [ "$MUTATED" = 1 ] && [ "$RESTORE_ATTEMPTED" = 0 ] && [ "$LOCK_HELD" = 1 ]; then
    # An unexpected exit after the stop must never leave the engine absent.
    RESTORE_ATTEMPTED=1
    forced_restore || true
  fi
  if [ "$LOCK_HELD" = 1 ]; then flock -u 9 || true; fi
}
trap on_exit EXIT
trap 'if [ "$MUTATED" = 1 ]; then fail "interrupted by a signal"; else refuse "interrupted by a signal"; fi' HUP INT TERM

# ── Arguments ───────────────────────────────────────────────────────────────
[ "$(id -u)" = 0 ] || { log 'FATAL: must run as root'; exit 1; }
[ "$#" = 8 ] && [ "$1" = --run-id ] && [ "$3" = --expected-sha ] \
  && [ "$5" = --not-after-epoch ] && [ "$7" = --order-b64 ] \
  || { log 'FATAL: usage: --run-id RUN --expected-sha SHA --not-after-epoch EPOCH --order-b64 B64'; exit 1; }
RUN_ID="$2"
EXPECTED_SHA="$4"
NOT_AFTER_EPOCH="$6"
ORDER_B64="$8"
[[ "$RUN_ID" =~ ^[1-9][0-9]*-[1-9][0-9]*$ ]] || { log 'FATAL: run key is invalid'; exit 1; }
[[ "$EXPECTED_SHA" =~ ^[0-9a-f]{40}$ ]] || { log 'FATAL: expected SHA is invalid'; exit 1; }
[[ "$NOT_AFTER_EPOCH" =~ ^[1-9][0-9]{9}$ ]] || { log 'FATAL: not-after epoch is invalid'; exit 1; }
ORDER_JSON="$(python3 - "$ORDER_B64" <<'PY'
import base64, binascii, json, re, sys
try:
    value = json.loads(base64.b64decode(sys.argv[1], validate=True).decode("utf-8"))
except (binascii.Error, UnicodeDecodeError, ValueError):
    raise SystemExit(1)
def text(key, low, high):
    v = value.get(key)
    if not isinstance(v, str) or not low <= len(v) <= high or any(ord(c) < 32 or ord(c) == 127 for c in v):
        raise SystemExit(1)
    return v
if not isinstance(value, dict) or set(value) != {"order", "orderedBy", "reason", "actor", "runUrl"}:
    raise SystemExit(1)
order = {
    # The owner's own words, who ordered and when, and why: all three, never a
    # bare "restart".
    "order": text("order", 12, 300),
    "orderedBy": text("orderedBy", 12, 200),
    "reason": text("reason", 12, 300),
    "actor": text("actor", 1, 100),
    "runUrl": text("runUrl", 20, 200),
}
if not re.fullmatch(r"https://github\.com/[A-Za-z0-9._/-]+/actions/runs/[1-9][0-9]*", order["runUrl"]):
    raise SystemExit(1)
print(json.dumps(order, sort_keys=True))
PY
)" || { ORDER_JSON='{}'; log 'FATAL: the order must carry the owner order, who ordered it, the reason, the sender and the run (printable text)'; exit 1; }

install -d -m 0700 "$STATE_DIR"
RECEIPT="$STATE_DIR/$RUN_ID.json"
[ ! -e "$RECEIPT" ] || { log "FATAL: run $RUN_ID already has a restart receipt"; RECEIPT=''; exit 1; }
record requested "$(python3 -c 'import json,sys; print(json.dumps({"expectedSha": sys.argv[1], "notAfterEpoch": int(sys.argv[2])}))' "$EXPECTED_SHA" "$NOT_AFTER_EPOCH")"

exec 8>"$RESTART_LOCK"
flock -n 8 || refuse 'another owner-ordered restart is running on this host'

for binary in curl docker flock python3 systemctl timeout; do
  command -v "$binary" >/dev/null || refuse "missing host prerequisite: $binary"
done
for path in "$RELEASE_SEAL" "$DATABASE_PROOF" "$SUPERVISOR"; do
  [ -x "$path" ] || refuse "control file is not executable: $path"
done
[ -s "$ENV_FILE" ] || refuse 'the fixed engine environment is absent'

# ── Reads ───────────────────────────────────────────────────────────────────
health_json() {
  # health_json local|public: one cache-busted /health body. 503 can carry a
  # valid body (engine-release-transaction.sh), so keep it.
  local url response code
  if [ "$1" = local ]; then url="$LOCAL_HEALTH?restart=$RUN_ID-$(date +%s%N)"; else url="$PUBLIC_URL/health?restart=$RUN_ID-$(date +%s%N)"; fi
  response="$(curl -sS --max-time 10 -H 'Cache-Control: no-cache, no-store' \
    --write-out $'\n%{http_code}' "$url" 2>/dev/null)" || return 1
  code="${response##*$'\n'}"
  case "$code" in 200|503) ;; *) return 1 ;; esac
  printf '%s' "${response%$'\n'*}"
}

exact_identity() {
  # exact_identity <json>: running, the sealed release, live; prints instanceId.
  printf '%s' "$1" | EXPECTED_SHA="$EXPECTED_SHA" python3 -c '
import json, os, re, sys
d = json.load(sys.stdin); i = d.get("instanceId")
ok = d.get("running") is True and d.get("releaseSha") == os.environ["EXPECTED_SHA"] and d.get("liveness") == "ok" and isinstance(i, str) and re.fullmatch(r"[1-9][0-9]*-[0-9a-f]{8}", i)
if not ok: raise SystemExit(1)
print(i)' 2>/dev/null
}

responsive_identity() {
  # responsive_identity <json>: the body is a /health answer from the sealed
  # release, whatever its liveness; prints instanceId or "unknown".
  printf '%s' "$1" | EXPECTED_SHA="$EXPECTED_SHA" python3 -c '
import json, os, re, sys
d = json.load(sys.stdin)
if not isinstance(d, dict) or d.get("releaseSha") != os.environ["EXPECTED_SHA"]: raise SystemExit(1)
i = d.get("instanceId")
print(i if isinstance(i, str) and re.fullmatch(r"[1-9][0-9]*-[0-9a-f]{8}", i) else "unknown")' 2>/dev/null
}

maintenance_state() {
  # maintenance_state <json>: prints idle or active; unreadable fails.
  printf '%s' "$1" | python3 -c '
import json, sys
m = json.load(sys.stdin).get("maintenance")
if not isinstance(m, dict) or not isinstance(m.get("active"), bool): raise SystemExit(1)
print("active" if m["active"] or m.get("phase") not in (None, "idle") else "idle")' 2>/dev/null
}

cycle_hold() {
  # cycle_hold <health json>: exit 0 and print nothing when no cycle's own
  # drain and break is too near; otherwise print the cycle and when its break
  # ends (America/Chicago) and exit 1. Asked only of an engine that answers.
  # The hours are the policy list, joined with whatever the engine publishes
  # as its own schedule.
  printf '%s' "${1:-}" | HOURS="$CYCLE_START_HOURS" \
    BEFORE="$(( CYCLE_LAST_HAND_LEAD_SECONDS + RESTART_RESERVE_SECONDS ))" AFTER="$CYCLE_BREAK_SECONDS" \
    NOW="$(date +%s)" python3 -c '
import json, os, sys
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo
hours = [int(h) for h in os.environ["HOURS"].split()]
try:
    s = (json.load(sys.stdin).get("maintenance") or {}).get("schedule") or {}
    if isinstance(s.get("startHours"), list) and s["startHours"] \
            and all(type(h) is int and 0 <= h <= 23 for h in s["startHours"]):
        hours = sorted(set(hours) | set(s["startHours"]))
except (ValueError, AttributeError):
    pass
zone = ZoneInfo("America/Chicago")
now = int(os.environ["NOW"]); before = int(os.environ["BEFORE"]); after = int(os.environ["AFTER"])
local = datetime.fromtimestamp(now, zone)
# Real instants: walk the wall-clock days around now and both folds, so the
# repeated and the missing hour of a DST change are each judged as they happen.
for day in (-1, 0, 1):
    date = (local + timedelta(days=day)).date()
    for hour in hours:
        for fold in (0, 1):
            wall = datetime(date.year, date.month, date.day, hour, tzinfo=zone, fold=fold)
            start = int(wall.timestamp())
            if datetime.fromtimestamp(start, zone).hour != hour: continue
            if start - before <= now < start + after:
                clear = datetime.fromtimestamp(start + after, zone)
                print(wall.strftime("%Y-%m-%d %H:%M %Z") + " cycle; clear at " + clear.strftime("%H:%M %Z"))
                raise SystemExit(1)
'
}

release_lane_is_free() {
  # No release or intake unit may be live, and the seal may have no pending
  # cutover: a release always owns the engine before an order does.
  local units pending
  units="$(systemctl list-units --all --plain --no-legend \
    'club-arena-engine-release-v1@*' 'club-arena-engine-intake-v1@*' 2>/dev/null \
    | awk '$3 == "active" || $3 == "activating" || $3 == "deactivating" || $3 == "reloading" {print $1}')" || return 1
  [ -z "$units" ] || { log "release lane busy: $units"; return 1; }
  pending="$(timeout --signal=TERM --kill-after=1s 10s "$RELEASE_SEAL" pending-owner)" || return 1
  [ "$pending" = none ] || { log "release seal has a pending owner: $pending"; return 1; }
}

container_fact() {
  timeout --signal=TERM --kill-after=1s 10s docker container inspect -f "$1" "$CONTAINER" 2>/dev/null
}

sealed_release() {
  # The seal is read again at every rung: a release that sealed in between
  # changes the answer and the order no longer names the serving release.
  local sha image
  sha="$(timeout --signal=TERM --kill-after=1s 10s "$RELEASE_SEAL" get desired-sha)" || return 1
  image="$(timeout --signal=TERM --kill-after=1s 10s "$RELEASE_SEAL" get desired-image-id)" || return 1
  [ "$sha" = "$EXPECTED_SHA" ] || { log "the sealed desired release is $sha, not the ordered $EXPECTED_SHA"; return 1; }
  [[ "$image" =~ ^sha256:[0-9a-f]{64}$ ]] || return 1
  DESIRED_SHA="$sha"
  DESIRED_IMAGE="$image"
}

container_is_sealed() {
  # The container that will be stopped and started is the sealed image under
  # the sealed label. Its state may be running or already down.
  local label image role
  label="$(container_fact '{{index .Config.Labels "sp.release.sha"}}')" || return 1
  image="$(container_fact '{{.Image}}')" || return 1
  role="$(container_fact '{{index .Config.Labels "sp.role"}}')" || return 1
  [ "$label" = "$DESIRED_SHA" ] && [ "$image" = "$DESIRED_IMAGE" ] && [ "$role" = engine ]
}

# ── Preflight: the order names the sealed release, and nothing else owns it ──
[ "$(date +%s)" -lt "$NOT_AFTER_EPOCH" ] || refuse 'the order expired before the host could act on it'
sealed_release || refuse 'the sealed desired release is unreadable or is not the ordered release'
container_is_sealed || refuse 'the engine container is not the sealed image under the sealed label; that is a recovery, not a restart'
release_lane_is_free || refuse 'a release owns the engine (live release or intake unit, or a pending cutover)'
BODY="$(health_json local)" || BODY=''
RESPONSIVE=0
BEFORE_INSTANCE=unknown
if [ -n "$BODY" ]; then
  BEFORE_INSTANCE="$(responsive_identity "$BODY")" \
    || refuse 'local /health answers as a different release than the sealed one'
  RESPONSIVE=1
  STATE="$(maintenance_state "$BODY")" || refuse 'the engine answers but its maintenance state is unreadable'
  [ "$STATE" = idle ] || refuse 'a maintenance break is active; the break owns the engine until it thaws'
  HOLD="$(cycle_hold "$BODY")" || refuse "the engine's own last-hand drain and break are too near for a restart to prove itself: ${HOLD:-cycle break}"
fi
record preflight "$(python3 -c 'import json,sys; print(json.dumps({"desiredSha": sys.argv[1], "desiredImage": sys.argv[2], "responsive": sys.argv[3] == "1", "instanceId": sys.argv[4]}))' "$DESIRED_SHA" "$DESIRED_IMAGE" "$RESPONSIVE" "$BEFORE_INSTANCE")"

# ── Locked: the same lock a release cutover holds ───────────────────────────
PHASE=locked
exec 9>"$ENGINE_LOCK"
flock -w 10 9 || refuse 'the engine mutation lock is held by a release'
LOCK_HELD=1
[ "$(date +%s)" -lt "$NOT_AFTER_EPOCH" ] || refuse 'the order expired while it waited for the engine lock'
sealed_release || refuse 'the sealed desired release changed before the lock was taken'
release_lane_is_free || refuse 'a release took the engine while the order waited for the lock'
container_is_sealed || refuse 'the engine container changed before the lock was taken'
if [ "$RESPONSIVE" = 1 ]; then
  HOLD="$(cycle_hold "$BODY")" || refuse "the engine's own last-hand drain and break are too near for a restart to prove itself: ${HOLD:-cycle break}"
fi
CONTAINER_ID="$(container_fact '{{.Id}}')" || refuse 'container id is unreadable'
[[ "$CONTAINER_ID" =~ ^[0-9a-f]{64}$ ]] || refuse 'container id is malformed'
BEFORE_STATE="$(container_fact '{{.State.Status}}')" || refuse 'container state is unreadable'
BEFORE_STARTED_AT="$(container_fact '{{.State.StartedAt}}')" || refuse 'container start is unreadable'
case "$BEFORE_STATE" in
  running|exited|created) ;;
  *) refuse "the engine container is $BEFORE_STATE; that is a recovery, not a restart" ;;
esac
STOP_SECONDS="$RESPONSIVE_STOP_SECONDS"
[ "$RESPONSIVE" = 1 ] || STOP_SECONDS="$UNRESPONSIVE_STOP_SECONDS"
record before "$(python3 -c '
import json, sys
k = ["containerId", "state", "startedAt", "instanceId", "stopGraceSeconds"]
print(json.dumps(dict(zip(k, sys.argv[1:]))))' \
  "$CONTAINER_ID" "$BEFORE_STATE" "$BEFORE_STARTED_AT" "$BEFORE_INSTANCE" "$STOP_SECONDS")"

# ── The one mutation: stop, then start, the same sealed container ───────────
PHASE=stop
MUTATED=1
STOPPED_AT_MS="$(date +%s%3N)"
if [ "$BEFORE_STATE" = running ]; then
  timeout --signal=TERM --kill-after=5s "$(( STOP_SECONDS + 30 ))s" \
    docker stop -t "$STOP_SECONDS" "$CONTAINER_ID" >/dev/null \
    || fail 'the engine container did not stop inside its bound'
fi
EXIT_CODE="$(container_fact '{{.State.ExitCode}}')" || EXIT_CODE=unknown
STOP_TOOK_MS=$(( $(date +%s%3N) - STOPPED_AT_MS ))
# 0: the engine released its ownership and exited on its own. 137: Docker used
# the force at the end of the grace. Anything else: the engine's own deadline.
case "$EXIT_CODE" in 0) DRAIN=clean ;; 137) DRAIN=forced ;; *) DRAIN=deadline ;; esac
[ "$BEFORE_STATE" = running ] || DRAIN=already_down
record stopped "$(python3 -c 'import json,sys; print(json.dumps({"exitCode": sys.argv[1], "drain": sys.argv[2], "stopMs": int(sys.argv[3]), "graceSeconds": int(sys.argv[4])}))' "$EXIT_CODE" "$DRAIN" "$STOP_TOOK_MS" "$STOP_SECONDS")"

PHASE=start
timeout --signal=TERM --kill-after=5s 60s docker start "$CONTAINER_ID" >/dev/null \
  || fail 'the sealed container did not start'
[ "$(container_fact '{{.Id}}')" = "$CONTAINER_ID" ] || fail 'a different container holds the engine name after the start'
container_is_sealed || fail 'the started container is not the sealed image under the sealed label'
AFTER_STARTED_AT="$(container_fact '{{.State.StartedAt}}')" || fail 'container start is unreadable after the start'
[ "$AFTER_STARTED_AT" != "$BEFORE_STARTED_AT" ] || fail 'the container reports the same start as before the restart'

PHASE=exact_health
HEALTH_DEADLINE=$(( $(date +%s) + HEALTH_RECOVERY_SECONDS ))
AFTER_INSTANCE=''
while [ "$(date +%s)" -lt "$HEALTH_DEADLINE" ]; do
  if BODY="$(health_json local)" && instance="$(exact_identity "$BODY")" && [ "$instance" != "$BEFORE_INSTANCE" ]; then
    AFTER_INSTANCE="$instance"
    break
  fi
  sleep "$POLL_SECONDS"
done
[ -n "$AFTER_INSTANCE" ] || fail 'the restarted engine never reported exact live health as a new instance'

PHASE=public_health
PUBLIC_AFTER=''
while [ "$(date +%s)" -lt "$HEALTH_DEADLINE" ]; do
  if PUBLIC_BODY="$(health_json public)" && instance="$(exact_identity "$PUBLIC_BODY")"; then
    PUBLIC_AFTER="$instance"
    [ "$PUBLIC_AFTER" = "$AFTER_INSTANCE" ] && break
  fi
  sleep "$POLL_SECONDS"
done
[ "$PUBLIC_AFTER" = "$AFTER_INSTANCE" ] || fail 'public /health never served the restarted instance'

PHASE=database_leader
LEADER_SECONDS=$(( HEALTH_DEADLINE - $(date +%s) ))
[ "$LEADER_SECONDS" -ge 10 ] || LEADER_SECONDS=10
timeout --signal=TERM --kill-after=1s "$(( LEADER_SECONDS + 2 ))s" "$DATABASE_PROOF" --env-file "$ENV_FILE" \
  --sha "$EXPECTED_SHA" --instance-id "$AFTER_INSTANCE" --timeout-seconds "$LEADER_SECONDS" \
  --poll-seconds 5 --max-heartbeat-age-seconds 15 >/dev/null \
  || fail 'the restarted instance did not become the database leader with a fresh heartbeat'
container_is_sealed || fail 'the serving container stopped being the sealed image during the proof'
RECOVERED_AT_MS="$(date +%s%3N)"
record recovered "$(python3 -c '
import json, sys
print(json.dumps({"instanceId": sys.argv[1], "publicInstanceId": sys.argv[2], "startedAt": sys.argv[3],
                  "downToLeaderSeconds": (int(sys.argv[4]) - int(sys.argv[5])) / 1000}))' \
  "$AFTER_INSTANCE" "$PUBLIC_AFTER" "$AFTER_STARTED_AT" "$RECOVERED_AT_MS" "$STOPPED_AT_MS")"

# The sealed release is up, public and leading. Free the lane: what is left is
# watching, and a release must never wait behind a watcher.
flock -u 9
LOCK_HELD=0

# ── Tables dealing, by the new process ──────────────────────────────────────
PHASE=dealing
DEALING_DEADLINE=$(( $(date +%s) + DEALING_SECONDS ))
DEALING=''
while [ "$(date +%s)" -lt "$DEALING_DEADLINE" ]; do
  if BODY="$(health_json local)" && [ "$(exact_identity "$BODY")" = "$AFTER_INSTANCE" ]; then
    DEALING="$(printf '%s' "$BODY" | MIN_HANDS="$MIN_HANDS_AFTER_RESTART" python3 -c '
import json, os, sys
d = json.load(sys.stdin); r = d.get("dealRate")
if not isinstance(r, dict): raise SystemExit(1)
hands = r.get("handsInWindow"); expected = r.get("tablesExpectedDealing")
if type(hands) is not int or type(expected) is not int: raise SystemExit(1)
if d.get("wholeFleetStalled") is True: raise SystemExit(1)
uptime = d.get("uptime")
quiet = expected == 0 and hands == 0 and isinstance(uptime, (int, float)) and uptime >= 60
if hands >= int(os.environ["MIN_HANDS"]) or quiet:
    print(json.dumps({"handsInWindow": hands, "tablesExpectedDealing": expected,
                      "stalledTableCount": d.get("stalledTableCount"), "activeTables": d.get("activeTables"),
                      "activeTournaments": d.get("activeTournaments")}))
else: raise SystemExit(1)' 2>/dev/null)" || DEALING=''
    [ -z "$DEALING" ] || break
  fi
  sleep "$POLL_SECONDS"
done
[ -n "$DEALING" ] || fail 'the restarted engine is up and leading, but no hands were dealt by it in time'
PUBLIC_BODY="$(health_json public)" && [ "$(exact_identity "$PUBLIC_BODY")" = "$AFTER_INSTANCE" ] \
  || fail 'public /health no longer serves the restarted instance'

PHASE=done
record completed "$(DEALING="$DEALING" python3 -c '
import json, os, sys
print(json.dumps({"instanceId": sys.argv[1], "previousInstanceId": sys.argv[2], "drain": sys.argv[3],
                  "stopMs": int(sys.argv[4]), "downToLeaderSeconds": (int(sys.argv[5]) - int(sys.argv[6])) / 1000,
                  "dealing": json.loads(os.environ["DEALING"])}))' \
  "$AFTER_INSTANCE" "$BEFORE_INSTANCE" "$DRAIN" "$STOP_TOOK_MS" "$RECOVERED_AT_MS" "$STOPPED_AT_MS")"
echo 'ENGINE_OWNER_RESTART_RESULT=completed'
echo "ENGINE_OWNER_RESTART_RECEIPT=$RECEIPT"
