#!/usr/bin/env bash
# Native proof of 20261211213707_a_money_drain_trips_the_wire_while_it_happens
# against a real PostgreSQL 17, never production. It builds a throwaway
# cluster (no TCP listener), loads production's shape for chip_ledger, the
# Production Alerts inbox and the reliability classes from the 2026-12-03
# schema capture, production's own bodies of fn_record_operational_alert,
# reliability_classify, fn_ca_owner_page_kind, fn_raise_server_financial_alert
# and fn_ca_chip_ledger_enrich, eight days of synthetic normal traffic
# (seed.sql, about 1.1 million legs), then:
#   1. proves the migration REFUSES to install while the emergency freeze
#      (20261211141935, PR #13188) is missing;
#   2. installs 20261211141935;
#   3. runs cases.sql BEFORE the tripwire migration (on a copy) and AFTER it;
#   4. prints the plans and timings of one run over a full 24-hour window.
# The tripwire is installed as production runs it: 20261211213707, then
# 20261223203638, 20261223231017 and 20261224035139. cases-horse-funding.sql runs
# before the last two and after them. Every later migration that replaces the
# tripwire is found by its CREATE and installed in order, so the next rule is
# proven here without editing this file. 20261224171347 then installs the replay
# gate, and cases-replay.sql runs on a copy of its own. cases-around-a-freeze.sql
# (who is told, what a clear ends, what the evidence keeps, the 24 hour line)
# runs on a copy before the migration that wrote it and on a copy after.
#
# SEED=0 skips the eight days of traffic and part 4 (about ten seconds in all).
# CI runs that; the traffic only feeds the NORMAL cases and the timings.
#
#   bash tests/sql/money-tripwire-2026-12-11/run.sh            (PG_BIN=... to choose binaries)
#
# Exit 0 only when every case passes after the migration.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd); ROOT=$(cd "$HERE/../../.." && pwd)
if [ -z "${PG_BIN:-}" ]; then
  for c in /opt/homebrew/opt/postgresql@17/bin /usr/lib/postgresql/17/bin; do [ -x "$c/initdb" ] && PG_BIN=$c && break; done
