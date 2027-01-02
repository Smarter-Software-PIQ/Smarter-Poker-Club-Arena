# Backup Engine trials (owner order 2026-11-06): every simulation needed to
# validate an engine change in real time, run only on the Backup Engine host
# against its isolated database. Sourced by standby-engine.sh; never reaches
# the live engine. Each trial prints one JSON verdict line and returns 0 on
# pass.
#
#   trial swap <from_sha> <to_sha>   the 4 AM cutover rehearsed: <from> serves
#                                    and deals, a real maintenance break
#                                    freezes and parks every table, <from> is
#                                    stopped at the freeze, <to> boots, thaws
#                                    and deals again; every seat must be
#                                    exactly where it was.
#   trial table-kill <sha> [n]       kill n live table engines (fault
#                                    injection, horse-only tables); each must
#                                    recover and keep dealing.
#   trial break <sha>                one full maintenance break on <sha>:
#                                    announce, park, freeze, thaw, deal again.
#   trial all <from_sha> <to_sha>    swap, then table-kill and break on <to>.
#   trial regression-replay <sha>    the day's incidents replayed against the
#                                    candidate's source and the copy (below);
#                                    also run by every certification.
#   trial lightning-invariants [sha] read-only check for stranded Lightning
#                                    anchor seats (>5m) and stalled blind-off
#                                    sessions (>15m); also run by certify.

engine_key() { docker exec "$CONTAINER" printenv INTERNAL_API_KEY; }
fault_token() { docker exec "$CONTAINER" printenv FAULT_INJECTION_TOKEN; }
seat_fingerprint() {
  psql_db -Atc "select md5(coalesce(string_agg(table_id::text||':'||seat_number::text||':'||user_id::text, ',' order by table_id, seat_number), '')) from public.table_seats where left_at is null"
}
seat_count() { psql_db -Atc "select count(*) from public.table_seats where left_at is null"; }
frozen() { psql_db -Atc "select coalesce(public.fn_platform_frozen(), false)" 2>/dev/null | grep -qx t; }
# One MVCC statement binds identities to the actual protected window. No locks
# are held across samples: the trial observes the engine's real freeze.
frozen_seat_snapshot() {
  local boundary="${1:-}"; [ -n "$boundary" ] || boundary='{}'
  psql_db -At -v boundary="$boundary" -v candidate="${2:-}" <<'SQL_SEAT_SNAPSHOT'
WITH admitted AS (SELECT :'boundary'::jsonb j),
observation AS MATERIALIZED (SELECT clock_timestamp() started),
state AS MATERIALIZED (SELECT started, public.fn_platform_frozen() frozen FROM observation),
authority AS MATERIALIZED (SELECT state.*, public.fn_active_maintenance_release_boundary() active_release FROM state)
SELECT json_build_object(
    'frozen', authority.frozen, 'observationStartedAt', authority.started, 'observedAt', clock_timestamp(),
    'evidenceKind', CASE WHEN b.id IS NOT NULL THEN 'active' WHEN t.ownership_token IS NOT NULL THEN 'certified_tail' ELSE 'absent' END,
    'activeReleaseAt', authority.active_release,
    'token', COALESCE(b.ownership_token,t.ownership_token),
    'declaredBy', COALESCE(b.declared_by,t.thawed_by),
    'phase', b.phase, 'announcedAt', COALESCE(b.announced_at,t.announced_at), 'reason', b.reason,
    'startedAt', COALESCE(b.break_started_at,t.freeze_started_at),
    'releaseAt', COALESCE(b.break_ends_at,t.release_target_at),
    'tailContractVersion', t.contract_version, 'tailComplete', t.shifted->'complete',
    'tailRequiredSteps', t.shifted ?& ARRAY[
      'sit_out_at','hold_expires_at','addon_period_ends_at','reversible_until',
      'reveal_deadline_at','rebuy_prompt_until','bomb_pot_next_due_at',
      'cash_stay_last_tick_at','cash_rejoin_expires_at','level_started_at',
      'cluster_break_eligible_since','cluster_move_expires_at',
      'reconnect_presence','reconnect_snapshots'],
    'count', s.n, 'fingerprint', s.fingerprint)
FROM (SELECT count(*) n, md5(coalesce(string_agg(
      jsonb_build_array(table_id,seat_number,user_id,stack)::text,
      ',' ORDER BY table_id,seat_number,user_id),'')) fingerprint
      FROM public.table_seats WHERE left_at IS NULL) s
CROSS JOIN admitted CROSS JOIN authority
LEFT JOIN public.engine_maintenance_break b ON b.id=true
LEFT JOIN public.engine_maintenance_thaws t
  ON b.id IS NULL AND t.freeze_started_at=(j->>'startedAt')::timestamptz
 AND (
   (:'candidate'='' AND t.ownership_token=(j->>'token')::uuid)
   OR (:'candidate' ~ '^[0-9a-f]{8}$' AND t.thawed_by=:'candidate'
       AND t.ownership_token<>(j->>'token')::uuid
       AND t.announced_at=(j->>'announcedAt')::timestamptz
       AND t.release_target_at=(j->>'releaseAt')::timestamptz)
 );
SQL_SEAT_SNAPSHOT
}

frozen_seat_state() { # snapshot, original (or empty), frozen|poll|adopt, candidate version
  python3 - "$1" "${2:-}" "${3:-frozen}" "${4:-}" <<'PY_SEATS'
import datetime, json, re, sys, uuid
def require(value, reason):
    if not value: raise ValueError(reason)
def instant(value):
    result = datetime.datetime.fromisoformat(value)
    require(result.tzinfo is not None, 'timestamp_has_no_timezone')
    return result
try:
    current = json.loads(sys.argv[1])
    original = json.loads(sys.argv[2]) if sys.argv[2] else None
    require(type(current['frozen']) is bool, 'freeze_predicate_unknown')
    require(type(current['count']) is int and current['count'] >= 0, 'seat_count_invalid')
    require(re.fullmatch('[0-9a-f]{32}', current['fingerprint']), 'fingerprint_invalid')
    observed = instant(current['observedAt'])
    observation_started = instant(current['observationStartedAt'])
    require(observation_started <= observed, 'observation_clock_reversed')
    if not current['frozen']:
        require(sys.argv[3] == 'poll', 'freeze_unavailable')
        if original:
            require(observed >= instant(original['releaseAt']), 'unfrozen_before_admitted_release')
        print('thawed')
    else:
        uuid.UUID(current['token'])
        tail = current['evidenceKind'] == 'certified_tail'
        if tail:
            require(original is not None and sys.argv[3] in ('poll', 'adopt'), 'tail_without_admitted_owner')
            require(current['tailContractVersion'] == 3 and current['tailComplete'] is True
                    and current['tailRequiredSteps'] is True, 'tail_certificate_incomplete')
            release = instant(original['releaseAt'])
            active_release = current['activeReleaseAt']
            # Both real predicates use clock_timestamp(). A statement can straddle
            # release: true freeze, then no active certificate. Accept only this
            # measured crossing, never a foreign non-null boundary or early clear.
            if active_release is None:
                require(observation_started <= release <= observed, 'release_certificate_unavailable')
            else:
                require(instant(active_release) == release, 'foreign_release_boundary')
        else:
            # fn_platform_frozen() turns true two minutes after the announcement
            # by the clock; the engine writes counting_down a moment later. A
            # first capture that lands between the two waits for the engine.
            # Only the trial's own break waits: the routine one is refused.
            if (sys.argv[3] == 'poll' and original is None
                    and current['evidenceKind'] == 'active' and current['phase'] == 'last_hand'
                    and current['startedAt'] is None and current['releaseAt'] is None
                    and current['reason'] == 'Deployment Recovery'):
                uuid.UUID(current['token'])
                print('starting')
                sys.exit(0)
            require(current['evidenceKind'] == 'active' and current['phase'] == 'counting_down', 'active_freeze_row_unavailable')
            require(isinstance(current['reason'], str), 'break_reason_invalid')
        require(isinstance(current['declaredBy'], str), 'declared_owner_invalid')
        instant(current['announcedAt'])
        require(instant(current['releaseAt']) > instant(current['startedAt']), 'invalid_freeze_interval')
        if original:
            require(original['frozen'] is True, 'original_freeze_unproved')
            if sys.argv[3] == 'adopt':
                require(re.fullmatch('[0-9a-f]{8}', sys.argv[4]), 'candidate_version_invalid')
                require(current['declaredBy'] == sys.argv[4], 'candidate_owner_mismatch')
                require(current['token'] != original['token'], 'adoption_did_not_rotate_owner')
            else:
                require(current['token'] == original['token'], 'owner_token_changed')
                require(current['declaredBy'] == original['declaredBy'], 'declared_owner_changed')
            keys = ('announcedAt', 'startedAt', 'releaseAt', 'count', 'fingerprint')
            if not tail: keys += ('phase', 'reason')
            for key in keys:
                require(current[key] == original[key], 'boundary_changed:' + key)
        print('frozen')
except (ValueError, KeyError, TypeError, AssertionError, AttributeError) as error:
    sys.exit('frozen_seat_boundary:' + str(error))

PY_SEATS
}

record_seat_rejection() {
  [ "${FROZEN_SEATS_REJECTION:-null}" = null ] || return 0
  FROZEN_SEATS_REJECTION=$(python3 - "$1" "$2" <<'PY_REJECT'
import json, sys
try: observation = json.loads(sys.argv[1])
except ValueError: observation = {"unreadable": sys.argv[1][:2000]}
print(json.dumps(dict(observation=observation, reason=sys.argv[2][:2000])))
PY_REJECT
  )
}

# THE SEAT BOUNDARY IS TAKEN AFTER THE SERVING ENGINE HAS DRAINED (2026-11-08).
# The freeze refuses player money and seat writes, but the engine's service
# role still settles a hand that was already in the air when it began: that is
# "protect the hand". The release transaction therefore stops the serving
# engine only once its own /health says handsInFlightTotal == 0 and
# maintenance.unparkedTables == 0. This harness used to fix the boundary at
# the first frozen sample instead, so a long horse hand (cash table 55a398dc,
# hand 1000165, dealt 04:23:40, settled 04:26:07 UTC) moved a stack after the
# boundary and failed run 42445553096 with boundary_changed:fingerprint. The
# swap boundary is now the first frozen sample read after the same physical
# drain witness the release transaction demands before it stops an engine.
# Nothing after it is relaxed.
serving_drained() {
  health | python3 -c 'import json,sys
try: h=json.loads(sys.stdin.read() or "{}")
except ValueError: sys.exit(1)
m=h.get("maintenance") if isinstance(h,dict) else None
ok=isinstance(m,dict) and type(h.get("handsInFlightTotal")) is int and h["handsInFlightTotal"]==0 \
   and type(m.get("unparkedTables")) is int and m["unparkedTables"]==0
sys.exit(0 if ok else 1)'
}

capture_frozen_seats() { # absolute bounded deadline [drained]; result in FROZEN_SEATS
  local snapshot state waiting=capture_deadline_expired
  FROZEN_SEATS_REJECTION=null
  while [ "$(date +%s)" -lt "$1" ]; do
    # Drain is read first: a parked engine deals nothing, so the frozen sample
    # that follows cannot be moved by a hand settling behind it.
    if [ "${2:-}" = drained ] && ! serving_drained; then waiting=serving_engine_not_drained; sleep 1; continue; fi
    waiting=capture_deadline_expired
    snapshot=$(frozen_seat_snapshot 2>&1) || { record_seat_rejection "$snapshot" snapshot_read_failed; return 1; }
    state=$(frozen_seat_state "$snapshot" '' poll 2>&1) || { record_seat_rejection "$snapshot" "$state"; return 1; }
    if [ "$state" = frozen ]; then FROZEN_SEATS=$snapshot; return 0; fi
    [ "$state" != starting ] || waiting=freeze_never_started_counting_down
    sleep 1
  done
  record_seat_rejection '{}' "$waiting"
  return 1
}

wait_frozen_seats() { # original, deadline; keep checking until real thaw
  local state current
  FROZEN_SEATS_LAST=$1
  while [ "$(date +%s)" -lt "$2" ]; do
    current=$(frozen_seat_snapshot "$1" 2>&1) || { record_seat_rejection "$current" snapshot_read_failed; return 1; }
    state=$(frozen_seat_state "$current" "$1" poll 2>&1) || { record_seat_rejection "$current" "$state"; return 1; }
    if [ "$state" = thawed ]; then THAW_OBSERVED_AT=$(date +%s); return 0; fi
    FROZEN_SEATS_LAST=$current
    sleep 1
  done
  record_seat_rejection "$FROZEN_SEATS_LAST" thaw_deadline_expired
  return 1
}

frozen_seat_receipt() { # exact v3 release, successful maintenance, no frozen exits
  local result
  result=$(psql_db -At -v boundary="$1" -v version="$2" <<'SQL_SEAT_RECEIPT'
WITH b AS (SELECT :'boundary'::jsonb j)
SELECT EXISTS (
  SELECT 1 FROM b JOIN public.engine_maintenance_thaws t
    ON t.ownership_token=(j->>'token')::uuid
   AND t.freeze_started_at=(j->>'startedAt')::timestamptz
   AND t.release_target_at=(j->>'releaseAt')::timestamptz
   AND t.announced_at=(j->>'announcedAt')::timestamptz
   AND t.contract_version=3 AND t.thawed_by=:'version'
   AND t.shifted->'complete'='true'::jsonb
   AND t.shifted ?& ARRAY[
      'sit_out_at','hold_expires_at','addon_period_ends_at','reversible_until',
      'reveal_deadline_at','rebuy_prompt_until','bomb_pot_next_due_at',
      'cash_stay_last_tick_at','cash_rejoin_expires_at','level_started_at',
      'cluster_break_eligible_since','cluster_move_expires_at',
      'reconnect_presence','reconnect_snapshots']
  JOIN public.engine_maintenance_break_log l
    ON l.break_started_at=t.freeze_started_at
   AND l.break_ended_at>=t.release_target_at AND l.thaw_ok
   AND l.engine_version=:'version'
  WHERE NOT EXISTS (SELECT 1 FROM public.ca_seat_stack_exits e
    WHERE e.occurred_at>=t.freeze_started_at AND e.occurred_at<t.release_target_at)
);
SQL_SEAT_RECEIPT
  ) || return 1
  [ "$result" = t ]
}

# Only the controlled candidate replacement can admit one owner rotation.
# Subsequent observations stay pinned to that admitted successor token.
swap_target_identity() {
  local binding id sha running restarts h
  binding=$(docker inspect -f '{{.Id}} {{index .Config.Labels "com.smarterpoker.standby.sha"}} {{.State.Running}} {{.RestartCount}}' "$CONTAINER") || return 1
  read -r id sha running restarts <<< "$binding"
  [[ "$id" =~ ^[0-9a-f]{64}$ ]] && [ "$sha" = "$1" ] && [ "$running" = true ] || return 1
  [[ "$restarts" =~ ^[0-9]+$ ]] || return 1
  h=$(health) || return 1
  printf '%s' "$h" | python3 -c '
import json, sys
cid, restarts, expected_sha = sys.argv[1], int(sys.argv[2]), sys.argv[3]
try:
    h = json.loads(sys.stdin.read() or "{}")
except ValueError:
    sys.exit(1)
if not isinstance(h, dict):
    sys.exit(1)
if h.get("releaseSha") != expected_sha or h.get("version") != expected_sha[:8]:
    sys.exit(1)
instance = h.get("instanceId")
liveness = h.get("liveness")
if not isinstance(instance, str) or not instance or instance == "null":
    sys.exit(1)
if liveness not in ("ok", "standby"):
    sys.exit(1)
print(json.dumps(dict(containerId=cid, instanceId=instance, restartCount=restarts, releaseSha=expected_sha)))
' "$id" "$restarts" "$1"
}

trial_elapsed() { # Missing observations are unknown, never negative durations.
  if [[ "$1" =~ ^[0-9]+$ && "$2" =~ ^[0-9]+$ ]] && [ "$2" -ge "$1" ]; then
    printf '%s' "$(( $2 - $1 ))"
  else
    printf null
  fi
}

hands_in_window() { health | health_field dealRate.handsInWindow; }
maintenance_field() { health | health_field "maintenance.$1"; }

wait_dealing() {  # wait until the engine reports hands dealt in its window
  local deadline=$(( $(date +%s) + $1 )) n
  while [ "$(date +%s)" -lt "$deadline" ]; do
    n=$(hands_in_window); [[ "$n" =~ ^[0-9]+$ ]] && [ "$n" -gt 0 ] && return 0
    sleep 1
  done
  return 1
}

wait_pretrial_dealing() {
  # The old sequential waits allowed 300 seconds for play plus 900 for maintenance.
  local baseline current sha="$1"
  baseline=$(swap_target_identity "$sha") || return 1
  local start now previous eligible=0 was_playing=0 since h parsed phase live db
  start=$(date +%s); previous=$start; since=$((start + 1))
  while :; do
    now=$(date +%s)
    (( now - start < 1200 )) || return 1
    eligible=$((eligible + was_playing * (now - previous)))
    (( eligible < 300 )) || return 1
    previous=$now
    h=$(health) || return 1
    parsed=$(printf '%s' "$h" | python3 -c 'import json,sys
try: d=json.loads(sys.stdin.read() or "{}")
except Exception: d={}
m=d.get("maintenance") if isinstance(d,dict) else None
phase=m.get("phase") if isinstance(m,dict) else None
live=d.get("liveness") if isinstance(d,dict) else None
print((phase or "") + "\t" + (live or ""))') || return 1
    IFS=$'\t' read -r phase live <<< "$parsed"
    case "$live" in ok|standby) ;; *) return 1 ;; esac
    case "$phase" in last_hand|counting_down|pausing|idle) ;; *) return 1 ;; esac
    # A single database snapshot also catches an announcement between health and SQL.
    db=$(psql_db -At -v since="$since" <<'SQL_PRETRIAL'
\set QUIET on
SET statement_timeout='5s';
WITH gate AS MATERIALIZED (SELECT public.fn_platform_frozen() AS frozen)
SELECT CASE
  WHEN frozen IS NULL THEN 'unknown'
  WHEN frozen OR EXISTS (SELECT FROM public.engine_maintenance_break WHERE id)
    THEN 'maintenance'
  WHEN EXISTS (SELECT FROM public.hand_history WHERE created_at > to_timestamp(:'since'::bigint))
    THEN 'hand'
  ELSE 'waiting' END FROM gate;
SQL_PRETRIAL
    ) || return 1
    case "$db" in maintenance|waiting|hand) ;; *) return 1 ;; esac
    if [ "$phase" != idle ] || [ "$db" = maintenance ]; then
      was_playing=0
      since=0
    else
      was_playing=1
      if [ "$since" = 0 ]; then
        # Start a new evidence interval after observing the release.
        since=$((now + 1))
      elif [ "$db" = hand ]; then
        # The original SQL proves a new committed hand after open play began.
        # Older serving engines publish no fleet metric below three tables;
        # that statistical denominator must not invalidate a real hand during
        # the exact predecessor's rollback rehearsal. Keep runtime identity,
        # health, maintenance and both time budgets as independent guards.
        current=$(swap_target_identity "$sha") || return 1
        [ "$current" = "$baseline" ] || return 1
        now=$(date +%s)
        (( now - start < 1200 && eligible + now - previous < 300 ))
        return
      fi
    fi
    sleep 1
  done
}

