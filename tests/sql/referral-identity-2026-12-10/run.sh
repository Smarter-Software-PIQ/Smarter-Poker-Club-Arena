#!/usr/bin/env bash
# Native proof of 20261211034146 (security lane W3-C, 2026-12-10): production's
# redeem_referral_code, from the schema capture, against a real PostgreSQL,
# before and after the migration.
#
#   PG_BIN=/usr/lib/postgresql/17/bin bash tests/sql/referral-identity-2026-12-10/run.sh
#
# Cases: a first redemption pays; a second account on the same verified phone,
# a second account on the same device, an account on the code owner's own
# phone, and an account with no verified phone are each refused after the
# fix (and paid before it); two accounts redeeming a max_uses=1 code at the
# same moment pay once after the fix (twice before). A refused attempt leaves
# no identity claim behind. Exit 0 only when every case passes after the fix
# and each identity/race case failed before it.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd); ROOT=$(cd "$HERE/../../.." && pwd)
PG_BIN=${PG_BIN:-/usr/lib/postgresql/17/bin}
WORK=$(mktemp -d /tmp/referral-identity-1210.XXXXXX); chmod 755 "$WORK"
AS=(); if [ "$(id -u)" = 0 ]; then chown postgres "$WORK"; AS=(runuser -u postgres --); fi
cleanup() { "${AS[@]}" "$PG_BIN/pg_ctl" -D "$WORK/data" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT
"${AS[@]}" "$PG_BIN/initdb" -D "$WORK/data" -A trust -U postgres >/dev/null
"${AS[@]}" "$PG_BIN/pg_ctl" -D "$WORK/data" -o "-c listen_addresses='' -k $WORK -c fsync=off" -l "$WORK/log.txt" -w start >/dev/null
P=(psql -h "$WORK" -U postgres -d postgres -v ON_ERROR_STOP=1 -q)
A=(psql -h "$WORK" -U authenticator -d postgres -v ON_ERROR_STOP=1 -q -At)
MIG="$ROOT/supabase/migrations/20261211034146_a_referral_reward_is_paid_once_per_verified_phone_and_device.sql"
SIG="public.redeem_referral_code(uuid,text)"

"${P[@]}" -f "$HERE/fixture.sql"
python3 -I "$ROOT/tests/sql/access-rules-2026-12-08/tools/extract_fn.py" "$ROOT/supabase/bootstrap/pokeriq-20261203.sql" \
  redeem_referral_code > "$WORK/prod_fn.sql"
"${P[@]}" -f "$WORK/prod_fn.sql"
"${P[@]}" -c "REVOKE ALL ON FUNCTION $SIG FROM PUBLIC" -c "GRANT EXECUTE ON FUNCTION $SIG TO authenticated, service_role"
echo "capture md5: $("${P[@]}" -Atc "SELECT md5(pg_get_functiondef('$SIG'::regprocedure))")"
"${P[@]}" -c "CREATE TABLE public._snap AS SELECT * FROM public.referral_codes"

as_user() { echo "SET ROLE authenticated; SELECT set_config('request.jwt.claims', '{\"role\":\"authenticated\",\"sub\":\"$1\"}', false);"; }
redeem() { "${A[@]}" -c "$(as_user "$1")" -c "SELECT coalesce(r->>'error_code', r->>'error', 'paid') FROM public.redeem_referral_code('$1', '$2') r" | tail -1; }
R() { printf '00000000-0000-0000-0000-0000000000%s' "$1"; }
RESET="DELETE FROM public.referral_redemptions; DELETE FROM public.diamond_credits;
  UPDATE public.referral_codes c SET uses = s.uses FROM public._snap s WHERE s.id = c.id;
  DO \$r\$ BEGIN IF to_regclass('public.ca_referral_reward_identity_claims') IS NOT NULL THEN
    DELETE FROM public.ca_referral_reward_identity_claims; END IF; END \$r\$;"
FAILS_BEFORE=0; FAILS_AFTER=0; MUST_FAIL_BEFORE=0
check() { # phase name got want must_fail_before
  if [ "$3" = "$4" ]; then echo "  PASS [$1] $2 ($3)"; else
    echo "  FAIL [$1] $2: got $3, want $4"
    if [ "$1" = before ]; then FAILS_BEFORE=$((FAILS_BEFORE+1)); [ "${5:-0}" = 1 ] && MUST_FAIL_BEFORE=$((MUST_FAIL_BEFORE+1)); else FAILS_AFTER=$((FAILS_AFTER+1)); fi
  fi
}

cases() {
  local phase=$1 got
  "${P[@]}" -c "$RESET"
  check "$phase" "a first redemption pays" "$(redeem "$(R 01)" OWNER)" paid
  check "$phase" "a second account on the same verified phone is refused" "$(redeem "$(R 02)" OWNER)" referral_identity_used 1
  check "$phase" "a second account on the same device is refused" "$(redeem "$(R 03)" OWNER)" referral_identity_used 1
  check "$phase" "an account on the code owner's phone is refused" "$(redeem "$(R 04)" OWNER)" referral_same_identity 1
  check "$phase" "an account with no verified phone is refused" "$(redeem "$(R 05)" OWNER)" referral_phone_required 1
  got=$("${P[@]}" -Atc "SELECT count(*) FROM public.referral_redemptions WHERE code_id = (SELECT id FROM public.referral_codes WHERE code = 'OWNER')")
  check "$phase" "OWNER was redeemed once" "$got" 1 1
  if [ "$phase" = after ]; then
    got=$("${P[@]}" -Atc "SELECT count(*) FROM public.ca_referral_reward_identity_claims WHERE user_id <> '$(R 01)'")
    check "$phase" "a refused attempt leaves no identity claim" "$got" 0
  fi
  # RACE: two different people redeem a max_uses=1 code at the same moment.
  ( "${A[@]}" -c "$(as_user "$(R 06)")" -c "BEGIN" -c "SELECT public.redeem_referral_code('$(R 06)', 'CAP')" \
      -c "SELECT pg_sleep(1.5)" -c "COMMIT" >/dev/null 2>&1 || true ) &
  local pid=$!
  sleep 0.5
  redeem "$(R 07)" CAP >/dev/null 2>&1 || true
  wait "$pid"
  got=$("${P[@]}" -Atc "SELECT (SELECT count(*) FROM public.referral_redemptions r JOIN public.referral_codes c ON c.id = r.code_id WHERE c.code = 'CAP') || '/' || (SELECT uses FROM public.referral_codes WHERE code = 'CAP')")
  check "$phase" "RACE a max_uses=1 code redeemed twice at once pays once (redemptions/uses)" "$got" 1/1 1
}

echo "BEFORE (production's definition):"
cases before
"${P[@]}" -f "$MIG"
echo "after md5: $("${P[@]}" -Atc "SELECT md5(pg_get_functiondef('$SIG'::regprocedure))")"
echo "AFTER (20261211034146):"
cases after
# A second install is refused by the pre-image pin and changes nothing.
if "${P[@]}" -f "$MIG" >/dev/null 2>&1; then echo "  FAIL second install was not refused"; FAILS_AFTER=$((FAILS_AFTER+1)); else echo "  PASS a second install is refused by the pin"; fi

echo "before: $FAILS_BEFORE failing ($MUST_FAIL_BEFORE of 6 expected); after: $FAILS_AFTER failing"
[ "$FAILS_AFTER" = 0 ] && [ "$MUST_FAIL_BEFORE" = 6 ]