fi
export LC_ALL=${LC_ALL:-en_US.UTF-8}
BOOT="$ROOT/supabase/bootstrap/pokeriq-20261203.sql"
MIG="$ROOT/supabase/migrations"
OURS="$MIG/20261211213707_a_money_drain_trips_the_wire_while_it_happens.sql"
EXCLUDES="$MIG/20261223203638_money_tripwire_excludes_horse_funding_from_platform_outflow.sql"
ALERTS="$MIG/20261223231017_horse_funding_raises_an_alert_and_never_freezes.sql"
REGISTRY="$MIG/20261224035139_money_tripwire_category_registry_horse_velocity_and_top5.sql"
REPLAY="$MIG/20261224171347_the_money_tripwire_replays_its_history_before_it_changes.sql"
SEED=${SEED:-1}
FREEZE_NAME=20261211141935_an_owner_can_freeze_every_chip_and_seat_movement_on_demand.sql
WORK=$(mktemp -d /tmp/money-tripwire-proof.XXXXXX); chmod 755 "$WORK"
AS=(); if [ "$(id -u)" = 0 ]; then chown postgres "$WORK"; AS=(runuser -u postgres --); fi
cleanup() { "${AS[@]}" "$PG_BIN/pg_ctl" -D "$WORK/data" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT
if [ -f "$MIG/$FREEZE_NAME" ]; then cp "$MIG/$FREEZE_NAME" "$WORK/freeze.sql"
else git -C "$ROOT" show "origin/claude/security-supply-chain-guardrails-2026-12-11:supabase/migrations/$FREEZE_NAME" > "$WORK/freeze.sql" \
  || { echo "the emergency freeze migration $FREEZE_NAME is neither in this tree nor on its PR branch"; exit 2; }
fi
"${AS[@]}" "$PG_BIN/initdb" -D "$WORK/data" -A trust -U postgres >/dev/null
"${AS[@]}" "$PG_BIN/pg_ctl" -D "$WORK/data" -o "-c listen_addresses='' -k $WORK -c fsync=off -c shared_buffers=256MB -c work_mem=16MB" -l "$WORK/log.txt" -w start >/dev/null
P=(psql -h "$WORK" -U postgres -v ON_ERROR_STOP=1 -q -X)
"${P[@]}" -d postgres -c "CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS; CREATE ROLE authenticator LOGIN NOINHERIT; GRANT anon, authenticated, service_role TO authenticator"
"${P[@]}" -d postgres -c "CREATE DATABASE d"

# Production's table shapes, read from the schema capture.
{
  for t in public.chip_ledger public.operational_alert_events smarter_private.reliability_alert_classes; do
    awk -v t="CREATE TABLE $t (" 'index($0, t) == 1 {p=1} p {print} p && /^\);/ {p=0}' "$BOOT"
  done
  grep -E '^CREATE (UNIQUE )?INDEX [a-z0-9_]+ ON public\.chip_ledger USING' "$BOOT"
} > "$WORK/tables.sql"
python3 -I "$ROOT/tests/sql/access-rules-2026-12-08/tools/extract_fn.py" "$BOOT" \
  fn_record_operational_alert reliability_classify fn_ca_owner_page_kind fn_raise_server_financial_alert \
  fn_ca_chip_ledger_enrich fn_ca_current_epoch > "$WORK/prod_fns.sql"
for f in fn_record_operational_alert reliability_classify fn_ca_owner_page_kind fn_raise_server_financial_alert fn_ca_chip_ledger_enrich; do
  grep -q "FUNCTION [a-z_]*\.$f(" "$WORK/prod_fns.sql" || { echo "the schema capture has no $f"; exit 2; }
done

"${P[@]}" -d d -f "$HERE/fixture.sql"
"${P[@]}" -d d -f "$WORK/tables.sql"
"${P[@]}" -d d <<'SQL'
ALTER TABLE public.chip_ledger ADD PRIMARY KEY (id);
CREATE SEQUENCE public.operational_alert_events_id_seq;
ALTER TABLE public.operational_alert_events ALTER COLUMN id SET DEFAULT nextval('public.operational_alert_events_id_seq'),
  ADD PRIMARY KEY (id), ADD CONSTRAINT operational_alert_events_source_event_key_key UNIQUE (source, event_key);
ALTER TABLE smarter_private.reliability_alert_classes ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY, ADD PRIMARY KEY (id);
INSERT INTO smarter_private.reliability_alert_classes (priority, incident_class, note) VALUES (1000, 'unclassified', 'the global fallback');
SQL
"${P[@]}" -d d -f "$WORK/prod_fns.sql"
"${P[@]}" -d d -c "CREATE TRIGGER trg_ca_chip_ledger_enrich BEFORE INSERT ON public.chip_ledger FOR EACH ROW EXECUTE FUNCTION public.fn_ca_chip_ledger_enrich()"
if [ "$SEED" = 1 ]; then
echo "seeding eight days of normal traffic..."
s0=$(date +%s); "${P[@]}" -d d -f "$HERE/seed.sql"
echo "seeded $("${P[@]}" -d d -Atc 'SELECT count(*) FROM public.chip_ledger') legs in $(( $(date +%s) - s0 ))s"
fi

# 1. Without the emergency freeze the tripwire refuses to install.
if "${P[@]}" -d d -f "$OURS" 2>"$WORK/refuse.err"; then echo "FAIL: the tripwire installed without the emergency freeze"; exit 1; fi
grep -q MONEY_TRIPWIRE_NEEDS_EMERGENCY_FREEZE "$WORK/refuse.err" || { cat "$WORK/refuse.err"; exit 1; }
echo "refused as it should without 20261211141935: $(grep -o 'MONEY_TRIPWIRE_NEEDS_EMERGENCY_FREEZE[^;]*' "$WORK/refuse.err" | head -1)"

# 2. The emergency freeze, as PR #13188 installs it.
"${P[@]}" -d d -f "$WORK/freeze.sql"
echo "installed: $FREEZE_NAME"

# 3. Before (on a copy) and after.
"${P[@]}" -d postgres -c "CREATE DATABASE dbefore TEMPLATE d"
"${P[@]}" -d dbefore -v phase=before -f "$HERE/cases.sql" >/dev/null
"${P[@]}" -d d -f "$OURS"
echo "installed: $(basename "$OURS")"
"${P[@]}" -d d -f "$EXCLUDES"
echo "installed: $(basename "$EXCLUDES")"
"${P[@]}" -d postgres -c "CREATE DATABASE dexcludes TEMPLATE d"
"${P[@]}" -d dexcludes -v phase=before -f "$HERE/cases-horse-funding.sql" >/dev/null
"${P[@]}" -d d -f "$ALERTS"
echo "installed: $(basename "$ALERTS")"
"${P[@]}" -d d -f "$REGISTRY"
echo "installed: $(basename "$REGISTRY")"
"${P[@]}" -d d -f "$HERE/session-stub.sql"
"${P[@]}" -d d -f "$HERE/owner-notice-stub.sql"
"${P[@]}" -d d -f "$REPLAY" 2>"$WORK/replay.err" || { cat "$WORK/replay.err"; exit 1; }
echo "installed: $(basename "$REPLAY")"
while IFS= read -r later; do
  [[ "$(basename "$later")" > "$(basename "$REGISTRY")" ]] || continue
  # cases-around-a-freeze.sql fails on the rule as it was before this file.
  if grep -q 'CREATE TABLE smarter_private.ca_money_owner_notices' "$later"; then
    "${P[@]}" -d postgres -c "CREATE DATABASE daroundbefore TEMPLATE d"
    "${P[@]}" -d daroundbefore -v phase=before -f "$HERE/cases-around-a-freeze.sql" >/dev/null
  fi
  "${P[@]}" -d d -f "$later"
  echo "installed: $(basename "$later")"
done < <(grep -lE 'FUNCTION public\.fn_ca_money_tripwire\(' "$MIG"/2026122[4-9]*.sql "$MIG"/202612[3-9]*.sql "$MIG"/202[7-9]*.sql 2>/dev/null \
  | xargs grep -lE 'CREATE OR REPLACE FUNCTION public\.fn_ca_money_tripwire\(' 2>/dev/null | sort)
"${P[@]}" -d postgres -c "CREATE DATABASE dreplay TEMPLATE d" -c "CREATE DATABASE daround TEMPLATE d"
"${P[@]}" -d daround -v phase=after -f "$HERE/cases-around-a-freeze.sql" >/dev/null
"${P[@]}" -d dreplay -c "TRUNCATE public.chip_ledger" -f "$HERE/cases-replay.sql" >/dev/null
"${P[@]}" -d d -Atc "SELECT jobname || ' ' || schedule FROM cron.job"
s0=$(date +%s); "${P[@]}" -d d -v phase=after -f "$HERE/cases.sql" -f "$HERE/cases-horse-funding.sql" >/dev/null; echo "after cases ran in $(( $(date +%s) - s0 ))s"

if [ "$SEED" = 1 ]; then
# 4. Cost: one run over a full 24-hour window of normal traffic, every nested plan.
echo "--- cost: one run at 2026-12-10 18:00 UTC (full 24 hours of seeded traffic) ---"
"${P[@]}" -d d <<'SQL'
LOAD 'auto_explain';
SET auto_explain.log_min_duration = 0; SET auto_explain.log_analyze = on; SET auto_explain.log_buffers = on;
SET auto_explain.log_nested_statements = on; SET auto_explain.log_level = notice; SET auto_explain.log_timing = on;
SET client_min_messages = notice;
\timing on
SELECT public.fn_ca_money_tripwire('2026-12-10 18:00:00+00', true) ->> 'ok' AS dry_ok;
SQL
"${P[@]}" -d d -c "\timing on" -c "SELECT (public.fn_ca_money_tripwire('2026-12-10 18:00:00+00', true)) ->> 'ok' AS warm_dry_run" \
  -c "SELECT (public.fn_ca_money_tripwire('2026-12-10 18:05:00+00', false)) ->> 'ok' AS warm_real_run"
fi

R=(psql -h "$WORK" -U postgres -X)
echo "--- results ---"
"${R[@]}" -d dbefore -c "\copy (SELECT name, got, want, ok FROM t.results) TO '$WORK/before.tsv'" >/dev/null
"${R[@]}" -d d -c "CREATE TABLE t.before (name text, got text, want text, ok boolean)" -c "\copy t.before FROM '$WORK/before.tsv'" >/dev/null
"${R[@]}" -d dexcludes -c "\copy (SELECT name, got, want, ok FROM t.results) TO '$WORK/excludes.tsv'" >/dev/null
"${R[@]}" -d d -c "\copy t.before FROM '$WORK/excludes.tsv'" >/dev/null
"${R[@]}" -d daroundbefore -c "\copy (SELECT name, got, want, ok FROM t.results) TO '$WORK/around-before.tsv'" >/dev/null
"${R[@]}" -d d -c "\copy t.before FROM '$WORK/around-before.tsv'" >/dev/null
"${R[@]}" -d daround -c "\copy t.results TO '$WORK/around.tsv'" >/dev/null
"${R[@]}" -d d -c "\copy t.results FROM '$WORK/around.tsv'" >/dev/null
"${R[@]}" -d dreplay -c "\copy t.results TO '$WORK/replay.tsv'" >/dev/null
"${R[@]}" -d d -c "\copy t.results FROM '$WORK/replay.tsv'" >/dev/null
"${R[@]}" -d d -c "SELECT a.name, CASE WHEN b.ok THEN 'pass' ELSE 'FAIL' END AS before, CASE WHEN a.ok THEN 'pass' ELSE 'FAIL' END AS after,
  CASE WHEN a.ok THEN '' ELSE 'got ' || a.got || ' want ' || a.want END AS detail
  FROM t.results a LEFT JOIN t.before b USING (name) WHERE a.phase = 'after' ORDER BY a.name"
bad=$("${R[@]}" -d d -Atc "SELECT count(*) FROM t.results WHERE phase = 'after' AND NOT ok")
total=$("${R[@]}" -d d -Atc "SELECT count(*) FROM t.results WHERE phase = 'after'")
failed_before=$("${R[@]}" -d d -Atc "SELECT count(*) FILTER (WHERE NOT ok) || ' of ' || count(*) FROM t.before")
echo "cases: $total; failing after the migration: $bad; failing before it: $failed_before"
[ "$bad" = 0 ] && [ "$total" -gt 0 ]
