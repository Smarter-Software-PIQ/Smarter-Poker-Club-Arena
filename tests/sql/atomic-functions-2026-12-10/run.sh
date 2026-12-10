#!/usr/bin/env bash
# Native proof of the 2026-12-10 atomic-function migrations against a real
# PostgreSQL. The scratch database is brought to production's state for the
# objects involved (the 2026-12-08 fixtures, migrations 20261208170409 and
# 20261208170417, production's own definitions of fn_nit_check, the five
# mystery bounty readers and fn_ca_fund_club from the schema capture, and this
# directory's fixture). Every case then runs BEFORE and AFTER the five
# migrations, installed in merge order, as the browser roles PostgREST uses
# (connected as "authenticator", SET ROLE, JWT claims), and once more after a
# second install.
#
# The four races run with two real sessions: session A takes its step and
# holds its transaction open, session B starts while A is open. Before the fix
# each race runs what the code does today (the World Hub and Commander routes'
# read-then-write, the old fn_ca_fund_club); after it, the new function.
#
#   PG_BIN=/usr/lib/postgresql/16/bin bash tests/sql/atomic-functions-2026-12-10/run.sh
#
# Exit 0 only when every case passes after the fix and verify.sql reads true
# on every row. A case named RESTRICTED (or RACE) is one the fix refuses or
# serialises; the report shows it failing before the fix.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd); ROOT=$(cd "$HERE/../../.." && pwd)
BASE="$HERE/../access-rules-2026-12-08"
PG_BIN=${PG_BIN:-/usr/lib/postgresql/16/bin}
WORK=$(mktemp -d /tmp/atomic-functions-1210-proof.XXXXXX); chmod 755 "$WORK"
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
OURS=("$MIG/20261210071226_promo_code_redemption_claims_a_use_in_one_transaction.sql"
      "$MIG/20261210071232_commander_desk_value_is_patched_by_key_under_a_row_lock.sql"
      "$MIG/20261210071238_commander_tournament_payouts_recheck_the_total_under_a_lock.sql"
      "$MIG/20261210071250_nit_check_and_mystery_bounty_readers_ask_who_is_calling.sql"
      "$MIG/20261210071256_admin_second_factor_proof_epoch.sql"
      "$MIG/20261210073440_club_funding_asks_the_mint_policy_before_it_mints.sql")
UNDER_TEST=(fn_nit_check fn_mystery_bounty_awards fn_mystery_bounty_inventory fn_mystery_bounty_leaderboard
  fn_mystery_bounty_offer fn_mystery_bounty_table_state fn_ca_fund_club)

python3 -I "$BASE/tools/extract_fn.py" "$ROOT/supabase/bootstrap/pokeriq-20261203.sql" \
  fn_caller_is_engine fn_poker_can_read_games fn_is_platform_admin fn_club_scope_ids fn_union_oversees_club \
  fn_is_union_overseer fn_is_service_context fn_role_rank > "$WORK/prod_fns.sql"
python3 -I "$BASE/tools/extract_fn.py" "$ROOT/supabase/bootstrap/pokeriq-20261203.sql" "${UNDER_TEST[@]}" > "$WORK/under_test.sql"

"${P[@]}" -d postgres -f "$BASE/base_fixture.sql"   # roles are cluster-wide
"${P[@]}" -d postgres -c "CREATE DATABASE d"
grep -v "^CREATE ROLE\|^GRANT anon, authenticated, service_role TO authenticator" "$BASE/base_fixture.sql" | "${P[@]}" -d d -f -
"${P[@]}" -d d -f "$BASE/helpers.sql"
( echo "SET check_function_bodies = off;"; cat "$WORK/prod_fns.sql" ) | "${P[@]}" -d d -f -
"${P[@]}" -d d -c "REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC" -c "GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO authenticated, service_role" \
  -c "GRANT EXECUTE ON FUNCTION public.fn_caller_is_engine(), public.fn_poker_can_read_games(uuid) TO anon"
"${P[@]}" -d d -f "$BASE/m2_fixture.sql"
"${P[@]}" -d d -f "$BASE/m3_fixture.sql"
for f in "${PRIOR[@]}"; do "${P[@]}" -d d -f "$f" 2>/dev/null; done
( echo "SET check_function_bodies = off;"; cat "$WORK/under_test.sql" ) | "${P[@]}" -d d -f -
# The migrations pin production's definitions; the schema capture must still be them.
"${P[@]}" -d d -Atc "SELECT string_agg(p.proname || '=' || md5(pg_get_functiondef(p.oid)), ' ' ORDER BY p.proname) FROM pg_proc p
  WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('fn_nit_check','fn_mystery_bounty_awards','fn_ca_fund_club')"
