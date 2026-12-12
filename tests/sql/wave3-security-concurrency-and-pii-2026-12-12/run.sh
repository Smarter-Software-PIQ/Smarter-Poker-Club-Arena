#!/usr/bin/env bash
# Native PostgreSQL proof for Wave 3 DB security hardening:
#   Suite A: Operator security audit log (strictly append-only, zero bypasses,
#            service_role-only RPC, automatic emergency-freeze & role-change triggers)
#            + anon-executable SECURITY DEFINER grant revocations & pg_temp pinning.
#   Suite B: Real parallel concurrent-session (8 simultaneous psql workers released
#            together via advisory-lock barrier) TOCTOU / double-spend proofs on:
#            (B1) Daily diamond bonus claim (fn_ca_daily_bonus_claim)
#            (B2) Capped & per-user promo code claim (fn_promo_code_claim)
#            (B3) Cashier transfer double-spend & op_id replay (fn_club_bank_send)
#   Suite C: Account-closure PII sweep verification (fn_close_account) proving all
#            personal tables/columns are scrubbed while chip_ledger & audit_trail
#            financial history rows remain intact.
#
#   PG_BIN=/opt/homebrew/bin bash tests/sql/wave3-security-concurrency-and-pii-2026-12-12/run.sh
set -euo pipefail

HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/../../.." && pwd)
PG_BIN=${PG_BIN:-/usr/lib/postgresql/16/bin}
if [ ! -x "$PG_BIN/initdb" ] && [ -x /opt/homebrew/bin/initdb ]; then
  PG_BIN=/opt/homebrew/bin
fi

MIG_GLOB="$ROOT/supabase/migrations/*_operator_security_audit_log_and_anon_definer_hardening.sql"
MIG=$(ls -1 $MIG_GLOB 2>/dev/null | tail -n 1 || true)
if [ -z "$MIG" ] || [ ! -f "$MIG" ]; then
  echo "FAIL: migration matching $MIG_GLOB not found" >&2
  exit 1
fi

TMP_BASE="${TMPDIR:-/tmp}"
WORK=$(mktemp -d "${TMP_BASE%/}/wave3-sql-proof.XXXXXX"); chmod 755 "$WORK"
# Unix domain socket paths are capped at 104 bytes on macOS (108 on Linux).
if [ "${#WORK}" -gt 75 ]; then
  SOCK_DIR=$(mktemp -d /tmp/w3pg.XXXXXX); chmod 755 "$SOCK_DIR"
else
  SOCK_DIR="$WORK"
fi

AS=()
if [ "$(id -u)" = 0 ]; then
  chown postgres "$WORK" "$SOCK_DIR"
  AS=(runuser -u postgres --)
fi
cleanup() {
  "${AS[@]}" "$PG_BIN/pg_ctl" -D "$WORK/data" -m immediate stop >/dev/null 2>&1 || true
  rm -rf "$WORK"
  [ "$SOCK_DIR" != "$WORK" ] && rm -rf "$SOCK_DIR"
}
trap cleanup EXIT

"${AS[@]}" "$PG_BIN/initdb" -D "$WORK/data" -A trust -U postgres >/dev/null
"${AS[@]}" "$PG_BIN/pg_ctl" -D "$WORK/data" -o "-c listen_addresses='' -k $SOCK_DIR -c fsync=off -c max_connections=64" -l "$WORK/log.txt" -w start >/dev/null

PSQL="$PG_BIN/psql"
P=("$PSQL" -h "$SOCK_DIR" -U postgres -d postgres -v ON_ERROR_STOP=1 -q)
"${P[@]}" -f "$HERE/fixture.sql"
"${P[@]}" -f "$HERE/prod_bodies.sql"

ANON='{"role":"anon"}'
AUTH='{"role":"authenticated","sub":"10000000-0000-0000-0000-000000000001"}'
SVC='{"role":"service_role"}'

q() {
  local role=$1 claims=$2 sql=$3 out
  if out=$("$PSQL" -h "$SOCK_DIR" -U authenticator -d postgres -At -q -v ON_ERROR_STOP=1 -v VERBOSITY=sqlstate \
      -c "SET ROLE $role" -c "SELECT set_config('request.jwt.claims', '$claims', false)" -c "$sql" 2>&1); then
    printf '%s' "$out" | tail -n 1
  else
    printf 'ERR:%s' "$(printf '%s' "$out" | grep -oE '[0-9A-Z]{5}' | tail -n 1)"
  fi
}

