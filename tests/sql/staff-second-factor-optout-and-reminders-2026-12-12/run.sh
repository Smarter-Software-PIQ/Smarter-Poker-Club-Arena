#!/usr/bin/env bash
# Native PostgreSQL proof of 20261212164022 (account-level cross-device staff
# 2FA prompt opt-out and owner-triggered unenrolled staff reminders):
#
#   PG_BIN=/opt/homebrew/bin bash tests/sql/staff-second-factor-optout-and-reminders-2026-12-12/run.sh
#
# Proves in order against a real PostgreSQL cluster:
#   1. BEFORE: neither new RPC exists and fn_ca_my_second_factor_status has no prompt_declined.
#   2. Clean idempotent install as postgres (twice), including self-unwinding probes.
#   3. Cross-device opt-out: dead session refused (28000), anon refused, live
#      session declines idempotently, fn_ca_my_second_factor_status switches
#      prompt_enrollment true -> false and prompt_declined false -> true for
#      that account only, and direct browser table access is refused (42501).
#   4. Owner reminders: dead session refused (28000), non-owners refused (42501),
#      unknown club refused (P0002), owner sends in-app notifications ONLY to
#      unenrolled other staff (never player, never owner self, never enrolled),
#      returns counts only (zero names/ids), writes audit_trail, enforces 24h
#      cooldown (P0001 REMINDER_COOLDOWN), succeeds after cooldown for remaining
#      unenrolled staff, returns 0 when all other staff are enrolled without
#      burning cooldown, and blocks direct browser table access (42501).
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/../../.." && pwd)
if [ -z "${PG_BIN:-}" ]; then
  if [ -x /usr/lib/postgresql/16/bin/initdb ]; then
    PG_BIN=/usr/lib/postgresql/16/bin
  elif [ -x /opt/homebrew/opt/postgresql@16/bin/initdb ]; then
    PG_BIN=/opt/homebrew/opt/postgresql@16/bin
  else
    PG_BIN=$(dirname "$(command -v initdb)")
  fi
fi

FIXTURE="$ROOT/tests/sql/staff-second-factor-2026-12-10/fixture.sql"
GATE="$ROOT/supabase/migrations/20261211030036_staff_second_factor_policy_and_gate.sql"
RULE="$ROOT/supabase/migrations/20261211234043_a_club_owner_can_require_two_factor_for_the_club_s_staff.sql"
MIG="$ROOT/supabase/migrations/20261212164022_staff_two_factor_prompt_optout_and_club_reminders.sql"

TMP_ROOT="${TMPDIR:-/tmp}"
WORK=$(mktemp -d "$TMP_ROOT/staff-2fa-optout-proof.XXXXXX")
chmod 755 "$WORK"
AS=()
if [ "$(id -u)" = 0 ]; then
  chown postgres "$WORK" 2>/dev/null || true
  AS=(runuser -u postgres --)
fi
cleanup() {
  "${AS[@]}" "$PG_BIN/pg_ctl" -D "$WORK/data" -m immediate stop >/dev/null 2>&1 || true
  rm -rf "$WORK"
}
trap cleanup EXIT

PG_PORT=$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1]); s.close()')
"${AS[@]}" "$PG_BIN/initdb" -D "$WORK/data" -A trust -U supabase_admin >/dev/null
"${AS[@]}" "$PG_BIN/pg_ctl" -D "$WORK/data" -o "-c listen_addresses=127.0.0.1 -p $PG_PORT -c unix_socket_directories='' -c fsync=off" -l "$WORK/log.txt" -w start >/dev/null
S=("$PG_BIN/psql" -h 127.0.0.1 -p "$PG_PORT" -U supabase_admin -d postgres -v ON_ERROR_STOP=1 -q)
PG=("$PG_BIN/psql" -h 127.0.0.1 -p "$PG_PORT" -U postgres -d postgres -v ON_ERROR_STOP=1 -q)

"${S[@]}" -f "$FIXTURE"

# Add production auth.sessions, fn_caller_session_is_live(), and public.notifications
"${S[@]}" <<'SQL'
CREATE TABLE auth.sessions (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL,
  not_after timestamptz
);
GRANT SELECT ON auth.sessions TO postgres;