"${P[@]}" -d d -f "$HERE/fixture.sql"

# ---- Races: two real sessions -----------------------------------------------------
SVC="SET ROLE service_role; SELECT set_config('request.jwt.claims', '{\"role\":\"service_role\"}', false);"
race() { # phase name sqlA sqlB check want reset
  local phase=$1 name=$2 a=$3 b=$4 check=$5 want=$6 reset=$7 got
  ( "${A[@]}" -d d -c "$SVC" -c "BEGIN" -c "$a" -c "SELECT pg_sleep(1.5)" -c "COMMIT" >/dev/null 2>&1 || true ) &
  local pid=$!
  sleep 0.5
  "${A[@]}" -d d -c "$SVC" -c "$b" >/dev/null 2>&1 || true
  wait "$pid"
  got=$("${P[@]}" -d d -Atc "$check")
  "${P[@]}" -d d -o /dev/null -c "SELECT t.expect('$phase', \$n\$$name\$n\$, \$g\$$got\$g\$, \$w\$$want\$w\$)"
  "${P[@]}" -d d -c "$reset"
}
races() {
  local phase=$1
  if [ "$phase" = before ]; then
    # What the code does today.
    PROMO_A="SELECT 'route has no single call'"; PROMO_B="$PROMO_A"
    DESK_A="DO \$x\$ DECLARE d jsonb; BEGIN SELECT desk_customization INTO d FROM public.commander_venue_settings WHERE venue_id = 5; PERFORM pg_sleep(1); UPDATE public.commander_venue_settings SET desk_customization = d || '{\"fills\":[1]}', updated_at = clock_timestamp() WHERE venue_id = 5; END \$x\$"
    DESK_B="DO \$x\$ DECLARE d jsonb; BEGIN SELECT desk_customization INTO d FROM public.commander_venue_settings WHERE venue_id = 5; UPDATE public.commander_venue_settings SET desk_customization = d || '{\"markers\":[2]}', updated_at = clock_timestamp() WHERE venue_id = 5; END \$x\$"
    PAY() { echo "DO \$x\$ DECLARE s numeric; BEGIN SELECT COALESCE(sum(payout_amount), 0) INTO s FROM public.commander_tournament_entries WHERE tournament_id = '34000000-0000-0000-0000-000000000001' AND status IS DISTINCT FROM 'cancelled'; IF s + 600 <= 1000 THEN PERFORM pg_sleep($2); UPDATE public.commander_tournament_entries SET payout_amount = 600 WHERE id = '$1'; END IF; END \$x\$"; }
    PAY_A=$(PAY 35000000-0000-0000-0000-000000000011 1); PAY_B=$(PAY 35000000-0000-0000-0000-000000000012 0)
  else
    PROMO_A="SELECT public.fn_promo_code_claim('RACE', 'a0000000-0000-0000-0000-000000000002')"
    PROMO_B="SELECT public.fn_promo_code_claim('RACE', 'b0000000-0000-0000-0000-000000000001')"
    DESK_A="SELECT public.fn_commander_desk_patch(5, ARRAY['fills'], '[1]')"
    DESK_B="SELECT public.fn_commander_desk_patch(5, ARRAY['markers'], '[2]')"
    PAY_A="SELECT public.fn_commander_record_tournament_payouts('34000000-0000-0000-0000-000000000001', '[{\"entry_id\":\"35000000-0000-0000-0000-000000000011\",\"payout_amount\":600}]', 1000)"
    PAY_B="SELECT public.fn_commander_record_tournament_payouts('34000000-0000-0000-0000-000000000001', '[{\"entry_id\":\"35000000-0000-0000-0000-000000000012\",\"payout_amount\":600}]', 1000)"
  fi
  FUND_A="SELECT public.fn_ca_fund_club('aaaaaaaa-0000-0000-0000-000000000000', 9000000, 'a deliberate large batch', 'race-a')"
  FUND_B="SELECT public.fn_ca_fund_club('dddddddd-0000-0000-0000-000000000000', 9000000, 'a deliberate large batch', 'race-b')"
  race "$phase" "promo RACE two claims of the last use at once: one use, one row" "$PROMO_A" "$PROMO_B" \
    "SELECT times_used || '/' || (SELECT count(*) FROM public.promo_code_redemptions r WHERE r.promo_code_id = c.id) FROM public.promo_codes c WHERE code = 'RACE'" '1/1' \
    "DELETE FROM public.promo_code_redemptions; UPDATE public.promo_codes SET times_used = 0"
  race "$phase" "desk RACE two routes save different keys at once: both keys survive" "$DESK_A" "$DESK_B" \
    "SELECT (desk_customization ? 'fills')::text || '/' || (desk_customization ? 'markers')::text FROM public.commander_venue_settings WHERE venue_id = 5" 'true/true' \
    "UPDATE public.commander_venue_settings SET desk_customization = '{}', updated_at = '2026-12-01 10:00:00+00' WHERE venue_id = 5"
  race "$phase" "payout RACE two saves that each fit cannot together pass the prize pool" "$PAY_A" "$PAY_B" \
    "SELECT COALESCE(sum(payout_amount), 0)::text FROM public.commander_tournament_entries WHERE tournament_id = '34000000-0000-0000-0000-000000000001'" '600' \
    "UPDATE public.commander_tournament_entries SET payout_amount = NULL WHERE tournament_id = '34000000-0000-0000-0000-000000000001'"
  "${P[@]}" -d d -c "INSERT INTO public.ca_mint_ledger (op_id, action, asset, amount) VALUES ('race-seed', 'mint', 'chips', 10000000)"
  race "$phase" "fund RACE two fundings that each fit cannot together pass the rolling ceiling" "$FUND_A" "$FUND_B" \
    "SELECT sum(amount)::text FROM public.ca_mint_ledger WHERE asset = 'chips'" '19000000' \
    "DELETE FROM public.ca_mint_ledger; DELETE FROM public.chip_ledger; UPDATE public.clubs SET chip_treasury = 1000"
}