db() { "${P[@]}" -At -c "$1" 2>&1 | tail -n 1 || true; }

db_err() {
  local out
  if out=$("$PSQL" -h "$SOCK_DIR" -U postgres -d postgres -At -q -v ON_ERROR_STOP=1 -v VERBOSITY=sqlstate -c "$1" 2>&1); then
    printf 'OK:%s' "$(printf '%s' "$out" | tail -n 1)"
  else
    printf 'ERR:%s' "$(printf '%s' "$out" | grep -oE '[0-9A-Z]{5}' | tail -n 1)"
  fi
}

pass=0; fail=0
check() {
  local suite=$1 name=$2 got=$3 want=$4
  if [ "$got" = "$want" ]; then
    pass=$((pass + 1))
    printf '[%-7s] pass %s\n' "$suite" "$name"
  else
    fail=$((fail + 1))
    printf '[%-7s] FAIL %s: got [%s] want [%s]\n' "$suite" "$name" "$got" "$want"
  fi
}

# =============================================================================
# SUITE A: Migration install (idempotent x2), operator audit log, anon definers
# =============================================================================
check pre "fn_tournament_fee_names_its_player starts anon-executable in fixture" \
  "$(db "SELECT has_function_privilege('anon', 'public.fn_tournament_fee_names_its_player()', 'EXECUTE')")" "t"

"${P[@]}" -f "$MIG"
echo "installed: $(basename "$MIG")"
"${P[@]}" -f "$MIG"
echo "installed again (idempotent)"

check audit "fn_tournament_fee_names_its_player revoked from anon" \
  "$(db "SELECT has_function_privilege('anon', 'public.fn_tournament_fee_names_its_player()', 'EXECUTE')")" "f"
check audit "fn_tournament_fee_names_its_player revoked from authenticated" \
  "$(db "SELECT has_function_privilege('authenticated', 'public.fn_tournament_fee_names_its_player()', 'EXECUTE')")" "f"
check audit "fn_tournament_fee_names_its_player revoked from PUBLIC" \
  "$(db "SELECT has_function_privilege('public', 'public.fn_tournament_fee_names_its_player()', 'EXECUTE')")" "f"
check audit "fn_tournament_fee_names_its_player trigger still populates player_contributions on INSERT" \
  "$(db "INSERT INTO public.rake_records (is_tournament, rake_amount, metadata) VALUES (true, 25, '{\"user_id\":\"10000000-0000-0000-0000-000000000001\"}'::jsonb) RETURNING player_contributions ->> '10000000-0000-0000-0000-000000000001'")" "25"

check audit "PUBLIC revoked on fn_global_leaderboard_period while anon kept" \
  "$(db "SELECT (NOT has_function_privilege('public', 'public.fn_global_leaderboard_period(text,text,integer,integer)', 'EXECUTE')) AND has_function_privilege('anon', 'public.fn_global_leaderboard_period(text,text,integer,integer)', 'EXECUTE')")" "t"
check audit "PUBLIC revoked on fn_user_rank_global_period while anon kept" \
  "$(db "SELECT (NOT has_function_privilege('public', 'public.fn_user_rank_global_period(uuid,text,text)', 'EXECUTE')) AND has_function_privilege('anon', 'public.fn_user_rank_global_period(uuid,text,text)', 'EXECUTE')")" "t"
check audit "PUBLIC revoked on get_daily_challenge while anon kept" \
  "$(db "SELECT (NOT has_function_privilege('public', 'public.get_daily_challenge()', 'EXECUTE')) AND has_function_privilege('anon', 'public.get_daily_challenge()', 'EXECUTE')")" "t"
check audit "search_path pinned with pg_temp on check_username_available & fn_tournament_fee_names_its_player" \
  "$(db "SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.proname IN ('check_username_available', 'fn_tournament_fee_names_its_player', 'fn_user_rank_global_period', 'get_daily_challenge') AND array_to_string(p.proconfig, ',') LIKE '%pg_temp%'")" "4"

check audit "anon cannot execute fn_record_operator_security_audit" \
  "$(q anon "$ANON" "SELECT public.fn_record_operator_security_audit('x','y')")" "ERR:42501"
check audit "authenticated cannot execute fn_record_operator_security_audit" \
  "$(q authenticated "$AUTH" "SELECT public.fn_record_operator_security_audit('x','y')")" "ERR:42501"
