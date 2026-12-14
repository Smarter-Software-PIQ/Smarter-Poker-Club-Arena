#!/usr/bin/env bash
# Native proof of 20261211200557 (a player is told when a new device signs in
# and can sign out everywhere) against a real PostgreSQL (16 in CI, 17 on the
# owner's Mac):
#
#   PG_BIN=/usr/lib/postgresql/16/bin bash tests/sql/player-protection-2026-12-11/run.sh
#
# It proves, in order:
#   1. BEFORE: there is no device record and no way to ask for one;
#   2. the file installs as postgres and a second install changes nothing;
#   3. authority: no browser role can execute any of the four functions or
#      write either table; a signed-in player reads only their OWN device rows
#      and audit rows, never device_key; anon reads nothing;
#   4. the first device of an account is its baseline (no notice), a second new
#      device is noticed exactly once, a known device never again, a sighting
#      ("seen", not a sign-in) never notices;
#   5. the notice outcome is recorded once, with one audit row;
#   6. the audit refuses UPDATE, DELETE and TRUNCATE (P0403), and the service
#      role holds only SELECT and INSERT on it;
#   7. the list shows only the caller's devices, flags this browser, and reads
#      "signed in" from auth.sessions: a deleted session reads signed out;
#   8. an account keeps at most 50 devices; Sign Out Everywhere outcomes are
#      validated.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd); ROOT=$(cd "$HERE/../../.." && pwd)
PG_BIN=${PG_BIN:-/usr/lib/postgresql/16/bin}
MIG="$ROOT/supabase/migrations/20261211200557_a_player_is_told_when_a_new_device_signs_in_and_can_sign_out.sql"
WORK=$(mktemp -d /tmp/player-protection-proof.XXXXXX); chmod 755 "$WORK"
AS=(); if [ "$(id -u)" = 0 ]; then chown postgres "$WORK" 2>/dev/null || true; AS=(runuser -u postgres --); fi
cleanup() { "${AS[@]}" "$PG_BIN/pg_ctl" -D "$WORK/data" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT
"${AS[@]}" "$PG_BIN/initdb" -D "$WORK/data" -A trust -U supabase_admin >/dev/null
"${AS[@]}" "$PG_BIN/pg_ctl" -D "$WORK/data" -o "-c listen_addresses='' -k $WORK -c fsync=off" -l "$WORK/log.txt" -w start >/dev/null
S=(psql -h "$WORK" -U supabase_admin -d postgres -v ON_ERROR_STOP=1 -q)
PG=(psql -h "$WORK" -U postgres -d postgres -v ON_ERROR_STOP=1 -q)
"${S[@]}" -f "$HERE/fixture.sql"

A=11111111-1111-4111-8111-111111111111
B=22222222-2222-4222-8222-222222222222
KA1=$(printf 'a%.0s' $(seq 64)); KA2=$(printf 'b%.0s' $(seq 64)); KB1=$(printf 'c%.0s' $(seq 64))
SA1=aaaaaaaa-0000-4000-8000-000000000001; SA2=aaaaaaaa-0000-4000-8000-000000000002; SA3=aaaaaaaa-0000-4000-8000-000000000003

# call <role> <sub or ''> <sql>  -> output, never fails the script
call() {
  local role=$1 sub=$2 sql=$3 pre
  pre="SET ROLE $role;"
  [ -n "$sub" ] && pre="$pre SELECT set_config('request.jwt.claims', '{\"role\":\"$role\",\"sub\":\"$sub\"}', false);"
  psql -h "$WORK" -U postgres -d postgres -v ON_ERROR_STOP=1 -q -At -c "$pre" -c "$sql" 2>&1 || true
}
svc() { call service_role "" "$1"; }
fail() { echo "FAIL: $*"; exit 1; }
expect() { local got=$1 want=$2 what=$3; [ "$got" = "$want" ] || fail "$what: expected [$want], got [$got]"; echo "ok - $what"; }
expect_match() { local got=$1 pat=$2 what=$3; echo "$got" | grep -q -- "$pat" || fail "$what: expected /$pat/, got [$got]"; echo "ok - $what"; }

# 1. BEFORE.
expect_match "$(svc "SELECT public.fn_account_sign_in_device_record('$A', '$KA1', 'Chrome On macOS', NULL, true)")" "does not exist" "before: there is no device record to ask for"

# 2. Install, twice.
for pass in 1 2; do
  "${PG[@]}" -f "$MIG" 2>"$WORK/install-$pass.txt" || { cat "$WORK/install-$pass.txt"; fail "install $pass"; }
  grep -q "player protection: installed" "$WORK/install-$pass.txt" || { cat "$WORK/install-$pass.txt"; fail "install $pass said nothing"; }
done
echo "ok - installs, and a second install changes nothing"
expect "$("${S[@]}" -Atc "SELECT count(*) FROM public.account_sign_in_devices")" "0" "the probes left no device row"
expect "$("${S[@]}" -Atc "SELECT count(*) FROM public.account_security_events")" "0" "the probes left no audit row"

# 3. Authority.
for f in "fn_account_sign_in_device_record('$A', '$KA1', 'x', NULL, true)" \
         "fn_account_sign_in_device_notice_result('$A', gen_random_uuid(), true, '{}')" \
         "fn_account_sign_out_everywhere_record('$A', 'x', 'revoked', '{}')" \
         "* FROM public.fn_account_sign_in_devices_list('$A', NULL)"; do
  for r in authenticated anon; do
    expect_match "$(call $r "$A" "SELECT public.${f#\* FROM public.}" )" "permission denied" "$r cannot execute ${f%%(*}"
  done
done
expect_match "$(call authenticated "$A" "INSERT INTO public.account_sign_in_devices (user_id, device_key, device_label) VALUES ('$A', '$KA1', 'x')")" "permission denied" "a browser cannot write a device row"
expect_match "$(call authenticated "$A" "INSERT INTO public.account_security_events (user_id, event, outcome) VALUES ('$A', 'sign_out_everywhere', 'revoked')")" "permission denied" "a browser cannot write an audit row"

# 4. Baseline, new, known, sighting.
first=$(svc "SELECT public.fn_account_sign_in_device_record('$A', '$KA1', 'Chrome On macOS', '$SA1', true)")
expect_match "$first" '"notify": false' "the first device of an account is its baseline"
expect "$("${S[@]}" -Atc "SELECT notice_status FROM public.account_sign_in_devices WHERE device_key = '$KA1'")" "baseline" "baseline recorded"
second=$(svc "SELECT public.fn_account_sign_in_device_record('$A', '$KA2', 'Safari On iOS', '$SA2', true)")
expect_match "$second" '"notify": true' "a second, new device is noticed"
DEV2=$(echo "$second" | sed -E 's/.*"device_id": "([^"]+)".*/\1/')
expect_match "$(svc "SELECT public.fn_account_sign_in_device_record('$A', '$KA2', 'Safari On iOS', '$SA3', true)")" '"notify": false' "a known device is not noticed again"
expect "$("${S[@]}" -Atc "SELECT sign_in_count FROM public.account_sign_in_devices WHERE device_key = '$KA2'")" "2" "a new session on a known device counts one more sign-in"
expect_match "$(svc "SELECT public.fn_account_sign_in_device_record('$B', '$KB1', 'Chrome On Windows', NULL, false)")" '"notify": false' "a sighting never notices"
expect_match "$(svc "SELECT public.fn_account_sign_in_device_record('$B', 'not-a-key', 'x', NULL, true)")" "SIGN_IN_DEVICE_INVALID" "a malformed device key is refused"

# 5. Notice outcome once.
expect "$(svc "SELECT public.fn_account_sign_in_device_notice_result('$A', '$DEV2', true, '{\"in_app\": true, \"email\": true}')")" "t" "the notice outcome is recorded"
expect "$(svc "SELECT public.fn_account_sign_in_device_notice_result('$A', '$DEV2', true, '{}')")" "f" "the notice outcome is recorded once"
expect "$(svc "SELECT public.fn_account_sign_in_device_notice_result('$B', '$DEV2', false, '{}')")" "f" "another account cannot record this device's notice"
expect "$("${S[@]}" -Atc "SELECT outcome FROM public.account_security_events WHERE user_id = '$A' AND event = 'new_device_sign_in'")" "sent" "one audit row, outcome sent"

# 6. Append-only audit.
expect_match "$(svc "UPDATE public.account_security_events SET outcome = 'failed'")" "permission denied" "the service role cannot update the audit"
expect_match "$(svc "DELETE FROM public.account_security_events")" "permission denied" "the service role cannot delete the audit"
expect_match "$("${PG[@]}" -Atc "UPDATE public.account_security_events SET outcome = 'failed'" 2>&1 || true)" "append-only" "the owner cannot rewrite the audit"
expect_match "$("${PG[@]}" -Atc "DELETE FROM public.account_security_events" 2>&1 || true)" "append-only" "the owner cannot delete the audit"
expect_match "$("${PG[@]}" -Atc "TRUNCATE public.account_security_events" 2>&1 || true)" "append-only" "the audit cannot be truncated"

# 3b. Owner-only reads.
expect "$(call authenticated "$A" "SELECT count(*) FROM public.account_sign_in_devices" | tail -1)" "2" "a player reads their own 2 devices"
expect "$(call authenticated "$B" "SELECT count(*) FROM public.account_sign_in_devices" | tail -1)" "1" "another player reads only their 1"
expect_match "$(call authenticated "$A" "SELECT device_key FROM public.account_sign_in_devices")" "permission denied" "a player never reads device_key"
expect "$(call authenticated "$B" "SELECT count(*) FROM public.account_security_events" | tail -1)" "0" "another player reads none of this audit"
expect "$(call authenticated "$A" "SELECT count(*) FROM public.account_security_events" | tail -1)" "1" "a player reads their own audit"
expect_match "$(call anon "" "SELECT count(*) FROM public.account_sign_in_devices")" "permission denied" "anon reads nothing"

# 7. The list.
"${S[@]}" -c "INSERT INTO auth.sessions (id, user_id) VALUES ('$SA3', '$A'), ('$SA1', '$B')"
list=$(svc "SELECT device_label || ':' || signed_in || ':' || this_device FROM public.fn_account_sign_in_devices_list('$A', '$KA2')")
expect "$(echo "$list" | head -1)" "Safari On iOS:true:true" "this browser comes first and reads signed in"
expect "$(echo "$list" | sed -n 2p)" "Chrome On macOS:false:false" "a device whose session is gone (or is another account's) reads signed out"
expect "$(echo "$list" | wc -l | tr -d ' ')" "2" "the list holds only this account's devices"
"${S[@]}" -c "DELETE FROM auth.sessions WHERE user_id = '$A'"
expect "$(svc "SELECT bool_or(signed_in) FROM public.fn_account_sign_in_devices_list('$A', NULL)")" "f" "after every session is gone, nothing reads signed in"

# 8. Bounds and Sign Out Everywhere outcomes.
svc "SELECT count(public.fn_account_sign_in_device_record('$B', lpad(to_hex(g), 64, '0'), 'Device ' || g, NULL, false)) FROM generate_series(1, 60) g" >/dev/null
expect "$("${S[@]}" -Atc "SELECT count(*) FROM public.account_sign_in_devices WHERE user_id = '$B'")" "50" "an account keeps at most 50 devices"
expect_match "$(svc "SELECT public.fn_account_sign_out_everywhere_record('$A', 'Safari On iOS', 'revoked', '{\"scope\": \"global\"}')")" '^[0-9]' "Sign Out Everywhere is audited"
expect_match "$(svc "SELECT public.fn_account_sign_out_everywhere_record('$A', 'x', 'pwned', '{}')")" "SIGN_OUT_EVERYWHERE_INVALID" "an unknown outcome is refused"
echo "PASS"