request_break() {  # a real recovery-window break, requested from inside the container
  docker exec "$CONTAINER" node -e '
    fetch("http://127.0.0.1:8080/internal/maintenance-recovery-window", {method: "POST",
      headers: {authorization: "Bearer " + process.env.INTERNAL_API_KEY, "content-type": "application/json"},
      body: JSON.stringify({announcedAt: Date.now(), cause: "urgent"})})
    .then(async r => { console.log(r.status, (await r.text()).slice(0, 300)); process.exit(r.ok ? 0 : 1); })
    .catch(e => { console.log("error", String(e)); process.exit(1); })'
}

# A REHEARSAL NEVER RUNS INTO THE ENGINE'S OWN ROUTINE BREAK (2026-12-18,
# run 50415063175). The rehearsal engine runs on the Backup host with the real
# clock, so it keeps production's routine schedule (three-hourly: last hand at
# :58, break :00-:05 America/Chicago at 01, 04, ... 22). The forward swap of
# 75d6c3a9eaf asked for its break at 01:00:00Z, exactly when the rehearsal
# engine (7f6294f9) had called its own 7 PM CST last hand at 00:58Z: the seat
# capture read that routine row (reason "Scheduled Engine Maintenance", phase
# last_hand, no startedAt) instead of the trial's own "Deployment Recovery"
# break and refused a healthy build with active_freeze_row_unavailable.
# It was never production's row: the Backup host holds no production
# credential. Before a trial asks for its break it now reads the engine's own
# /health schedule; while a break is running, or the next routine announcement
# falls inside the trial's budget, it waits until that break is over (bounded
# by an absolute deadline). An unreadable schedule waits for nothing, exactly
# as before. Nothing in the seat boundary is relaxed.
ROUTINE_BREAK_SPAN_SECONDS=${ROUTINE_BREAK_SPAN_SECONDS:-600}  # 2 min last hand + 5 min break + resume
routine_break_wait_seconds() { # health json, now (epoch s), budget s -> seconds to wait (0: go) or unknown
  python3 - "$1" "$2" "$3" "$ROUTINE_BREAK_SPAN_SECONDS" <<'PY_ROUTINE_BREAK'
import json, sys
try: h = json.loads(sys.argv[1] or '{}')
except ValueError: h = None
now, budget, span = int(sys.argv[2]), int(sys.argv[3]), int(sys.argv[4])
m = h.get('maintenance') if isinstance(h, dict) else None
if not isinstance(m, dict) or type(m.get('active')) is not bool:
    print('unknown'); sys.exit(0)
if m['active']:
    print(30); sys.exit(0)  # a break is running now: let it finish
s = m.get('schedule')
nxt = s.get('nextAnnouncementAt') if isinstance(s, dict) else None
if type(nxt) is not int or nxt <= 0:
    print('unknown'); sys.exit(0)
start = nxt // 1000
print(0 if start - now >= budget else max(1, start + span - now))
PY_ROUTINE_BREAK
}

wait_clear_of_routine_break() { # budget seconds, absolute deadline; sets ROUTINE_BREAK_WAITED
  local t0 w step; t0=$(date +%s)
  ROUTINE_BREAK_WAITED=0
  while :; do
    w=$(routine_break_wait_seconds "$(health)" "$(date +%s)" "$1" 2>/dev/null) || w=unknown
    [[ "$w" =~ ^[0-9]+$ ]] && [ "$w" -gt 0 ] || break
    if [ "$(date +%s)" -ge "$2" ]; then
      log "trial: the engine's routine break is still due inside this trial's budget at the wait deadline; going ahead"
      break
    fi
    step=$(( w < 60 ? w : 60 ))
    log "trial: the engine's own routine break is running or due within ${1}s; waiting ${step}s of ${w}s before asking for the trial's break"
    sleep "$step"
  done
  ROUTINE_BREAK_WAITED=$(( $(date +%s) - t0 ))
  return 0
}

trial_verdict() {  # name verdict json-fields...
  local name="$1" verdict="$2"; shift 2
  local line; line=$(printf '{"trial":"%s","verdict":"%s","at":"%s"%s}' "$name" "$verdict" "$(date -u +%FT%TZ)" "$*")
  echo "$line" | tee -a "$STATE_DIR/trials.jsonl" || return 1
  [ "$verdict" = pass ]
}

trial_break() {
  local sha="$1" t0 frozen_at thaw_at resumed reasons=""
  valid_sha "$sha"
  [ "$(docker inspect -f '{{index .Config.Labels "com.smarterpoker.standby.sha"}}' "$CONTAINER" 2>/dev/null)" = "$sha" ] || cmd_run "$sha" || return 1
  wait_live 600 >/dev/null || { trial_verdict break fail ',"reason":"never_live"'; return 1; }
  wait_pretrial_dealing "$sha" || { trial_verdict break fail ',"reason":"never_dealt_before_break"'; return 1; }
  local seats_before
  wait_clear_of_routine_break 900 "$(( $(date +%s) + 1800 ))"
  if [ "$ROUTINE_BREAK_WAITED" -gt 0 ]; then
    wait_pretrial_dealing "$sha" || { trial_verdict break fail ',"reason":"never_dealt_before_break"'; return 1; }
  fi
  t0=$(date +%s)
  request_break >/dev/null || { trial_verdict break fail ',"reason":"break_request_refused"'; return 1; }
  # announcement, last hand, park, freeze
  capture_frozen_seats "$((t0 + 600))" || { trial_verdict break fail ",\"reason\":\"frozen_seat_capture_failed\",\"rejectedSeatObservation\":$FROZEN_SEATS_REJECTION"; return 1; }
  seats_before=$FROZEN_SEATS; frozen_at=$(date +%s)
  local unparked; unparked=$(maintenance_field unparkedTables)
  # thaw
  wait_frozen_seats "$seats_before" "$((t0 + 1200))" && thaw_at=$THAW_OBSERVED_AT \
    || reasons="$reasons,frozen_seat_boundary_failed"
  wait_dealing 300 && resumed=1 || { resumed=0; reasons="$reasons,did_not_deal_after_thaw"; }
  frozen_seat_receipt "$seats_before" "${sha:0:8}" || reasons="$reasons,frozen_seat_receipt_failed"
  local v=pass; [ -z "$reasons" ] || v=fail
  trial_verdict break "$v" ",\"sha\":\"$sha\",\"secondsToFreeze\":$(trial_elapsed "$t0" "${frozen_at:-}"),\"secondsFrozen\":$(trial_elapsed "${frozen_at:-}" "${thaw_at:-}"),\"unparkedAtFreeze\":\"${unparked}\",\"frozenSeatBoundary\":$seats_before,\"lastVerifiedFrozenSnapshot\":$FROZEN_SEATS_LAST,\"rejectedSeatObservation\":${FROZEN_SEATS_REJECTION:-null},\"reasons\":\"${reasons#,}\""
}

# Connection-pool spike & post-swap leak telemetry thresholds (well below
# Supabase's pool ceiling). Overridable via environment for calibration/tests.
SWAP_WARN_DB_CONNECTIONS=${SWAP_WARN_DB_CONNECTIONS:-80}
SWAP_MAX_DB_CONNECTIONS=${SWAP_MAX_DB_CONNECTIONS:-120}
SWAP_MAX_DB_CONNECTION_LEAK=${SWAP_MAX_DB_CONNECTION_LEAK:-25}
SWAP_DB_CONN_SAMPLE_SECONDS=${SWAP_DB_CONN_SAMPLE_SECONDS:-2}

sample_db_connections() {
  psql_db -XqAt <<'SQL_DB_CONNS'
\set QUIET on
SET statement_timeout = '3s';
SELECT json_build_object(
  'total', count(*)::int,
  'active', count(*) FILTER (WHERE state = 'active')::int,
  'idle', count(*) FILTER (WHERE state = 'idle')::int,
  'idleInTx', count(*) FILTER (WHERE state IN ('idle in transaction', 'idle in transaction (aborted)'))::int,
  'waiting', count(*) FILTER (WHERE wait_event_type IS NOT NULL AND state = 'active')::int
)
FROM pg_stat_activity
WHERE datname = current_database()
  AND pid <> pg_backend_pid();
SQL_DB_CONNS
}

# Evaluates pg_stat_activity connection samples across a certified swap.
# Prints one JSON summary on stdout. Returns 0 on pass/warn, 1 on threshold or
# post-swap leak breach, 2 when no readable sample was captured.
evaluate_swap_db_connections() { # baseline_json samples_file post_json [max_total] [warn_total] [max_leak]
  local baseline="${1:-}" samples_file="${2:-}" post="${3:-}"
  local max_total="${4:-$SWAP_MAX_DB_CONNECTIONS}"
  local warn_total="${5:-$SWAP_WARN_DB_CONNECTIONS}"
  local max_leak="${6:-$SWAP_MAX_DB_CONNECTION_LEAK}"
  python3 - "$baseline" "$samples_file" "$post" "$max_total" "$warn_total" "$max_leak" <<'PY_DB_CONNS'
import json, os, sys

baseline_raw, samples_path, post_raw = sys.argv[1:4]
max_total, warn_total, max_leak = int(sys.argv[4]), int(sys.argv[5]), int(sys.argv[6])

def parse_sample(raw):
    raw = (raw or '').strip()
    if not raw:
        return None
    try:
        obj = json.loads(raw)
    except ValueError:
        return None
    if not isinstance(obj, dict):
        return None
    total = obj.get('total')
    active = obj.get('active', 0)
    if type(total) is not int or total < 0 or type(active) is not int or active < 0:
        return None
    idle = obj.get('idle', 0)
    idle_in_tx = obj.get('idleInTx', 0)
    waiting = obj.get('waiting', 0)
    return {
        'total': total,
        'active': active,
        'idle': idle if type(idle) is int and idle >= 0 else 0,
        'idleInTx': idle_in_tx if type(idle_in_tx) is int and idle_in_tx >= 0 else 0,
        'waiting': waiting if type(waiting) is int and waiting >= 0 else 0,
    }

samples = []
baseline = parse_sample(baseline_raw)
if baseline is not None:
    samples.append(baseline)
if samples_path and os.path.exists(samples_path):
    try:
        with open(samples_path, encoding='utf-8', errors='replace') as handle:
            for line in handle:
                parsed = parse_sample(line)
                if parsed is not None:
                    samples.append(parsed)
    except OSError:
        pass
post = parse_sample(post_raw)
if post is not None:
    samples.append(post)

thresholds = {'warnTotal': warn_total, 'maxTotal': max_total, 'maxLeakDelta': max_leak}
if not samples:
    out = {
        'status': 'unreadable',
        'baselineTotal': None,
        'peakTotal': None,
        'peakActive': None,
        'peakIdleInTx': None,
        'peakWaiting': None,
        'postTotal': None,
        'deltaAfterSwap': None,
        'samples': 0,
        'thresholds': thresholds,
        'warnings': [],
        'breaches': [],
    }
    print(json.dumps(out))
    sys.exit(2)

peak_total = max(s['total'] for s in samples)
peak_active = max(s['active'] for s in samples)
peak_idle_in_tx = max(s['idleInTx'] for s in samples)
peak_waiting = max(s['waiting'] for s in samples)
baseline_total = baseline['total'] if baseline is not None else None
post_total = post['total'] if post is not None else None
delta = (post_total - baseline_total) if (baseline_total is not None and post_total is not None) else None

warnings = []
breaches = []
if peak_total > max_total:
    breaches.append(f'peak_db_connections_exceeded:{peak_total}>{max_total}')
elif peak_total > warn_total:
    warnings.append(f'peak_db_connections_high:{peak_total}>{warn_total}')
if delta is not None and delta > max_leak:
    breaches.append(f'db_connection_leak_after_swap:+{delta}>{max_leak}')

status = 'fail' if breaches else ('warn' if warnings else 'pass')
out = {
    'status': status,
    'baselineTotal': baseline_total,
    'peakTotal': peak_total,
    'peakActive': peak_active,
    'peakIdleInTx': peak_idle_in_tx,
    'peakWaiting': peak_waiting,
    'postTotal': post_total,
    'deltaAfterSwap': delta,
    'samples': len(samples),
    'thresholds': thresholds,
    'warnings': warnings,
    'breaches': breaches,
}
print(json.dumps(out))
if breaches:
    print(f"standby-trials: FAIL swap DB connections: {'; '.join(breaches)} (baseline={baseline_total}, peak={peak_total}, peakActive={peak_active}, post={post_total})", file=sys.stderr)
    sys.exit(1)
if warnings:
    print(f"standby-trials: WARNING swap DB connections: {'; '.join(warnings)} (baseline={baseline_total}, peak={peak_total}, peakActive={peak_active}, post={post_total})", file=sys.stderr)
sys.exit(0)
PY_DB_CONNS
}

# THE RIG PROVES ITS OWN SIGN-IN BEFORE IT JUDGES A BUILD (2026-11-29).
# On 2026-11-29 the copy's auth service was broken by the rig itself (a snapshot
# helper restarted the database under it) and two healthy builds were refused as
# "player_session_unavailable": the 16:00 cycle kept serving. A fault of the rig
# is not a verdict on the build. Before the witness needs it, the auth service
# is asked one question that reads its database. If it cannot answer it is given
# 30 seconds, then every database dependent is restarted once and it is given
# 60 more. The check only repairs: the witness still runs, and only when the
# witness then fails too does the trial end with the cause
# "rig_auth_unavailable", which names the rig and never the build.
# THE QUESTION WAS WRONG ONCE (2026-11-29, run 46320824674). The first version
# listed users and required 200. On the Backup host that list did not come back
# 200 while the auth service was healthy: the check said "does not answer"
# twice, restarted the dependents twice for nothing, and the witness then signed
# in normally and the build certified. So the question is now the one the
# witness itself depends on, a lookup of one user by id, and the answer is read
# in three ways, never two:
#   answers  any status below 500 (404 for an id that does not exist is a
#            healthy auth service reading its database)
#   silent   a 5xx: the service is reachable and cannot serve (what 2026-11-29's
#            dead connections returned). Only this repairs, and only this can
#            name the rig.
#   unknown  no response at all, or the engine has no key to ask with. Nothing
#            is restarted and nothing is concluded; the witness decides.
rig_auth_status() {
  docker exec "$CONTAINER" node -e '
    const base = process.env.SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!base || !key) { console.log("unknown:no-key"); process.exit(0); }
    fetch(base + "/auth/v1/admin/users/00000000-0000-0000-0000-000000000000", {
      headers: { apikey: key, authorization: "Bearer " + key },
      signal: AbortSignal.timeout(5000),
    }).then(
      (r) => console.log(r.status < 500 ? "answers:" + r.status : "silent:" + r.status),
      (e) => console.log("unknown:" + String((e && e.name) || "error"))
    );
  ' 2>/dev/null || echo "unknown:exec"
}
# Prints the last reading. Returns 0 as soon as the service answers, 1 when it
# is still silent at the end, 2 when the last reading is unknown.
wait_rig_auth() {  # seconds
  local end=$((SECONDS + $1)) reading
  while :; do
    reading=$(rig_auth_status | tail -n 1)
    case "$reading" in
      answers:*) echo "$reading"; return 0 ;;
      silent:*) ;;
      *) echo "${reading:-unknown:empty}"; return 2 ;;
    esac
    (( SECONDS < end )) || { echo "$reading"; return 1; }
    sleep 2
  done
}
# 0: answers. 1: silent after one repair (a rig fault). 2: unknown (no conclusion).
ensure_rig_auth() {
  local reading rc=0
  reading=$(wait_rig_auth "${RIG_AUTH_FIRST_WAIT:-30}") || rc=$?
  [ "$rc" != 0 ] || return 0
  if [ "$rc" = 2 ]; then
    log "rig: the sign-in self-check could not be asked ($reading); nothing restarted, the witness decides"
    return 2
  fi
  log "rig: the copy's auth service cannot serve ($reading); restarting the database's dependents once"
  restart_db_dependents || log "rig: a database dependent did not restart"
  rc=0
  reading=$(wait_rig_auth "${RIG_AUTH_SECOND_WAIT:-60}") || rc=$?
  if [ "$rc" = 0 ]; then log "rig: the auth service answers after the restart ($reading)"; return 0; fi
  if [ "$rc" = 2 ]; then
    log "rig: after the restart the self-check could not be asked ($reading); the witness decides"
    return 2
  fi
  log "rig: the auth service still cannot serve ($reading); this is a fault of the Backup rig, not of the build"
  return 1
}

# AND NEVER AT A TABLE WHOSE OWN DEALING IS HALTED (2026-12-23). A Lightning host
# table is halted while its Cluster plays in private rooms, yet every Lightning
# hand is recorded against it (54 and 52 hands in five minutes on the copy, 7 at
# the next table), so it always won "most hands". Its player holds the seat and
# its socket shows no hand, so the build was refused, untested, as
# player_session_unavailable.
# THE WITNESS SITS AT THE TABLE THAT IS DEALING MOST STEADILY (2026-12-07).
# The pick used to be the first horse seat by table id among tables that dealt
# in the last five minutes. On run 47763676598 that was a cash table the fleet
# closed about a minute later, and the witness waited 50 minutes for a seat
# that no longer existed. The pick now leaves out a table the database already
# marks closed, breaking or deleted, and prefers the table with the most hands
# in the last five minutes, then the most recent hand, then table and seat for
# a stable answer. This lowers the odds; it cannot see a closure the fleet has
# not decided yet, which is what await_player_witness below is for. The horse
# flag only identifies an account the rig may sign in as (CLAUDE.md 10.5).
player_witness_pick() {  # comma-separated tables already tried
  psql_db -At -v tried_tables="${1:-}" <<'SQL_WITNESS_PICK'
\set QUIET on
SET statement_timeout='10s';
select s.table_id, s.user_id, s.seat_number
  from public.table_seats s
  join public.profiles p on p.id = s.user_id
  join public.tables t on t.id = s.table_id
  join lateral (
    select count(*) as hands, max(h.created_at) as last_hand
      from public.hand_history h
     where h.table_id = s.table_id and h.created_at > now() - interval '5 minutes'
  ) dealt on dealt.hands > 0
 where p.is_horse and s.left_at is null and t.dealing_halted_at is null
   and t.status is distinct from 'closed'
   and t.is_deleted is not true
   and coalesce(t.lifecycle, 'live') not in ('breaking', 'closed')
   and s.table_id <> all (coalesce(string_to_array(nullif(:'tried_tables', ''), ',')::uuid[], '{}'))
 order by dealt.hands desc, dealt.last_hand desc, s.table_id, s.seat_number
 limit 1;
SQL_WITNESS_PICK
}

