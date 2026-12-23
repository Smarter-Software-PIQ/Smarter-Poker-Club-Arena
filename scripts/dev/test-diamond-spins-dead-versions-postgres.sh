#!/usr/bin/env bash
# Rehearses the Diamond Spins dead-version migrations on a private
# PostgreSQL cluster: the happy path, and every refusal the preimage guards
# promise (docs/audits/2026-12-22-diamond-spins-dead-versions.md).
#
#   bash scripts/dev/test-diamond-spins-dead-versions-postgres.sh
#
# Needs initdb, pg_ctl and psql (PostgreSQL 17, production's major version) on
# PATH. Writes only under ${TMPDIR:-/tmp}/ds-dead-versions-pg.<pid> and removes
# it. Touches no shared database.
set -euo pipefail
# macOS: without a valid locale the postmaster refuses to start.
export LC_ALL="${LC_ALL:-en_US.UTF-8}"
ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
FUNCTIONS="$ROOT/supabase/migrations/20261223021748_diamond_spins_dead_versions_are_dropped.sql"
# The table file arrives in a later pull request (a table is dropped only once
# no serving client reads it); it is rehearsed here when it is present.
TABLE=$(ls "$ROOT"/supabase/migrations/*_the_lucky_wheel_spin_counter_table_is_dropped.sql 2>/dev/null | tail -1 || true)
BOOT="$ROOT/tests/fixtures/diamond-spins-dead-versions/bootstrap.sql"
WORK="${TMPDIR:-/tmp}/ds-dead-versions-pg.$$"
mkdir -p "$WORK"
cleanup() { pg_ctl -D "$WORK/data" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT

initdb -D "$WORK/data" -U postgres -A trust --no-sync >/dev/null
# Loopback on a private port: a socket path under a long TMPDIR exceeds the
# operating system's limit for socket names.
PORT=$((20000 + RANDOM % 20000))
pg_ctl -D "$WORK/data" -l "$WORK/postgres.log" -o "-c listen_addresses=127.0.0.1 -c port=$PORT -c unix_socket_directories='' -c fsync=off" -w start >/dev/null
PSQL=(psql -X -q -v ON_ERROR_STOP=1 -h 127.0.0.1 -p "$PORT" -U postgres)

# The latest declaration of each dropped function, from the migration corpus.
python3 - "$ROOT" > "$WORK/declared.sql" <<'PY'
import os, re, sys
root = sys.argv[1]
d = os.path.join(root, 'supabase', 'migrations')
want = ['fn_wheel_v2_model', 'fn_wheel_v2_segments', 'claim_lucky_wheel_spin']
latest = {}
for f in sorted(os.listdir(d)):
    if not f.endswith('.sql') or f >= '20261223021748':
        continue
    s = open(os.path.join(d, f), encoding='utf-8', errors='replace').read()
    for n in want:
        for m in re.finditer(r'CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+public\.' + n + r'\s*\(', s):
            tag = re.search(r'\$[A-Za-z_]*\$', s[m.start():])
            start = m.start() + tag.start()
            end = s.index(tag.group(0), start + len(tag.group(0))) + len(tag.group(0))
            latest[n] = s[m.start():end] + ';\n'
for n in want:
    if n not in latest:
        sys.exit('no migration declares ' + n)
    print(latest[n])
PY

fresh() {
  "${PSQL[@]}" -d postgres -c "DROP DATABASE IF EXISTS rehearsal" -c "CREATE DATABASE rehearsal"
  "${PSQL[@]}" -d rehearsal -f "$BOOT" -f "$WORK/declared.sql"
}
expect_refusal() { # label, expected message fragment, file
  local out
  if out=$("${PSQL[@]}" -d rehearsal -f "$3" 2>&1); then
    echo "FAIL: $1 was applied but must be refused"; exit 1
  fi
  if ! grep -qF "$2" <<<"$out"; then
    echo "FAIL: $1 refused for another reason:"; echo "$out" | tail -5; exit 1
  fi
  echo "ok   refused: $1"
}
count() { "${PSQL[@]}" -d rehearsal -Atc "$1"; }
functions_present() { count "SELECT count(*) FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname IN ('fn_wheel_v2_model','fn_wheel_v2_segments','claim_lucky_wheel_spin')"; }

# 1. The happy path: both files apply, the dead objects are gone, the doors stay.
fresh
"${PSQL[@]}" -d rehearsal -f "$FUNCTIONS"
[ "$(functions_present)" = 0 ] || { echo "FAIL: a dropped function survived"; exit 1; }
if [ -n "$TABLE" ]; then
  "${PSQL[@]}" -d rehearsal -f "$TABLE"
  [ "$(count "SELECT to_regclass('public.user_lucky_wheel_spins') IS NULL")" = t ] || { echo "FAIL: the table survived"; exit 1; }
  [ "$(count "SELECT count(*) FROM pg_trigger WHERE tgrelid='public.profiles'::regclass")" = 0 ] || { echo "FAIL: a foreign-key trigger stayed on profiles"; exit 1; }
fi
[ "$(count "SELECT bool_and((public.fn_wheel_spin_result(s)->>'ok')::boolean) FROM public.wheel_spins s")" = t ] || { echo "FAIL: a wheel spin no longer replays"; exit 1; }
echo "ok   applied: the three functions are dropped${TABLE:+ and the table with them}, every stored version replays"

# 2. A caller appeared.
fresh
"${PSQL[@]}" -d rehearsal -c "CREATE FUNCTION public.fn_new_reader() RETURNS jsonb LANGUAGE plpgsql AS \$f\$ BEGIN RETURN public.fn_wheel_v2_segments(100, 100, false); END \$f\$"
expect_refusal "a caller appeared" "a caller appeared" "$FUNCTIONS"
[ "$(functions_present)" = 3 ] || { echo "FAIL: a refusal dropped something"; exit 1; }

# 3. A dependent round appeared.
fresh
"${PSQL[@]}" -d rehearsal -c "INSERT INTO public.wheel_spins (segment_version, receipt_v2) VALUES (2, '{\"ok\":true,\"contract_version\":2}')"
expect_refusal "a round sealed under contract 2" "sealed under contract 2" "$FUNCTIONS"

# 4. A browser role was granted the door.
fresh
"${PSQL[@]}" -d rehearsal -c "GRANT EXECUTE ON FUNCTION public.claim_lucky_wheel_spin(uuid) TO authenticated"
expect_refusal "a browser role holds EXECUTE" "a browser role holds EXECUTE" "$FUNCTIONS"

# 5. The body is not the one that was read.
fresh
"${PSQL[@]}" -d rehearsal -c "CREATE OR REPLACE FUNCTION public.fn_wheel_v2_model() RETURNS TABLE(ord smallint, label text, kind text, game text, multiplier numeric, weight integer) LANGUAGE sql IMMUTABLE SET search_path TO 'public' AS \$f\$ SELECT 1::smallint, 'x'::text, 'chips'::text, NULL::text, 1::numeric, 1 \$f\$"
expect_refusal "a rewritten body" "is not the text read on 2026-12-22" "$FUNCTIONS"

# 6. A stored round stops replaying: everything rolls back.
fresh
"${PSQL[@]}" -d rehearsal -c "INSERT INTO public.wheel_spins (segment_version, receipt_v2, created_at) VALUES (6, '{\"ok\":false,\"contract_version\":6}', clock_timestamp() + interval '1 hour')"
expect_refusal "a round that no longer replays" "no longer replays through its door" "$FUNCTIONS"
[ "$(functions_present)" = 3 ] || { echo "FAIL: the failed replay did not roll the drops back"; exit 1; }

# 7. The Lucky Wheel recorded a spin.
fresh
"${PSQL[@]}" -d rehearsal -c "INSERT INTO public.profiles VALUES ('00000000-0000-4000-8000-000000000001')" -c "INSERT INTO public.user_lucky_wheel_spins (user_id) VALUES ('00000000-0000-4000-8000-000000000001')"
expect_refusal "a recorded lucky spin" "its door is dropped only while it is empty" "$FUNCTIONS"

# 8. A stored first-wheel spin lost the row its label is read from.
fresh
"${PSQL[@]}" -d rehearsal -c "INSERT INTO public.wheel_spins (segment_version, outcome_ord, receipt_v2) VALUES (1, 7, NULL)"
expect_refusal "a first-wheel spin without its label row" "has no wheel_segments row for its label" "$FUNCTIONS"

# 9. A schema-only copy of production holds no rounds at all (the pull-request
#    gate installs on one): the file applies, and its data assertions hold
#    with nothing to read.
fresh
"${PSQL[@]}" -d rehearsal -c "TRUNCATE public.wheel_spins, public.crash_rounds, public.diamond_choice_rounds, public.plinko_drops, public.wheel_segments, public.diamond_wheel_release"
"${PSQL[@]}" -d rehearsal -f "$FUNCTIONS"
[ "$(functions_present)" = 0 ] || { echo "FAIL: the file did not apply on an empty schema"; exit 1; }
echo "ok   applied: on a schema with no stored rounds"

# 10. The table file, when present, refuses while a function still names the
#    table and when a row exists.
REFUSALS=7
if [ -n "$TABLE" ]; then
  fresh
  expect_refusal "the table before its writer" "a function names user_lucky_wheel_spins" "$TABLE"
  "${PSQL[@]}" -d rehearsal -f "$FUNCTIONS"
  "${PSQL[@]}" -d rehearsal -c "INSERT INTO public.profiles VALUES ('00000000-0000-4000-8000-000000000002')" -c "INSERT INTO public.user_lucky_wheel_spins (user_id) VALUES ('00000000-0000-4000-8000-000000000002')"
  expect_refusal "a row in the table" "it is dropped only when empty" "$TABLE"
  [ "$(count "SELECT to_regclass('public.user_lucky_wheel_spins') IS NOT NULL")" = t ] || { echo "FAIL: a refusal dropped the table"; exit 1; }
  REFUSALS=9
fi

echo "DIAMOND SPINS DEAD VERSIONS REHEARSAL PASSED: 2 applications and $REFUSALS refusals"
