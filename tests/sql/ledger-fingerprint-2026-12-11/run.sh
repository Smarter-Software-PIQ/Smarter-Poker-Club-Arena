#!/usr/bin/env bash
# Native proof of scripts/ci/ledger-fingerprint.mjs against a real PostgreSQL
# 17, never production: the chained, off-site fingerprint of each Chicago day
# of chip_ledger detects any edited, inserted or deleted ledger row in a past
# day, including an edit whose row_hash the attacker recomputed, and any edit,
# insertion or deletion of a line of the off-site store itself.
#
# chip_ledger has production's shape (2026-12-03 schema capture) and
# production's fn_ca_chip_ledger_enrich trigger; the Production Alerts inbox
# has production's fn_record_operational_alert. The attacker in every case is
# a database master: triggers off (session_replication_role = replica), so the
# append-only guard is no obstacle, which is the threat this guards against.
#
#   PG_NODE_DIR=<a checkout with node_modules> bash tests/sql/ledger-fingerprint-2026-12-11/run.sh
#
# Exit 0 only when every case passes.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd); ROOT=$(cd "$HERE/../../.." && pwd)
if [ -z "${PG_BIN:-}" ]; then
  for c in /opt/homebrew/opt/postgresql@17/bin /usr/lib/postgresql/17/bin; do [ -x "$c/initdb" ] && PG_BIN=$c && break; done
