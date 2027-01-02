#!/usr/bin/env bash
# A CLUB'S WHOLE JOURNEY ACROSS A UNION, on a throwaway copy of production's schema (2027-01-02).
#
#   scripts/dev/union-journey/run.sh TEMPLATE_DB [MIGRATION.sql ...]
#
# It copies TEMPLATE_DB, installs the migrations named, then plays four weeks: alone with two raked hands; into a union;
# a raked week there, asking to leave and being refused; out on the Monday; alone again. Monday's own payout rounds run
# after every week. It fails on the first step that fails, and on any chip or any week's rake in the wrong place.
#
#   JOURNEY_PSQL   psql prefix without -U and -d: /usr/lib/postgresql/17/bin/psql -h /path/to/socket -p 5599
#   JOURNEY_CLOCK  the file the server reads its time from. Start the server with
#                    LD_PRELOAD=.../libfaketime.so.1 FAKETIME_TIMESTAMP_FILE=$JOURNEY_CLOCK FAKETIME_NO_CACHE=1
#                    FAKETIME_DONT_FAKE_MONOTONIC=1 TZ=America/Chicago
#
# NOT PLAYED, so not proved here: tournaments, Spins, jackpots, Diamond games, Lightning, leaderboards and invites. The
# weekly books' own certification is not run either: close-books.sql marks each week closed once its money rounds ended.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
TEMPLATE=${1:?the restored copy to start from}; shift
DB=union_journey
read -ra PSQL <<<"${JOURNEY_PSQL:?}"
case " $JOURNEY_PSQL " in *" -h /"* | *" -h 127.0.0.1 "* | *" -h localhost "*) ;; *) echo "JOURNEY_PSQL must be a server on this machine"; exit 2 ;; esac
[ -w "${JOURNEY_CLOCK:?}" ] || { echo "JOURNEY_CLOCK is not a file this can write"; exit 2; }
admin() { "${PSQL[@]}" -X -q -v ON_ERROR_STOP=1 -U supabase_admin "$@"; }
play() { "${PSQL[@]}" -X -At -v ON_ERROR_STOP=1 -U postgres -d "$DB" "$@"; }
at() { echo "@$1" >"$JOURNEY_CLOCK"; }
step() { echo "== $*"; }

# Monday's money jobs, a minute apart, as pg_cron runs them.
monday() {
  local m s
  for m in $(seq 1 12); do
    at "$1 04:$(printf %02d "$m"):00"
    for s in 0 1 2 3; do play -q -c "SET client_min_messages = error" -c "CALL smarter_private.weekly_prep_shard($s, 4)" >/dev/null; done
    play -q >/dev/null <<'S'
SELECT set_config('client_min_messages','error',false), set_config('statement_timeout','240s',false), set_config('app.weekly_accounting_attempt_budget','1',false), set_config('app.weekly_accounting_scope_budget','3 minutes',false), set_config('app.weekly_accounting_chunked','on',false);
SELECT public.fn_union_settlement_cascade_due();
SELECT smarter_private.weekly_union_books_due();
SELECT set_config('statement_timeout','1500s',false), set_config('lock_timeout','30s',false);
SELECT smarter_private.weekly_payout_next_round();
S
  done
  play -q -f "$HERE/close-books.sql" >/dev/null
}
hand() { play -v tag="$1" -v owner="$2" -v host="$3" -v sb=1 -v bb=2 -v n="$4" -f "$HERE/play.sql" | tail -1; }
U=00000000-0000-4000-8000-000000000

at "2027-01-05 12:00:00"
admin -d template1 -c "DROP DATABASE IF EXISTS $DB WITH (FORCE)" -c "CREATE DATABASE $DB TEMPLATE $TEMPLATE" 2>/dev/null
for file in "$@"; do play -q -f "$file" 2>&1 | { grep -v NOTICE || true; }; done
admin -d "$DB" -f "$HERE/world.sql"
step "alone, two raked hands";       play -f "$HERE/start.sql" | tail -1
at "2027-01-11 03:00:00"
play -q -c "SELECT j.engine()" -c "SELECT atomic_table_cashout(user_id, table_id, seat_number) FROM table_seats WHERE left_at IS NULL" >/dev/null
step "Monday pays the club's week";  monday 2027-01-11
step "into the union";               at "2027-01-11 12:00:00"; play -f "$HERE/join.sql"
step "a raked hand in the union";    at "2027-01-12 12:00:00"; hand f1 ${U}001 ${U}900 1000201
step "asks to leave mid-week";       at "2027-01-13 12:00:00"; play -f "$HERE/ask-to-leave.sql"
step "Monday pays the union's week"; monday 2027-01-18
step "leaves";                       at "2027-01-18 12:00:00"; play -f "$HERE/leave.sql"
step "alone again";                  at "2027-01-19 12:00:00"; hand f3 ${U}002 ${U}902 1000401
step "Monday pays the club's week";  monday 2027-01-25
step "every chip, and each week in one book"; play -q -f "$HERE/check.sql" 2>&1