# Is the witness's exact seat still held? One read, three answers
# (CLAUDE.md 10.86): "held", "left", or "unknown" when the copy's database
# could not be read or answered anything but a count. Unknown is never
# folded into either of the other two.
witness_seat_status() {  # table user seat
  local n
  [[ "$1" =~ ^[a-f0-9-]{36}$ && "$2" =~ ^[a-f0-9-]{36}$ && "$3" =~ ^[0-9]+$ ]] || { echo unknown; return 0; }
  n=$(psql_db -At -v witness_table="$1" -v witness_user="$2" -v witness_seat="$3" 2>/dev/null <<'SQL_WITNESS_SEAT'
\set QUIET on
SET statement_timeout='5s';
select count(*) from public.table_seats
 where table_id = :'witness_table'::uuid and user_id = :'witness_user'::uuid
   and seat_number = :'witness_seat'::int and left_at is null;
SQL_WITNESS_SEAT
  ) || { echo unknown; return 0; }
  case "$n" in
    0) echo left ;;
    [1-9]|[1-9][0-9]) echo held ;;
    *) echo unknown ;;
  esac
}

# A WITNESS WHOSE SEAT LEFT IS NOT A FAILED BUILD (2026-12-07, run 47763676598).
# Called once the swap itself has passed. While the witness is still running,
# its exact seat is read from the copy. "left" on WITNESS_SEAT_CONFIRM_READS
# reads in a row ends the wait: the witness can never see that seat again, so
# it is stopped and the trial names "witness_seat_left". A "held" read starts
# the count again; an "unknown" read changes nothing and the witness is simply
# waited for, exactly as before this check existed.
#   0  the witness passed      1  the witness failed      2  its seat left
WITNESS_SEAT_POLL_SECONDS=${WITNESS_SEAT_POLL_SECONDS:-5}
WITNESS_SEAT_CONFIRM_READS=${WITNESS_SEAT_CONFIRM_READS:-3}
await_player_witness() {
  local left_reads=0 status
  [ -n "${witness_pid:-}" ] || return 1
  if [ -n "${witness_table:-}" ]; then
    while kill -0 "$witness_pid" 2>/dev/null; do
      status=$(witness_seat_status "$witness_table" "$witness_user" "$witness_seat") || status=unknown
      case "$status" in
        left) left_reads=$((left_reads + 1)) ;;
        held) left_reads=0 ;;
        *) ;;
      esac
      if [ "$left_reads" -ge "$WITNESS_SEAT_CONFIRM_READS" ]; then
        # A witness that finished in the meantime is judged on its own answer.
        kill -0 "$witness_pid" 2>/dev/null || break
        docker rm -f "$witness_name" >/dev/null 2>&1 || true
        kill "$witness_pid" 2>/dev/null || true
        wait "$witness_pid" 2>/dev/null || true
        return 2
      fi
      sleep "$WITNESS_SEAT_POLL_SECONDS"
    done
  fi
  wait "$witness_pid"
}

# The swap passed and its witness did not: one verdict line that says so. The
# passed line is kept whole (seats, timings) with the verdict turned to fail and
# the cause named, so rehearsal_failure_detail reads one coherent last line.
# The witness's own words are carried only when they are its named failure.
witness_failure_verdict() {  # reason, swap stdout file, witness verdict file
  python3 - "$1" "$2" "$3" "${witness_seat:-}" <<'PY_WITNESS_VERDICT'
import json, sys, time
reason, swap_path, witness_path, seat = sys.argv[1:5]
passed = None
others = []
try:
    lines = open(swap_path).read().splitlines()
except OSError:
    lines = []
for line in lines:
    if line.strip().startswith('{"trial":"swap"'):
        try:
            passed = json.loads(line)
            continue
        except ValueError:
            pass
    others.append(line)
verdict = {"trial": "swap"}
verdict.update(passed if isinstance(passed, dict) else {})
verdict["verdict"] = "fail"
verdict["at"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
verdict["reason"] = reason
verdict["swapItself"] = "pass" if isinstance(passed, dict) and passed.get("verdict") == "pass" else "unread"
if seat.isdigit():
    verdict["witnessSeat"] = int(seat)
try:
    said = json.loads(open(witness_path).read().strip().splitlines()[-1]).get("witnessFailed")
except Exception:
    said = None
if isinstance(said, str) and said:
    verdict["witness"] = said[:200]
for line in others:
    print(line)
print(json.dumps(verdict, separators=(",", ":")))
PY_WITNESS_VERDICT
}

# A PLAYER WHO MOVED BEFORE THE FIRST LOOK IS NOT A FAILED BUILD (2026-12-23).
# Three builds were refused in one evening as "player_session_unavailable" (runs
# 51226153996, 51238828447 and 51245875925) while the same engine code
# certified an hour later. The two whose log times were read each gave up
# 45 seconds after the pick, with the sign-in healthy: the witness was
# connected and its player was never at the seat. Nothing has been swapped when the
# witness starts, so a seat that emptied says nothing about the build and
# another player is picked, at another table, WITNESS_START_TRIES times at most.
# Only a seat the copy reads "left" twice earns that. A held seat the engine
# does not show, a refused sign-in or a dropped socket still ends the trial,
# and every ending is now logged in the witness's own words.
WITNESS_START_SECONDS=${WITNESS_START_SECONDS:-75}
WITNESS_START_TRIES=${WITNESS_START_TRIES:-3}
# THE FIRST HAND IS NOT ALWAYS AT A TABLE A PLAYER CAN SIT AT (2026-12-23, runs
# 51415803852 and 51451967736). wait_pretrial_dealing passes on one hand at any
# table, Lightning hosts included; the pick wants one at an ordinary table. Asked
# once, seconds after the rollback, it found none and three builds were refused
# untested. An empty answer is asked again until this deadline. A copy that
# cannot be read still ends the trial at once, and a build that never deals at
# an ordinary table is still refused.
WITNESS_PICK_SECONDS=${WITNESS_PICK_SECONDS:-120}
start_player_witness() {
  local from=$1 to=$2 row table user seat tried='' attempt said script=/usr/local/share/club-arena-standby/player-reconnect.mjs
  for (( attempt = 1; attempt <= WITNESS_START_TRIES; attempt++ )); do
    local pick_end=$((SECONDS + WITNESS_PICK_SECONDS))
    while :; do
      row=$(player_witness_pick "$tried") || { log "witness: the copy could not be asked for a seated player"; return 1; }
      [ -z "$row" ] && (( SECONDS < pick_end )) || break
      sleep "${WITNESS_PICK_POLL_SECONDS:-3}"
    done
    IFS='|' read -r table user seat <<< "$row"
    [[ "$table" =~ ^[a-f0-9-]{36}$ && "$user" =~ ^[a-f0-9-]{36}$ && "$seat" =~ ^[0-9]+$ ]] || { log "witness: no seated player at a dealing table (attempt $attempt)"; return 1; }
    # certified_player_swap reads these to know whose seat to keep an eye on.
    witness_table=$table; witness_user=$user; witness_seat=$seat
    # The signer stays inside the current isolated engine. Its client's only
    # credential is the normal player session passed over stdin.
    (
      set -o pipefail
      docker exec -i "$CONTAINER" node --input-type=module - session "$table" "$user" < "$script" |
        docker run --rm -i --name "$witness_name" --network "$NETWORK" --read-only --cap-drop ALL \
          --log-driver json-file --log-opt max-size=50m --log-opt max-file=3 \
          --user "$(id -u):$(id -g)" --mount "type=bind,source=$script,target=/probe.mjs,readonly" \
          --mount "type=bind,source=$witness_dir,target=/proof" --entrypoint node "$IMAGE_REPO:$from" \
          /probe.mjs witness "$table" "$user" "$seat" "$from" "$to"
    ) > "$witness_dir/verdict" &
    witness_pid=$!
    local end=$((SECONDS + WITNESS_START_SECONDS))
    until [ -f "$witness_dir/connected" ]; do
      kill -0 "$witness_pid" 2>/dev/null && (( SECONDS < end )) || break
      sleep 0.2
    done
    if [ -f "$witness_dir/connected" ]; then return 0; fi
    said=$(sed -n 's/.*"witnessFailed":"\([^"]*\)".*/\1/p' "$witness_dir/verdict" 2>/dev/null | head -n 1)
    [ -n "$said" ] || said="no answer from the witness"
    log "witness: attempt $attempt of $WITNESS_START_TRIES did not see its player ($said)"
    witness_seat_left_for_good "$table" "$user" "$seat" || return 1
    docker rm -f "$witness_name" >/dev/null 2>&1 || true
    kill "$witness_pid" 2>/dev/null || true
    wait "$witness_pid" 2>/dev/null || true
    witness_pid=''
    log "witness: that player had left the seat, which is not evidence about the build; picking another"
    tried="${tried:+$tried,}$table"
  done
  return 1
}
# Two reads, both "left". "held" and "unknown" are not (CLAUDE.md 10.86).
witness_seat_left_for_good() {  # table user seat
  [ "$(witness_seat_status "$1" "$2" "$3")" = left ] || return 1
  sleep "${WITNESS_SEAT_POLL_SECONDS:-5}"
  [ "$(witness_seat_status "$1" "$2" "$3")" = left ]
}

_cleanup_certified_player_swap() {
  local sampler_pid="${_SWAP_CLEANUP_SAMPLER_PID:-}"
  local w_name="${_SWAP_CLEANUP_WITNESS_NAME:-}"
  local w_pid="${witness_pid:-${_SWAP_CLEANUP_WITNESS_PID:-}}"
  local w_dir="${_SWAP_CLEANUP_WITNESS_DIR:-}"
  _SWAP_CLEANUP_SAMPLER_PID=''
  _SWAP_CLEANUP_WITNESS_NAME=''
  _SWAP_CLEANUP_WITNESS_PID=''
  _SWAP_CLEANUP_WITNESS_DIR=''
  if [ -n "$sampler_pid" ]; then
    kill "$sampler_pid" 2>/dev/null || true
    wait "$sampler_pid" 2>/dev/null || true
  fi
  if [ -n "$w_name" ]; then
    docker stop "$w_name" >/dev/null 2>&1 || true
    docker rm -f "$w_name" >/dev/null 2>&1 || true
  fi
  if [ -n "$w_pid" ]; then
    kill "$w_pid" 2>/dev/null || true
    wait "$w_pid" 2>/dev/null || true
  fi
  if [ -n "$w_dir" ]; then
    rm -rf -- "$w_dir"
  fi
}

_run_saved_swap_trap() {
  local spec="$1"
  [ -n "$spec" ] || return 0
  eval "set -- $spec"
  [ -n "${3:-}" ] && eval "$3"
}

certified_player_swap() {
  local witness_dir witness_name witness_pid='' conn_sampler_pid='' result=1
  local witness_table='' witness_user='' witness_seat='' witness_rc=0 witness_outcome=''
  local baseline_conn='' post_conn='' conn_rc=0
  local prev_trap_exit prev_trap_int prev_trap_term
  SWAP_PEAK_DB_CONNECTIONS=null
  prev_trap_exit=$(trap -p EXIT)
  prev_trap_int=$(trap -p INT)
  prev_trap_term=$(trap -p TERM)
  _SWAP_PREV_TRAP_EXIT="$prev_trap_exit"
  _SWAP_CLEANUP_SAMPLER_PID=''
  _SWAP_CLEANUP_WITNESS_NAME=''
  _SWAP_CLEANUP_WITNESS_PID=''
  _SWAP_CLEANUP_WITNESS_DIR=''
  trap '_cleanup_certified_player_swap; _run_saved_swap_trap "${_SWAP_PREV_TRAP_EXIT:-}"' EXIT
  trap '_cleanup_certified_player_swap; eval "${_SWAP_PREV_TRAP_EXIT:-trap - EXIT}"; trap - INT; exit 130' INT
  trap '_cleanup_certified_player_swap; eval "${_SWAP_PREV_TRAP_EXIT:-trap - EXIT}"; trap - TERM; exit 143' TERM
  witness_dir=$(mktemp -d "$STATE_DIR/player-proof.XXXXXXXX") || {
    eval "${prev_trap_exit:-trap - EXIT}"
    eval "${prev_trap_int:-trap - INT}"
    eval "${prev_trap_term:-trap - TERM}"
    return 1
  }
  witness_name="standby-${witness_dir##*/}"
  _SWAP_CLEANUP_WITNESS_DIR="$witness_dir"
  _SWAP_CLEANUP_WITNESS_NAME="$witness_name"
  baseline_conn=$(sample_db_connections 2>/dev/null || true)
  : > "$witness_dir/db-conns.jsonl"
  (
    sleep_pid=''
    trap '[ -n "$sleep_pid" ] && kill "$sleep_pid" 2>/dev/null || true; exit 0' TERM INT
    while :; do
      sample_db_connections >> "$witness_dir/db-conns.jsonl" 2>/dev/null || true
      sleep "${SWAP_DB_CONN_SAMPLE_SECONDS:-2}" &
      sleep_pid=$!
      wait "$sleep_pid" 2>/dev/null || true
      sleep_pid=''
    done
  ) </dev/null >/dev/null 2>&1 &
  conn_sampler_pid=$!
  _SWAP_CLEANUP_SAMPLER_PID="$conn_sampler_pid"
  # The swap's stdout is held in a file (not $(...): trial_swap sets
  # SWAP_ADOPTION_SECONDS in this shell) so that a swap that passed with a
  # witness that did not ends as ONE verdict line naming the witness.
  if trial_swap "$1" "$2" > "$witness_dir/swap.out"; then
    witness_rc=0
    await_player_witness || witness_rc=$?
    cat "$witness_dir/verdict" >&2 2>/dev/null || true
    case "$witness_rc" in
      0) cat "$witness_dir/swap.out"; result=0 ;;
      2) witness_outcome=witness_seat_left ;;
      *) witness_outcome=player_witness_failed ;;
    esac
    if [ "$result" -ne 0 ]; then
      witness_failure_verdict "$witness_outcome" "$witness_dir/swap.out" "$witness_dir/verdict" \
        | tee -a "$STATE_DIR/trials.jsonl" || true
    fi
  else
    cat "$witness_dir/swap.out"
  fi
  if [ -n "$conn_sampler_pid" ]; then
    _SWAP_CLEANUP_SAMPLER_PID=''
    kill "$conn_sampler_pid" 2>/dev/null || true
    wait "$conn_sampler_pid" 2>/dev/null || true
  fi
  if [ -n "$witness_pid" ]; then
    _SWAP_CLEANUP_WITNESS_NAME=''
    _SWAP_CLEANUP_WITNESS_PID=''
    docker rm -f "$witness_name" >/dev/null 2>&1 || true
    wait "$witness_pid" 2>/dev/null || true
  else
    _SWAP_CLEANUP_WITNESS_NAME=''
  fi
  post_conn=$(sample_db_connections 2>/dev/null || true)
  SWAP_PEAK_DB_CONNECTIONS=$(evaluate_swap_db_connections "$baseline_conn" "$witness_dir/db-conns.jsonl" "$post_conn") || conn_rc=$?
  if [ "$conn_rc" -eq 1 ]; then
    result=1
  fi
  _SWAP_CLEANUP_WITNESS_DIR=''
  rm -rf -- "$witness_dir"
  eval "${prev_trap_exit:-trap - EXIT}"
  eval "${prev_trap_int:-trap - INT}"
  eval "${prev_trap_term:-trap - TERM}"
  return "$result"
}