fi
export LC_ALL=${LC_ALL:-en_US.UTF-8}
NODE_DIR=${PG_NODE_DIR:-$ROOT}
[ -f "$NODE_DIR/node_modules/pg/package.json" ] || { echo "no node_modules/pg under $NODE_DIR (npm ci, or set PG_NODE_DIR)"; exit 2; }
BOOT="$ROOT/supabase/bootstrap/pokeriq-20261203.sql"
SCRIPT="$ROOT/scripts/ci/ledger-fingerprint.mjs"
WORK=$(mktemp -d /tmp/ledger-fingerprint-proof.XXXXXX); chmod 755 "$WORK"
AS=(); if [ "$(id -u)" = 0 ]; then chown postgres "$WORK"; AS=(runuser -u postgres --); fi
cleanup() { "${AS[@]}" "$PG_BIN/pg_ctl" -D "$WORK/data" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT
"${AS[@]}" "$PG_BIN/initdb" -D "$WORK/data" -A trust -U postgres >/dev/null
"${AS[@]}" "$PG_BIN/pg_ctl" -D "$WORK/data" -o "-c listen_addresses='' -k $WORK -c fsync=off" -l "$WORK/log.txt" -w start >/dev/null
P=(psql -h "$WORK" -U postgres -v ON_ERROR_STOP=1 -q -X)
"${P[@]}" -d postgres -c "CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS"
"${P[@]}" -d postgres -c "CREATE DATABASE base"
{
  for t in public.chip_ledger public.operational_alert_events; do
    awk -v t="CREATE TABLE $t (" 'index($0, t) == 1 {p=1} p {print} p && /^\);/ {p=0}' "$BOOT"
  done
} > "$WORK/tables.sql"
python3 -I "$ROOT/tests/sql/access-rules-2026-12-08/tools/extract_fn.py" "$BOOT" \
  fn_record_operational_alert fn_ca_chip_ledger_enrich fn_ca_current_epoch > "$WORK/prod_fns.sql"
"${P[@]}" -d base -f "$ROOT/tests/sql/money-tripwire-2026-12-11/fixture.sql"
"${P[@]}" -d base -f "$WORK/tables.sql"
"${P[@]}" -d base <<'SQL'
ALTER TABLE public.chip_ledger ADD PRIMARY KEY (id);
CREATE INDEX idx_chip_ledger_created_at ON public.chip_ledger USING btree (created_at);
CREATE SEQUENCE public.operational_alert_events_id_seq;
ALTER TABLE public.operational_alert_events ALTER COLUMN id SET DEFAULT nextval('public.operational_alert_events_id_seq'),
  ADD PRIMARY KEY (id), ADD CONSTRAINT operational_alert_events_source_event_key_key UNIQUE (source, event_key);
SQL
"${P[@]}" -d base -f "$WORK/prod_fns.sql"
"${P[@]}" -d base -c "CREATE TRIGGER trg_ca_chip_ledger_enrich BEFORE INSERT ON public.chip_ledger FOR EACH ROW EXECUTE FUNCTION public.fn_ca_chip_ledger_enrich()"
# Four Chicago days (2026-12-01 .. 12-04, CST = UTC-6) of 6,000 legs each, plus
# legs one microsecond either side of each Chicago midnight (06:00 UTC).
"${P[@]}" -d base <<'SQL'
SET TimeZone = 'UTC';
INSERT INTO public.chip_ledger (from_type, from_entity_id, to_type, to_entity_id, amount, category, created_at)
SELECT 'player_wallet', md5('p' || (i % 300))::uuid, 'table_stack', md5('t' || (i % 40))::uuid, 1 + (i % 500) / 4.0, 'buyin',
       timestamptz '2026-12-01 06:00:00+00' + i * interval '14.4 seconds' + (i % 997) * interval '1 microsecond'
  FROM generate_series(0, 23999) i;
INSERT INTO public.chip_ledger (from_type, from_entity_id, to_type, to_entity_id, amount, category, created_at)
SELECT 'union_wallet', md5('u1')::uuid, 'player_wallet', md5('p' || d)::uuid, 25, 'promo', ts
  FROM generate_series(1, 5) d,
       LATERAL (VALUES (timestamptz '2026-12-01 05:59:59.999999+00' + (d - 1) * interval '1 day'),
                       (timestamptz '2026-12-01 06:00:00+00' + (d - 1) * interval '1 day')) v(ts);
ANALYZE public.chip_ledger;
SQL
echo "seeded $("${P[@]}" -d base -Atc 'SELECT count(*) FROM public.chip_ledger') legs"

pass=0; fail=0
check() { # name got want
  if [ "$2" = "$3" ]; then pass=$((pass + 1)); printf 'pass  %s\n' "$1"; else fail=$((fail + 1)); printf 'FAIL  %s\n      got:  %s\n      want: %s\n' "$1" "$2" "$3"; fi
}
fp() { # db mode store extra...
  local db=$1 mode=$2 store=$3; shift 3
  ( cd "$NODE_DIR" && DATABASE_URL="postgresql://postgres@localhost/$db?host=$WORK&sslmode=disable" node "$SCRIPT" "$mode" --store "$store" "$@" )
}
fresh() { "${P[@]}" -d postgres -c "DROP DATABASE IF EXISTS $1" -q 2>/dev/null; "${P[@]}" -d postgres -c "CREATE DATABASE $1 TEMPLATE base"; }
as_master() { "${P[@]}" -d "$1" -c "SET session_replication_role = replica" -c "SET TimeZone = 'UTC'" -c "$2"; }

STORE="$WORK/store/chip-ledger-chicago-days.jsonl"
NOW=2026-12-05T12:00:00Z
# The script does not exist before this change: the first proof is that it does now.
[ -f "$SCRIPT" ] || { echo "FAIL  scripts/ci/ledger-fingerprint.mjs is missing"; exit 1; }

fp base append "$STORE" --now "$NOW" --genesis 2026-12-01 --max-days 10 > "$WORK/append.log"
check "APPEND four settled Chicago days, oldest first" "$(cut -c1-20 "$WORK/append.log" | awk '{print $2}' | tr -d ':' | paste -sd, -)" "2026-12-01,2026-12-02,2026-12-03,2026-12-04"
check "APPEND each line chains to the one before" "$(node -e "
  const s=require('fs').readFileSync('$STORE','utf8').trim().split('\n').map(JSON.parse);
  console.log(s.every((e,i)=>e.prev===(i?s[i-1].chain:'0'.repeat(64))))")" "true"
check "APPEND a day is a Chicago day: 6,000 legs plus the two that straddle its midnights" \
  "$(node -e "console.log(require('fs').readFileSync('$STORE','utf8').trim().split('\n').map(JSON.parse).map(e=>e.rows).join(','))")" "6002,6002,6002,6002"
fp base append "$STORE" --now "$NOW" > "$WORK/again.log"
check "APPEND a second run adds nothing (the current day is not settled)" "$(wc -l < "$STORE" | tr -d ' ')/$(grep -c 'up to date' "$WORK/again.log")" "4/1"
set +e
fp base verify "$STORE" --now "$NOW" --days 4 > "$WORK/v0.log" 2>&1; rc=$?
set -e
check "VERIFY an untouched journal agrees on every day" "$rc/$(grep -c '^agreed' "$WORK/v0.log")" "0/4"

verify_day() { # db day -> exit code and first line
  set +e; fp "$1" verify "$STORE" --now "$NOW" --day "$2" > "$WORK/v.log" 2>&1; local rc=$?; set -e
  echo "$rc $(grep -o '^MISMATCH  [0-9-]*' "$WORK/v.log" | head -1)"
}
fresh t1; as_master t1 "UPDATE public.chip_ledger SET amount = amount + 1000 WHERE id = (SELECT id FROM public.chip_ledger WHERE created_at >= '2026-12-02 06:00+00' ORDER BY created_at LIMIT 1 OFFSET 100)"
check "EDIT one amount on a past day (row_hash left alone) is detected" "$(verify_day t1 2026-12-01) | $(verify_day t1 2026-12-02)" "0  | 1 MISMATCH  2026-12-02"
grep -q 'row_hash no longer matches' "$WORK/v.log" && check "EDIT the mismatch names the row whose row_hash no longer matches" yes yes || check "EDIT the mismatch names the row whose row_hash no longer matches" no yes

fresh t2; as_master t2 "UPDATE public.chip_ledger l SET amount = l.amount + 1000, row_hash = encode(extensions.digest('v1|' || l.chain_seq || '|' || COALESCE(l.epoch_id::text,'') || '|' || (l.amount + 1000)::text || '|' || l.from_type || ':' || COALESCE(l.from_entity_id::text,'') || '|' || l.to_type || ':' || COALESCE(l.to_entity_id::text,'') || '|' || l.category || '|' || COALESCE(l.idempotency_key,'') || '|' || COALESCE(l.correlation_id::text,'') || '|' || l.created_at::text, 'sha256'), 'hex') WHERE id = (SELECT id FROM public.chip_ledger WHERE created_at >= '2026-12-02 06:00+00' ORDER BY created_at LIMIT 1 OFFSET 100)"
check "EDIT with a recomputed row_hash (a careful master) is still detected" "$(verify_day t2 2026-12-02)" "1 MISMATCH  2026-12-02"

fresh t3; as_master t3 "INSERT INTO public.chip_ledger (from_type, from_entity_id, to_type, to_entity_id, amount, category, created_at, chain_seq, row_hash) VALUES ('club_treasury', md5('c1')::uuid, 'player_wallet', md5('p1')::uuid, 50000, 'club_bank_send', '2026-12-03 15:00:00+00', 999999, 'forged')"
check "INSERT a forged row into a past day is detected" "$(verify_day t3 2026-12-03)" "1 MISMATCH  2026-12-03"

fresh t4; as_master t4 "DELETE FROM public.chip_ledger WHERE id = (SELECT id FROM public.chip_ledger WHERE created_at >= '2026-12-04 06:00+00' ORDER BY created_at LIMIT 1 OFFSET 2000)"
check "DELETE one row of a past day is detected" "$(verify_day t4 2026-12-04)" "1 MISMATCH  2026-12-04"

fresh t5; as_master t5 "UPDATE public.chip_ledger SET created_at = '2026-12-02 05:59:59+00' WHERE id = (SELECT id FROM public.chip_ledger WHERE created_at >= '2026-12-02 06:00+00' ORDER BY created_at LIMIT 1)"
check "MOVE a row across a Chicago midnight is detected on both days" "$(verify_day t5 2026-12-01) | $(verify_day t5 2026-12-02)" "1 MISMATCH  2026-12-01 | 1 MISMATCH  2026-12-02"

fresh t6; as_master t6 "UPDATE public.chip_ledger SET amount = amount + 1 WHERE created_at >= '2026-12-05 06:00+00'"
set +e; fp t6 verify "$STORE" --now "$NOW" --days 4 > "$WORK/v6.log" 2>&1; rc=$?; set -e
check "QUIET a change to the day not yet anchored raises nothing" "$rc" "0"

set +e; fp t1 verify "$STORE" --now "$NOW" --day 2026-12-02 --record-alert > "$WORK/v7.log" 2>&1; set -e
check "ALERT a mismatch is recorded as LedgerFingerprintMismatch for the Production Alerts fleet" \
  "$("${P[@]}" -d t1 -Atc "SELECT source || '/' || alertname || '/' || severity || '/' || (payload ->> 'target_task_id') || '/' || (payload ->> 'day') FROM public.operational_alert_events")" \
  "ledger-fingerprint/LedgerFingerprintMismatch/warning/01a09b86-5ba8-7290-8657-1041f13dd3ca/2026-12-02"

# The off-site store itself: any line edited, inserted or deleted breaks the chain.
store_case() { # name sed-or-python
  cp "$STORE" "$WORK/s.jsonl"; python3 -I -c "$2" "$WORK/s.jsonl"
  set +e; fp base verify "$WORK/s.jsonl" --now "$NOW" > "$WORK/s.log" 2>&1; local rc=$?; set -e
  check "$1" "$rc $(head -1 "$WORK/s.log" | cut -c1-40)" "1 MISMATCH  the off-site store does not ch"
}
store_case "STORE editing a past line's net breaks the chain" 'import json,sys;p=sys.argv[1];L=open(p).read().splitlines();e=json.loads(L[1]);e["net"]="1.00";L[1]=json.dumps(e);open(p,"w").write("\n".join(L)+"\n")'
store_case "STORE editing a line and its own chain value breaks the next line" 'import json,sys,hashlib;p=sys.argv[1];L=open(p).read().splitlines();e=json.loads(L[1]);e["net"]="1.00";e["chain"]=hashlib.sha256(("v1|%s|%s|%s|%s|%s"%(e["prev"],e["day"],e["rows"],e["net"],e["day_sha256"])).encode()).hexdigest();L[1]=json.dumps(e);open(p,"w").write("\n".join(L)+"\n")'
store_case "STORE deleting a line breaks the chain" 'import sys;p=sys.argv[1];L=open(p).read().splitlines();del L[2];open(p,"w").write("\n".join(L)+"\n")'
store_case "STORE inserting a line breaks the chain" 'import sys;p=sys.argv[1];L=open(p).read().splitlines();L.insert(2,L[1]);open(p,"w").write("\n".join(L)+"\n")'

echo "cases: $((pass + fail)); failing: $fail"
[ "$fail" = 0 ]