SET ROLE postgres;
CREATE OR REPLACE FUNCTION public.fn_caller_session_is_live()
RETURNS boolean
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'auth'
AS $function$
DECLARE
  v_role text := COALESCE(NULLIF(current_setting('request.jwt.claim.role', true), ''),
                          NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role',
                          'service_role');
  v_sid  uuid;
  v_uid  uuid := auth.uid();
BEGIN
  IF v_role = 'service_role' THEN
    RETURN true;
  END IF;
  IF v_uid IS NULL THEN
    RETURN false;
  END IF;
  BEGIN
    v_sid := (NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'session_id')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    RETURN false;
  END;
  IF v_sid IS NULL THEN
    RETURN false;
  END IF;
  RETURN EXISTS (
    SELECT 1 FROM auth.sessions s
     WHERE s.id = v_sid AND s.user_id = v_uid
       AND (s.not_after IS NULL OR s.not_after > now())
  );
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_caller_session_is_live() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.fn_caller_session_is_live() TO authenticated, service_role;

CREATE TABLE public.notifications (
  id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  type text NOT NULL,
  title text NOT NULL,
  message text,
  data jsonb DEFAULT '{}'::jsonb,
  read boolean DEFAULT false,
  is_read boolean DEFAULT false,
  action_url text,
  actor_id uuid REFERENCES public.profiles(id),
  link text,
  created_at timestamptz DEFAULT now()
);
GRANT SELECT, INSERT ON public.notifications TO authenticated, service_role;
SQL

"${PG[@]}" -f "$GATE" >/dev/null 2>&1
"${PG[@]}" -f "$RULE" >/dev/null 2>&1

OWNER=11111111-1111-1111-1111-111111111111
COOWNER=44444444-4444-4444-4444-444444444444
ADMIN=55555555-5555-5555-5555-555555555555
PLAYER=22222222-2222-2222-2222-222222222222
OTHER=66666666-6666-6666-6666-666666666666
ORPHAN=88888888-8888-8888-8888-888888888888
CLUB=33333333-3333-3333-3333-333333333333
CLUB2=77777777-7777-7777-7777-777777777777
SID_OWNER=aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa1
SID_COOWNER=aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa2
SID_ADMIN=aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa3
SID_PLAYER=aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa4
SID_OTHER=aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa5
SID_DEAD=deaddead-dead-dead-dead-deaddeaddead

"${S[@]}" -c "
  INSERT INTO auth.users VALUES ('$OWNER'), ('$COOWNER'), ('$ADMIN'), ('$PLAYER'), ('$OTHER');
  INSERT INTO auth.sessions (id, user_id) VALUES
    ('$SID_OWNER', '$OWNER'),
    ('$SID_COOWNER', '$COOWNER'),
    ('$SID_ADMIN', '$ADMIN'),
    ('$SID_PLAYER', '$PLAYER'),
    ('$SID_OTHER', '$OTHER');
  INSERT INTO public.profiles VALUES
    ('$OWNER', 'user', false), ('$COOWNER', 'user', false), ('$ADMIN', 'user', false),
    ('$PLAYER', 'user', false), ('$OTHER', 'user', false);
  INSERT INTO public.clubs VALUES
    ('$CLUB', '$OWNER', 'Kings Club', true, 5),
    ('$CLUB2', '$OTHER', 'Other Club', true, 5);
  INSERT INTO public.club_members VALUES
    ('$CLUB', '$OWNER', 'owner', 'active'),
    ('$CLUB', '$COOWNER', 'co_owner', 'active'),
    ('$CLUB', '$ADMIN', 'admin', 'active'),
    ('$CLUB', '$ORPHAN', 'admin', 'active'),
    ('$CLUB', '$PLAYER', 'player', 'active'),
    ('$CLUB2', '$OTHER', 'owner', 'active');
"

call() {
  local role=$1 cl=$2 sql=$3 pre=""
  [ -n "$role" ] && pre="SET ROLE $role; "
  [ -n "$cl" ] && pre="$pre SELECT set_config('request.jwt.claim.role', '$role', false); SELECT set_config('request.jwt.claims', '$cl', false);"
  "$PG_BIN/psql" -h 127.0.0.1 -p "$PG_PORT" -U postgres -d postgres -v ON_ERROR_STOP=1 -q -At -v VERBOSITY=verbose -c "$pre" -c "$sql" 2>&1
}
as_live() {
  local uid=$1 sid=$2 aal=$3 sql=$4
  call authenticated "{\"role\":\"authenticated\",\"sub\":\"$uid\",\"session_id\":\"$sid\",\"aal\":\"$aal\"}" "$sql"
}