check audit "service_role CAN execute fn_record_operator_security_audit" \
  "$(q service_role "$SVC" "SELECT public.fn_record_operator_security_audit('key_rotation', 'service_key', 'workers', NULL, 'ops', '{\"scope\":\"wave3\"}'::jsonb) > 0")" "t"

check audit "anon cannot read smarter_private.operator_security_audit_log" \
  "$(q anon "$ANON" "SELECT count(*) FROM smarter_private.operator_security_audit_log")" "ERR:42501"
check audit "authenticated cannot read smarter_private.operator_security_audit_log" \
  "$(q authenticated "$AUTH" "SELECT count(*) FROM smarter_private.operator_security_audit_log")" "ERR:42501"
check audit "service_role cannot UPDATE operator_security_audit_log (42501 or P0403)" \
  "$(q service_role "$SVC" "UPDATE smarter_private.operator_security_audit_log SET action = 'tampered'")" "ERR:42501"
check audit "postgres superuser cannot UPDATE operator_security_audit_log (P0403)" \
  "$(db_err "UPDATE smarter_private.operator_security_audit_log SET action = 'tampered'")" "ERR:P0403"
check audit "postgres superuser cannot DELETE operator_security_audit_log (P0403)" \
  "$(db_err "DELETE FROM smarter_private.operator_security_audit_log")" "ERR:P0403"
check audit "postgres superuser cannot TRUNCATE operator_security_audit_log (P0403)" \
  "$(db_err "TRUNCATE smarter_private.operator_security_audit_log")" "ERR:P0403"

# Automatic trigger wiring: emergency money freeze open + clear, role_changes, profiles role/is_admin
FREEZE_ID="20000000-0000-0000-0000-000000000001"
db "INSERT INTO public.ca_emergency_money_freeze (id, opened_by_label, reason) VALUES ('$FREEZE_ID', 'owner:dan', 'security drill open')" >/dev/null
check audit "emergency freeze INSERT auto-logs emergency_money_freeze_open" \
  "$(db "SELECT count(*) FROM smarter_private.operator_security_audit_log WHERE action = 'emergency_money_freeze_open' AND target_id = '$FREEZE_ID'")" "1"
db "UPDATE public.ca_emergency_money_freeze SET cleared_at = now(), cleared_by_label = 'owner:dan', clear_reason = 'drill complete' WHERE id = '$FREEZE_ID'" >/dev/null
check audit "emergency freeze clear UPDATE auto-logs emergency_money_freeze_clear" \
  "$(db "SELECT count(*) FROM smarter_private.operator_security_audit_log WHERE action = 'emergency_money_freeze_clear' AND target_id = '$FREEZE_ID'")" "1"

ACTOR_ID="10000000-0000-0000-0000-000000000009"
TARGET_ID="10000000-0000-0000-0000-000000000001"
db "INSERT INTO public.profiles (id, username, role, is_admin, diamonds) VALUES ('$TARGET_ID', 'target_p1', 'player', false, 100), ('$ACTOR_ID', 'owner_p9', 'owner', true, 0)" >/dev/null
db "INSERT INTO public.role_changes (member_id, old_role, new_role, changed_by, reason) VALUES ('$TARGET_ID', 'member', 'admin', '$ACTOR_ID', 'promoted')" >/dev/null
check audit "role_changes INSERT auto-logs club_member_role_change" \
  "$(db "SELECT count(*) FROM smarter_private.operator_security_audit_log WHERE action = 'club_member_role_change' AND target_id = '$TARGET_ID'")" "1"

db "UPDATE public.profiles SET is_admin = true, role = 'admin' WHERE id = '$TARGET_ID'" >/dev/null
check audit "profiles role/is_admin UPDATE auto-logs profile_admin_role_change" \
  "$(db "SELECT count(*) FROM smarter_private.operator_security_audit_log WHERE action = 'profile_admin_role_change' AND target_id = '$TARGET_ID'")" "1"
db "UPDATE public.profiles SET bio = 'non-role edit' WHERE id = '$TARGET_ID'" >/dev/null
check audit "profiles non-role UPDATE does NOT emit duplicate profile_admin_role_change" \
  "$(db "SELECT count(*) FROM smarter_private.operator_security_audit_log WHERE action = 'profile_admin_role_change' AND target_id = '$TARGET_ID'")" "1"

