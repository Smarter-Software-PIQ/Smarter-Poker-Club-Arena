#!/usr/bin/env bash
# Native proof of 20261211030036 (staff second factor policy and gate) and
# 20261211030041 (sensitive-action audit tables are append-only) against a
# real PostgreSQL 16:
#
#   PG_BIN=/usr/lib/postgresql/16/bin bash tests/sql/staff-second-factor-2026-12-10/run.sh
#
# It proves, in order:
#   1. BEFORE: a club owner's aal1 token reaches every door, and the service
#      role and a browser can rewrite and delete audit rows (the holes);
#   2. both files install as postgres and a second install changes nothing;
#   3. with every policy row as installed (OFF) nobody is refused;
#   4. with ca_club_owner ON: an aal1 owner is refused at every door with
#      P0428 SECOND_FACTOR_REQUIRED and nothing is written; an aal2 owner, a
#      player with no staff role, the engine (service_role) and a no-context
#      caller (pg_cron, psql) pass; the status function prompts enrolment;
#   5. audit rows refuse UPDATE, DELETE and TRUNCATE (P0403) from the service
#      role, the browser has no grant, a foreign-key SET NULL still works, a
#      named erasure works and is logged, and the club settings trigger now
#      records bbj_enabled.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd); ROOT=$(cd "$HERE/../../.." && pwd)
PG_BIN=${PG_BIN:-/usr/lib/postgresql/16/bin}
GATE="$ROOT/supabase/migrations/20261211030036_staff_second_factor_policy_and_gate.sql"
AUDIT="$ROOT/supabase/migrations/20261211030041_sensitive_action_audit_tables_are_append_only.sql"
WORK=$(mktemp -d /tmp/staff-2fa-proof.XXXXXX); chmod 755 "$WORK"
AS=(); if [ "$(id -u)" = 0 ]; then chown postgres "$WORK" 2>/dev/null || true; AS=(runuser -u postgres --); fi
cleanup() { "${AS[@]}" "$PG_BIN/pg_ctl" -D "$WORK/data" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT
"${AS[@]}" "$PG_BIN/initdb" -D "$WORK/data" -A trust -U supabase_admin >/dev/null
"${AS[@]}" "$PG_BIN/pg_ctl" -D "$WORK/data" -o "-c listen_addresses='' -k $WORK -c fsync=off" -l "$WORK/log.txt" -w start >/dev/null
S=(psql -h "$WORK" -U supabase_admin -d postgres -v ON_ERROR_STOP=1 -q)
PG=(psql -h "$WORK" -U postgres -d postgres -v ON_ERROR_STOP=1 -q)

"${S[@]}" -f "$HERE/fixture.sql"

OWNER=11111111-1111-1111-1111-111111111111
PLAYER=22222222-2222-2222-2222-222222222222
CLUB=33333333-3333-3333-3333-333333333333
"${S[@]}" -c "INSERT INTO auth.users VALUES ('$OWNER'), ('$PLAYER');
  INSERT INTO public.profiles VALUES ('$OWNER', 'user', false), ('$PLAYER', 'user', false);
  INSERT INTO public.clubs VALUES ('$CLUB', '$OWNER', 'Fixture Club', true, 5);
  INSERT INTO public.club_members VALUES ('$CLUB', '$OWNER', 'owner', 'active'), ('$CLUB', '$PLAYER', 'player', 'active');
  INSERT INTO public.audit_trail (actor_id, action, club_id) VALUES ('$OWNER', 'seed', '$CLUB'), ('$PLAYER', 'seed', '$CLUB');
  INSERT INTO public.role_changes (club_id, note) VALUES ('$CLUB', 'seed');"

claims() { printf '{"role":"%s","sub":"%s","aal":"%s"}' "$1" "$2" "$3"; }
# call <role or ''> <claims json or ''> <sql>
call() {
  local role=$1 cl=$2 sql=$3 pre=""
  [ -n "$role" ] && pre="SET ROLE $role; "
  [ -n "$cl" ] && pre="$pre SELECT set_config('request.jwt.claims', '$cl', false);"
  psql -h "$WORK" -U postgres -d postgres -v ON_ERROR_STOP=1 -q -At -v VERBOSITY=verbose -c "$pre" -c "$sql" 2>&1
}
DOORS=(
  "SELECT public.fn_admin_remove_player_chips('$CLUB', '$PLAYER', 1, 'r', gen_random_uuid())"
  "SELECT public.fn_club_set_member_role('$CLUB', '$PLAYER', 'admin', '$OWNER', NULL, NULL, NULL, NULL)"
  "SELECT public.transfer_club_ownership('$CLUB', '$PLAYER')"
)
writes() { "${S[@]}" -Atc "SELECT count(*) FROM public.door_writes"; }

# 1. BEFORE.
for c in "${DOORS[@]}"; do call authenticated "$(claims authenticated $OWNER aal1)" "$c" >/dev/null; done
[ "$(writes)" = 3 ] || { echo "BEFORE: expected 3 writes, got $(writes)"; exit 1; }
call service_role '{"role":"service_role"}' "UPDATE public.audit_trail SET action = 'rewritten' WHERE action = 'seed' AND actor_id = '$PLAYER'" >/dev/null
call authenticated "$(claims authenticated $OWNER aal1)" "DELETE FROM public.live_ban_audit" >/dev/null
echo "before: an aal1 owner reached all 3 doors; the service role rewrote an audit row; a browser could delete one"
"${S[@]}" -c "TRUNCATE public.door_writes; UPDATE public.audit_trail SET action = 'seed' WHERE action = 'rewritten'"

md5_before=$("${S[@]}" -Atc "SELECT string_agg(md5(pg_get_functiondef(oid)), ',' ORDER BY proname) FROM pg_proc WHERE proname IN ('fn_admin_remove_player_chips','fn_club_set_member_role','transfer_club_ownership')")

# 2. Install, twice.
for pass in 1 2; do
  "${PG[@]}" -f "$GATE" 2>"$WORK/gate-$pass.txt" || { cat "$WORK/gate-$pass.txt"; exit 1; }
  "${PG[@]}" -f "$AUDIT" 2>"$WORK/audit-$pass.txt" || { cat "$WORK/audit-$pass.txt"; exit 1; }
done
grep -q "3 doors gated, 0 already asked, 6 not present" "$WORK/gate-1.txt" || { cat "$WORK/gate-1.txt"; echo "unexpected gate install"; exit 1; }
grep -q "second-factor probe: passed" "$WORK/gate-1.txt" || { cat "$WORK/gate-1.txt"; exit 1; }
grep -q "0 doors gated, 3 already asked, 6 not present" "$WORK/gate-2.txt" || { cat "$WORK/gate-2.txt"; echo "second gate install was not a no-op"; exit 1; }
grep -q "audit append-only: 3 tables guarded" "$WORK/audit-1.txt" || { cat "$WORK/audit-1.txt"; exit 1; }
grep -q "audit erasure: 3 functions name their erasure" "$WORK/audit-1.txt" || { cat "$WORK/audit-1.txt"; exit 1; }
grep -q "audit erasure: 0 functions name their erasure" "$WORK/audit-2.txt" || { cat "$WORK/audit-2.txt"; echo "second audit install was not a no-op"; exit 1; }
grep -q "bbj_enabled is watched" "$WORK/audit-1.txt" || { cat "$WORK/audit-1.txt"; exit 1; }
grep -q "audit probe: 1 refusals observed" "$WORK/audit-1.txt" || { cat "$WORK/audit-1.txt"; exit 1; }
GUARD=$'\n  -- Staff action: second factor when its policy row says so (20261211030036).\n  PERFORM public.fn_ca_require_second_factor();'
# psql interpolates :'guard' only in input it reads, not in -c.
md5_stripped=$(printf '%s' "SELECT string_agg(md5(replace(pg_get_functiondef(oid), :'guard', '')), ',' ORDER BY proname) FROM pg_proc WHERE proname IN ('fn_admin_remove_player_chips','fn_club_set_member_role','transfer_club_ownership')" | "${S[@]}" -v guard="$GUARD" -At)
[ "$md5_before" = "$md5_stripped" ] || { echo "removing the guard text does not restore the pinned definitions"; echo "$md5_before"; echo "$md5_stripped"; exit 1; }
echo "install: removing exactly the guard text restores every door's pre-install md5 (the cashier contract's view)"
echo "install: 3 doors gated, 3 tables guarded, 3 erasers named, bbj watched; second install a no-op"

# 3. Policy as installed: nobody refused.
for c in "${DOORS[@]}"; do call authenticated "$(claims authenticated $OWNER aal1)" "$c" >/dev/null || { echo "OFF: owner refused: $c"; exit 1; }; done
[ "$(writes)" = 3 ] || { echo "OFF: expected 3 writes"; exit 1; }
"${S[@]}" -c "TRUNCATE public.door_writes"
echo "installed OFF: an aal1 owner is not refused"

# 4. ca_club_owner ON.
"${S[@]}" -c "UPDATE public.staff_second_factor_policy SET enforce = true WHERE scope = 'ca_club_owner'"
for c in "${DOORS[@]}"; do
  out=$(call authenticated "$(claims authenticated $OWNER aal1)" "$c" || true)
  echo "$out" | grep -q "P0428" && echo "$out" | grep -q "SECOND_FACTOR_REQUIRED" \
    || { echo "ON: aal1 owner not refused: $c"; echo "$out"; exit 1; }
done
[ "$(writes)" = 0 ] || { echo "ON: a refused call wrote $(writes) rows"; exit 1; }
for c in "${DOORS[@]}"; do call authenticated "$(claims authenticated $OWNER aal2)" "$c" >/dev/null || { echo "ON: aal2 owner refused"; exit 1; }; done
for c in "${DOORS[@]}"; do call authenticated "$(claims authenticated $PLAYER aal1)" "$c" >/dev/null || { echo "ON: non-staff refused"; exit 1; }; done
for c in "${DOORS[@]}"; do call service_role '{"role":"service_role"}' "$c" >/dev/null; done
for c in "${DOORS[@]}"; do call '' '' "$c" >/dev/null; done
[ "$(writes)" = 12 ] || { echo "ON: expected 12 passing writes, got $(writes)"; exit 1; }
st=$(call authenticated "$(claims authenticated $OWNER aal1)" "SELECT public.fn_ca_my_second_factor_status()::text")
echo "$st" | grep -q '"blocked": true' && echo "$st" | grep -q '"prompt_enrollment": true' || { echo "status: $st"; exit 1; }
"${S[@]}" -c "INSERT INTO auth.mfa_factors (user_id, status) VALUES ('$OWNER', 'verified')"
st=$(call authenticated "$(claims authenticated $OWNER aal2)" "SELECT public.fn_ca_my_second_factor_status()::text")
echo "$st" | grep -q '"blocked": false' && echo "$st" | grep -q '"prompt_enrollment": false' || { echo "status aal2: $st"; exit 1; }
out=$(call authenticated "$(claims authenticated $OWNER aal1)" "SELECT * FROM public.staff_second_factor_policy" || true)
echo "$out" | grep -q "permission denied" || { echo "a browser read the policy table: $out"; exit 1; }
echo "ON: aal1 owner refused at every door (P0428), nothing written; aal2 owner, non-staff, engine and no-context pass; status prompts"
"${S[@]}" -c "UPDATE public.staff_second_factor_policy SET enforce = false WHERE scope = 'ca_club_owner'"

# 5. Append-only audit.
for sql in "UPDATE public.audit_trail SET action = 'x'" "DELETE FROM public.audit_trail"; do
  out=$(call service_role '{"role":"service_role"}' "$sql" || true)
  echo "$out" | grep -q "P0403" || { echo "service role was not refused: $sql"; echo "$out"; exit 1; }
done
out=$(call '' '' "TRUNCATE public.role_changes" || true)   # the owner itself, no grant in the way
echo "$out" | grep -q "P0403" || { echo "TRUNCATE by the table owner was not refused"; echo "$out"; exit 1; }
out=$(call authenticated "$(claims authenticated $OWNER aal2)" "DELETE FROM public.live_ban_audit" || true)
echo "$out" | grep -q "permission denied" || { echo "a browser can still delete: $out"; exit 1; }
call authenticated "$(claims authenticated $OWNER aal2)" "UPDATE public.clubs SET bbj_enabled = false WHERE id = '$CLUB'" >/dev/null
[ "$("${S[@]}" -Atc "SELECT count(*) FROM public.audit_trail WHERE after_state ? 'bbj_enabled'")" = 1 ] || { echo "bbj_enabled change not audited"; exit 1; }
call '' '' "SELECT public.fn_delete_user_gdpr('$PLAYER', NULL, 'test')" >/dev/null
[ "$("${S[@]}" -Atc "SELECT count(*) FROM public.audit_trail WHERE actor_id = '$PLAYER'")" = 0 ] || { echo "erasure did not delete"; exit 1; }
[ "$("${S[@]}" -Atc "SELECT count(*) FROM public.ca_audit_erasure_log WHERE erased_by = 'fn_delete_user_gdpr'")" = 1 ] || { echo "erasure not logged"; exit 1; }
out=$(call service_role '{"role":"service_role"}' "UPDATE public.audit_trail SET action = 'x'" || true)
echo "$out" | grep -q "P0403" || { echo "the erasure name leaked out of its transaction"; exit 1; }
"${S[@]}" -c "DELETE FROM public.clubs WHERE id = '$CLUB'"
[ "$("${S[@]}" -Atc "SELECT count(*) FROM public.audit_trail WHERE club_id IS NULL")" -ge 1 ] || { echo "SET NULL cascade did not run"; exit 1; }
echo "audit: UPDATE/DELETE/TRUNCATE refused (P0403); browser has no grant; bbj_enabled audited; named erasure logged; FK cascade still works"
echo "PASS"
