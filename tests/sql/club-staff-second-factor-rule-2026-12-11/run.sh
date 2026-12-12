#!/usr/bin/env bash
# Native proof of 20261211234043 (a club owner can require two-factor for the
# club's staff) against a real PostgreSQL, on the fixture of the gate it
# extends (tests/sql/staff-second-factor-2026-12-10/fixture.sql) with
# 20261211030036 installed first:
#
#   PG_BIN=/usr/lib/postgresql/16/bin bash tests/sql/club-staff-second-factor-rule-2026-12-11/run.sh
#
# It proves, in order:
#   1. BEFORE: an aal1 admin of a club reaches the doors (nothing to switch on);
#   2. the file installs as postgres and a second install changes nothing;
#   3. readiness: the owner reads counts only (3 staff, 0 enrolled); an admin,
#      a co-owner, a player and another club's owner are refused (42501); the
#      counts function is not callable from a browser;
#   4. the switch: aal1 owner refused (P0428); aal2 owner refused with the
#      count while anyone is unenrolled (STAFF_NOT_ALL_ENROLLED: 2 Of 3);
#      allowed once all 3 are enrolled; a non-owner cannot set it; an audit
#      row records the change;
#   5. the guard honours it: an aal1 admin of the protected club is refused at
#      every door (P0428) with nothing written; aal2 passes; a player, another
#      club's aal1 owner, the engine and a no-context caller pass; the global
#      policy rows stay OFF throughout;
#   6. turning it off needs aal2 too, and after it the aal1 admin passes again.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd); ROOT=$(cd "$HERE/../../.." && pwd)
PG_BIN=${PG_BIN:-/usr/lib/postgresql/16/bin}
FIXTURE="$ROOT/tests/sql/staff-second-factor-2026-12-10/fixture.sql"
GATE="$ROOT/supabase/migrations/20261211030036_staff_second_factor_policy_and_gate.sql"
RULE="$ROOT/supabase/migrations/20261211234043_a_club_owner_can_require_two_factor_for_the_club_s_staff.sql"
WORK=$(mktemp -d /tmp/club-staff-2fa-proof.XXXXXX); chmod 755 "$WORK"
AS=(); if [ "$(id -u)" = 0 ]; then chown postgres "$WORK" 2>/dev/null || true; AS=(runuser -u postgres --); fi
cleanup() { "${AS[@]}" "$PG_BIN/pg_ctl" -D "$WORK/data" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT
"${AS[@]}" "$PG_BIN/initdb" -D "$WORK/data" -A trust -U supabase_admin >/dev/null
"${AS[@]}" "$PG_BIN/pg_ctl" -D "$WORK/data" -o "-c listen_addresses='' -k $WORK -c fsync=off" -l "$WORK/log.txt" -w start >/dev/null
S=(psql -h "$WORK" -U supabase_admin -d postgres -v ON_ERROR_STOP=1 -q)
PG=(psql -h "$WORK" -U postgres -d postgres -v ON_ERROR_STOP=1 -q)

"${S[@]}" -f "$FIXTURE"
"${PG[@]}" -f "$GATE" >/dev/null 2>&1

OWNER=11111111-1111-1111-1111-111111111111
COOWNER=44444444-4444-4444-4444-444444444444
ADMIN=55555555-5555-5555-5555-555555555555
PLAYER=22222222-2222-2222-2222-222222222222
OTHER=66666666-6666-6666-6666-666666666666
CLUB=33333333-3333-3333-3333-333333333333
CLUB2=77777777-7777-7777-7777-777777777777
"${S[@]}" -c "INSERT INTO auth.users VALUES ('$OWNER'), ('$COOWNER'), ('$ADMIN'), ('$PLAYER'), ('$OTHER');
  INSERT INTO public.profiles VALUES ('$OWNER', 'user', false), ('$COOWNER', 'user', false), ('$ADMIN', 'user', false), ('$PLAYER', 'user', false), ('$OTHER', 'user', false);
  INSERT INTO public.clubs VALUES ('$CLUB', '$OWNER', 'Fixture Club', true, 5), ('$CLUB2', '$OTHER', 'Other Club', true, 5);
  INSERT INTO public.club_members VALUES ('$CLUB', '$OWNER', 'owner', 'active'), ('$CLUB', '$COOWNER', 'co_owner', 'active'),
    ('$CLUB', '$ADMIN', 'admin', 'active'), ('$CLUB', '$PLAYER', 'player', 'active'), ('$CLUB2', '$OTHER', 'owner', 'active');"

claims() { printf '{"role":"%s","sub":"%s","aal":"%s"}' "$1" "$2" "$3"; }
call() {
  local role=$1 cl=$2 sql=$3 pre=""
  [ -n "$role" ] && pre="SET ROLE $role; "
  [ -n "$cl" ] && pre="$pre SELECT set_config('request.jwt.claims', '$cl', false);"
  psql -h "$WORK" -U postgres -d postgres -v ON_ERROR_STOP=1 -q -At -v VERBOSITY=verbose -c "$pre" -c "$sql" 2>&1
}
as() { call authenticated "$(claims authenticated "$1" "$2")" "$3"; }
DOORS=(
  "SELECT public.fn_admin_remove_player_chips('$CLUB', '$PLAYER', 1, 'r', gen_random_uuid())"
  "SELECT public.fn_club_set_member_role('$CLUB', '$PLAYER', 'admin', '$ADMIN', NULL, NULL, NULL, NULL)"
  "SELECT public.transfer_club_ownership('$CLUB', '$PLAYER')"
)
writes() { "${S[@]}" -Atc "SELECT count(*) FROM public.door_writes"; }
global_off() { [ "$("${S[@]}" -Atc "SELECT count(*) FROM public.staff_second_factor_policy WHERE scope LIKE 'ca\_%' AND enforce")" = 0 ]; }

# 1. BEFORE.
for c in "${DOORS[@]}"; do as $ADMIN aal1 "$c" >/dev/null; done
[ "$(writes)" = 3 ] || { echo "BEFORE: expected 3 writes, got $(writes)"; exit 1; }
out=$(as $OWNER aal2 "SELECT public.fn_ca_set_club_staff_second_factor_rule('$CLUB', true)" || true)
echo "$out" | grep -q "does not exist" || { echo "BEFORE: the switch already exists: $out"; exit 1; }
echo "before: an aal1 club admin reached all 3 doors, and no owner switch exists"
"${S[@]}" -c "TRUNCATE public.door_writes"

# 2. Install, twice.
for pass in 1 2; do
  "${PG[@]}" -f "$RULE" 2>"$WORK/rule-$pass.txt" || { cat "$WORK/rule-$pass.txt"; exit 1; }
done
[ "$("${S[@]}" -Atc "SELECT count(*) FROM public.club_staff_second_factor_rule")" = 0 ] || { echo "install wrote a rule"; exit 1; }
echo "install: clean, twice; no club rule written"

# 3. Readiness: owner only, counts only.
r=$(as $OWNER aal1 "SELECT public.fn_ca_club_staff_second_factor_readiness('$CLUB')::text" | tail -1)
[ "$r" = '{"ready": false, "enforce": false, "staff_total": 3, "staff_enrolled": 0}' ] || { echo "readiness: $r"; exit 1; }
for who in $ADMIN $COOWNER $PLAYER $OTHER; do
  out=$(as $who aal2 "SELECT public.fn_ca_club_staff_second_factor_readiness('$CLUB')" || true)
  echo "$out" | grep -q "42501" || { echo "readiness leaked to $who: $out"; exit 1; }
done
out=$(as $OWNER aal2 "SELECT * FROM public.fn_ca_club_staff_second_factor_counts('$CLUB')" || true)
echo "$out" | grep -q "permission denied" || { echo "counts callable from a browser: $out"; exit 1; }
out=$(as $OWNER aal2 "SELECT * FROM public.club_staff_second_factor_rule" || true)
echo "$out" | grep -q "permission denied" || { echo "rule table readable from a browser: $out"; exit 1; }
echo "readiness: owner reads 3 staff / 0 enrolled (no names); admin, co-owner, player, other owner refused 42501; counts and table closed to browsers"

# 4. The switch.
out=$(as $OWNER aal1 "SELECT public.fn_ca_set_club_staff_second_factor_rule('$CLUB', true)" || true)
echo "$out" | grep -q "P0428" || { echo "aal1 owner switched: $out"; exit 1; }
out=$(as $OWNER aal2 "SELECT public.fn_ca_set_club_staff_second_factor_rule('$CLUB', true)" || true)
echo "$out" | grep -q "STAFF_NOT_ALL_ENROLLED: 0 Of 3" || { echo "not refused with the count: $out"; exit 1; }
"${S[@]}" -c "INSERT INTO auth.mfa_factors (user_id, status) VALUES ('$OWNER', 'verified'), ('$COOWNER', 'verified'), ('$ADMIN', 'unverified'), ('$PLAYER', 'verified')"
out=$(as $OWNER aal2 "SELECT public.fn_ca_set_club_staff_second_factor_rule('$CLUB', true)" || true)
echo "$out" | grep -q "STAFF_NOT_ALL_ENROLLED: 2 Of 3" || { echo "an unverified factor counted: $out"; exit 1; }
out=$(as $ADMIN aal2 "SELECT public.fn_ca_set_club_staff_second_factor_rule('$CLUB', false)" || true)
echo "$out" | grep -q "42501" || { echo "an admin set the rule: $out"; exit 1; }
"${S[@]}" -c "UPDATE auth.mfa_factors SET status = 'verified' WHERE user_id = '$ADMIN'"
r=$(as $OWNER aal2 "SELECT public.fn_ca_set_club_staff_second_factor_rule('$CLUB', true)::text" | tail -1)
[ "$r" = '{"ready": true, "enforce": true, "staff_total": 3, "staff_enrolled": 3}' ] || { echo "switch on: $r"; exit 1; }
[ "$("${S[@]}" -Atc "SELECT count(*) FROM public.audit_trail WHERE club_id = '$CLUB' AND action = 'update_club_settings' AND after_state = '{\"staff_second_factor_required\": true}'")" = 1 ] || { echo "no audit row"; exit 1; }
as $OWNER aal2 "SELECT public.fn_ca_set_club_staff_second_factor_rule('$CLUB', true)" >/dev/null
[ "$("${S[@]}" -Atc "SELECT count(*) FROM public.audit_trail WHERE after_state ? 'staff_second_factor_required'")" = 1 ] || { echo "a no-op change was audited"; exit 1; }
echo "switch: aal1 owner refused P0428; refused with the count (0 Of 3, then 2 Of 3, an unverified factor does not count); admin cannot set it; on at 3 Of 3, audited once"

# 5. The guard honours the club rule; the global rows stay OFF.
global_off || { echo "a global row is ON"; exit 1; }
"${S[@]}" -c "TRUNCATE public.door_writes"
for c in "${DOORS[@]}"; do
  out=$(as $ADMIN aal1 "$c" || true)
  echo "$out" | grep -q "P0428" && echo "$out" | grep -q "SECOND_FACTOR_REQUIRED" || { echo "aal1 admin of a protected club not refused: $c"; echo "$out"; exit 1; }
done
[ "$(writes)" = 0 ] || { echo "a refused call wrote"; exit 1; }
for c in "${DOORS[@]}"; do as $ADMIN aal2 "$c" >/dev/null || { echo "aal2 admin refused"; exit 1; }; done
for c in "${DOORS[@]}"; do as $PLAYER aal1 "$c" >/dev/null || { echo "player refused"; exit 1; }; done
for c in "${DOORS[@]}"; do as $OTHER aal1 "$c" >/dev/null || { echo "another club's owner refused"; exit 1; }; done
for c in "${DOORS[@]}"; do call service_role '{"role":"service_role"}' "$c" >/dev/null; done
for c in "${DOORS[@]}"; do call '' '' "$c" >/dev/null; done
[ "$(writes)" = 15 ] || { echo "expected 15 passing writes, got $(writes)"; exit 1; }
st=$(as $COOWNER aal1 "SELECT public.fn_ca_my_second_factor_status()::text" | tail -1)
echo "$st" | grep -q '"required": true' && echo "$st" | grep -q '"blocked": true' || { echo "status: $st"; exit 1; }
echo "guard: aal1 admin of the protected club refused at every door (P0428), nothing written; aal2 admin, player, other club's owner, engine, no-context pass; status says required"

# 6. Turning it off.
out=$(as $OWNER aal1 "SELECT public.fn_ca_set_club_staff_second_factor_rule('$CLUB', false)" || true)
echo "$out" | grep -q "P0428" || { echo "aal1 owner turned it off: $out"; exit 1; }
as $OWNER aal2 "SELECT public.fn_ca_set_club_staff_second_factor_rule('$CLUB', false)" >/dev/null
for c in "${DOORS[@]}"; do as $ADMIN aal1 "$c" >/dev/null || { echo "OFF: aal1 admin still refused"; exit 1; }; done
global_off || { echo "a global row is ON"; exit 1; }
echo "off: needs aal2; afterwards the aal1 admin passes again; global rows still OFF"
echo "PASS"
