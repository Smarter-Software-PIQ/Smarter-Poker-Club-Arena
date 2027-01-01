#!/usr/bin/env bash
# Native proof of 20261212000543 (a provider account change reaches
# Production Alerts) against a real PostgreSQL (17 in CI and on the owner's Mac):
#
#   PG_BIN=/usr/lib/postgresql/17/bin bash tests/sql/provider-account-watch-2026-12-11/run.sh
#
# It proves, in order:
#   1. BEFORE: there is no way to record an observation;
#   2. the file installs as postgres, a second install changes nothing, and
#      its probes leave nothing behind;
#   3. authority: no browser role can execute either function or read any table;
#   4. THE FIRST RUN DOES NOT ALERT ON EVERYTHING: every completely listed kind
#      and every provider's events become the baseline silently;
#   5. afterwards a new item, a changed item and (for alert_on_removal kinds) a
#      removed item each raise exactly one alert; an unchanged item, and a
#      removal in an ordinary kind, raise none; a re-run of the same snapshot
#      raises none;
#   6. a kind the run could not list completely is never diffed: a failed fetch
#      never reads as "everything was removed";
#   7. events: history at or before the cursor never alerts; a new sensitive
#      event alerts once, never twice; a non-sensitive one never;
#   8. a later run resolves earlier alerts (status only; triage untouched);
#   9. the database role snapshot sees a new superuser login role as a new,
#      critical item;
#  10. every run records its coverage (what each endpoint answered).
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd); ROOT=$(cd "$HERE/../../.." && pwd)
PG_BIN=${PG_BIN:-/usr/lib/postgresql/17/bin}
MIG="$ROOT/supabase/migrations/20261212000543_a_provider_account_change_reaches_production_alerts.sql"
WORK=$(mktemp -d "${TMPDIR:-/tmp}/p.XXXXXX"); chmod 755 "$WORK"
AS=(); if [ "$(id -u)" = 0 ]; then chown postgres "$WORK" 2>/dev/null || true; AS=(runuser -u postgres --); fi
cleanup() { "${AS[@]}" "$PG_BIN/pg_ctl" -D "$WORK/data" -m immediate stop >/dev/null 2>&1 || true
  if [[ $OSTYPE == darwin* ]]; then
    python3 "$HOME/Library/Application Support/SmarterPoker/guarded-delete.py" "$WORK"
  else
    rm -rf "$WORK"
  fi
}
trap cleanup EXIT
"${AS[@]}" "$PG_BIN/initdb" -D "$WORK/data" -A trust -U supabase_admin >/dev/null
"${AS[@]}" "$PG_BIN/pg_ctl" -D "$WORK/data" -o "-c listen_addresses='' -k $WORK -c fsync=off" -l "$WORK/log.txt" -w start >/dev/null
S=(psql -h "$WORK" -U supabase_admin -d postgres -v ON_ERROR_STOP=1 -q)
PG=(psql -h "$WORK" -U postgres -d postgres -v ON_ERROR_STOP=1 -q)
"${S[@]}" -f "$HERE/fixture.sql"

call() { psql -h "$WORK" -U postgres -d postgres -v ON_ERROR_STOP=1 -q -At -c "SET ROLE $1;" -c "$2" 2>&1 || true; }
svc() { call service_role "$1"; }
su() { "${S[@]}" -Atc "$1"; }
fail() { echo "FAIL: $*"; exit 1; }
expect() { local got=$1 want=$2 what=$3; [ "$got" = "$want" ] || fail "$what: expected [$want], got [$got]"; echo "ok - $what"; }
expect_match() { local got=$1 pat=$2 what=$3; echo "$got" | grep -q -- "$pat" || fail "$what: expected /$pat/, got [$got]"; echo "ok - $what"; }
alerts() { su "SELECT count(*) FROM public.operational_alert_events WHERE source = 'provider-account-watch' $1"; }
observe() { svc "SELECT public.fn_provider_account_observe('scheduled', '$1'::jsonb, '$2'::jsonb, '$3'::jsonb)"; }

COV='{"complete":["github:ruleset","vercel:token","vercel:member"],"alert_on_removal":["github:ruleset","vercel:member"],"events_complete":["vercel"],"endpoints":{"github:/user/keys":403}}'
I1='[{"provider":"github","kind":"ruleset","key":"wh:1","fingerprint":"r1"},{"provider":"github","kind":"ruleset","key":"wh:2","fingerprint":"r2"},{"provider":"vercel","kind":"token","key":"t1","fingerprint":"a"},{"provider":"vercel","kind":"member","key":"u1","fingerprint":"OWNER"}]'
E1='[{"provider":"vercel","id":"ev1","type":"user-token-created","at":"2026-12-01T00:00:00Z","sensitive":true}]'

