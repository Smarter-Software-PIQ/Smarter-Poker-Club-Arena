#!/usr/bin/env bash
# Native proof of the 2026-12-10 access-rule migrations against a real
# PostgreSQL. The scratch database is first brought to production's state for
# the objects involved: the 2026-12-08 fixtures and the two 2026-12-08
# migrations these build on (20261208170409, 20261208170417) are installed,
# then this directory's fixture. Every case then runs BEFORE and AFTER the
# three migrations, installed in merge order, as the browser roles PostgREST
# uses (connected as "authenticator", SET ROLE, JWT claims).
#
#   PG_BIN=/usr/lib/postgresql/16/bin bash tests/sql/access-rules-2026-12-10/run.sh
#
# Exit 0 only when every case passes after the fix. A case named RESTRICTED is
# a caller the fix refuses; the report shows it failing before the fix. Needs
# initdb/pg_ctl/psql and python3. As root it starts the cluster as "postgres".
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd); ROOT=$(cd "$HERE/../../.." && pwd)
BASE="$HERE/../access-rules-2026-12-08"
PG_BIN=${PG_BIN:-/usr/lib/postgresql/16/bin}
WORK=$(mktemp -d /tmp/access-rules-1210-proof.XXXXXX); chmod 755 "$WORK"
AS=(); if [ "$(id -u)" = 0 ]; then chown postgres "$WORK"; AS=(runuser -u postgres --); fi
cleanup() { "${AS[@]}" "$PG_BIN/pg_ctl" -D "$WORK/data" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT
"${AS[@]}" "$PG_BIN/initdb" -D "$WORK/data" -A trust -U postgres >/dev/null
"${AS[@]}" "$PG_BIN/pg_ctl" -D "$WORK/data" -o "-c listen_addresses='' -k $WORK -c fsync=off" -l "$WORK/log.txt" -w start >/dev/null
P=(psql -h "$WORK" -U postgres -v ON_ERROR_STOP=1 -q)
A=(psql -h "$WORK" -U authenticator -v ON_ERROR_STOP=1 -q)
MIG="$ROOT/supabase/migrations"
PRIOR=("$MIG/20261208170409_messenger_commander_and_club_card_writes_check_authority.sql"
       "$MIG/20261208170417_tournament_rosters_and_table_chat_follow_their_parent.sql")
OURS=("$MIG/20261210053025_server_only_helper_predicates_leave_the_browser_roles.sql"
      "$MIG/20261210053032_club_art_checkins_and_table_topics_ask_who_is_calling.sql"
      "$MIG/20261210053038_tournament_children_and_closed_labels_follow_their_tournamen.sql")
HELPERS=(ca_is_reserved_certification_identity check_duplicate_clips fn_are_friends fn_audit_actor_role
  fn_ca_club_actor_role fn_ca_entry_scope_ok fn_ca_is_club_staff fn_cash_rejoin_floor fn_club_role fn_has_club_role
  fn_home_is_approved_member fn_is_agent_ancestor fn_is_agent_of_player fn_resolve_player_club_for_agent sp_theme_asset_is_owned)

# Production's definitions, from the repository's own schema capture.
python3 -I "$BASE/tools/extract_fn.py" "$ROOT/supabase/bootstrap/pokeriq-20261203.sql" \
  fn_caller_is_engine fn_poker_can_read_games fn_is_platform_admin fn_club_scope_ids fn_union_oversees_club \
  fn_is_union_overseer fn_is_service_context fn_role_rank "${HELPERS[@]}" > "$WORK/prod_fns.sql"

"${P[@]}" -d postgres -f "$BASE/base_fixture.sql"   # roles are cluster-wide
"${P[@]}" -d postgres -c "CREATE DATABASE d"
grep -v "^CREATE ROLE\|^GRANT anon, authenticated, service_role TO authenticator" "$BASE/base_fixture.sql" | "${P[@]}" -d d -f -
"${P[@]}" -d d -f "$BASE/helpers.sql"
( echo "SET check_function_bodies = off;"; cat "$WORK/prod_fns.sql" ) | "${P[@]}" -d d -f -
# Production's grants on the helpers, read 2026-12-09: no PUBLIC, authenticated and service_role.
"${P[@]}" -d d -c "REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC" -c "GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO authenticated, service_role" \
  -c "GRANT EXECUTE ON FUNCTION public.fn_caller_is_engine(), public.fn_poker_can_read_games(uuid) TO anon"
missing=$("${P[@]}" -d d -Atc "SELECT string_agg(n, ' ') FROM unnest(string_to_array('${HELPERS[*]}', ' ')) n WHERE NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.proname = n)")
[ -z "$missing" ] || { echo "the schema capture does not define: $missing"; exit 1; }
"${P[@]}" -d d -f "$BASE/m2_fixture.sql"
"${P[@]}" -d d -f "$BASE/m3_fixture.sql"
for f in "${PRIOR[@]}"; do "${P[@]}" -d d -f "$f" 2>/dev/null; done
"${P[@]}" -d d -f "$HERE/fixture.sql"

"${A[@]}" -d d -v phase=before -f "$HERE/cases.sql" >/dev/null
for f in "${OURS[@]}"; do "${P[@]}" -d d -f "$f"; echo "installed: $(basename "$f")"; done
"${A[@]}" -d d -v phase=after -f "$HERE/cases.sql" >/dev/null
# Each migration installs twice without error (DROP POLICY IF EXISTS, CREATE OR REPLACE).
for f in "${OURS[@]}"; do "${P[@]}" -d d -f "$f"; done
"${A[@]}" -d d -v phase=again -f "$HERE/cases.sql" >/dev/null

psql -h "$WORK" -U postgres -d d -c "SELECT b.name, b.got AS before_fix, a.got AS after_fix, CASE WHEN b.ok THEN 'pass' ELSE 'FAIL' END AS before, CASE WHEN a.ok THEN 'pass' ELSE 'FAIL' END AS after FROM t.results a JOIN t.results b USING (name) WHERE a.phase='after' AND b.phase='before' ORDER BY name"
bad=$(psql -h "$WORK" -U postgres -d d -Atc "SELECT count(*) FROM t.results WHERE phase IN ('after', 'again') AND NOT ok")
open=$(psql -h "$WORK" -U postgres -d d -Atc "SELECT count(*) FILTER (WHERE NOT ok) || ' of ' || count(*) FROM t.results WHERE phase='before' AND name LIKE '%RESTRICTED%'")
total=$(psql -h "$WORK" -U postgres -d d -Atc "SELECT count(*) FROM t.results WHERE phase='after'")
echo "cases: $total; failures after the fix (first and second install): $bad; restricted cases that failed before the fix: $open"
echo "verify.sql:"; psql -h "$WORK" -U postgres -d d -f "$HERE/verify.sql"
notok=$(psql -h "$WORK" -U postgres -d d -At -f "$HERE/verify.sql" | grep -c '|f$' || true)
[ "$bad" = 0 ] && [ "$notok" = 0 ]
