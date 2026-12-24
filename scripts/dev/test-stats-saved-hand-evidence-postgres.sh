#!/usr/bin/env bash
# Saved hand evidence is read without the hand record (20261223172133): the same
# answers as the reader it replaces, and no hand record opened for a saved hand.
set -euo pipefail
export LC_ALL=C LANG=C

repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
pgbin="${PG17_BINDIR:-/opt/homebrew/opt/postgresql@17/bin}"
scratch_parent="${STATS_PG_SCRATCH_PARENT:-/Volumes/SmarterWork/agent-work}"
fixture="$repo/tests/fixtures/stats-club-scope/saved-hand-evidence"
migration="$repo/supabase/migrations/20261223172133_saved_hand_evidence_is_read_without_the_hand_record.sql"

[[ -x "$pgbin/initdb" && -x "$pgbin/postgres" ]] || {
  echo 'PostgreSQL 17 tools unavailable; set PG17_BINDIR.' >&2; exit 2;
}
[[ -d "$scratch_parent" ]] || { echo "Stats PostgreSQL scratch parent is unavailable: $scratch_parent" >&2; exit 2; }

work="$(mktemp -d "$scratch_parent/she.XXXXXX")"
port="$((56000 + ($$ % 7000)))"
mkdir -p "$work/socket"
cleanup() {
  "$pgbin/pg_ctl" -D "$work/data" -m immediate stop >/dev/null 2>&1 || true
  [[ "$work" == "$scratch_parent"/she.* ]] && find "$work" -depth -delete
}
trap cleanup EXIT

# The reader and its helper exactly as their own migration installs them, then a
# copy under another name to compare against.
python3 - "$repo" "$work/reader.sql" <<'PY'
import re, sys
from pathlib import Path
source = (Path(sys.argv[1]) / 'supabase/migrations/20261104195454_aggression_factor_is_postflop_only.sql').read_text()
def body(name):
    start = source.index(f'CREATE OR REPLACE FUNCTION public.{name}(')
    end = source.index('$function$;', source.index('$function$', start) + 1) + len('$function$;')
    return source[start:end] + '\n'
reader = body('ca_player_recorded_hand_coverage')
Path(sys.argv[2]).write_text(
    body('ca_fact_postflop_aggression_counts') + reader
    + reader.replace('public.ca_player_recorded_hand_coverage(', 'public.coverage_before(', 1)
    + 'REVOKE ALL ON FUNCTION public.ca_player_recorded_hand_coverage(uuid,jsonb,timestamptz,timestamptz) FROM PUBLIC;\n'
    + 'GRANT EXECUTE ON FUNCTION public.ca_player_recorded_hand_coverage(uuid,jsonb,timestamptz,timestamptz) TO service_role;\n')
PY

"$pgbin/initdb" -D "$work/data" -U fixture_admin --auth-local=trust --auth-host=reject --no-locale -E UTF8 >/dev/null
"$pgbin/pg_ctl" -D "$work/data" -o "-h '' -k '$work/socket' -p $port" -w start >/dev/null
psql=("$pgbin/psql" -X -q -v ON_ERROR_STOP=1 -h "$work/socket" -p "$port" -U fixture_admin -d postgres)
"${psql[@]}" -f "$fixture/bootstrap.sql" -f "$work/reader.sql"
# The replaced reader must fail the read check, or the check proves nothing.
if "${psql[@]}" -f "$fixture/assertions.sql" >"$work/before.log" 2>&1; then
  echo 'The replaced reader unexpectedly passed' >&2; exit 1
fi
grep -q 'saved hands still opened' "$work/before.log" || { cat "$work/before.log" >&2; exit 1; }
"${psql[@]}" -f "$migration" -f "$fixture/assertions.sql"
if "${psql[@]}" -f "$migration" >"$work/replay.log" 2>&1; then
  echo 'Migration replay unexpectedly succeeded' >&2; exit 1
fi
grep -q 'pre-image drift' "$work/replay.log"
echo 'PASS: 74 sets answer the same; saved hands open no hand record'