# 1. BEFORE.
expect_match "$(observe '[]' '[]' '{}')" "does not exist" "before: there is no way to record an observation"

# 2. Install, twice.
for pass in 1 2; do
  "${PG[@]}" -f "$MIG" 2>"$WORK/install-$pass.txt" || { cat "$WORK/install-$pass.txt"; fail "install $pass"; }
  grep -q "provider account watch: installed" "$WORK/install-$pass.txt" || { cat "$WORK/install-$pass.txt"; fail "install $pass said nothing"; }
done
echo "ok - installs, and a second install changes nothing"
for t in provider_account_items provider_account_cursors provider_account_events_seen provider_account_runs; do
  expect "$(su "SELECT count(*) FROM smarter_private.$t")" "0" "the probes left nothing in $t"
done
expect "$(alerts "")" "0" "the probes left no alert"

# 3. Authority.
for r in anon authenticated; do
  expect_match "$(call $r "SELECT public.fn_provider_account_observe('scheduled', '[]', '[]', '{}')")" "permission denied" "$r cannot record an observation"
  expect_match "$(call $r "SELECT public.fn_provider_account_database_roles()")" "permission denied" "$r cannot read the role snapshot"
  for t in provider_account_items provider_account_runs; do
    expect_match "$(call $r "SELECT count(*) FROM smarter_private.$t")" "permission denied" "$r cannot read $t"
  done
done
expect_match "$(svc "SELECT count(*) FROM smarter_private.provider_account_items")" "permission denied" "service_role reaches the baseline only through the function"

# 4. First run: baseline, silently.
r=$(observe "$I1" "$E1" "$COV")
expect_match "$r" '"findings": 0' "the first run raises nothing"
expect_match "$r" 'github:ruleset' "and records what it baselined"
expect "$(alerts "")" "0" "no alert on the first run"
expect "$(su "SELECT count(*) FROM smarter_private.provider_account_items")" "4" "every item is the baseline"

# 5. Changes.
I2='[{"provider":"github","kind":"ruleset","key":"wh:1","fingerprint":"r1-bypass-added","detail":{"bypass_actors":[1]}},{"provider":"vercel","kind":"token","key":"t2","fingerprint":"b","summary":"New Vercel token: deploy-bot"},{"provider":"vercel","kind":"member","key":"u1","fingerprint":"OWNER"}]'
r=$(observe "$I2" '[]' "$COV")
expect_match "$r" '"findings": 3' "a changed ruleset, a new token and a removed ruleset: three findings"
expect "$(alerts "AND payload->>'change' = 'changed' AND payload->>'key' = 'wh:1'")" "1" "the changed ruleset alerts once"
expect "$(alerts "AND payload->>'change' = 'new' AND payload->>'key' = 't2'")" "1" "the new token alerts once"
expect "$(alerts "AND payload->>'change' = 'removed' AND payload->>'key' = 'wh:2'")" "1" "the removed ruleset alerts once"
expect "$(alerts "AND payload->>'key' IN ('u1', 't1')")" "0" "an unchanged member and a removed token (ordinary kind) raise nothing"
expect "$(su "SELECT payload->>'summary' FROM public.operational_alert_events WHERE payload->>'key' = 't2'")" "New Vercel token: deploy-bot" "the alert carries the caller's summary"
expect "$(su "SELECT payload->>'target_task_id' FROM public.operational_alert_events WHERE payload->>'key' = 't2'")" "01a09b86-5ba8-7290-8657-1041f13dd3ca" "addressed to the Production Alerts fleet"
expect_match "$(observe "$I2" '[]' "$COV")" '"findings": 0' "the same snapshot again raises nothing"

# 6. Incomplete kind.
COV_PARTIAL='{"complete":["vercel:token","vercel:member"],"alert_on_removal":["github:ruleset","vercel:member"],"events_complete":[]}'
expect_match "$(observe '[{"provider":"vercel","kind":"token","key":"t2","fingerprint":"b"},{"provider":"vercel","kind":"member","key":"u1","fingerprint":"OWNER"}]' '[]' "$COV_PARTIAL")" '"findings": 0' "a kind not listed completely is not diffed (no false removal)"
expect "$(su "SELECT count(*) FROM smarter_private.provider_account_items WHERE provider = 'github'")" "1" "and its baseline is kept"