"${A[@]}" -d d -v phase=before -f "$HERE/cases.sql" >/dev/null
races before
for f in "${OURS[@]}"; do "${P[@]}" -d d -f "$f"; echo "installed: $(basename "$f")"; done
"${A[@]}" -d d -v phase=after -f "$HERE/cases.sql" >/dev/null
races after
# Each migration installs twice: the first five by CREATE OR REPLACE and IF NOT
# EXISTS; the two anchored edits refuse a second install (their preimage moved),
# which is the guard working, so they are checked for that refusal instead.
for f in "${OURS[@]:0:3}" "$MIG/20261210071256_admin_second_factor_proof_epoch.sql"; do "${P[@]}" -d d -f "$f"; done
for f in "$MIG/20261210071250_nit_check_and_mystery_bounty_readers_ask_who_is_calling.sql" "$MIG/20261210073440_club_funding_asks_the_mint_policy_before_it_mints.sql"; do
  if "${P[@]}" -d d -f "$f" 2>"$WORK/again.err"; then echo "a second install of $(basename "$f") was not refused"; exit 1; fi
  grep -q PREIMAGE_CHANGED "$WORK/again.err" || { cat "$WORK/again.err"; exit 1; }
done
"${A[@]}" -d d -v phase=again -f "$HERE/cases.sql" >/dev/null

psql -h "$WORK" -U postgres -d d -c "SELECT b.name, b.got AS before_fix, a.got AS after_fix, CASE WHEN b.ok THEN 'pass' ELSE 'FAIL' END AS before, CASE WHEN a.ok THEN 'pass' ELSE 'FAIL' END AS after FROM t.results a JOIN t.results b USING (name) WHERE a.phase='after' AND b.phase='before' ORDER BY name"
bad=$(psql -h "$WORK" -U postgres -d d -Atc "SELECT count(*) FROM t.results WHERE phase IN ('after', 'again') AND NOT ok")
open=$(psql -h "$WORK" -U postgres -d d -Atc "SELECT count(*) FILTER (WHERE NOT ok) || ' of ' || count(*) FROM t.results WHERE phase='before' AND (name LIKE '%RESTRICTED%' OR name LIKE '%RACE%')")
total=$(psql -h "$WORK" -U postgres -d d -Atc "SELECT count(*) FROM t.results WHERE phase='after'")
echo "cases: $total; failures after the fix (first and second install): $bad; restricted and race cases that failed before the fix: $open"
echo "verify.sql:"; psql -h "$WORK" -U postgres -d d -f "$HERE/verify.sql"
notok=$(psql -h "$WORK" -U postgres -d d -At -f "$HERE/verify.sql" | grep -c '|f$' || true)
[ "$bad" = 0 ] && [ "$notok" = 0 ]