trial_swap() {
  local from="$1" to="$2" t0 frozen_at stop_at live_at thaw_at reasons=""
  local pretrial_t0 pretrial_end build_t0 build_end witness_t0 witness_end post_deal_t0 post_deal_end
  valid_sha "$from"; valid_sha "$to"
  # Skip a redundant stop+reboot only when the copy is valid, the exact $from
  # image is present (needed by start_player_witness), and $CONTAINER is already
  # running $from cleanly (not paused, not restarting, 0 restarts, not unhealthy).
  # Matches trial_break and trial_table_kill without bypassing preconditions.
  local reuse_state=""
  reuse_state=$(docker inspect -f '{{index .Config.Labels "com.smarterpoker.standby.sha"}} {{.State.Running}} {{.State.Paused}} {{.State.Restarting}} {{.RestartCount}} {{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$CONTAINER" 2>/dev/null || true)
  if { [ "$reuse_state" = "$from true false false 0 healthy" ] || [ "$reuse_state" = "$from true false false 0 none" ]; } \
     && assert_valid_copy >/dev/null 2>&1 \
     && docker image inspect "${IMAGE_REPO:-club-arena-engine-standby}:$from" >/dev/null 2>&1; then
    :
  else
    cmd_run "$from" || return 1
  fi
  wait_live 600 >/dev/null || { trial_verdict swap fail ',"reason":"from_never_live"'; return 1; }
  pretrial_t0=$(date +%s)
  wait_pretrial_dealing "$from" || { trial_verdict swap fail ',"reason":"from_never_dealt"'; return 1; }
  pretrial_end=$(date +%s)
  build_t0=$(date +%s)
  cmd_build "$to" >/dev/null || { trial_verdict swap fail ',"reason":"to_build_failed"'; return 1; }
  build_end=$(date +%s)
  # The witness and the break come next: neither may meet the routine break.
  wait_clear_of_routine_break 900 "$(( $(date +%s) + 1800 ))"
  if [ "$ROUTINE_BREAK_WAITED" -gt 0 ]; then
    wait_pretrial_dealing "$from" || { trial_verdict swap fail ',"reason":"from_never_dealt"'; return 1; }
  fi
  witness_t0=$(date +%s)
  if [ -n "${witness_dir:-}" ]; then
    # The self-check repairs; it never refuses by itself. If its own question is
    # ever wrong, the witness below still decides exactly as it did before.
    local rig_auth=answers rig_rc=0
    ensure_rig_auth || rig_rc=$?
    [ "$rig_rc" != 1 ] || rig_auth=silent
    start_player_witness "$from" "$to" || {
      if [ "$rig_auth" = silent ]; then trial_verdict swap fail ',"reason":"rig_auth_unavailable"'
      else trial_verdict swap fail ',"reason":"player_session_unavailable"'; fi
      return 1
    }
  fi
  witness_end=$(date +%s)
  local seats_before count_before post_boot seat_owner target_id adoption_state
  t0=$(date +%s)
  request_break >/dev/null || { trial_verdict swap fail ',"reason":"break_request_refused"'; return 1; }
  capture_frozen_seats "$((t0 + 600))" drained || { trial_verdict swap fail ",\"reason\":\"frozen_seat_capture_failed\",\"rejectedSeatObservation\":$FROZEN_SEATS_REJECTION"; return 1; }
  seats_before=$FROZEN_SEATS; frozen_at=$(date +%s)
  count_before=$(python3 -c 'import json,sys;print(json.loads(sys.argv[1])["count"])' "$seats_before") || return 1
  # The cutover: the serving engine stops inside the freeze (graceful SIGTERM,
  # as the release transaction's drain does), the candidate takes the fleet.
  local swap_started=$(date +%s)
  docker stop -t 60 "$CONTAINER" >/dev/null 2>&1 || { trial_verdict swap fail ',"reason":"from_stop_failed"'; return 1; }
  stop_at=$(date +%s)
  cmd_run "$to" || return 1
  wait_live 600 >/dev/null && live_at=$(date +%s) || reasons="$reasons,to_never_live"
  [ "$(health | health_field releaseSha)" = "$to" ] || reasons="$reasons,to_not_serving"
  # The real maintenance CAS rotates ownership on adoption. Admit exactly one
  # transfer to this verified candidate, with unchanged semantics and seats.
  seat_owner=$seats_before; post_boot=null; target_id=null
  if target_id=$(swap_target_identity "$to") \
    && post_boot=$(frozen_seat_snapshot "$seats_before" "${to:0:8}") \
    && adoption_state=$(frozen_seat_state "$post_boot" "$seats_before" adopt "${to:0:8}" 2>&1) \
    && [ "$(swap_target_identity "$to")" = "$target_id" ]; then
    SWAP_ADOPTION_SECONDS=$(( $(date +%s) - swap_started ))
    seat_owner=$post_boot
  else
    [ "${adoption_state:-}" != frozen ] || adoption_state=candidate_identity_changed
    record_seat_rejection "$post_boot" "${adoption_state:-candidate_identity_unproved}"
    reasons="$reasons,frozen_seat_adoption_unproved"
  fi
  target_id=${target_id:-null}
  # Preserve JSON evidence even on a failed comparison; malformed reads are null.
  post_boot=$(python3 -c 'import json,sys
try: print(json.dumps(json.loads(sys.argv[1])))
except ValueError: print("null")' "$post_boot") || return 1
  wait_frozen_seats "$seat_owner" "$((t0 + 1800))" && thaw_at=$THAW_OBSERVED_AT \
    || reasons="$reasons,frozen_seat_boundary_failed"
  # Start a fresh database observation after thaw. The health window alone
  # can still contain hands from before the swap.
  post_deal_t0=$(date +%s)
  wait_pretrial_dealing "$to" || reasons="$reasons,to_did_not_deal_after_thaw"
  post_deal_end=$(date +%s)
  frozen_seat_receipt "$seat_owner" "${to:0:8}" || reasons="$reasons,frozen_seat_receipt_failed"
  local v=pass; [ -z "$reasons" ] || v=fail
  trial_verdict swap "$v" ",\"from\":\"$from\",\"to\":\"$to\",\"seats\":$count_before,\"frozenSeatBoundary\":$seats_before,\"lastVerifiedFrozenSnapshot\":$FROZEN_SEATS_LAST,\"rejectedSeatObservation\":${FROZEN_SEATS_REJECTION:-null},\"secondsPretrial\":$(trial_elapsed "$pretrial_t0" "${pretrial_end:-}"),\"secondsBuildTo\":$(trial_elapsed "$build_t0" "${build_end:-}"),\"secondsWitnessStart\":$(trial_elapsed "$witness_t0" "${witness_end:-}"),\"secondsRoutineBreakWait\":${ROUTINE_BREAK_WAITED:-0},\"secondsToFreeze\":$(trial_elapsed "$t0" "${frozen_at:-}"),\"postBootSeatSnapshot\":$post_boot,\"adoptedRuntimeIdentity\":$target_id,\"secondsBootToLive\":$(trial_elapsed "${stop_at:-}" "${live_at:-}"),\"secondsFrozenTotal\":$(trial_elapsed "${frozen_at:-}" "${thaw_at:-}"),\"secondsPostThawDeal\":$(trial_elapsed "$post_deal_t0" "${post_deal_end:-}"),\"reasons\":\"${reasons#,}\""
}

trial_table_kill() {
  local sha="$1" n="${2:-3}" reasons="" killed=0 tok restarts_before
  valid_sha "$sha"
  [ "$(docker inspect -f '{{index .Config.Labels "com.smarterpoker.standby.sha"}}' "$CONTAINER" 2>/dev/null)" = "$sha" ] || cmd_run "$sha" || return 1
  wait_live 600 >/dev/null || { trial_verdict table-kill fail ',"reason":"never_live"'; return 1; }
  wait_pretrial_dealing "$sha" || { trial_verdict table-kill fail ',"reason":"never_dealt"'; return 1; }
  restarts_before=$(docker inspect -f '{{.RestartCount}}' "$CONTAINER") || return 1
  tok=$(fault_token)
  local seats_before; seats_before=$(seat_fingerprint)
  # Only an actively dealing horse-only table accepts a kill; try tables until n are down.
  for t in $(psql_db -Atc "select table_id from public.table_seats where left_at is null group by 1 order by random()"); do
    [ "$killed" -ge "$n" ] && break
    docker exec "$CONTAINER" node -e '
      fetch("http://127.0.0.1:8080/admin/inject-fault", {method: "POST",
        headers: {"x-fault-token": process.env.FAULT_INJECTION_TOKEN, "content-type": "application/json"},
        body: JSON.stringify({tableId: process.argv[1], fault: "kill_engine"})})
      .then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))' "$t" && killed=$((killed+1))
  done
  [ "$killed" -eq "$n" ] || reasons="$reasons,fault_injection_refused"
  sleep 90
  wait_dealing 300 || reasons="$reasons,fleet_stopped_dealing"
  [ "$(docker inspect -f '{{.State.Running}}' "$CONTAINER")" = true ] || reasons="$reasons,engine_process_died"
  [ "$(docker inspect -f '{{.RestartCount}}' "$CONTAINER")" = "$restarts_before" ] || reasons="$reasons,engine_process_restarted"
  [ "$(seat_fingerprint)" = "$seats_before" ] || reasons="$reasons,seats_moved"
  local v=pass; [ -z "$reasons" ] || v=fail
  trial_verdict table-kill "$v" ",\"sha\":\"$sha\",\"killed\":$killed,\"reasons\":\"${reasons#,}\""
}

# ---------------------------------------------------------------------------
# trial regression-replay <sha>: TODAY'S INCIDENTS NEVER COME BACK
# (owner order 2026-11-19 17:26 Chicago). Before the 03:30 selection can take
# a candidate, its Backup certification replays the incidents fixed that day
# against the candidate's own source and the restored copy, which holds
# production's exact installed schema (the selector refuses any other copy):
#
#   spin_reservation_budget  incident eaafbbfb: the engine's free-horse picker
#                            reads fn_horses_at_tournament_reservation_budget,
#                            and that read agrees with the seat door
#                            fn_seat_horse_in_seat_first_game (same promise
#                            predicate, same threshold, same horses on the
#                            copy's data);
#   hand_gap_owed_waits      incidents 1e532243 and 076ff467: the hand-gap
#                            grader leaves out a wait inside a maintenance
#                            break, a tournament break and hand-for-hand, and
#                            still grades an ordinary pair (synthetic hands in
#                            the year 2000, inside a transaction that is
#                            always rolled back, triggers off);
#   cutover_owes_baseline    incident 076ff467: fn_ca_engine_cutover_watch
#                            owes the build merged by the candidate's own
#                            freeze start minus SETTLE, and the 03:00 readiness
#                            check reads the same clock;
#   drill_records_its_run    incident 316ed735: fn_ca_alarm_drill writes its
#                            completed run to ca_detector_runs.
#
# A check is armed once the migration that fixed its incident is installed on
# the copy (that is, in production); before that it says not_armed and passes,
# so an unshipped fix never withholds a certificate. Once armed, a failure is a
# regression and withholds the certificate (cmd_certify records
# regression_replay_failed). Nothing is committed: one transaction, rolled
# back, statement budget 30 s. Native proof:
# scripts/ci/test-backup-regression-replay.py.
# ---------------------------------------------------------------------------
regression_replay_clock() { # sha -> "<freeze start minutes from midnight> <settle minutes>"
  python3 - "$1" "${REPO_DIR:-/opt/club-arena}" <<'PY_REPLAY_CLOCK'
import re, subprocess, sys
sha, repo = sys.argv[1:3]
def show(path):
    return subprocess.run(['git', '-C', repo, 'show', f'{sha}:{path}'], capture_output=True, text=True, check=True).stdout
d = re.search(r'RELEASE_SCHEMA_FREEZE_CHICAGO\s*=\s*\{\s*from:\s*\[\s*(\d+)\s*,\s*(\d+)\s*\]', show('scripts/ci/merged-migration-dispatch.mjs'))
s = re.search(r'SETTLE\s*=\s*timedelta\(minutes=(\d+)\)', show('scripts/ci/backup-freeze-baseline.py'))
if not (d and s):
    sys.exit('release clock not found in the candidate')
m = int(d[1]) * 60 + int(d[2])
print(m - 24 * 60 if m >= 12 * 60 else m, int(s[1]))
PY_REPLAY_CLOCK
}

regression_replay_picker() { # sha: the candidate's free-horse picker excludes horses at the budget
  # Read each file whole, then search it. standby-engine.sh runs under
  # `set -Eeuo pipefail`: piping git show into grep -q let grep exit at the
  # first match, git show died of SIGPIPE, and pipefail turned a found
  # pattern into a failure (Backup 44680630430, 2026-11-20 05:27 UTC,
  # picker_ignores_reservation_budget on a candidate that has the fix).
  local repo="${REPO_DIR:-/opt/club-arena}" budget recurring
  budget=$(git -C "$repo" show "$1:server/src/services/horseReservationBudget.ts" 2>/dev/null) || return 1
  recurring=$(git -C "$repo" show "$1:server/src/services/TournamentRecurringService.ts" 2>/dev/null) || return 1
  [[ "$budget" == *"HORSE_RESERVATION_BUDGET_RPC = 'fn_horses_at_tournament_reservation_budget'"* ]] || return 1
  [[ "$recurring" == *'this.horseReservationBudget.atBudget()'* ]] || return 1
}