# 7. Events.
E2='[{"provider":"vercel","id":"ev0","type":"user-token-created","at":"2026-11-30T00:00:00Z","sensitive":true},{"provider":"vercel","id":"ev2","type":"team-member-role-update","at":"2026-12-05T00:00:00Z","sensitive":true,"summary":"Vercel role changed"},{"provider":"vercel","id":"ev3","type":"deployment","at":"2026-12-05T00:01:00Z","sensitive":false}]'
r=$(observe "$I2" "$E2" "$COV")
expect_match "$r" '"findings": 1' "only the new sensitive event alerts"
expect "$(alerts "AND payload->>'event_id' = 'ev2'")" "1" "the role change event alerts once"
expect "$(alerts "AND payload->>'event_id' IN ('ev0', 'ev1', 'ev3')")" "0" "history and non-sensitive events never alert"
expect_match "$(observe "$I2" "$E2" "$COV")" '"findings": 0' "the same events again raise nothing"

# 8. Resolution.
expect "$(alerts "AND status = 'firing'")" "0" "earlier runs' alerts are resolved by a later run"
expect "$(su "SELECT string_agg(DISTINCT investigation_status, ',') FROM public.operational_alert_events WHERE source = 'provider-account-watch'")" "new" "triage is left to the fleet"

# 9. Database roles.
ROLES=$(svc "SELECT public.fn_provider_account_database_roles()")
expect_match "$ROLES" '"key": "service_role"' "the role snapshot lists the roles"
RCOV='{"complete":["supabase:database-role"],"alert_on_removal":["supabase:database-role"],"events_complete":[]}'
expect_match "$(observe "$ROLES" '[]' "$RCOV")" '"findings": 0' "the first role snapshot is the baseline"
su "CREATE ROLE sneaky LOGIN SUPERUSER" >/dev/null
ROLES=$(svc "SELECT public.fn_provider_account_database_roles()")
expect_match "$(observe "$ROLES" '[]' "$RCOV")" '"findings": 1' "a new superuser login role is found"
expect "$(alerts "AND payload->>'key' = 'sneaky' AND severity = 'critical'")" "1" "as one critical alert"

# 9b. Accumulating kind: a client seen once stays known; its absence from a
# later window is no removal, its return is not new; a new one alerts once.
ACOV='{"complete":["vercel:access-client"],"accumulate":["vercel:access-client"],"events_complete":[]}'
expect_match "$(observe '[{"provider":"vercel","kind":"access-client","key":"p1|cli","fingerprint":"seen"}]' '[]' "$ACOV")" '"findings": 0' "the first window of clients is the baseline"
expect_match "$(observe '[]' '[]' "$ACOV")" '"findings": 0' "a client absent from a window is not removed"
expect_match "$(observe '[{"provider":"vercel","kind":"access-client","key":"p1|cli","fingerprint":"seen"}]' '[]' "$ACOV")" '"findings": 0' "and its return is not new"
expect_match "$(observe '[{"provider":"vercel","kind":"access-client","key":"p1|new-laptop","fingerprint":"seen"}]' '[]' "$ACOV")" '"findings": 1' "a new client acting is found once"

# 10. Coverage.
expect "$(su "SELECT coverage->'endpoints'->>'github:/user/keys' FROM smarter_private.provider_account_runs ORDER BY id LIMIT 1")" "403" "every run records what each endpoint answered"

# 11. Exercise the same observer that production installs, including both
# intervening qualified releases. The digest has a separate dependency tree.
MIGRATIONS="$ROOT/supabase/migrations"
FIX="$MIGRATIONS/20261221020729_provider_coverage_requires_complete_observations.sql"
sed -n '/^DO \$edit_provider_observe\$$/,/^END \$edit_provider_observe\$;/p' "$MIGRATIONS"/20261215001322_*.sql | "${PG[@]}"
sed -n '/^DO \$edit_provider_observe_wave3\$$/,/^END \$edit_provider_observe_wave3\$;/p' "$MIGRATIONS"/20261215143714_*.sql | "${PG[@]}"
GAP='{"provider":"vercel","http_status":403,"endpoint_count":2,"endpoints":["vercel:user-tokens","vercel:team-events"]}'
record_gap() { svc "SELECT public.fn_record_operational_alert('worldhub.provider-account-watch','$1','ProviderAccountWatchCoverageGap','firing','critical','$GAP')"; }
gap_status() { su "SELECT status FROM public.operational_alert_events WHERE id=$1"; }
PARTIAL='{"endpoints":{"vercel:user-tokens":503},"gaps":{"vercel:token":"unavailable"}}'
old_id=$(record_gap before)
expect_match "$(observe '[]' '[]' "$PARTIAL")" '"findings":' "before: the old observer ran"
expect "$(gap_status "$old_id")" resolved "before: a single 503 falsely clears a multi-endpoint gap"

sed -n '1,/^END \$require_complete_observations\$;/p' "$FIX" > "$WORK/observer.sql"
echo 'COMMIT;' >> "$WORK/observer.sql"
"${PG[@]}" -f "$WORK/observer.sql"
for r in anon authenticated service_role; do
  expect "$(su "SELECT has_function_privilege('$r','smarter_private.fn_provider_coverage_restored(jsonb,jsonb)','EXECUTE')")" f "$r cannot directly invoke private recovery proof"