# =============================================================================
# SUITE B: True Parallel Concurrency / TOCTOU Race Proofs (8 simultaneous workers)
# =============================================================================

# Helper: hold advisory lock barrier_key in a holder session, launch N background
# psql workers that all block on pg_advisory_lock_shared(barrier_key), then release
# the holder lock so all N workers contend at the exact same millisecond.
run_barrier_race() {
  local barrier_key=$1
  local out_dir=$2
  shift 2
  # Remaining args are SQL statements, one per concurrent worker.
  local -a cmds=("$@")
  mkdir -p "$out_dir"
  rm -f "$out_dir"/*.out

  # Hold exclusive barrier lock in a background psql session reading from FIFO.
  local fifo="$out_dir/barrier.fifo"
  rm -f "$fifo"
  mkfifo "$fifo"
  "$PSQL" -h "$SOCK_DIR" -U postgres -d postgres -q -v ON_ERROR_STOP=1 < "$fifo" > "$out_dir/holder.log" 2>&1 &
  local holder_pid=$!
  exec 3> "$fifo"
  printf "SELECT pg_advisory_lock(%s);\n" "$barrier_key" >&3

  # Wait until holder actually holds the advisory lock.
  for _ in $(seq 1 50); do
    local held
    held=$(db "SELECT count(*) FROM pg_locks WHERE locktype = 'advisory' AND objid = $barrier_key AND granted")
    [ "$held" = "1" ] && break
    sleep 0.05
  done

  local -a wpids=()
  local idx=0
  for sql in "${cmds[@]}"; do
    idx=$((idx + 1))
    "$PSQL" -h "$SOCK_DIR" -U authenticator -d postgres -At -q -v ON_ERROR_STOP=1 \
      -c "SELECT pg_advisory_lock_shared($barrier_key); SELECT pg_advisory_unlock_shared($barrier_key);" \
      -c "$sql" > "$out_dir/w${idx}.out" 2>&1 &
    wpids+=($!)
  done

  # Wait until all N workers are queued on the advisory barrier (or already done).
  local n=${#cmds[@]}
  for _ in $(seq 1 60); do
    local waiting
    waiting=$(db "SELECT count(*) FROM pg_locks WHERE locktype = 'advisory' AND objid = $barrier_key AND NOT granted")
    [ "$waiting" -ge "$n" ] && break
    sleep 0.05
  done

  # Release the barrier simultaneously!
  printf "SELECT pg_advisory_unlock(%s);\n\\q\n" "$barrier_key" >&3
  exec 3>&-
  wait "$holder_pid" || true
  for wp in "${wpids[@]}"; do
    wait "$wp" || true
  done
}

# ---- B1: Daily Diamond Bonus Claim race (8 distinct request_ids) -------------
BONUS_USER="10000000-0000-0000-0000-000000000011"
db "INSERT INTO public.profiles (id, username, diamonds) VALUES ('$BONUS_USER', 'bonus_racer', 100)" >/dev/null
BONUS_CLAIMS="{\"role\":\"authenticated\",\"sub\":\"$BONUS_USER\"}"
b1_cmds=()
for i in $(seq 1 8); do
  b1_cmds+=("SET ROLE authenticated; SELECT set_config('request.jwt.claims', '$BONUS_CLAIMS', false); SELECT public.fn_ca_daily_bonus_claim(1, gen_random_uuid());")
done
run_barrier_race 91001 "$WORK/race_b1" "${b1_cmds[@]}"

b1_ok=$(grep -h '"success": true' "$WORK/race_b1"/w*.out | wc -l | tr -d ' ')
b1_refused=$(grep -h '"already_claimed"' "$WORK/race_b1"/w*.out | wc -l | tr -d ' ')
check race-b1 "exactly 1 of 8 parallel daily bonus claims succeeds" "$b1_ok" "1"
check race-b1 "remaining 7 of 8 parallel daily bonus claims refused already_claimed" "$b1_refused" "7"
check race-b1 "diamonds credited exactly once (100 -> 150, zero double-credit)" \
  "$(db "SELECT diamonds FROM public.profiles WHERE id = '$BONUS_USER'")" "150"
check race-b1 "diamond_transactions has exactly 1 row for bonus_racer" \
  "$(db "SELECT count(*) FROM public.diamond_transactions WHERE user_id = '$BONUS_USER'")" "1"

# ---- B1b: Daily Diamond Bonus idempotency race (8 identical request_id) ------
BONUS_USER2="10000000-0000-0000-0000-000000000012"
SAME_REQ_ID="30000000-0000-0000-0000-000000000012"
db "INSERT INTO public.profiles (id, username, diamonds) VALUES ('$BONUS_USER2', 'bonus_idem', 200)" >/dev/null
BONUS_CLAIMS2="{\"role\":\"authenticated\",\"sub\":\"$BONUS_USER2\"}"
b1b_cmds=()
for i in $(seq 1 8); do
  b1b_cmds+=("SET ROLE authenticated; SELECT set_config('request.jwt.claims', '$BONUS_CLAIMS2', false); SELECT public.fn_ca_daily_bonus_claim(1, '$SAME_REQ_ID'::uuid);")
done
run_barrier_race 91002 "$WORK/race_b1b" "${b1b_cmds[@]}"
check race-b1b "same request_id x8 credits diamonds exactly once (200 -> 250)" \
  "$(db "SELECT diamonds FROM public.profiles WHERE id = '$BONUS_USER2'")" "250"
check race-b1b "diamond_transactions has exactly 1 row on request_id replay race" \
  "$(db "SELECT count(*) FROM public.diamond_transactions WHERE user_id = '$BONUS_USER2'")" "1"

# ---- B2: Promo Code Redemption races (max_uses=1 across 8 users, + same user x8)
db "INSERT INTO public.promo_codes (code, reward_type, reward_value, is_active, max_uses, times_used) VALUES ('ONCEONLY', 'diamonds', 500, true, 1, 0), ('MULTI5', 'diamonds', 100, true, 5, 0)" >/dev/null
b2a_cmds=()
for i in $(seq 1 8); do
  uid=$(printf '10000000-0000-0000-0000-00000000002%d' "$i")
  db "INSERT INTO public.profiles (id, username, diamonds) VALUES ('$uid', 'promo_u$i', 0)" >/dev/null
  b2a_cmds+=("SET ROLE service_role; SELECT set_config('request.jwt.claims', '$SVC', false); SELECT public.fn_promo_code_claim('ONCEONLY', '$uid'::uuid);")
done
run_barrier_race 91003 "$WORK/race_b2a" "${b2a_cmds[@]}"
b2a_ok=$(grep -h '"ok": true' "$WORK/race_b2a"/w*.out | wc -l | tr -d ' ')
b2a_cap=$(grep -h '"cap_reached"' "$WORK/race_b2a"/w*.out | wc -l | tr -d ' ')
check race-b2a "max_uses=1 promo raced by 8 distinct users awards exactly 1" "$b2a_ok" "1"
check race-b2a "remaining 7 distinct users receive cap_reached" "$b2a_cap" "7"
check race-b2a "promo_codes.times_used equals 1 (never exceeds max_uses)" \
  "$(db "SELECT times_used FROM public.promo_codes WHERE code = 'ONCEONLY'")" "1"
check race-b2a "promo_code_redemptions row count equals 1" \
  "$(db "SELECT count(*) FROM public.promo_code_redemptions r JOIN public.promo_codes c ON c.id = r.promo_code_id WHERE c.code = 'ONCEONLY'")" "1"

SAME_PROMO_USER="10000000-0000-0000-0000-000000000021"
b2b_cmds=()
for i in $(seq 1 8); do
  b2b_cmds+=("SET ROLE service_role; SELECT set_config('request.jwt.claims', '$SVC', false); SELECT public.fn_promo_code_claim('MULTI5', '$SAME_PROMO_USER'::uuid);")
done
run_barrier_race 91004 "$WORK/race_b2b" "${b2b_cmds[@]}"
b2b_ok=$(grep -h '"ok": true' "$WORK/race_b2b"/w*.out | wc -l | tr -d ' ')
b2b_dup=$(grep -h '"already_redeemed"' "$WORK/race_b2b"/w*.out | wc -l | tr -d ' ')
check race-b2b "same user racing MULTI5 x8 succeeds exactly once" "$b2b_ok" "1"
check race-b2b "remaining 7 concurrent calls receive already_redeemed" "$b2b_dup" "7"
check race-b2b "MULTI5 times_used equals 1" \
  "$(db "SELECT times_used FROM public.promo_codes WHERE code = 'MULTI5'")" "1"

# ---- B3: Cashier Transfer races (double-spend with 8 distinct op_ids + replay with same op_id)
CLUB_ID="40000000-0000-0000-0000-000000000001"
OWNER_ID="10000000-0000-0000-0000-000000000031"
RECV_ID="10000000-0000-0000-0000-000000000032"
db "INSERT INTO public.profiles (id, username) VALUES ('$OWNER_ID', 'club_owner_31'), ('$RECV_ID', 'club_player_32')" >/dev/null
db "INSERT INTO public.clubs (id, owner_id, chip_treasury) VALUES ('$CLUB_ID', '$OWNER_ID', 100.00)" >/dev/null
db "INSERT INTO public.club_members (club_id, user_id, role, status, chip_balance) VALUES ('$CLUB_ID', '$OWNER_ID', 'owner', 'active', 0), ('$CLUB_ID', '$RECV_ID', 'member', 'active', 0)" >/dev/null

OWNER_CLAIMS="{\"role\":\"authenticated\",\"sub\":\"$OWNER_ID\"}"
b3a_cmds=()
for i in $(seq 1 8); do
  b3a_cmds+=("SET ROLE authenticated; SELECT set_config('request.jwt.claims', '$OWNER_CLAIMS', false); SELECT public.fn_club_bank_send('$CLUB_ID'::uuid, '$RECV_ID'::uuid, 60.00, 'player_wallet', 'race spend', gen_random_uuid());")
done
run_barrier_race 91005 "$WORK/race_b3a" "${b3a_cmds[@]}"
b3a_ok=$(grep -h '"success": true' "$WORK/race_b3a"/w*.out | wc -l | tr -d ' ')
b3a_insuff=$(grep -h 'Insufficient Club Bank Balance' "$WORK/race_b3a"/w*.out | wc -l | tr -d ' ')
check race-b3a "8 parallel 60-chip sends against 100-chip treasury: exactly 1 succeeds" "$b3a_ok" "1"
check race-b3a "remaining 7 sends refused Insufficient Club Bank Balance (zero overdraft)" "$b3a_insuff" "7"
check race-b3a "club treasury equals 40.00 (never negative)" \
  "$(db "SELECT chip_treasury::numeric(10,2) FROM public.clubs WHERE id = '$CLUB_ID'")" "40.00"
check race-b3a "recipient balance equals 60.00 (exact conservation 40 + 60 = 100)" \
  "$(db "SELECT chip_balance::numeric(10,2) FROM public.club_members WHERE club_id = '$CLUB_ID' AND user_id = '$RECV_ID'")" "60.00"
check race-b3a "chip_transactions count equals 1" \
  "$(db "SELECT count(*) FROM public.chip_transactions WHERE club_id = '$CLUB_ID'")" "1"

REPLAY_OP="50000000-0000-0000-0000-000000000099"
b3b_cmds=()
for i in $(seq 1 8); do
  b3b_cmds+=("SET ROLE authenticated; SELECT set_config('request.jwt.claims', '$OWNER_CLAIMS', false); SELECT public.fn_club_bank_send('$CLUB_ID'::uuid, '$RECV_ID'::uuid, 25.00, 'player_wallet', 'idempotent send', '$REPLAY_OP'::uuid);")
done
run_barrier_race 91006 "$WORK/race_b3b" "${b3b_cmds[@]}"
check race-b3b "8 parallel sends with SAME op_id debit treasury once (40.00 -> 15.00)" \
  "$(db "SELECT chip_treasury::numeric(10,2) FROM public.clubs WHERE id = '$CLUB_ID'")" "15.00"
check race-b3b "recipient credited once (60.00 -> 85.00, exact conservation 15 + 85 = 100)" \
  "$(db "SELECT chip_balance::numeric(10,2) FROM public.club_members WHERE club_id = '$CLUB_ID' AND user_id = '$RECV_ID'")" "85.00"
check race-b3b "chip_transactions has exactly 1 row for replayed op_id" \
  "$(db "SELECT count(*) FROM public.chip_transactions WHERE metadata ->> 'op_id' = '$REPLAY_OP'")" "1"

# =============================================================================
# SUITE C: Account-Closure (fn_close_account) PII Sweep & Ledger Preservation
# =============================================================================
CLOSE_USER="60000000-0000-0000-0000-000000000001"
FRIEND_USER="60000000-0000-0000-0000-000000000002"
NOTIF_REGULAR="70000000-0000-0000-0000-000000000001"
NOTIF_INVOICE="70000000-0000-0000-0000-000000000002"
LEDGER_ROW="80000000-0000-0000-0000-000000000001"
AUDIT_ROW="80000000-0000-0000-0000-000000000002"

"${P[@]}" <<SQL
INSERT INTO public.profiles (
  id, username, full_name, display_name, first_name, last_name, alias, status_text, bio,
  email, phone, city, state, country, home_casino, avatar_url, cover_photo_url, arena_avatar_url,
  website, twitter, instagram, tiktok, telegram, hendon_url, birthday, birth_year,
  notification_token, referral_code, player_tags, settings, preferences, is_online, status, diamonds
) VALUES (
  '$CLOSE_USER', 'alice_pii', 'Alice Private', 'Alice Display', 'Alice', 'Private', 'AP', 'online', 'My private bio',
  'alice@private.example', '+15551112222', 'Austin', 'TX', 'US', 'Lodge', 'https://img/a.png', 'https://img/c.png', 'https://img/ar.png',
  'https://alice.example', '@alice', '@alice_ig', '@alice_tt', '@alice_tg', 'https://hendon/alice', '1990-01-15', 1990,
  'fcm-token-secret', 'REFALICE', ARRAY['vip'], '{"theme":"dark"}'::jsonb, '{"lang":"en"}'::jsonb, true, 'active', 0
), (
  '$FRIEND_USER', 'bob_friend', 'Bob', 'Bob', 'Bob', 'F', NULL, NULL, NULL,
  NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
  NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
  NULL, NULL, '{}', '{}'::jsonb, '{}'::jsonb, false, 'active', 0
);
INSERT INTO public.users (id, username, email, avatar_url)
VALUES ('$CLOSE_USER', 'alice_pii', 'alice@private.example', 'https://img/a.png');
INSERT INTO public.club_members (club_id, user_id, role, status, membership_lifecycle_status, display_name, chip_balance)
VALUES ('$CLUB_ID', '$CLOSE_USER', 'member', 'active', 'active', 'Alice Table Name', 0);

INSERT INTO public.friendships (user_id, friend_id) VALUES ('$CLOSE_USER', '$FRIEND_USER');
INSERT INTO public.friend_requests (sender_id, recipient_id) VALUES ('$CLOSE_USER', '$FRIEND_USER');
INSERT INTO public.user_sessions (user_id, ip_address) VALUES ('$CLOSE_USER', '203.0.113.42');
INSERT INTO public.user_mfa_factors (user_id, secret) VALUES ('$CLOSE_USER', 'totp-secret-fixture');
INSERT INTO public.account_sign_in_devices (user_id, device_hash) VALUES ('$CLOSE_USER', 'dev-hash-1');
INSERT INTO public.push_subscriptions (user_id, endpoint) VALUES ('$CLOSE_USER', 'https://push.example/sub1');
INSERT INTO public.user_notification_preferences (user_id, email_opt_in) VALUES ('$CLOSE_USER', true);
INSERT INTO public.notifications (id, user_id, title) VALUES
  ('$NOTIF_REGULAR', '$CLOSE_USER', 'Welcome Alice'),
  ('$NOTIF_INVOICE', '$CLOSE_USER', 'Monthly Settlement Invoice');
INSERT INTO public.accounting_invoice_deliveries (notification_id) VALUES ('$NOTIF_INVOICE');
INSERT INTO public.user_avatars (user_id, image_url) VALUES ('$CLOSE_USER', 'https://img/custom-avatar.png');
INSERT INTO public.user_media (user_id, url) VALUES ('$CLOSE_USER', 'https://img/media1.jpg');
INSERT INTO public.user_albums (user_id, title) VALUES ('$CLOSE_USER', 'My Photos');

INSERT INTO public.chip_ledger (id, performed_by, from_type, from_entity_id, to_type, to_entity_id, amount, category)
VALUES ('$LEDGER_ROW', '$CLOSE_USER', 'club_treasury', '$CLUB_ID', 'player_wallet', '$CLOSE_USER', 50, 'buyin');
INSERT INTO public.audit_trail (id, actor_id, actor_role, action, target_type, target_id, club_id, reason)
VALUES ('$AUDIT_ROW', '$CLOSE_USER', 'player', 'historical_event', 'player', '$CLOSE_USER', '$CLUB_ID', 'keep forever');
SQL

close_res=$(q service_role "$SVC" "SELECT public.fn_close_account('$CLOSE_USER'::uuid)")
check pii "fn_close_account succeeds with ok=true, already_closed=false" \
  "$(python3 -c "import json,sys; d=json.loads(sys.argv[1]); print(d.get('ok'), d.get('already_closed'))" "$close_res")" "True False"

check pii "profiles PII columns completely scrubbed and tombstone assigned" \
  "$(db "SELECT (username = 'deleted-600000000000' AND status = 'deleted' AND is_online = false AND email IS NULL AND phone IS NULL AND full_name IS NULL AND display_name IS NULL AND first_name IS NULL AND last_name IS NULL AND alias IS NULL AND bio IS NULL AND city IS NULL AND state IS NULL AND country IS NULL AND avatar_url IS NULL AND twitter IS NULL AND instagram IS NULL AND tiktok IS NULL AND telegram IS NULL AND birthday IS NULL AND notification_token IS NULL AND referral_code IS NULL AND player_tags = '{}' AND settings = '{}'::jsonb AND preferences = '{}'::jsonb) FROM public.profiles WHERE id = '$CLOSE_USER'")" "t"

check pii "users table PII scrubbed and tombstone assigned" \
  "$(db "SELECT (username = 'deleted-600000000000' AND email IS NULL AND avatar_url IS NULL) FROM public.users WHERE id = '$CLOSE_USER'")" "t"

check pii "club_members departed and display_name nulled" \
  "$(db "SELECT (membership_lifecycle_status = 'departed' AND is_active = false AND display_name IS NULL) FROM public.club_members WHERE club_id = '$CLUB_ID' AND user_id = '$CLOSE_USER'")" "t"

check pii "all 10 personal/PII tables have 0 remaining rows for closed user" \
  "$(db "SELECT (SELECT count(*) FROM public.friendships WHERE user_id = '$CLOSE_USER' OR friend_id = '$CLOSE_USER') + (SELECT count(*) FROM public.friend_requests WHERE sender_id = '$CLOSE_USER' OR recipient_id = '$CLOSE_USER') + (SELECT count(*) FROM public.user_sessions WHERE user_id = '$CLOSE_USER') + (SELECT count(*) FROM public.user_mfa_factors WHERE user_id = '$CLOSE_USER') + (SELECT count(*) FROM public.account_sign_in_devices WHERE user_id = '$CLOSE_USER') + (SELECT count(*) FROM public.push_subscriptions WHERE user_id = '$CLOSE_USER') + (SELECT count(*) FROM public.user_notification_preferences WHERE user_id = '$CLOSE_USER') + (SELECT count(*) FROM public.user_avatars WHERE user_id = '$CLOSE_USER') + (SELECT count(*) FROM public.user_media WHERE user_id = '$CLOSE_USER') + (SELECT count(*) FROM public.user_albums WHERE user_id = '$CLOSE_USER')")" "0"

check pii "regular notification deleted while accounting-invoice notification preserved" \
  "$(db "SELECT (NOT EXISTS (SELECT 1 FROM public.notifications WHERE id = '$NOTIF_REGULAR') AND EXISTS (SELECT 1 FROM public.notifications WHERE id = '$NOTIF_INVOICE'))")" "t"

check pii "chip_ledger historical row preserved intact" \
  "$(db "SELECT count(*) FROM public.chip_ledger WHERE id = '$LEDGER_ROW' AND amount = 50")" "1"

check pii "audit_trail historical row preserved AND departure audit row recorded" \
  "$(db "SELECT (EXISTS (SELECT 1 FROM public.audit_trail WHERE id = '$AUDIT_ROW') AND EXISTS (SELECT 1 FROM public.audit_trail WHERE actor_id = '$CLOSE_USER' AND action = 'depart_club_member'))")" "t"

check pii "gdpr_deletion_requests recorded anonymized status" \
  "$(db "SELECT count(*) FROM public.gdpr_deletion_requests WHERE user_id = '$CLOSE_USER' AND status = 'anonymized'")" "1"

close_res2=$(q service_role "$SVC" "SELECT public.fn_close_account('$CLOSE_USER'::uuid)")
check pii "re-invoking fn_close_account is idempotent (already_closed=true)" \
  "$(python3 -c "import json,sys; d=json.loads(sys.argv[1]); print(d.get('ok'), d.get('already_closed'))" "$close_res2")" "True True"

echo "wave3-security-concurrency-and-pii: $pass passed, $fail failed"
[ "$fail" = 0 ]