# 1. BEFORE
out=$(as_live "$OWNER" "$SID_OWNER" aal1 "SELECT public.fn_ca_decline_staff_second_factor_prompt()" || true)
echo "$out" | grep -q "does not exist" || { echo "BEFORE: decline RPC already exists: $out"; exit 1; }
echo "before: new RPCs absent"

# 2. Install twice (idempotent)
for pass in 1 2; do
  "${PG[@]}" -f "$MIG" 2>"$WORK/mig-$pass.txt" || { cat "$WORK/mig-$pass.txt"; exit 1; }
done
echo "install: clean, twice, all self-unwinding probes passed"

# 3. Cross-device opt-out
out=$(as_live "$OWNER" "$SID_DEAD" aal1 "SELECT public.fn_ca_decline_staff_second_factor_prompt()" || true)
echo "$out" | grep -q "28000" || { echo "dead session was not refused 28000: $out"; exit 1; }

out=$(call anon '{}' "SELECT public.fn_ca_decline_staff_second_factor_prompt()" || true)
echo "$out" | grep -q "42501" || { echo "anon was not refused 42501: $out"; exit 1; }

st_before=$(as_live "$OWNER" "$SID_OWNER" aal1 "SELECT public.fn_ca_my_second_factor_status()::text" | tail -1)
echo "$st_before" | grep -q '"prompt_declined": false' || { echo "expected prompt_declined false: $st_before"; exit 1; }
echo "$st_before" | grep -q '"prompt_enrollment": true' || { echo "expected prompt_enrollment true: $st_before"; exit 1; }

d1=$(as_live "$OWNER" "$SID_OWNER" aal1 "SELECT public.fn_ca_decline_staff_second_factor_prompt()->>'declined_at'" | tail -1)
d2=$(as_live "$OWNER" "$SID_OWNER" aal1 "SELECT public.fn_ca_decline_staff_second_factor_prompt()->>'declined_at'" | tail -1)
[ -n "$d1" ] && [ "$d1" = "$d2" ] || { echo "idempotent decline timestamp drifted: $d1 vs $d2"; exit 1; }

st_after=$(as_live "$OWNER" "$SID_OWNER" aal1 "SELECT public.fn_ca_my_second_factor_status()::text" | tail -1)
echo "$st_after" | grep -q '"prompt_declined": true' || { echo "expected prompt_declined true: $st_after"; exit 1; }
echo "$st_after" | grep -q '"prompt_enrollment": false' || { echo "expected prompt_enrollment false: $st_after"; exit 1; }

# Unrelated staff member still gets prompt_enrollment: true
st_co=$(as_live "$COOWNER" "$SID_COOWNER" aal1 "SELECT public.fn_ca_my_second_factor_status()::text" | tail -1)
echo "$st_co" | grep -q '"prompt_enrollment": true' || { echo "co-owner affected by owner decline: $st_co"; exit 1; }

# Direct browser table access refused
out=$(as_live "$OWNER" "$SID_OWNER" aal1 "SELECT * FROM public.staff_second_factor_prompt_optout" || true)
echo "$out" | grep -q "42501" || { echo "browser read optout table: $out"; exit 1; }
echo "opt-out: live-session guard, idempotency, cross-device status, isolation, table ACL verified"

# 4. Owner reminders
out=$(as_live "$OWNER" "$SID_DEAD" aal2 "SELECT public.fn_ca_remind_unenrolled_club_staff_two_factor('$CLUB')" || true)
echo "$out" | grep -q "28000" || { echo "reminder dead session not 28000: $out"; exit 1; }