regression_replay_sql() { # freeze_offset settle -> one JSON array of check verdicts; never commits
  psql_db -XqAt -v freeze_offset="$1" -v settle="$2" <<'SQL_REGRESSION_REPLAY'
BEGIN;
SET LOCAL statement_timeout = '30s';
SET LOCAL lock_timeout = '2s';
SET LOCAL session_replication_role = replica;
SELECT set_config('replay.freeze_offset', :'freeze_offset', true), set_config('replay.settle', :'settle', true) \g /dev/null
CREATE TEMP TABLE replay_verdict (check_name text PRIMARY KEY, verdict text NOT NULL, detail text) ON COMMIT DROP;
-- The restored Backup copy carries no supabase_migrations schema (Backup
-- certify 44673040919, 2026-11-20 04:15 UTC: "relation
-- supabase_migrations.schema_migrations does not exist"). A version is
-- installed only where that history exists and names it; anywhere else the
-- check reads not installed (not_armed), never an error.
CREATE FUNCTION pg_temp.replay_installed(p_version text) RETURNS boolean LANGUAGE plpgsql AS $replay_installed$
DECLARE v boolean;
BEGIN
  IF to_regclass('supabase_migrations.schema_migrations') IS NULL THEN RETURN false; END IF;
  EXECUTE 'SELECT EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version = $1)' INTO v USING p_version;
  RETURN v;
END
$replay_installed$;
DO $replay$
DECLARE
  c_freeze integer := current_setting('replay.freeze_offset')::integer;
  c_settle integer := current_setting('replay.settle')::integer;
  v_door text; v_read text; v_def text; v_ready text; v_thr_door integer; v_thr_read integer;
  v_budget uuid[]; v_mirror uuid[]; v_got integer; v_off integer;
  v_cash integer; v_tour integer; v_maint integer; v_notes text := '';
  v_t uuid := gen_random_uuid(); v_u uuid := gen_random_uuid(); v_v uuid := gen_random_uuid();
  v_h4h boolean;
BEGIN
  -- spin_reservation_budget ------------------------------------------------
  IF NOT pg_temp.replay_installed('20261119181143') THEN
    INSERT INTO replay_verdict VALUES ('spin_reservation_budget', 'not_armed', '20261119181143 is not installed');
  ELSE
    BEGIN
      v_door := regexp_replace(pg_get_functiondef('public.fn_seat_horse_in_seat_first_game(uuid,uuid)'::regprocedure), '\s+', '', 'g');
      v_read := regexp_replace(pg_get_functiondef('public.fn_horses_at_tournament_reservation_budget()'::regprocedure), '\s+', '', 'g');
      v_thr_door := substring(v_door FROM '\)>=([0-9]+)THENRETURNjsonb_build_object\(''ok'',false,''reason'',''horse_tournament_reservation_budget''\)')::integer;
      v_thr_read := substring(v_read FROM 'HAVINGcount\(DISTINCTpromise\.tournament_id\)>=([0-9]+)')::integer;
      IF v_thr_door IS NULL OR v_thr_read IS NULL THEN
        INSERT INTO replay_verdict VALUES ('spin_reservation_budget', 'fail', format('reservation budget predicate not found (door %s, read %s)', v_thr_door, v_thr_read));
      ELSIF v_thr_door <> v_thr_read THEN
        INSERT INTO replay_verdict VALUES ('spin_reservation_budget', 'fail', format('the seat door refuses at %s promises but the picker read excludes at %s', v_thr_door, v_thr_read));
      ELSIF strpos(v_door, 'promise.statusIN(''registered'',''playing'')') = 0 OR strpos(v_read, 'promise.statusIN(''registered'',''playing'')') = 0
         OR strpos(v_door, 'NOTIN(''COMPLETING'',''COMPLETED'',''CANCELLED'')') = 0 OR strpos(v_read, 'NOTIN(''COMPLETING'',''COMPLETED'',''CANCELLED'')') = 0 THEN
        INSERT INTO replay_verdict VALUES ('spin_reservation_budget', 'fail', 'the seat door and the picker read no longer count the same promises');
      ELSE
        v_budget := public.fn_horses_at_tournament_reservation_budget();
        SELECT COALESCE(array_agg(x ORDER BY x), '{}'::uuid[]) INTO v_mirror FROM (
          SELECT promise.user_id AS x
            FROM public.tournament_players promise
            JOIN public.tournaments promised ON promised.id = promise.tournament_id
            JOIN public.profiles h ON h.id = promise.user_id AND h.is_horse IS TRUE
           WHERE promise.status IN ('registered','playing')
             AND upper(COALESCE(promised.status,'')) NOT IN ('COMPLETING','COMPLETED','CANCELLED')
           GROUP BY promise.user_id
          HAVING count(DISTINCT promise.tournament_id) >= v_thr_door) m;
        IF v_budget IS DISTINCT FROM v_mirror THEN
          INSERT INTO replay_verdict VALUES ('spin_reservation_budget', 'fail',
            format('on the copy the picker read names %s horse(s) and the door refuses %s', cardinality(v_budget), cardinality(v_mirror)));
        ELSE
          INSERT INTO replay_verdict VALUES ('spin_reservation_budget', 'pass',
            format('%s horse(s) at the budget; door and picker read agree at >= %s promises', cardinality(v_budget), v_thr_door));
        END IF;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      INSERT INTO replay_verdict VALUES ('spin_reservation_budget', 'fail', 'error: ' || SQLERRM);
    END;
  END IF;

  -- hand_gap_owed_waits ----------------------------------------------------
  IF to_regprocedure('public.fn_ca_hand_gap_unintended_delay(timestamp with time zone,integer)') IS NULL THEN
    INSERT INTO replay_verdict VALUES ('hand_gap_owed_waits', 'not_armed', 'the grader is not installed');
  ELSE
    BEGIN
      v_h4h := to_regclass('public.ca_tournament_hand_for_hand') IS NOT NULL
               AND pg_temp.replay_installed('20261119211558');
      -- Night 1 (2000-01-01): an ordinary cash pair and an ordinary tournament
      -- pair are graded; a tournament-break pair and a hand-for-hand pair are not.
      INSERT INTO public.hand_history (table_id, tournament_id, started_at, ended_at, created_at, actions, players, pots, showdown)
      SELECT tb, tr, '2000-01-01 00:00:00+00'::timestamptz + s, '2000-01-01 00:00:00+00'::timestamptz + e,
             '2000-01-01 00:00:00+00'::timestamptz + c, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb
        FROM (VALUES (gen_random_uuid(), NULL::uuid), (gen_random_uuid(), v_v), (gen_random_uuid(), v_t), (gen_random_uuid(), v_u)) AS g(tb, tr)
        CROSS JOIN (VALUES (interval '-30 seconds', interval '0 seconds', interval '1 second'),
                           (interval '20 seconds', interval '50 seconds', interval '51 seconds')) AS h(s, e, c);
      BEGIN
        INSERT INTO public.tournaments (id, name, buy_in_amount, buy_in_fee, start_time, ban_chat, status, break_started_at, break_ends_at)
        VALUES (v_t, 'regression replay', 0, 0, '2000-01-01 00:00:00+00', false, 'RUNNING',
                '2000-01-01 00:00:05+00', '2000-01-01 00:00:15+00');
      EXCEPTION WHEN OTHERS THEN
        v_t := NULL;
        v_notes := v_notes || '; tournament break not exercised: ' || SQLERRM;
      END;
      IF v_h4h THEN
        EXECUTE 'INSERT INTO public.ca_tournament_hand_for_hand (tournament_id, started_at, ended_at) VALUES ($1, $2, $3)'
          USING v_u, '2000-01-01 00:00:02+00'::timestamptz, '2000-01-01 00:00:18+00'::timestamptz;
      END IF;
      SELECT COALESCE(sum(hands) FILTER (WHERE kind = 'cash'), 0), COALESCE(sum(hands) FILTER (WHERE kind = 'tournament'), 0)
        INTO v_cash, v_tour FROM public.fn_ca_hand_gap_unintended_delay('2000-01-01 00:10:00+00', 15);
      -- Night 2 (2000-01-02): an ordinary pair inside a maintenance break.
      INSERT INTO public.hand_history (table_id, tournament_id, started_at, ended_at, created_at, actions, players, pots, showdown)
      VALUES (v_v, NULL, '2000-01-01 23:59:30+00', '2000-01-02 00:00:00+00', '2000-01-02 00:00:01+00', '[]', '[]', '[]', '[]'),
             (v_v, NULL, '2000-01-02 00:00:20+00', '2000-01-02 00:00:50+00', '2000-01-02 00:00:51+00', '[]', '[]', '[]', '[]');
      INSERT INTO public.engine_maintenance_break_log (break_started_at, break_ended_at, unparked_at_countdown, peak_unparked, tables_resumed)
      VALUES ('2000-01-02 00:00:05+00', '2000-01-02 00:00:15+00', 0, 0, 0);
      SELECT COALESCE(sum(hands), 0) INTO v_maint FROM public.fn_ca_hand_gap_unintended_delay('2000-01-02 00:10:00+00', 15);
      -- The ordinary tournament pair (no break, no hand-for-hand) is graded;
      -- the tournament-break pair only when its synthetic event could be written.
      v_got := 1 + CASE WHEN v_t IS NULL THEN 1 ELSE 0 END + CASE WHEN v_h4h THEN 0 ELSE 1 END;
      IF v_cash <> 1 THEN
        INSERT INTO replay_verdict VALUES ('hand_gap_owed_waits', 'fail', format('an ordinary cash pair graded %s times, not once (the replay proves nothing)', v_cash));
      ELSIF v_maint <> 0 THEN
        INSERT INTO replay_verdict VALUES ('hand_gap_owed_waits', 'fail', 'a wait inside a maintenance break was graded as a delay');
      ELSIF v_tour <> v_got THEN
        INSERT INTO replay_verdict VALUES ('hand_gap_owed_waits', 'fail',
          format('%s tournament pair(s) graded, expected %s: a tournament break%s wait was graded as a delay',
                 v_tour, v_got, CASE WHEN v_h4h THEN ' or hand-for-hand' ELSE '' END));
      ELSE
        INSERT INTO replay_verdict VALUES ('hand_gap_owed_waits', 'pass',
          format('maintenance break%s%s left out, ordinary pairs graded%s',
                 CASE WHEN v_t IS NOT NULL THEN ', tournament break' ELSE '' END,
                 CASE WHEN v_h4h THEN ', hand-for-hand' ELSE ' (hand-for-hand not armed: 20261119211558 not installed)' END, v_notes));
      END IF;
    EXCEPTION WHEN OTHERS THEN
      INSERT INTO replay_verdict VALUES ('hand_gap_owed_waits', 'fail', 'error: ' || SQLERRM);
    END;
  END IF;

  -- cutover_owes_baseline --------------------------------------------------
  IF NOT pg_temp.replay_installed('20261119182637') THEN
    INSERT INTO replay_verdict VALUES ('cutover_owes_baseline', 'not_armed', '20261119182637 is not installed');
  ELSE
    BEGIN
      v_def := pg_get_functiondef('public.fn_ca_engine_cutover_watch(timestamp with time zone)'::regprocedure);
      -- The 03:00 readiness check (20261119234116), when installed; NULL otherwise.
      v_ready := pg_get_functiondef(to_regprocedure('public.fn_ca_cutover_readiness_watch(timestamp with time zone,boolean)'));
      v_off := substring(v_def FROM 'ca_cutover_owed_build\(v_serving, least\(v_cutoff, \(v_day::timestamp \+ interval ''(-?[0-9]+) minutes''\) AT TIME ZONE c_tz\)\)')::integer;
      IF v_off IS NULL THEN
        INSERT INTO replay_verdict VALUES ('cutover_owes_baseline', 'fail', 'the cutover watch no longer owes the freeze-baseline build');
      ELSIF v_off <> c_freeze - c_settle THEN
        INSERT INTO replay_verdict VALUES ('cutover_owes_baseline', 'fail',
          format('the cutover watch owes the build merged by %s min from midnight; the candidate freezes at %s and settles %s', v_off, c_freeze, c_settle));
      ELSIF v_ready IS NOT NULL
        AND (strpos(v_ready, format('c_freeze_offset constant interval := interval ''%s minutes''', c_freeze)) = 0
          OR strpos(v_ready, format('c_settle constant interval := interval ''%s minutes''', c_settle)) = 0) THEN
        INSERT INTO replay_verdict VALUES ('cutover_owes_baseline', 'fail', 'the 03:00 readiness check reads a different freeze clock than the candidate');
      ELSE
        INSERT INTO replay_verdict VALUES ('cutover_owes_baseline', 'pass',
          format('owes the build merged by %s min from the cutover date''s midnight (freeze %s, settle %s)', v_off, c_freeze, c_settle));
      END IF;
    EXCEPTION WHEN OTHERS THEN
      INSERT INTO replay_verdict VALUES ('cutover_owes_baseline', 'fail', 'error: ' || SQLERRM);
    END;
  END IF;

  -- drill_records_its_run --------------------------------------------------
  IF NOT pg_temp.replay_installed('20261119231718') THEN
    INSERT INTO replay_verdict VALUES ('drill_records_its_run', 'not_armed', '20261119231718 is not installed');
  ELSE
    BEGIN
      v_def := pg_get_functiondef('public.fn_ca_alarm_drill()'::regprocedure);
      IF to_regclass('public.ca_detector_runs') IS NULL
         OR strpos(v_def, 'INSERT INTO public.ca_detector_runs (detector, detail)') = 0
         OR strpos(v_def, 'VALUES (''fn_ca_alarm_drill''') = 0
         OR strpos(v_def, 'INSERT INTO public.ca_detector_runs (detector, detail)')
            > strpos(v_def, 'RETURN jsonb_build_object(''pass'', cardinality(v_failing) = 0,') THEN
        INSERT INTO replay_verdict VALUES ('drill_records_its_run', 'fail', 'fn_ca_alarm_drill no longer records its completed run in ca_detector_runs');
      ELSE
        INSERT INTO replay_verdict VALUES ('drill_records_its_run', 'pass', 'fn_ca_alarm_drill records its completed run before it returns');
      END IF;
    EXCEPTION WHEN OTHERS THEN
      INSERT INTO replay_verdict VALUES ('drill_records_its_run', 'fail', 'error: ' || SQLERRM);
    END;
  END IF;
END
$replay$;
SELECT json_agg(json_build_object('check', check_name, 'verdict', verdict, 'detail', detail) ORDER BY check_name) FROM replay_verdict;
ROLLBACK;
SQL_REGRESSION_REPLAY
}

trial_regression_replay() {
  local sha="$1" clock checks reasons="" t0
  valid_sha "$sha"
  t0=$(date +%s)
  # The replay runs before cmd_build fetches; read the candidate the same way.
  git -C "${REPO_DIR:-/opt/club-arena}" cat-file -e "$sha^{commit}" 2>/dev/null \
    || git -C "${REPO_DIR:-/opt/club-arena}" fetch -q origin 2>/dev/null || true
  regression_replay_picker "$sha" || reasons="$reasons,picker_ignores_reservation_budget"
  if ! clock=$(regression_replay_clock "$sha" 2>&1); then
    trial_verdict regression-replay fail ",\"sha\":\"$sha\",\"reason\":\"candidate_release_clock_unreadable\""
    return 1
  fi
  # shellcheck disable=SC2086
  if ! checks=$(regression_replay_sql $clock 2>&1); then
    trial_verdict regression-replay fail ",\"sha\":\"$sha\",\"reason\":\"replay_sql_failed\",\"error\":$(printf '%s' "$checks" | python3 -c 'import json,sys;print(json.dumps(sys.stdin.read()[-500:]))')"
    return 1
  fi
  local failed
  failed=$(python3 -c 'import json,sys
rows = json.loads(sys.argv[1])
assert isinstance(rows, list) and len(rows) == 4, "expected four checks"
print(",".join(r["check"] for r in rows if r["verdict"] not in ("pass", "not_armed")))' "$checks") \
    || { trial_verdict regression-replay fail ",\"sha\":\"$sha\",\"reason\":\"replay_output_unreadable\""; return 1; }
  [ -z "$failed" ] || reasons="$reasons,$failed"
  local v=pass; [ -z "$reasons" ] || v=fail
  trial_verdict regression-replay "$v" ",\"sha\":\"$sha\",\"seconds\":$(( $(date +%s) - t0 )),\"clock\":\"$clock\",\"checks\":$checks,\"reasons\":\"${reasons#,}\""
}

# ---------------------------------------------------------------------------
# check_lightning_eviction_invariants (2026-12-13, solrac719 hardening):
# Read-only, bounded (10s) fail-closed invariant check run on the Backup copy
# right after swap/soak certification. Verifies:
#   1. 0 stranded Lightning anchor seats: active funded non-sitting-out,
#      non-leave_pending seat on an active Lightning cluster anchor with no
#      open pool session for > 5 minutes (clamped to current epoch started_at
#      and any closed pool session exited_at, so never-entered seats are caught
#      too) and not currently in a live Lightning hand or pending/committed
#      reservation;
#   2. 0 stalled hr_blind_off = true sessions: open cash_player_session marked
#      hr_blind_off = true and hr_engine_ack = true on an active Lightning
#      cluster that still owes hands (Hit-and-Run or Big Win) and is not in a
#      live hand or reservation. Structurally broken blind-offs (sitting out,
#      missing open pool session, or missing open pool slot) ALWAYS fail
#      immediately even on a fresh Backup soak with 0 lightning_hand rows;
#      structurally healthy candidates are gated on the current cluster_epoch
#      actively dealing (bounded indexed probes on lightning_hand.formed_at)
#      plus > 15 minutes since GREATEST(opened_at, hr_started_at, hr_big_win_at,
#      stay_last_tick_at) and undergo a single bounded read-only confirmation
#      pass after LIGHTNING_INVARIANT_RECHECK_SECONDS (default 8, 0 to skip in
#      fast unit tests) so a freshly-entered blind-off making progress never
#      false-positives;
#   3. 0 stuck leave_pending cash seats: open cash seat with leave_pending = true
#      for > 5 minutes (COALESCE(sdr.created_at, ts.joined_at)), not in a live
#      Lightning hand/reservation, and with no incomplete hand_state_snapshots.
# Prints one JSON summary on stdout. Returns:
#   0 on pass or not_armed (Lightning tables absent on copy)
#   1 on fail (any stranded anchor, confirmed stalled blind-off, or stuck leave_pending)
#   2 on unreadable (psql error or malformed JSON — fail-closed)
# ---------------------------------------------------------------------------
_query_lightning_eviction_invariants() {
  psql_db -XqAt <<'SQL_LIGHTNING_INVARIANTS'
\set QUIET on
BEGIN;
SET TRANSACTION READ ONLY;
SET LOCAL statement_timeout = '10s';
SET LOCAL lock_timeout = '2s';
DO $inv$
DECLARE
  v_out json;
  v_res_union text;
  v_slot_broken_expr text;
  v_epoch_join text;
  v_epoch_started_expr text;
  v_sdr_join text;
  v_sdr_created_expr text;
  v_sdr_voluntary_expr text;
  v_sdr_after_hr_expr text;
  v_sdr_after_bw_expr text;
  v_hss_filter text;
BEGIN
  IF to_regclass('public.cash_games') IS NULL
     OR to_regclass('public.tables') IS NULL
     OR to_regclass('public.table_seats') IS NULL
     OR to_regclass('public.cash_player_session') IS NULL
     OR to_regclass('public.lightning_pool_session') IS NULL
     OR to_regclass('public.lightning_instance') IS NULL
     OR to_regclass('public.lightning_hand') IS NULL
     OR to_regclass('public.lightning_hand_player') IS NULL THEN
    v_out := json_build_object(
      'status', 'not_armed',
      'strandedAnchorSeats', 0,
      'stalledBlindOffSessions', 0,
      'stuckLeavePendingSeats', 0,
      'unsettledLightningPools', 0,
      'strandedSamples', '[]'::json,
      'stalledSamples', '[]'::json,
      'stuckLeavePendingSamples', '[]'::json,
      'unsettledLightningSamples', '[]'::json
    );
  ELSE
    v_res_union := CASE
      WHEN to_regclass('public.lightning_reservation') IS NOT NULL THEN $r$
        UNION
        SELECT lr.cluster_id, lr.player_id
        FROM public.lightning_reservation lr
        LEFT JOIN public.lightning_instance li ON li.id = lr.lightning_instance_id
        WHERE lr.state IN ('pending', 'committed')
          AND (
            (lr.state = 'committed' AND li.state IN ('forming', 'reserved', 'dealing', 'settling'))
            OR (
              lr.state = 'pending'
              AND (lr.lightning_instance_id IS NULL OR li.state IN ('forming', 'reserved', 'dealing', 'settling'))
              AND COALESCE((to_jsonb(lr)->>'expires_at')::timestamptz, clock_timestamp() + interval '1 minute') > clock_timestamp()
            )
          )
      $r$
      ELSE ''
    END;

    v_slot_broken_expr := CASE
      WHEN to_regclass('public.lightning_pool_slot') IS NOT NULL THEN $s$
        OR NOT EXISTS (
          SELECT 1
          FROM public.lightning_pool_slot sl
          WHERE sl.cluster_id = t.cluster_id
            AND sl.player_id = cs.player_id
            AND sl.closed_at IS NULL
        )
      $s$
      ELSE ''
    END;

    IF to_regclass('public.cash_cluster_epoch') IS NOT NULL THEN
      v_epoch_join := $e$
        LEFT JOIN public.cash_cluster_epoch ce
          ON ce.cluster_id = alc.cluster_id
         AND ce.epoch = alc.cluster_epoch
         AND ce.ended_at IS NULL
      $e$;
      v_epoch_started_expr := $es$COALESCE((to_jsonb(ce)->>'started_at')::timestamptz, ts.joined_at)$es$;
    ELSE
      v_epoch_join := '';
      v_epoch_started_expr := 'ts.joined_at';
    END IF;

    IF to_regclass('public.seat_departure_requests') IS NOT NULL THEN
      v_sdr_join := $d$
        LEFT JOIN public.seat_departure_requests sdr
          ON sdr.occupancy_id = (to_jsonb(ts)->>'occupancy_id')::uuid
      $d$;
      v_sdr_created_expr := $ds$COALESCE((to_jsonb(sdr)->>'created_at')::timestamptz, ts.joined_at)$ds$;
      v_sdr_voluntary_expr := $sv$COALESCE((to_jsonb(sdr)->>'leave_mode') = 'voluntary', false)$sv$;
      v_sdr_after_hr_expr := $sh$(cs.hr_started_at IS NULL OR (to_jsonb(sdr)->>'created_at')::timestamptz > cs.hr_started_at)$sh$;
      v_sdr_after_bw_expr := $sb$((to_jsonb(cs)->>'hr_big_win_at')::timestamptz IS NULL OR (to_jsonb(sdr)->>'created_at')::timestamptz > (to_jsonb(cs)->>'hr_big_win_at')::timestamptz)$sb$;
    ELSE
      v_sdr_join := '';
      v_sdr_created_expr := 'ts.joined_at';
      v_sdr_voluntary_expr := 'false';
      v_sdr_after_hr_expr := 'false';
      v_sdr_after_bw_expr := 'false';
    END IF;

    v_hss_filter := CASE
      WHEN to_regclass('public.hand_state_snapshots') IS NOT NULL THEN $h$
        AND NOT EXISTS (
          SELECT 1
          FROM public.hand_state_snapshots hss
          WHERE hss.table_id = ts.table_id
            AND hss.is_complete IS FALSE
        )
      $h$
      ELSE ''
    END;

    EXECUTE format($q$
      WITH active_lightning_clusters AS (
        SELECT
          cg.id AS cluster_id,
          COALESCE((to_jsonb(cg)->>'cluster_epoch')::integer, 1) AS cluster_epoch
        FROM public.cash_games cg
        WHERE cg.cluster_mode = 'lightning'
          AND cg.lightning_enabled IS TRUE
      ),
      live_lightning_players AS (
        SELECT li.cluster_id, lhp.player_id
        FROM public.lightning_instance li
        JOIN public.lightning_hand_player lhp ON lhp.hand_id = li.hand_id
        WHERE li.state IN ('forming', 'reserved', 'dealing', 'settling')
        %s
      ),
      dealing_clusters AS (
        SELECT alc.cluster_id, alc.cluster_epoch
        FROM active_lightning_clusters alc
        WHERE EXISTS (
          SELECT 1
          FROM public.lightning_hand lh
          WHERE lh.cluster_id = alc.cluster_id
            AND COALESCE((to_jsonb(lh)->>'cluster_epoch')::integer, alc.cluster_epoch) = alc.cluster_epoch
            AND lh.formed_at >= clock_timestamp() - interval '30 minutes'
            AND lh.settled_at > clock_timestamp() - interval '5 minutes'
        )
        AND EXISTS (
          SELECT 1
          FROM public.lightning_hand lh
          WHERE lh.cluster_id = alc.cluster_id
            AND COALESCE((to_jsonb(lh)->>'cluster_epoch')::integer, alc.cluster_epoch) = alc.cluster_epoch
            AND lh.formed_at >= clock_timestamp() - interval '24 hours'
            AND lh.formed_at <= clock_timestamp() - interval '15 minutes'
            AND lh.settled_at <= clock_timestamp() - interval '15 minutes'
        )
      ),
      stranded AS (
        SELECT
          t.cluster_id,
          ts.table_id,
          ts.id AS seat_id,
          ts.user_id,
          ts.seat_number,
          ts.stack,
          GREATEST(
            ts.joined_at,
            %s,
            COALESCE(latest_closed.exited_at, ts.joined_at)
          ) AS stranded_since,
          latest_closed.exited_at,
          COALESCE(latest_closed.exit_reason, 'never_entered') AS exit_reason
        FROM public.table_seats ts
        JOIN public.tables t ON t.id = ts.table_id
        JOIN active_lightning_clusters alc ON alc.cluster_id = t.cluster_id
        %s
        LEFT JOIN LATERAL (
          SELECT ps.exited_at, ps.exit_reason
          FROM public.lightning_pool_session ps
          WHERE ps.cluster_id = t.cluster_id
            AND ps.player_id = ts.user_id
            AND ps.anchor_seat_id = ts.id
            AND ps.entered_at >= ts.joined_at
            AND ps.exited_at IS NOT NULL
          ORDER BY ps.exited_at DESC
          LIMIT 1
        ) latest_closed ON true
        WHERE ts.left_at IS NULL
          AND COALESCE(ts.stack, 0) > 0
          AND COALESCE(ts.is_sitting_out, false) IS FALSE
          AND COALESCE((to_jsonb(ts)->>'leave_pending')::boolean, false) IS FALSE
          AND t.status IS DISTINCT FROM 'closed'
          AND COALESCE((to_jsonb(t)->>'lifecycle'), '') <> 'closed'
          AND t.is_deleted IS NOT TRUE
          AND GREATEST(
            ts.joined_at,
            %s,
            COALESCE(latest_closed.exited_at, ts.joined_at)
          ) < clock_timestamp() - interval '5 minutes'
          AND NOT EXISTS (
            SELECT 1
            FROM public.lightning_pool_session open_ps
            WHERE open_ps.cluster_id = t.cluster_id
              AND open_ps.player_id = ts.user_id
              AND open_ps.exited_at IS NULL
          )
          AND NOT EXISTS (
            SELECT 1
            FROM live_lightning_players llp
            WHERE llp.cluster_id = t.cluster_id
              AND llp.player_id = ts.user_id
          )
        ORDER BY stranded_since ASC
      ),
      stalled AS (
        SELECT
          t.cluster_id,
          cs.table_id,
          cs.id AS session_id,
          cs.player_id,
          GREATEST(
            CASE
              WHEN COALESCE(cs.hr_completed, false) IS FALSE
               AND ts.stack > COALESCE(cs.baseline, 0)
              THEN GREATEST(COALESCE(cs.hr_hands_required, 0) - COALESCE(cs.hr_hands_played, 0), 0)
              ELSE 0
            END,
            GREATEST(
              COALESCE((to_jsonb(cs)->>'hr_big_win_required')::integer, 0)
              - COALESCE((to_jsonb(cs)->>'hr_big_win_played')::integer, 0),
              0
            )
          ) AS hands_owed,
          COALESCE(cs.hr_hands_played, 0)::integer AS hr_hands_played,
          COALESCE((to_jsonb(cs)->>'hr_big_win_played')::integer, 0)::integer AS hr_big_win_played,
          (
            COALESCE(ts.is_sitting_out, false) IS TRUE
            OR NOT EXISTS (
              SELECT 1
              FROM public.lightning_pool_session open_ps
              WHERE open_ps.cluster_id = t.cluster_id
                AND open_ps.player_id = cs.player_id
                AND open_ps.exited_at IS NULL
            )
            %s
          ) AS structurally_broken
        FROM public.cash_player_session cs
        JOIN public.table_seats ts
          ON ts.table_id = cs.table_id
         AND ts.user_id = cs.player_id
         AND ts.left_at IS NULL
        JOIN public.tables t ON t.id = cs.table_id
        JOIN active_lightning_clusters alc ON alc.cluster_id = t.cluster_id
        WHERE cs.closed_at IS NULL
          AND cs.hr_blind_off IS TRUE
          AND COALESCE((to_jsonb(cs)->>'hr_engine_ack')::boolean, false) IS TRUE
          AND COALESCE(ts.stack, 0) > 0
          AND t.status IS DISTINCT FROM 'closed'
          AND COALESCE((to_jsonb(t)->>'lifecycle'), '') <> 'closed'
          AND t.is_deleted IS NOT TRUE
          AND GREATEST(
            CASE
              WHEN COALESCE(cs.hr_completed, false) IS FALSE
               AND ts.stack > COALESCE(cs.baseline, 0)
              THEN GREATEST(COALESCE(cs.hr_hands_required, 0) - COALESCE(cs.hr_hands_played, 0), 0)
              ELSE 0
            END,
            GREATEST(
              COALESCE((to_jsonb(cs)->>'hr_big_win_required')::integer, 0)
              - COALESCE((to_jsonb(cs)->>'hr_big_win_played')::integer, 0),
              0
            )
          ) > 0
          AND (
            COALESCE(ts.is_sitting_out, false) IS TRUE
            OR NOT EXISTS (
              SELECT 1
              FROM public.lightning_pool_session open_ps
              WHERE open_ps.cluster_id = t.cluster_id
                AND open_ps.player_id = cs.player_id
                AND open_ps.exited_at IS NULL
            )
            %s
            OR (
              EXISTS (
                SELECT 1
                FROM dealing_clusters dc
                WHERE dc.cluster_id = alc.cluster_id
                  AND dc.cluster_epoch = alc.cluster_epoch
              )
              AND GREATEST(
                cs.opened_at,
                COALESCE(cs.hr_started_at, '-infinity'::timestamptz),
                COALESCE((to_jsonb(cs)->>'hr_big_win_at')::timestamptz, '-infinity'::timestamptz),
                COALESCE((to_jsonb(cs)->>'stay_last_tick_at')::timestamptz, '-infinity'::timestamptz)
              ) < clock_timestamp() - interval '15 minutes'
            )
          )
          AND NOT EXISTS (
            SELECT 1
            FROM public.lightning_hand lh
            JOIN public.lightning_hand_player lhp
              ON lhp.hand_id = lh.hand_id
             AND lhp.player_id = cs.player_id
            WHERE lh.cluster_id = t.cluster_id
              AND lh.formed_at >= clock_timestamp() - interval '30 minutes'
              AND lh.settled_at >= clock_timestamp() - interval '15 minutes'
          )
          AND NOT EXISTS (
            SELECT 1
            FROM live_lightning_players llp
            WHERE llp.cluster_id = t.cluster_id
              AND llp.player_id = cs.player_id
          )
        ORDER BY structurally_broken DESC, COALESCE(cs.hr_started_at, cs.opened_at) ASC
      ),
      stuck_leave_pending AS (
        SELECT
          t.cluster_id,
          ts.table_id,
          ts.id AS seat_id,
          (to_jsonb(ts)->>'occupancy_id') AS occupancy_id,
          ts.user_id,
          ts.seat_number,
          %s AS pending_since
        FROM public.table_seats ts
        JOIN public.tables t ON t.id = ts.table_id
        LEFT JOIN public.cash_games cg ON cg.id = t.cluster_id
        %s
        WHERE ts.left_at IS NULL
          AND COALESCE((to_jsonb(ts)->>'leave_pending')::boolean, false) IS TRUE
          AND (to_jsonb(t)->>'tournament_id') IS NULL
          AND t.status IS DISTINCT FROM 'closed'
          AND COALESCE((to_jsonb(t)->>'lifecycle'), '') <> 'closed'
          AND t.is_deleted IS NOT TRUE
          AND %s < clock_timestamp() - interval '5 minutes'
          AND (
            t.cluster_id IS NULL
            OR NOT EXISTS (
              SELECT 1
              FROM live_lightning_players llp
              WHERE llp.cluster_id = t.cluster_id
                AND llp.player_id = ts.user_id
            )
          )
          %s
          AND NOT (
            (cg.cluster_mode IS DISTINCT FROM 'lightning' OR COALESCE(cg.lightning_enabled, false) IS FALSE)
            AND %s
            AND EXISTS (
              SELECT 1
              FROM public.cash_player_session cs
              WHERE cs.table_id = ts.table_id
                AND cs.player_id = ts.user_id
                AND cs.closed_at IS NULL
                AND COALESCE((to_jsonb(cs)->>'scope_type'), 'table') = 'table'
                AND cs.hr_blind_off IS TRUE
                AND COALESCE((to_jsonb(cs)->>'hr_engine_ack')::boolean, false) IS TRUE
                AND (
                  (
                    COALESCE(cs.hr_completed, false) IS FALSE
                    AND COALESCE(ts.stack, 0) > COALESCE(cs.baseline, 0)
                    AND COALESCE(cs.hr_hands_required, 0) > COALESCE(cs.hr_hands_played, 0)
                    AND %s
                  )
                  OR (
                    COALESCE(ts.stack, 0) > 0
                    AND COALESCE((to_jsonb(cs)->>'hr_big_win_required')::integer, 0)
                      > COALESCE((to_jsonb(cs)->>'hr_big_win_played')::integer, 0)
                    AND %s
                  )
                )
                AND GREATEST(
                  cs.opened_at,
                  COALESCE(cs.hr_started_at, '-infinity'::timestamptz),
                  COALESCE((to_jsonb(cs)->>'hr_big_win_at')::timestamptz, '-infinity'::timestamptz),
                  COALESCE((to_jsonb(cs)->>'stay_last_tick_at')::timestamptz, '-infinity'::timestamptz)
                ) > clock_timestamp() - interval '10 minutes'
            )
          )
        ORDER BY pending_since ASC
      ),
      -- 4. Unsettled Lightning pools (2026-12-19 hardening after 2026-12-18 #13728):
      --    Before #13728, 0 of 206 Lightning hands settled on the Backup copy
      --    (every hand was refused with original_lightning_game_scope_unproven)
      --    yet certification passed blindly. Flag any cluster with >=5 aged hands
      --    (3..30m old) and 0 settled, or >=10 aged hands with more than half unsettled.
      unsettled_lightning AS (
        SELECT
          lh.cluster_id,
          count(*)::int AS formed_aged,
          count(lh.settled_at)::int AS settled_aged,
          count(*) FILTER (WHERE lh.settled_at IS NULL)::int AS unsettled_aged,
          min(lh.formed_at) FILTER (WHERE lh.settled_at IS NULL) AS oldest_unsettled_at
        FROM public.lightning_hand lh
        WHERE lh.formed_at >= clock_timestamp() - interval '30 minutes'
          AND lh.formed_at <= clock_timestamp() - interval '3 minutes'
        GROUP BY lh.cluster_id
        HAVING (count(*) >= 5 AND count(lh.settled_at) = 0)
            OR (count(*) >= 10 AND count(lh.settled_at) * 2 < count(*))
        ORDER BY unsettled_aged DESC, oldest_unsettled_at ASC
      )
      SELECT json_build_object(
        'status', CASE
          WHEN (SELECT count(*) FROM stranded) = 0
           AND (SELECT count(*) FROM stalled) = 0
           AND (SELECT count(*) FROM stuck_leave_pending) = 0
           AND (SELECT count(*) FROM unsettled_lightning) = 0
          THEN 'pass' ELSE 'fail' END,
        'strandedAnchorSeats', (SELECT count(*)::int FROM stranded),
        'stalledBlindOffSessions', (SELECT count(*)::int FROM stalled),
        'stuckLeavePendingSeats', (SELECT count(*)::int FROM stuck_leave_pending),
        'unsettledLightningPools', (SELECT count(*)::int FROM unsettled_lightning),
        'strandedSamples', COALESCE((SELECT json_agg(row_to_json(s)) FROM (SELECT * FROM stranded LIMIT 10) s), '[]'::json),
        'stalledSamples', COALESCE((SELECT json_agg(row_to_json(b)) FROM (SELECT * FROM stalled LIMIT 50) b), '[]'::json),
        'stuckLeavePendingSamples', COALESCE((SELECT json_agg(row_to_json(l)) FROM (SELECT * FROM stuck_leave_pending LIMIT 10) l), '[]'::json),
        'unsettledLightningSamples', COALESCE((SELECT json_agg(row_to_json(u)) FROM (SELECT * FROM unsettled_lightning LIMIT 10) u), '[]'::json)
      )
    $q$,
      v_res_union,
      v_epoch_started_expr,
      v_epoch_join,
      v_epoch_started_expr,
      v_slot_broken_expr,
      v_slot_broken_expr,
      v_sdr_created_expr,
      v_sdr_join,
      v_sdr_created_expr,
      v_hss_filter,
      v_sdr_voluntary_expr,
      v_sdr_after_hr_expr,
      v_sdr_after_bw_expr
    ) INTO v_out;
  END IF;
  PERFORM set_config('standby.lightning_invariants', v_out::text, true);
END
$inv$;
SELECT current_setting('standby.lightning_invariants');
ROLLBACK;
SQL_LIGHTNING_INVARIANTS
}

check_lightning_eviction_invariants() {
  local raw1='' raw2='' sql_rc=0 recheck_sec="${LIGHTNING_INVARIANT_RECHECK_SECONDS:-8}" needs_recheck='0'
  raw1=$(_query_lightning_eviction_invariants) || sql_rc=$?
  if [ "$sql_rc" -ne 0 ] || [ -z "$raw1" ]; then
    printf '{"status":"unreadable","strandedAnchorSeats":null,"stalledBlindOffSessions":null,"stuckLeavePendingSeats":null,"unsettledLightningPools":null,"strandedSamples":[],"stalledSamples":[],"stuckLeavePendingSamples":[],"unsettledLightningSamples":[]}\n'
    echo "standby-trials: FAIL lightning eviction invariants unreadable (psql rc=$sql_rc)" >&2
    return 2
  fi
  if [[ "$recheck_sec" =~ ^[0-9]+$ ]] && [ "$recheck_sec" -gt 0 ]; then
    needs_recheck=$(python3 - "$raw1" <<'PY_NEEDS_RECHECK'
import json, sys
raw = (sys.argv[1] or '').strip()
lines = [line.strip() for line in raw.splitlines() if line.strip()]
candidate = lines[-1] if lines else ''
try:
    obj = json.loads(candidate)
except ValueError:
    print('0')
    sys.exit(0)
if not isinstance(obj, dict) or obj.get('status') == 'not_armed':
    print('0')
    sys.exit(0)
stalled = obj.get('stalledBlindOffSessions')
samples = obj.get('stalledSamples')
if type(stalled) is int and stalled > 0 and isinstance(samples, list):
    broken_count = sum(1 for row in samples if isinstance(row, dict) and row.get('structurally_broken') is True)
    if stalled > broken_count:
        print('1')
        sys.exit(0)
print('0')
PY_NEEDS_RECHECK
    ) || needs_recheck='0'
  fi
  if [ "$needs_recheck" = '1' ]; then
    sleep "$recheck_sec"
    sql_rc=0
    raw2=$(_query_lightning_eviction_invariants) || sql_rc=$?
    if [ "$sql_rc" -ne 0 ] || [ -z "$raw2" ]; then
      printf '{"status":"unreadable","strandedAnchorSeats":null,"stalledBlindOffSessions":null,"stuckLeavePendingSeats":null,"unsettledLightningPools":null,"strandedSamples":[],"stalledSamples":[],"stuckLeavePendingSamples":[],"unsettledLightningSamples":[]}\n'
      echo "standby-trials: FAIL lightning eviction invariants recheck unreadable (psql rc=$sql_rc)" >&2
      return 2
    fi
  fi
  python3 - "$raw1" "$raw2" "$needs_recheck" <<'PY_LIGHTNING_INV'
import json, sys

def parse_snapshot(raw_text):
    raw = (raw_text or '').strip()
    lines = [line.strip() for line in raw.splitlines() if line.strip()]
    candidate = lines[-1] if lines else ''
    try:
        obj = json.loads(candidate)
    except ValueError:
        return None, f"malformed JSON: {candidate[:200]}"
    if not isinstance(obj, dict):
        return None, "non-object JSON"
    status = obj.get('status')
    stranded = obj.get('strandedAnchorSeats')
    stalled = obj.get('stalledBlindOffSessions')
    stuck_leave = obj.get('stuckLeavePendingSeats')
    unsettled = obj.get('unsettledLightningPools', 0)
    stranded_samples = obj.get('strandedSamples')
    stalled_samples = obj.get('stalledSamples')
    stuck_leave_samples = obj.get('stuckLeavePendingSamples')
    unsettled_samples = obj.get('unsettledLightningSamples', [])
    if (
        status not in ('pass', 'fail', 'not_armed')
        or type(stranded) is not int or stranded < 0
        or type(stalled) is not int or stalled < 0
        or type(stuck_leave) is not int or stuck_leave < 0
        or type(unsettled) is not int or unsettled < 0
        or not isinstance(stranded_samples, list)
        or not isinstance(stalled_samples, list)
        or not isinstance(stuck_leave_samples, list)
        or not isinstance(unsettled_samples, list)
    ):
        return None, "schema violation"
    return {
        'status': status,
        'strandedAnchorSeats': stranded,
        'stalledBlindOffSessions': stalled,
        'stuckLeavePendingSeats': stuck_leave,
        'unsettledLightningPools': unsettled,
        'strandedSamples': stranded_samples,
        'stalledSamples': stalled_samples,
        'stuckLeavePendingSamples': stuck_leave_samples,
        'unsettledLightningSamples': unsettled_samples,
    }, None

def fail_unreadable(reason):
    print(json.dumps({
        'status': 'unreadable',
        'strandedAnchorSeats': None,
        'stalledBlindOffSessions': None,
        'stuckLeavePendingSeats': None,
        'unsettledLightningPools': None,
        'strandedSamples': [],
        'stalledSamples': [],
        'stuckLeavePendingSamples': [],
        'unsettledLightningSamples': [],
    }))
    print(f"standby-trials: FAIL lightning eviction invariants {reason}", file=sys.stderr)
    sys.exit(2)

snap1, err1 = parse_snapshot(sys.argv[1])
if err1:
    fail_unreadable(err1)

did_recheck = sys.argv[3] == '1'
if did_recheck:
    snap2, err2 = parse_snapshot(sys.argv[2])
    if err2:
        fail_unreadable(f"recheck {err2}")
    if snap2['status'] == 'not_armed':
        fail_unreadable("recheck became not_armed")

    p1_by_session = {}
    for row in snap1['stalledSamples']:
        if isinstance(row, dict) and isinstance(row.get('session_id'), str):
            p1_by_session[row['session_id']] = row

    confirmed_stalled_samples = []
    for row in snap2['stalledSamples']:
        if not isinstance(row, dict):
            confirmed_stalled_samples.append(row)
            continue
        if row.get('structurally_broken') is True:
            confirmed_stalled_samples.append(row)
            continue
        sid = row.get('session_id')
        if not isinstance(sid, str):
            # Missing session_id: fail closed.
            confirmed_stalled_samples.append(row)
            continue
        prev = p1_by_session.get(sid)
        if prev is None:
            # Newly appeared after pass 1 — not stalled across confirmation window.
            continue
        p1_hr = prev.get('hr_hands_played')
        p2_hr = row.get('hr_hands_played')
        p1_bw = prev.get('hr_big_win_played')
        p2_bw = row.get('hr_big_win_played')
        if (
            type(p1_hr) is int and type(p2_hr) is int and p2_hr > p1_hr
        ) or (
            type(p1_bw) is int and type(p2_bw) is int and p2_bw > p1_bw
        ):
            # Progress confirmed during recheck window -> not stalled.
            continue
        confirmed_stalled_samples.append(row)

    overflow = max(0, snap2['stalledBlindOffSessions'] - len(snap2['stalledSamples']))
    stranded = snap2['strandedAnchorSeats']
    stalled = len(confirmed_stalled_samples) + overflow
    stuck_leave = snap2['stuckLeavePendingSeats']
    unsettled = snap2['unsettledLightningPools']
    stranded_samples = snap2['strandedSamples']
    stalled_samples = confirmed_stalled_samples
    stuck_leave_samples = snap2['stuckLeavePendingSamples']
    unsettled_samples = snap2['unsettledLightningSamples']
    raw_status = snap2['status']
else:
    stranded = snap1['strandedAnchorSeats']
    stalled = snap1['stalledBlindOffSessions']
    stuck_leave = snap1['stuckLeavePendingSeats']
    unsettled = snap1['unsettledLightningPools']
    stranded_samples = snap1['strandedSamples']
    stalled_samples = snap1['stalledSamples']
    stuck_leave_samples = snap1['stuckLeavePendingSamples']
    unsettled_samples = snap1['unsettledLightningSamples']
    raw_status = snap1['status']

effective_status = (
    'not_armed'
    if raw_status == 'not_armed'
    else ('pass' if stranded == 0 and stalled == 0 and stuck_leave == 0 and unsettled == 0 else 'fail')
)
out = {
    'status': effective_status,
    'strandedAnchorSeats': stranded,
    'stalledBlindOffSessions': stalled,
    'stuckLeavePendingSeats': stuck_leave,
    'unsettledLightningPools': unsettled,
    'strandedSamples': stranded_samples[:10],
    'stalledSamples': stalled_samples[:10],
    'stuckLeavePendingSamples': stuck_leave_samples[:10],
    'unsettledLightningSamples': unsettled_samples[:10],
}
print(json.dumps(out))
if effective_status == 'fail':
    print(
        f"standby-trials: FAIL lightning eviction invariants: strandedAnchorSeats={stranded}, stalledBlindOffSessions={stalled}, stuckLeavePendingSeats={stuck_leave}, unsettledLightningPools={unsettled}",
        file=sys.stderr,
    )
    sys.exit(1)
sys.exit(0)
PY_LIGHTNING_INV
}

# ---------------------------------------------------------------------------
# THE SOAK PLAYS ONE SMALL TOURNAMENT, AND ONLY WATCHES IT (2026-12-31).
#
# On 2026-12-30 an 83-table tournament was restarted in a loop for forty
# minutes (docs/changelog/2026-12-30-nightly-35k-restart-loop.md). The release
# that served it had a Backup certificate, and that certificate had never seen
# a tournament hand: 313 soak hands, all cash, tournamentJudgedSamples 0. The
# seed copies cash tables only, and the step called tournament freeze
# qualification is unit tests and Postgres probes.
#
# Every certification now plays one real multi-table tournament inside the
# soak it already runs, at no added time, through the doors production uses:
#
#   create    fn_create_tournament, as the person who may create the chosen
#             house board's games (the club owner or its union's owner)
#   enter     fn_register_horse_for_tournament, one horse at a time, horses
#             that sit nowhere and can pay the one-chip entry
#   play      the candidate engine seats, deals, levels, balances, breaks
#             tables and pays it exactly as it would in production
#
# The shape: ten six-handed tables, one chip to enter, no rebuy (a free event
# is a Free Buy and sells rebuys, so it would knock nobody out), no
# synchronized break, five-minute levels (the platform's floor), twenty big
# blinds for the first level and blinds above every stack from the second, so
# the field is knocked out, balanced and broken down to a winner in about a
# quarter of an hour.
#
# OBSERVE-ONLY. Nothing here can refuse a build: every function returns 0 and
# prints one JSON object, whatever happened, and cmd_certify records it as
# tournamentObservation and never reads it for the verdict. While the
# tournament plays, the two judges that would grade its hands (the hand-gap
# cells of kind "tournament" and the tournament p95 of the latency judge)
# report them as observed only; with no tournament they judge as before. What
# cannot be kept apart is the engine itself: the tournament shares its event
# loop, memory and database lanes with the cash tables that ARE judged.
#
# A timed event can be created only from 06:00 to 23:00 Chicago
# (smarter_private.daily_window_policy). Outside those hours the door refuses
# and the observation says not_started: create_refused.
#
# A started event cannot be cancelled; it ends by itself (the Backup engine
# keeps running after a certification). One that never started is cancelled
# through atomic_cancel_tournament, at the end of the soak or by the next run.
# While an earlier one is still playing, the next run adds none.
#
# Native proof on production's own schema:
# scripts/ci/test-soak-tournament-on-production-schema.py.
# ---------------------------------------------------------------------------
SOAK_TOURNAMENT_NAME='Backup Soak Observation'
SOAK_TOURNAMENT_TABLES=${STANDBY_SOAK_TOURNAMENT_TABLES:-10}
SOAK_TOURNAMENT_TABLE_SIZE=6
SOAK_TOURNAMENT_LEAD_SECONDS=${STANDBY_SOAK_TOURNAMENT_LEAD_SECONDS:-150}

# One JSON object, or {"status":"unreadable"}: the last line of what a step printed.
soak_tournament_json() {  # raw output, allowed statuses (space separated)
  python3 -c '
import json, sys
allowed = sys.argv[2].split()
doc = None
for line in reversed(sys.argv[1].splitlines()):
    line = line.strip()
    if not line:
        continue
    try:
        doc = json.loads(line)
    except ValueError:
        doc = None
    break
if not isinstance(doc, dict) or (allowed and doc.get("status") not in allowed):
    doc = {"status": "unreadable"}
print(json.dumps(doc, sort_keys=True))
' "$1" "$2" 2>/dev/null || printf '%s\n' '{"status": "unreadable"}'
}

# True only for an answer that says the event was created and its field entered.
soak_tournament_started() {  # start json
  python3 -c '
import json, re, sys
try:
    doc = json.loads(sys.argv[1])
except ValueError:
    sys.exit(1)
ok = (isinstance(doc, dict) and doc.get("status") == "started"
      and isinstance(doc.get("tournamentId"), str)
      and re.fullmatch(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", doc["tournamentId"]))
sys.exit(0 if ok else 1)
' "${1:-}" 2>/dev/null
}

# Creates the event and enters its field. Prints one JSON object with status
# started, not_started (with a reason) or unreadable. Always returns 0.
soak_tournament_start() {
  local raw=''
  raw=$(psql_db -At -v name="$SOAK_TOURNAMENT_NAME" -v tables="$SOAK_TOURNAMENT_TABLES" \
          -v table_size="$SOAK_TOURNAMENT_TABLE_SIZE" -v lead="$SOAK_TOURNAMENT_LEAD_SECONDS" 2>/dev/null <<'SQL_SOAK_TOURNAMENT_START'
\set QUIET on
SET statement_timeout = '60s';
SET lock_timeout = '5s';
SELECT set_config('standby.soak_name', :'name', false) AS _n,
       set_config('standby.soak_tables', :'tables', false) AS _t,
       set_config('standby.soak_table_size', :'table_size', false) AS _s,
       set_config('standby.soak_lead', :'lead', false) AS _l,
       set_config('standby.soak_result', '', false) AS _r,
       set_config('standby.soak_tid', '', false) AS _i \gset
CREATE TEMP TABLE soak_registrations (user_id uuid PRIMARY KEY, answer jsonb NOT NULL);
-- Step 1, one transaction: the doors exist, no earlier fixture is still
-- playing, a house board and someone who may create its games are found, and
-- the event is created through fn_create_tournament as that person.
DO $soak_create$
DECLARE
  v_name text := current_setting('standby.soak_name');
  v_tables int := LEAST(GREATEST(current_setting('standby.soak_tables')::int, 2), 12);
  v_size int := LEAST(GREATEST(current_setting('standby.soak_table_size')::int, 2), 9);
  v_lead int := LEAST(GREATEST(current_setting('standby.soak_lead')::int, 90), 300);
  v_missing text[];
  v_cleaned int := 0;
  v_unfinished jsonb;
  v_club uuid; v_candidates int; v_actor uuid; v_answer jsonb; v_tid uuid; v_start timestamptz;
  v_session uuid := gen_random_uuid();
  p record;
BEGIN
  SELECT array_agg(d) INTO v_missing
    FROM unnest(ARRAY['public.fn_create_tournament(uuid,jsonb)', 'public.fn_register_horse_for_tournament(uuid,uuid)',
                      'public.atomic_cancel_tournament(uuid,uuid)', 'public.fn_can_create_games(uuid,uuid)',
                      'public.fn_ca_house_board_allows_automation(uuid)']) d
   WHERE to_regprocedure(d) IS NULL;
  IF v_missing IS NOT NULL THEN
    PERFORM set_config('standby.soak_result', jsonb_build_object('status', 'not_started', 'reason', 'door_missing', 'missing', to_jsonb(v_missing))::text, false);
    RETURN;
  END IF;
  -- An earlier fixture that never started is cancelled through the engine's
  -- own cancellation; one that started must finish by itself (a started event
  -- cannot be cancelled), so while it has not, no second one is added.
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  FOR p IN SELECT t.id, t.status, t.started_at, t.created_at FROM public.tournaments t
            WHERE t.name = v_name AND upper(COALESCE(t.status, '')) NOT IN ('COMPLETED', 'CANCELLED', 'CANCELED', 'FAILED')
            ORDER BY t.created_at LOOP
    IF p.started_at IS NULL AND upper(COALESCE(p.status, '')) IN ('ANNOUNCED', 'REGISTERING') THEN
      BEGIN
        PERFORM public.atomic_cancel_tournament(p.id, NULL);
        v_cleaned := v_cleaned + 1;
        CONTINUE;
      EXCEPTION WHEN OTHERS THEN
        NULL;
      END;
    END IF;
    v_unfinished := COALESCE(v_unfinished, '[]'::jsonb) || jsonb_build_object(
      'tournamentId', p.id, 'status', p.status, 'ageSeconds', round(extract(epoch FROM now() - p.created_at)));
  END LOOP;
  IF v_unfinished IS NOT NULL THEN
    PERFORM set_config('standby.soak_result', jsonb_build_object('status', 'not_started', 'reason', 'previous_fixture_unfinished',
      'previous', v_unfinished, 'neverStartedFixturesCancelled', v_cleaned)::text, false);
    RETURN;
  END IF;
  -- The house board with the most horses that can pay one chip and sit nowhere.
  SELECT c.id, n.horses INTO v_club, v_candidates
    FROM public.clubs c
    CROSS JOIN LATERAL (
      SELECT count(*)::int AS horses
        FROM public.club_members m JOIN public.profiles h ON h.id = m.user_id AND h.is_horse IS TRUE
       WHERE m.club_id = c.id AND COALESCE(m.status, 'active') = 'active' AND COALESCE(m.chip_balance, 0) >= 1
         AND NOT EXISTS (SELECT 1 FROM public.table_seats s WHERE s.user_id = m.user_id AND s.left_at IS NULL)
         AND NOT EXISTS (SELECT 1 FROM public.tournament_players tp JOIN public.tournaments t ON t.id = tp.tournament_id
                          WHERE tp.user_id = m.user_id AND upper(COALESCE(t.status, '')) NOT IN ('COMPLETED', 'CANCELLED', 'CANCELED', 'FAILED'))) n
   WHERE c.lifecycle_status = 'active' AND public.fn_ca_house_board_allows_automation(c.id)
   ORDER BY n.horses DESC, c.id LIMIT 1;
  IF v_club IS NULL OR v_candidates < v_size + 1 THEN
    PERFORM set_config('standby.soak_result', jsonb_build_object('status', 'not_started', 'reason', 'no_house_board_with_free_horses',
      'clubId', v_club, 'freeHorses', COALESCE(v_candidates, 0), 'neverStartedFixturesCancelled', v_cleaned)::text, false);
    RETURN;
  END IF;
  -- Whoever may create this club's games: its owner, or the owner of its union.
  SELECT u.id INTO v_actor
    FROM (SELECT c.owner_id AS id, 1 AS rank FROM public.clubs c WHERE c.id = v_club
          UNION ALL
          SELECT un.owner_id, 2 FROM public.fn_club_union_context(v_club) x
            JOIN public.unions un ON un.id IN (x.own_union_id, x.member_union_id)) u
   WHERE u.id IS NOT NULL AND public.fn_can_create_games(v_club, u.id)
   ORDER BY u.rank LIMIT 1;
  IF v_actor IS NULL THEN
    PERFORM set_config('standby.soak_result', jsonb_build_object('status', 'not_started', 'reason', 'nobody_may_create_games',
      'clubId', v_club, 'neverStartedFixturesCancelled', v_cleaned)::text, false);
    RETURN;
  END IF;
  v_start := now() + make_interval(secs => v_lead);
  -- An event is created by a signed-in person (fn_caller_session_is_live). The
  -- copy carries no person's sign-in, so this one exists for this transaction
  -- only: written here, used by the one call below and removed before commit.
  INSERT INTO auth.sessions (id, user_id, created_at, updated_at, not_after)
    VALUES (v_session, v_actor, now(), now(), now() + interval '5 minutes');
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_actor, 'role', 'authenticated', 'session_id', v_session)::text, true);
  -- Twenty big blinds for the first level (the platform's own floor for a
  -- starting stack and a level), then blinds above every stack: from the
  -- second level each hand is all-in, so the field breaks its tables, balances
  -- and reaches a winner inside the soak. One chip to enter and no rebuy: a
  -- free event is a Free Buy, which sells rebuys and would knock nobody out.
  v_answer := public.fn_create_tournament(v_club, jsonb_build_object(
    'name', v_name, 'type', 'freezeout', 'gameVariant', 'NLH', 'buyIn', 1, 'startingStack', 1000,
    'minPlayers', 3, 'tableSize', v_size, 'startTime', v_start::text, 'blindSpeed', 'turbo', 'actionTimeSeconds', 5,
    'synchronizedBreaks', false, 'lateRegistrationLevels', 0, 'isRebuy', false, 'isReentry', false, 'addOnAvailable', false,
    'blindStructure', jsonb_build_array(
      jsonb_build_object('level', 1, 'smallBlind', 25, 'bigBlind', 50, 'ante', 0, 'durationMinutes', 5),
      jsonb_build_object('level', 2, 'smallBlind', 1000, 'bigBlind', 2000, 'ante', 0, 'durationMinutes', 5),
      jsonb_build_object('level', 3, 'smallBlind', 5000, 'bigBlind', 10000, 'ante', 0, 'durationMinutes', 5),
      jsonb_build_object('level', 4, 'smallBlind', 20000, 'bigBlind', 40000, 'ante', 0, 'durationMinutes', 5)),
    'payoutStructure', jsonb_build_array(jsonb_build_object('place', 1, 'percentage', 100)), 'payoutPercent', 10));
  DELETE FROM auth.sessions WHERE id = v_session;
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  IF v_answer->'success' IS DISTINCT FROM 'true'::jsonb OR NULLIF(v_answer->>'tournament_id', '') IS NULL THEN
    PERFORM set_config('standby.soak_result', jsonb_build_object('status', 'not_started', 'reason', 'create_refused',
      'door', 'fn_create_tournament', 'answer', v_answer, 'clubId', v_club, 'neverStartedFixturesCancelled', v_cleaned)::text, false);
    RETURN;
  END IF;
  v_tid := (v_answer->>'tournament_id')::uuid;
  PERFORM set_config('standby.soak_tid', v_tid::text, false);
  PERFORM set_config('standby.soak_result', jsonb_build_object('status', 'created', 'tournamentId', v_tid, 'clubId', v_club,
    'createdBy', v_actor, 'tables', v_tables, 'tableSize', v_size, 'wanted', v_tables * v_size, 'freeHorses', v_candidates,
    'leadSeconds', v_lead, 'startsAtEpoch', floor(extract(epoch FROM v_start)), 'neverStartedFixturesCancelled', v_cleaned)::text, false);
EXCEPTION WHEN OTHERS THEN
  PERFORM set_config('standby.soak_tid', '', false);
  PERFORM set_config('standby.soak_result', jsonb_build_object('status', 'not_started', 'reason', 'create_raised',
    'sqlstate', SQLSTATE, 'message', left(SQLERRM, 300))::text, false);
END
$soak_create$;
-- Step 2, one short transaction per horse: each enters through the horse
-- registration door, as the engine's own fleet enters it. Committed one at a
-- time so no lock taken for an entry is held while the next one is made, and
-- stopped 75 seconds before the start so the engine seats a complete field.
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', false) AS _c \gset
\set ON_ERROR_STOP 0
SET statement_timeout = '10s';
SELECT format($f$DO $soak_enter$
BEGIN
  IF (SELECT count(*) FROM pg_temp.soak_registrations r WHERE r.answer->'ok' = 'true'::jsonb) < %s
     AND clock_timestamp() < to_timestamp(%s) THEN
    INSERT INTO pg_temp.soak_registrations VALUES (%L, public.fn_register_horse_for_tournament(%L, %L));
  END IF;
EXCEPTION WHEN OTHERS THEN
  INSERT INTO pg_temp.soak_registrations VALUES (%L, jsonb_build_object('ok', false, 'reason', 'raised_' || SQLSTATE))
    ON CONFLICT (user_id) DO NOTHING;
END
$soak_enter$$f$, (r.doc->>'wanted')::int, (r.doc->>'startsAtEpoch')::bigint - 75, m.user_id, r.doc->>'tournamentId', m.user_id, m.user_id)
  FROM (SELECT NULLIF(current_setting('standby.soak_result'), '')::jsonb AS doc) r
  JOIN public.club_members m ON m.club_id = (r.doc->>'clubId')::uuid
  JOIN public.profiles h ON h.id = m.user_id AND h.is_horse IS TRUE
 WHERE r.doc->>'status' = 'created'
   AND COALESCE(m.status, 'active') = 'active' AND COALESCE(m.chip_balance, 0) >= 1
   AND NOT EXISTS (SELECT 1 FROM public.table_seats s WHERE s.user_id = m.user_id AND s.left_at IS NULL)
   AND NOT EXISTS (SELECT 1 FROM public.tournament_players tp JOIN public.tournaments t ON t.id = tp.tournament_id
                    WHERE tp.user_id = m.user_id AND upper(COALESCE(t.status, '')) NOT IN ('COMPLETED', 'CANCELLED', 'CANCELED', 'FAILED'))
 ORDER BY m.user_id
 LIMIT (SELECT ceil(1.5 * (NULLIF(current_setting('standby.soak_result'), '')::jsonb->>'wanted')::int)::int) \gexec
SET statement_timeout = '60s';
-- Step 3: the field is counted. Fewer than two tables' worth is not a
-- multi-table event: it is cancelled through the engine's own cancellation
-- (every entry refunded) and said so.
DO $soak_field$
DECLARE
  v_doc jsonb := NULLIF(current_setting('standby.soak_result'), '')::jsonb;
  v_entered int; v_refused jsonb; v_cancel text := 'not_needed';
BEGIN
  IF v_doc IS NULL OR v_doc->>'status' <> 'created' THEN RETURN; END IF;
  SELECT count(*) FILTER (WHERE r.answer->'ok' = 'true'::jsonb),
         (SELECT jsonb_object_agg(x.reason, x.n) FROM (
            SELECT COALESCE(q.answer->>'reason', q.answer->>'error', 'unnamed') AS reason, count(*) AS n
              FROM pg_temp.soak_registrations q WHERE q.answer->'ok' IS DISTINCT FROM 'true'::jsonb GROUP BY 1) x)
    INTO v_entered, v_refused FROM pg_temp.soak_registrations r;
  v_doc := v_doc || jsonb_build_object('entered', v_entered, 'refusedEntries', COALESCE(v_refused, '{}'::jsonb));
  IF v_entered < (v_doc->>'tableSize')::int + 1 THEN
    BEGIN
      PERFORM public.atomic_cancel_tournament((v_doc->>'tournamentId')::uuid, NULL);
      v_cancel := 'cancelled';
    EXCEPTION WHEN OTHERS THEN
      v_cancel := 'cancel_raised_' || SQLSTATE;
    END;
    v_doc := v_doc || jsonb_build_object('status', 'not_started', 'reason', 'too_few_horses_entered', 'cancellation', v_cancel);
  ELSE
    v_doc := v_doc || jsonb_build_object('status', 'started');
  END IF;
  PERFORM set_config('standby.soak_result', v_doc::text, false);
END
$soak_field$;
SELECT current_setting('standby.soak_result');
SQL_SOAK_TOURNAMENT_START
  ) || raw=''
  soak_tournament_json "$raw" 'started not_started'
  return 0
}

# What the event did between two instants, read from the database and the
# engine's own log. Prints one JSON object. Always returns 0.
soak_tournament_observe() {  # start json, soak started (epoch s), soak ended (epoch s)
  local start_json="${1:-}" from="${2:-}" until="${3:-}" tid='' raw='' read_json='' engine_log='' cleanup='not_needed'
  local lowered=null handoffs=null
  tid=$(python3 -c 'import json,sys; print(json.loads(sys.argv[1]).get("tournamentId") or "")' "$start_json" 2>/dev/null) || tid=''
  if ! [[ "$tid" =~ ^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$ ]] \
     || ! [[ "$from" =~ ^[0-9]+$ ]] || ! [[ "$until" =~ ^[0-9]+$ ]] || [ "$until" -le "$from" ]; then
    printf '%s\n' '{"status": "unreadable", "reason": "no_fixture_or_window"}'
    return 0
  fi
  raw=$(psql_db -At -v tid="$tid" -v from="$from" -v until="$until" 2>/dev/null <<'SQL_SOAK_TOURNAMENT_OBSERVE'
\set QUIET on
SET statement_timeout = '30s';
SET lock_timeout = '5s';
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', false) AS _c \gset
WITH w AS (
  SELECT :'tid'::uuid AS tid, to_timestamp(:'from'::bigint) AS w_from, to_timestamp(:'until'::bigint) AS w_to
), e AS (
  SELECT t.id, t.status, t.start_time, t.started_at, t.ended_at, t.current_level, t.break_started_at, t.break_ends_at,
         COALESCE(t.synchronized_breaks, false) AS sync_breaks
    FROM public.tournaments t, w WHERE t.id = w.tid
), hands AS (
  -- Every hand of the event that ended by the end of the soak.
  SELECT h.id, h.table_id, h.started_at, COALESCE(h.ended_at, h.created_at) AS ended_at, h.players
    FROM public.hand_history h, w
   WHERE h.tournament_id = w.tid AND h.started_at IS NOT NULL AND COALESCE(h.ended_at, h.created_at) <= w.w_to
), dealt AS (
  SELECT (p.elem ->> 'userId')::uuid AS user_id, h.table_id, h.started_at, h.ended_at
    FROM hands h
   CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(h.players) = 'array' THEN h.players ELSE '[]'::jsonb END) AS p(elem)
   WHERE (p.elem ->> 'userId') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
), roster AS (
  SELECT tp.user_id, tp.status, tp.eliminated_at FROM public.tournament_players tp, w WHERE tp.tournament_id = w.tid
), series AS (
  SELECT d.user_id, d.table_id, d.started_at, d.ended_at,
         lag(d.ended_at) OVER (PARTITION BY d.user_id ORDER BY d.started_at, d.ended_at) AS previous_ended_at,
         row_number() OVER (PARTITION BY d.user_id ORDER BY d.started_at DESC, d.ended_at DESC) AS from_last
    FROM dealt d
), last_hand AS (
  SELECT s.user_id, s.ended_at AS last_ended_at, s.table_id FROM series s WHERE s.from_last = 1
), gaps AS (
  -- Time with no cards for one player: from the end of one hand to the start
  -- of the next (a table move included), cut to the soak.
  SELECT s.user_id, s.table_id, GREATEST(s.previous_ended_at, w.w_from) AS gap_from, LEAST(s.started_at, w.w_to) AS gap_to
    FROM series s, w WHERE s.previous_ended_at IS NOT NULL
  UNION ALL
  -- Still in the event at the end of the soak with no further hand: waiting to its end.
  SELECT r.user_id, l.table_id, GREATEST(l.last_ended_at, w.w_from), w.w_to
    FROM roster r JOIN last_hand l ON l.user_id = r.user_id, w
   WHERE r.status IS DISTINCT FROM 'eliminated' OR r.eliminated_at > w.w_to
  UNION ALL
  -- Entered and never dealt a hand: waiting from the advertised start.
  SELECT r.user_id, NULL::uuid, GREATEST(e.start_time, w.w_from), w.w_to
    FROM roster r, e, w
   WHERE NOT EXISTS (SELECT 1 FROM last_hand l WHERE l.user_id = r.user_id)
     AND (r.status IS DISTINCT FROM 'eliminated' OR r.eliminated_at > w.w_to)
), breaks AS (
  -- Every wait the event itself declares: its break, its last recorded break
  -- and hand-for-hand.
  SELECT e.break_started_at AS b_from, COALESCE(e.break_ends_at, w.w_to) AS b_to FROM e, w WHERE e.break_started_at IS NOT NULL
  UNION ALL
  SELECT br.last_break_started_at, br.last_break_ended_at FROM public.ca_tournament_break_resumptions br, w
   WHERE br.tournament_id = w.tid AND br.last_break_started_at IS NOT NULL AND br.last_break_ended_at IS NOT NULL
  UNION ALL
  SELECT hf.started_at, COALESCE(hf.ended_at, w.w_to) FROM public.ca_tournament_hand_for_hand hf, w WHERE hf.tournament_id = w.tid
), measured AS (
  SELECT g.user_id, g.table_id, g.gap_from, g.gap_to,
         extract(epoch FROM (g.gap_to - g.gap_from)) * 1000 AS gap_ms,
         LEAST(extract(epoch FROM (g.gap_to - g.gap_from)) * 1000, COALESCE((
           SELECT sum(extract(epoch FROM (LEAST(g.gap_to, b.b_to) - GREATEST(g.gap_from, b.b_from))) * 1000)
             FROM breaks b WHERE LEAST(g.gap_to, b.b_to) > GREATEST(g.gap_from, b.b_from)), 0)
           + CASE WHEN (SELECT e.sync_breaks FROM e) THEN COALESCE((
               SELECT sum(extract(epoch FROM (LEAST(g.gap_to, k.hr + interval '62 minutes') - GREATEST(g.gap_from, k.hr + interval '55 minutes'))) * 1000)
                 FROM generate_series(date_trunc('hour', g.gap_from) - interval '1 hour', date_trunc('hour', g.gap_to), interval '1 hour') AS k(hr)
                WHERE LEAST(g.gap_to, k.hr + interval '62 minutes') > GREATEST(g.gap_from, k.hr + interval '55 minutes')), 0) ELSE 0 END) AS break_ms
    FROM gaps g WHERE g.gap_to > g.gap_from
), worst AS (
  SELECT m.user_id, m.table_id, m.gap_from, m.gap_to, round(m.gap_ms) AS gap_ms, round(m.gap_ms - m.break_ms) AS outside_break_ms
    FROM measured m ORDER BY m.gap_ms - m.break_ms DESC, m.gap_from LIMIT 1
), knock AS (
  -- A knockout is a candidate the moment a hand takes the stack, and recorded
  -- when the knockout door resolves it.
  SELECT count(*) AS candidates, count(*) FILTER (WHERE c.resolved_at IS NOT NULL AND c.resolved_at <= w.w_to) AS recorded,
         count(*) FILTER (WHERE c.resolved_at IS NULL OR c.resolved_at > w.w_to) AS unrecorded_at_end,
         max(round(extract(epoch FROM (LEAST(COALESCE(c.resolved_at, w.w_to), w.w_to) - c.created_at)) * 1000)) AS longest_ms
    FROM public.tournament_knockout_candidates c, w
   WHERE c.tournament_id = w.tid AND c.created_at <= w.w_to
   GROUP BY w.tid
), ranked AS (
  -- The roster's own record: the player's last hand, and when the roster said eliminated.
  SELECT count(*) FILTER (WHERE r.status = 'eliminated' AND r.eliminated_at <= w.w_to) AS eliminated,
         max(round(extract(epoch FROM (r.eliminated_at - l.last_ended_at)) * 1000))
           FILTER (WHERE r.status = 'eliminated' AND r.eliminated_at <= w.w_to AND l.last_ended_at IS NOT NULL) AS longest_ms
    FROM roster r LEFT JOIN last_hand l ON l.user_id = r.user_id, w
)
SELECT jsonb_build_object(
  'tournamentId', (SELECT tid FROM w),
  'window', jsonb_build_object('fromEpoch', :'from'::bigint, 'untilEpoch', :'until'::bigint),
  'event', (SELECT jsonb_build_object('status', e.status, 'startedAt', e.started_at, 'endedAt', e.ended_at, 'level', e.current_level,
              'finishedInsideWindow', COALESCE(e.ended_at <= (SELECT w_to FROM w), false)) FROM e),
  'players', jsonb_build_object('entered', (SELECT count(*) FROM roster),
              'eliminated', COALESCE((SELECT eliminated FROM ranked), 0),
              'dealtAHand', (SELECT count(DISTINCT user_id) FROM dealt),
              'playedAtMoreThanOneTable', (SELECT count(*) FROM (SELECT d.user_id FROM dealt d GROUP BY 1 HAVING count(DISTINCT d.table_id) > 1) x)),
  'tables', jsonb_build_object('created', (SELECT count(*) FROM public.tables t, w WHERE t.tournament_id = w.tid),
              'dealt', (SELECT count(DISTINCT table_id) FROM hands),
              'stillSeatedNow', (SELECT count(DISTINCT s.table_id) FROM public.table_seats s JOIN public.tables t ON t.id = s.table_id, w
                                  WHERE t.tournament_id = w.tid AND s.left_at IS NULL)),
  'hands', jsonb_build_object('dealt', (SELECT count(*) FROM hands), 'firstAt', (SELECT min(started_at) FROM hands), 'lastEndedAt', (SELECT max(ended_at) FROM hands),
              'otherTournamentHandsInWindow', (SELECT count(*) FROM public.hand_history h, w
                 WHERE h.tournament_id IS NOT NULL AND h.tournament_id <> w.tid AND h.created_at >= w.w_from AND h.created_at <= w.w_to)),
  'longestUndealtGap', (SELECT jsonb_build_object('outsideBreakMs', x.outside_break_ms, 'wholeGapMs', x.gap_ms, 'from', x.gap_from, 'to', x.gap_to,
              'userId', x.user_id, 'tableId', x.table_id) FROM worst x),
  'knockouts', jsonb_build_object('candidates', COALESCE((SELECT candidates FROM knock), 0), 'recorded', COALESCE((SELECT recorded FROM knock), 0),
              'unrecordedAtEnd', COALESCE((SELECT unrecorded_at_end FROM knock), 0),
              'longestUnrecordedMs', (SELECT longest_ms FROM knock),
              'longestLastHandToRosterMs', (SELECT longest_ms FROM ranked))
)::text;
SQL_SOAK_TOURNAMENT_OBSERVE
  ) || raw=''
  read_json=$(soak_tournament_json "$raw" '')
  # The engine says a lowered bound and a hand-off in its own log, one line
  # each, naming the event. The bulkhead logs at most one line per interval,
  # so these are lower bounds.
  engine_log=$(mktemp 2>/dev/null) || engine_log=''
  if [ -n "$engine_log" ] && timeout 30 docker logs --since "$from" "$CONTAINER" > "$engine_log" 2>&1; then
    lowered=$(grep -F -- "$tid" "$engine_log" | grep -c -F 'bound lowered') || true
    handoffs=$(grep -F -- "$tid" "$engine_log" \
      | grep -c -E '\[GameServer\.(stuck_tournament|stalled_elimination)_successor_drain_requested\]') || true
  fi
  [ -z "$engine_log" ] || rm -f "$engine_log"
  [[ "$lowered" =~ ^[0-9]+$ ]] || lowered=null
  [[ "$handoffs" =~ ^[0-9]+$ ]] || handoffs=null
  # An event the engine never started is not left on the copy.
  if printf '%s' "$read_json" | python3 -c '
import json, sys
event = (json.load(sys.stdin).get("event") or {})
sys.exit(0 if event.get("startedAt") is None and str(event.get("status") or "").upper() in ("ANNOUNCED", "REGISTERING") else 1)' 2>/dev/null; then
    cleanup=$(psql_db -At -v tid="$tid" 2>/dev/null <<'SQL_SOAK_TOURNAMENT_UNSTARTED'
\set QUIET on
SET statement_timeout = '60s';
SET lock_timeout = '5s';
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', false) AS _c,
       set_config('standby.soak_tid', :'tid', false) AS _t \gset
DO $soak_unstarted$
DECLARE v_tid uuid := current_setting('standby.soak_tid')::uuid; v_said text := 'not_needed';
BEGIN
  IF EXISTS (SELECT 1 FROM public.tournaments t WHERE t.id = v_tid AND t.started_at IS NULL
               AND upper(COALESCE(t.status, '')) IN ('ANNOUNCED', 'REGISTERING')) THEN
    BEGIN
      PERFORM public.atomic_cancel_tournament(v_tid, NULL);
      v_said := 'cancelled';
    EXCEPTION WHEN OTHERS THEN
      v_said := 'cancel_raised_' || SQLSTATE;
    END;
  END IF;
  PERFORM set_config('standby.soak_unstarted', v_said, false);
END
$soak_unstarted$;
SELECT current_setting('standby.soak_unstarted');
SQL_SOAK_TOURNAMENT_UNSTARTED
    ) || cleanup='unreadable'
    [[ "$cleanup" =~ ^[a-z_0-9A-Z]{1,40}$ ]] || cleanup='unreadable'
  fi
  python3 -c '
import json, sys
start, read, lowered, handoffs, cleanup = sys.argv[1:6]
try:
    fixture = json.loads(start)
except ValueError:
    fixture = {}
try:
    seen = json.loads(read)
except ValueError:
    seen = {"status": "unreadable"}
number = lambda text: int(text) if text.isdigit() else None
doc = {
    "schema": "club-arena-soak-tournament-observation/v1",
    "observeOnly": True,
    "status": "unreadable" if seen.get("status") == "unreadable" else "observed",
    "fixture": fixture,
    "engineLog": {"boundLoweredLines": number(lowered), "watchdogHandoffLines": number(handoffs)},
    "neverStartedCleanup": cleanup,
}
if doc["status"] == "observed":
    doc.update({key: seen.get(key) for key in ("window", "event", "players", "tables", "hands", "longestUndealtGap", "knockouts")})
print(json.dumps(doc, sort_keys=True))
' "$start_json" "$read_json" "$lowered" "$handoffs" "$cleanup" 2>/dev/null \
    || printf '%s\n' '{"status": "unreadable", "reason": "summary_failed"}'
  return 0
}

trial_lightning_invariants() {
  local sha="${1:-}" out rc=0 v=pass
  if [ -n "$sha" ]; then valid_sha "$sha"; fi
  out=$(check_lightning_eviction_invariants) || rc=$?
  [ "$rc" -eq 0 ] || v=fail
  trial_verdict lightning-invariants "$v" "${sha:+,\"sha\":\"$sha\"},\"check\":$out"
}

cmd_trial() {
  local name="${1:?trial name}"; shift
  assert_isolated
  case "$name" in
    swap)       trial_swap "${1:?from}" "${2:?to}" ;;
    break)      trial_break "${1:?sha}" ;;
    table-kill) trial_table_kill "${1:?sha}" "${2:-3}" ;;
    regression-replay) trial_regression_replay "${1:?sha}" ;;
    lightning-invariants) trial_lightning_invariants "${1:-}" ;;
    all)        local rc=0
                trial_swap "${1:?from}" "${2:?to}" || rc=1
                trial_table_kill "$2" 3 || rc=1
                trial_break "$2" || rc=1
                return $rc ;;
    *) die "unknown trial $name" ;;
  esac
}
