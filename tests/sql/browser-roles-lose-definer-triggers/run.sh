#!/usr/bin/env bash
# Native proof of 20261214214228 against a real PostgreSQL 16.
#
#   PG_BIN=/usr/lib/postgresql/16/bin bash tests/sql/browser-roles-lose-definer-triggers/run.sh
#
# The cluster's superuser is supabase_admin and postgres is an ordinary role
# that owns the functions, as on Supabase. It proves, in order:
#   1. BEFORE: authenticated can execute the two fixture trigger functions;
#   2. the file installs as postgres, closes the 2 fixtures that exist and
#      skips the other 18 as absent;
#   3. AFTER: verify.sql reads t on every line (closed to the browser roles,
#      service_role kept, an unlisted definer untouched);
#   4. THE TRIGGERS STILL FIRE for a signed-in caller: an insert as
#      authenticated writes the owner-only award row through the closed
#      AFTER trigger, and an update the closed BEFORE trigger forbids is
#      still refused;
#   5. a second install is a no-op that still passes.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd); ROOT=$(cd "$HERE/../../.." && pwd)
PG_BIN=${PG_BIN:-/usr/lib/postgresql/16/bin}
MIGRATION="$ROOT/supabase/migrations/20261214214228_browser_roles_lose_definer_trigger_functions.sql"
WORK=$(mktemp -d /tmp/definer-trigger-proof.XXXXXX); chmod 755 "$WORK"
AS=(); if [ "$(id -u)" = 0 ]; then chown postgres "$WORK" 2>/dev/null || true; AS=(runuser -u postgres --); fi
cleanup() { "${AS[@]}" "$PG_BIN/pg_ctl" -D "$WORK/data" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT
"${AS[@]}" "$PG_BIN/initdb" -D "$WORK/data" -A trust -U supabase_admin >/dev/null
"${AS[@]}" "$PG_BIN/pg_ctl" -D "$WORK/data" -o "-c listen_addresses='' -k $WORK -c fsync=off" -l "$WORK/log.txt" -w start >/dev/null
S=(psql -h "$WORK" -U supabase_admin -d postgres -v ON_ERROR_STOP=1 -q)
PG=(psql -h "$WORK" -U postgres -d postgres -v ON_ERROR_STOP=1 -q)

"${S[@]}" -f "$HERE/fixture.sql"

before=$("${S[@]}" -Atc "SELECT has_function_privilege('authenticated','public.trgfn_award_follow()','EXECUTE')
  AND has_function_privilege('authenticated','public.zz_closed_period_is_immutable()','EXECUTE')")
[ "$before" = t ] || { echo "BEFORE: fixtures are not open: $before"; exit 1; }
echo "before: fixture trigger functions open to authenticated"

for pass in 1 2; do
  "${PG[@]}" -f "$MIGRATION" 2>"$WORK/notice-$pass.txt" || { cat "$WORK/notice-$pass.txt"; exit 1; }
  grep -q "browser roles closed on 2 definer trigger functions, 18 not present" "$WORK/notice-$pass.txt" \
    || { cat "$WORK/notice-$pass.txt"; echo "unexpected install summary"; exit 1; }
  out=$("${S[@]}" -At -f "$HERE/verify.sql")
  if echo "$out" | grep -qv '^t$'; then echo "$out"; echo "verify.sql read false on pass $pass"; exit 1; fi
  echo "install $pass: verify.sql $(echo "$out" | wc -l | tr -d ' ') lines true"
done

# The closed triggers still fire for a signed-in caller.
"${PG[@]}" -c "SET ROLE authenticated; INSERT INTO public.follows (who) VALUES ('alice'), ('closed');"
awards=$("${S[@]}" -Atc "SELECT count(*) FROM public.follow_awards")
[ "$awards" = 2 ] || { echo "AFTER trigger did not fire for authenticated: $awards award rows"; exit 1; }
echo "after: an authenticated insert fired the closed AFTER trigger ($awards award rows)"
if "${PG[@]}" -c "SET ROLE authenticated; UPDATE public.follows SET who = 'x' WHERE who = 'closed';" 2>"$WORK/upd.txt"; then
  echo "BEFORE trigger did not refuse the update"; exit 1
fi
grep -q CLOSED_PERIOD_IS_IMMUTABLE "$WORK/upd.txt" || { cat "$WORK/upd.txt"; echo "update failed for another reason"; exit 1; }
echo "after: the closed BEFORE trigger still refuses a forbidden update"

# The browser still cannot call one directly (it never could).
if "${PG[@]}" -c "SET ROLE authenticated; SELECT public.trgfn_award_follow();" 2>/dev/null; then
  echo "authenticated called a trigger function directly"; exit 1
fi
echo "PASS"
