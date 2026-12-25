#!/usr/bin/env bash
# Local behaviour proof for 20261211213330 (front door) and 20261211213411
# (retention sweep). Runs on a throwaway Postgres 17 cluster with stand-ins
# for Supabase's roles, pgcrypto in `extensions`, pg_cron's schedule table and
# check_rate_limit_strict. Never touches production.
#   bash scripts/dev/prove-front-door-and-retention.sh
set -euo pipefail
export LC_ALL=${LC_ALL:-en_US.UTF-8} LANG=${LANG:-en_US.UTF-8}
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
DATA=$(mktemp -d)
PORT=${PORT:-55440}
initdb -D "$DATA" -U postgres -A trust >/dev/null
pg_ctl -D "$DATA" -o "-p $PORT -k $DATA" -l "$DATA/log" start >/dev/null
trap 'pg_ctl -D "$DATA" stop -m fast >/dev/null; rm -rf "$DATA"' EXIT
PSQL=(psql -h "$DATA" -p "$PORT" -U postgres -v ON_ERROR_STOP=1 -q)
"${PSQL[@]}" -f "$ROOT/scripts/dev/front-door-proof-bootstrap.sql" >/dev/null
"${PSQL[@]}" -d fd -f "$ROOT/scripts/dev/front-door-proof-fixtures.sql"
"${PSQL[@]}" -d fd -f "$ROOT/supabase/migrations/20261211213330_front_door_csp_violation_samples_and_signup_pass_hook.sql"
"${PSQL[@]}" -d fd -f "$ROOT/supabase/migrations/20261211213411_retention_limits_for_addresses_and_logs.sql"
psql -h "$DATA" -p "$PORT" -U postgres -d fd -v ON_ERROR_STOP=1 -f "$ROOT/scripts/dev/front-door-proof-hook-and-csp.sql"
psql -h "$DATA" -p "$PORT" -U postgres -d fd -v ON_ERROR_STOP=1 -f "$ROOT/scripts/dev/front-door-proof-retention.sql"