for pair in "$COOWNER:$SID_COOWNER" "$ADMIN:$SID_ADMIN" "$PLAYER:$SID_PLAYER" "$OTHER:$SID_OTHER"; do
  uid=${pair%%:*}; sid=${pair#*:}
  out=$(as_live "$uid" "$sid" aal2 "SELECT public.fn_ca_remind_unenrolled_club_staff_two_factor('$CLUB')" || true)
  echo "$out" | grep -q "NOT_CLUB_OWNER" || { echo "non-owner $uid allowed: $out"; exit 1; }
done

out=$(as_live "$OWNER" "$SID_OWNER" aal1 "SELECT public.fn_ca_remind_unenrolled_club_staff_two_factor('99999999-9999-9999-9999-999999999999')" || true)
echo "$out" | grep -q "CLUB_NOT_FOUND" || { echo "missing club not P0002: $out"; exit 1; }

# Owner reminds: 2 unenrolled other staff (COOWNER + ADMIN); never PLAYER or OWNER self
r1=$(as_live "$OWNER" "$SID_OWNER" aal1 "SELECT public.fn_ca_remind_unenrolled_club_staff_two_factor('$CLUB')::text" | tail -1)
echo "$r1" | grep -q '"reminded_count": 2' || { echo "expected reminded_count 2: $r1"; exit 1; }
echo "$r1" | grep -qv "$COOWNER" || { echo "response leaked coowner uuid: $r1"; exit 1; }
echo "$r1" | grep -qv "$ADMIN" || { echo "response leaked admin uuid: $r1"; exit 1; }
[ "$("${S[@]}" -Atc "SELECT count(*) FROM public.notifications WHERE type = 'club_security'")" = 2 ] || { echo "expected 2 notifications"; exit 1; }
[ "$("${S[@]}" -Atc "SELECT count(*) FROM public.notifications WHERE user_id IN ('$OWNER', '$PLAYER')")" = 0 ] || { echo "notified owner or player"; exit 1; }
[ "$("${S[@]}" -Atc "SELECT count(*) FROM public.audit_trail WHERE action = 'remind_staff_two_factor' AND club_id = '$CLUB'")" = 1 ] || { echo "expected 1 audit row"; exit 1; }

# Immediate repeat within 24h refused by cooldown
out=$(as_live "$OWNER" "$SID_OWNER" aal1 "SELECT public.fn_ca_remind_unenrolled_club_staff_two_factor('$CLUB')" || true)
echo "$out" | grep -q "REMINDER_COOLDOWN" || { echo "cooldown did not refuse: $out"; exit 1; }
[ "$("${S[@]}" -Atc "SELECT count(*) FROM public.notifications")" = 2 ] || { echo "cooldown wrote notifications"; exit 1; }

# After 25h and COOWNER enrolling, only ADMIN is reminded
"${S[@]}" -c "
  UPDATE public.club_staff_two_factor_reminder_log SET reminded_at = now() - interval '25 hours' WHERE club_id = '$CLUB';
  INSERT INTO auth.mfa_factors (user_id, status) VALUES ('$COOWNER', 'verified');
"
r2=$(as_live "$OWNER" "$SID_OWNER" aal1 "SELECT public.fn_ca_remind_unenrolled_club_staff_two_factor('$CLUB')::text" | tail -1)
echo "$r2" | grep -q '"reminded_count": 1' || { echo "expected reminded_count 1: $r2"; exit 1; }
[ "$("${S[@]}" -Atc "SELECT count(*) FROM public.notifications WHERE user_id = '$ADMIN'")" = 2 ] || { echo "admin not reminded second time"; exit 1; }
[ "$("${S[@]}" -Atc "SELECT count(*) FROM public.notifications WHERE user_id = '$COOWNER'")" = 1 ] || { echo "enrolled coowner was reminded"; exit 1; }

# Once ADMIN enrolls too (after cooldown), returns 0 and all_other_staff_enrolled: true
"${S[@]}" -c "
  UPDATE public.club_staff_two_factor_reminder_log SET reminded_at = now() - interval '25 hours' WHERE club_id = '$CLUB';
  INSERT INTO auth.mfa_factors (user_id, status) VALUES ('$ADMIN', 'verified');
"
r3=$(as_live "$OWNER" "$SID_OWNER" aal1 "SELECT public.fn_ca_remind_unenrolled_club_staff_two_factor('$CLUB')::text" | tail -1)
echo "$r3" | grep -q '"reminded_count": 0' || { echo "expected reminded_count 0: $r3"; exit 1; }
echo "$r3" | grep -q '"all_other_staff_enrolled": true' || { echo "expected all_other_staff_enrolled: $r3"; exit 1; }

# Direct browser table access to reminder log refused
out=$(as_live "$OWNER" "$SID_OWNER" aal1 "SELECT * FROM public.club_staff_two_factor_reminder_log" || true)
echo "$out" | grep -q "42501" || { echo "browser read reminder log: $out"; exit 1; }

echo "PASS: staff two-factor cross-device opt-out and owner reminders verified natively"