done
id=$(record_gap after)
change=$(svc "SELECT public.fn_record_operational_alert('provider-account-watch','change','ProviderAccountChange','firing','critical','{\"provider\":\"github\",\"kind\":\"ruleset\"}')")
event=$(svc "SELECT public.fn_record_operational_alert('provider-account-watch','event','ProviderAccountChange','firing','critical','{\"provider\":\"vercel\",\"kind\":\"event\"}')")
for bad in "$PARTIAL" \
  '{"endpoints":{"vercel:team-members":200},"gaps":{},"complete":["vercel:member"]}' \
  '{"endpoints":{"vercel:user-tokens":200,"vercel:team-events":200},"gaps":{},"complete":["vercel:token","vercel:access-client"]}' \
  '{"endpoints":{"vercel:user-tokens":200,"vercel:team-events":200},"gaps":{"vercel:events":"partial"},"complete":["vercel:token"]}'; do
  expect_match "$(observe '[]' '[]' "$bad")" '"findings":' "partial observation recorded"
  expect "$(gap_status "$id")" firing "blind or partial reads preserve the gap"
done
expect "$(gap_status "$event")" firing "no event cursor does not absorb an event"
expect "$(gap_status "$change")" firing "an unrelated inventory does not absorb a change"
GOOD='{"endpoints":{"vercel:user-tokens":200,"vercel:team-events":200,"vercel:user-events":200},"complete":["vercel:token","vercel:access-client"],"events_complete":["vercel"],"gaps":{}}'
expect_match "$(observe '[]' '[]' "$GOOD")" '"findings":' "complete observation recorded"
expect "$(gap_status "$id")" resolved "all named reads complete"
expect "$(gap_status "$event")" resolved "a complete event stream absorbs the event"
expect "$(gap_status "$change")" firing "other providers still untouched"
witness=$(su "SELECT payload->>'resolved_by_run_id' FROM public.operational_alert_events WHERE id=$id")
expect "$(su "SELECT count(*) FROM smarter_private.provider_account_runs WHERE id=$witness AND coverage='$GOOD'")" 1 "resolution points at the precise complete run"
expect_match "$(observe "$I2" '[]' "$COV")" '"findings":' "complete GitHub inventory recorded"
expect "$(gap_status "$change")" resolved "matching complete inventory absorbs the change"
expect "$(su "SELECT payload->>'resolved_by_run_id' FROM public.operational_alert_events WHERE id=$id")" "$witness" "next run preserves original proof"
"${PG[@]}" -f "$HERE/coverage.sql"

# 12. A rule our own account made stricter is recorded; anything else is critical.
RULE='{"repo":"o/r","target":"branch","enforcement":"active","bypass_actors":[],"rules":[{"type":"deletion"}'
RCOV='{"complete":["github:ruleset"],"alert_on_removal":["github:ruleset"],"events_complete":[]}'
ruleset() { echo '[{"provider":"github","kind":"ruleset","key":"o/r#1","fingerprint":"'$1'","detail":'"$RULE$2]}"',"made_by":[{"at":"'$(su "SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"')")'","actor":"'$3'"},{"at":"2026-01-01T00:00:00Z","actor":"User:254329056"}]}]'; }
severity() { su "SELECT severity FROM public.operational_alert_events WHERE payload->>'key'='o/r#1' AND event_key LIKE '%:$1'"; }
observe "$(ruleset a '' User:254329056)" '[]' "$RCOV" >/dev/null
observe "$(ruleset b ',{"type":"non_fast_forward"}' User:254329056)" '[]' "$RCOV" >/dev/null
expect "$(severity b)" critical "before: our own stricter rule is a critical alert"
"${PG[@]}" -f "$MIGRATIONS/20270101194500_a_rule_our_own_account_made_stricter_is_recorded.sql"
observe "$(ruleset c ',{"type":"non_fast_forward"},{"type":"creation"}' User:254329056)" '[]' "$RCOV" >/dev/null
expect "$(severity c)" warning "our own stricter rule is recorded for the agents"
observe "$(ruleset d ',{"type":"non_fast_forward"},{"type":"creation"},{"type":"update"}' User:1)" '[]' "$RCOV" >/dev/null
expect "$(severity d)" critical "the same by an unknown account is critical"
observe "$(ruleset e '' User:254329056)" '[]' "$RCOV" >/dev/null
expect "$(severity e)" critical "a rule our own account loosened is critical"
"${PG[@]}" -f "$HERE/our-own-ruleset.sql"

echo "PASS: provider account watch native proof"
