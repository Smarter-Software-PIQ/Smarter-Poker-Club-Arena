#!/usr/bin/env bash
# Native proof of 20261211234233 (a decoy credential alerts once and opens
# nothing) against a real PostgreSQL (17 in CI and on the owner's Mac):
#
#   PG_BIN=/usr/lib/postgresql/17/bin bash tests/sql/security-decoys-2026-12-11/run.sh
#
# It proves, in order:
#   1. BEFORE: there is no decoy registry and no way to record a use;
#   2. the file installs as postgres, a second install changes nothing, and
#      its probes leave no row behind (no use, no alert, no registry entry);
#   3. authority: no browser role can execute any of the three functions or
#      read any of the three tables, and the service role reaches the tables
#      only through the functions;
#   4. a value that is not registered is not a decoy and records nothing;
#   5. ONE ALERT PER SOURCE PER HOUR: five uses from one source raise exactly
#      one Production Alert; a second decoy from the same source in the same
#      hour adds to that row and raises nothing; a second source raises its
#      own one alert; the same source in the next hour raises one more;
#   6. the alert carries component, route, address hash and user agent, is
#      addressed to the Production Alerts fleet, and the raw address is
#      stored nowhere;
#   7. a flood of 40 sources in one hour raises 30 source alerts and ONE
#      flood alert, never more;
#   8. a deactivated decoy is no longer listed or alerted.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd); ROOT=$(cd "$HERE/../../.." && pwd)
PG_BIN=${PG_BIN:-/usr/lib/postgresql/17/bin}
MIG="$ROOT/supabase/migrations/20261211234233_a_decoy_credential_alerts_once_and_opens_nothing.sql"
WORK=$(mktemp -d /tmp/security-decoys-proof.XXXXXX); chmod 755 "$WORK"
AS=(); if [ "$(id -u)" = 0 ]; then chown postgres "$WORK" 2>/dev/null || true; AS=(runuser -u postgres --); fi
cleanup() { "${AS[@]}" "$PG_BIN/pg_ctl" -D "$WORK/data" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT
"${AS[@]}" "$PG_BIN/initdb" -D "$WORK/data" -A trust -U supabase_admin >/dev/null
"${AS[@]}" "$PG_BIN/pg_ctl" -D "$WORK/data" -o "-c listen_addresses='' -k $WORK -c fsync=off" -l "$WORK/log.txt" -w start >/dev/null
S=(psql -h "$WORK" -U supabase_admin -d postgres -v ON_ERROR_STOP=1 -q)
PG=(psql -h "$WORK" -U postgres -d postgres -v ON_ERROR_STOP=1 -q)
"${S[@]}" -f "$HERE/fixture.sql"

call() {
  local role=$1 sql=$2
  psql -h "$WORK" -U postgres -d postgres -v ON_ERROR_STOP=1 -q -At -c "SET ROLE $role;" -c "$sql" 2>&1 || true
}
svc() { call service_role "$1"; }
su() { "${S[@]}" -Atc "$1"; }
fail() { echo "FAIL: $*"; exit 1; }
expect() { local got=$1 want=$2 what=$3; [ "$got" = "$want" ] || fail "$what: expected [$want], got [$got]"; echo "ok - $what"; }
expect_match() { local got=$1 pat=$2 what=$3; echo "$got" | grep -q -- "$pat" || fail "$what: expected /$pat/, got [$got]"; echo "ok - $what"; }

# Fingerprints of two synthetic decoy values (never real ones).
sha() { printf '%s' "$1" | { sha256sum 2>/dev/null || shasum -a 256; } | cut -c1-64; }
FP1=$(sha 'synthetic-decoy-one'); FP2=$(sha 'synthetic-decoy-two'); FPX=$(sha 'not-registered')
use() { svc "SELECT public.fn_security_decoy_record_use('$1', '$2', '$3', '$4', 'curl/8.4')"; }
alerts() { su "SELECT count(*) FROM public.operational_alert_events WHERE source = 'security-decoy' $1"; }

# 1. BEFORE.
expect_match "$(use "$FP1" world-hub /api/cron/x 198.51.100.7)" "does not exist" "before: there is no way to record a decoy use"

# 2. Install, twice.
for pass in 1 2; do
  "${PG[@]}" -f "$MIG" 2>"$WORK/install-$pass.txt" || { cat "$WORK/install-$pass.txt"; fail "install $pass"; }
  grep -q "security decoys: installed" "$WORK/install-$pass.txt" || { cat "$WORK/install-$pass.txt"; fail "install $pass said nothing"; }
done
echo "ok - installs, and a second install changes nothing"
expect "$(su "SELECT count(*) FROM smarter_private.security_decoy_settings")" "1" "one pepper, kept across installs"
expect "$(su "SELECT count(*) FROM smarter_private.security_decoy_credentials")" "0" "the probes left no registry row"
expect "$(su "SELECT count(*) FROM smarter_private.security_decoy_uses")" "0" "the probes left no use row"
expect "$(alerts "")" "0" "the probes left no alert"

# 3. Authority.
for r in anon authenticated; do
  expect_match "$(call $r "SELECT public.fn_security_decoy_record_use('$FP1', 'x', 'x', 'x', 'x')")" "permission denied" "$r cannot record a use"
  expect_match "$(call $r "SELECT public.fn_security_decoy_fingerprints()")" "permission denied" "$r cannot list fingerprints"
  expect_match "$(call $r "SELECT public.fn_security_decoy_register('$FP1', 'x', 'x')")" "permission denied" "$r cannot register a decoy"
  for t in security_decoy_credentials security_decoy_uses security_decoy_settings; do
    expect_match "$(call $r "SELECT count(*) FROM smarter_private.$t")" "permission denied" "$r cannot read $t"
  done
done
for t in security_decoy_credentials security_decoy_uses security_decoy_settings; do
  expect_match "$(svc "SELECT count(*) FROM smarter_private.$t")" "permission denied" "service_role reaches $t only through the functions"
done

svc "SELECT public.fn_security_decoy_register('$FP1', 'hub-cron-secret', 'synthetic location one')" >/dev/null
svc "SELECT public.fn_security_decoy_register('$FP2', 'engine-internal-key', 'synthetic location two')" >/dev/null
expect "$(svc "SELECT cardinality(public.fn_security_decoy_fingerprints())")" "2" "two decoys registered"

# 4. Not a decoy.
expect "$(use "$FPX" world-hub /api/cron/x 198.51.100.7)" '{"decoy": false}' "an unregistered value is not a decoy"
expect "$(su "SELECT count(*) FROM smarter_private.security_decoy_uses")" "0" "and records nothing"

# 5. One alert per source per hour.
first=$(use "$FP1" world-hub /api/cron/horse-posts 198.51.100.7)
expect_match "$first" '"alerted": true' "the first use from a source alerts"
for i in 1 2 3 4; do
  expect_match "$(use "$FP1" world-hub /api/cron/horse-posts 198.51.100.7)" '"alerted": false' "repeat use $i from the same source does not alert"
done
expect "$(alerts "")" "1" "five uses from one source: exactly one alert"
expect_match "$(use "$FP2" engine /internal/broadcast 198.51.100.7)" '"alerted": false' "another decoy from the same source in the hour does not alert"
expect "$(alerts "")" "1" "still exactly one alert for that source"
expect "$(su "SELECT uses || ' ' || array_to_string(decoy_labels, ',') || ' ' || array_to_string(components, ',') FROM smarter_private.security_decoy_uses")" "6 hub-cron-secret,engine-internal-key world-hub,engine" "the one row counts every use, decoy and component"
expect_match "$(use "$FP1" world-hub /api/news/digest 203.0.113.9)" '"alerted": true' "a second source alerts"
expect "$(alerts "")" "2" "two sources: two alerts"
# Move what is recorded one clock hour back (the rows and their alerts'
# hour-stamped keys), as if the hour had turned.
su "UPDATE smarter_private.security_decoy_uses SET hour_bucket = hour_bucket - interval '1 hour'; UPDATE public.operational_alert_events SET event_key = event_key || ':previous-hour'" >/dev/null
expect_match "$(use "$FP1" world-hub /api/cron/horse-posts 198.51.100.7)" '"alerted": true' "the same source in the next hour alerts once more"
expect "$(alerts "")" "3" "three alerts in all"

# 6. Evidence, and no raw address.
expect "$(su "SELECT concat_ws('|', payload->>'component', payload->>'route', length(payload->>'address_hash'), payload->>'user_agent', payload->>'target_task_id', severity, status) FROM public.operational_alert_events WHERE source = 'security-decoy' ORDER BY id LIMIT 1")" \
  "world-hub|/api/cron/horse-posts|64|curl/8.4|01a09b86-5ba8-7290-8657-1041f13dd3ca|critical|firing" "the alert carries component, route, address hash, user agent and the fleet address"
expect "$(su "SELECT count(*) FROM (SELECT payload::text t FROM public.operational_alert_events UNION ALL SELECT row_to_json(u)::text FROM smarter_private.security_decoy_uses u) x WHERE t LIKE '%198.51.100.7%' OR t LIKE '%203.0.113.9%'")" "0" "the raw address is stored nowhere"

# 6b. Resolution: a source quiet for a full clock hour resolves; a source
# still active does not; the fleet's investigation state is untouched.
su "UPDATE smarter_private.security_decoy_uses SET hour_bucket = hour_bucket - interval '3 hours'; UPDATE public.operational_alert_events SET payload = jsonb_set(payload, '{hour}', to_jsonb(((payload->>'hour')::timestamptz - interval '3 hours')))" >/dev/null
expect_match "$(use "$FP1" world-hub /api/cron/horse-posts 203.0.113.9)" '"alerted": true' "a source active again later alerts again"
expect "$(svc "SELECT public.fn_security_decoy_resolve_quiet()")" "0" "nothing more to resolve (the use above already resolved the quiet ones)"
expect "$(su "SELECT count(*) FROM public.operational_alert_events WHERE source = 'security-decoy' AND status = 'resolved'")" "3" "every quiet source's alert is resolved"
expect "$(su "SELECT count(*) FROM public.operational_alert_events WHERE source = 'security-decoy' AND status = 'firing'")" "1" "the active source's alert still fires"
expect "$(su "SELECT count(DISTINCT investigation_status) || investigation_status FROM public.operational_alert_events WHERE source = 'security-decoy' GROUP BY investigation_status")" "1new" "resolution leaves triage to the fleet"
expect_match "$(call authenticated "SELECT public.fn_security_decoy_resolve_quiet()")" "permission denied" "a browser cannot resolve alerts"

# 7. Flood.
su "DELETE FROM smarter_private.security_decoy_uses; DELETE FROM public.operational_alert_events" >/dev/null
for i in $(seq 1 40); do use "$FP1" world-hub /api/cron/x "192.0.2.$i" >/dev/null; done
expect "$(alerts "AND alertname = 'DecoyCredentialUsed'")" "30" "a flood raises 30 source alerts"
expect "$(alerts "AND alertname = 'DecoyCredentialFlood'")" "1" "and exactly one flood alert"
expect "$(su "SELECT count(*) FROM smarter_private.security_decoy_uses")" "40" "every source is still recorded"

# 8. Deactivated.
su "UPDATE smarter_private.security_decoy_credentials SET active = false WHERE fingerprint = '$FP2'" >/dev/null
expect "$(svc "SELECT cardinality(public.fn_security_decoy_fingerprints())")" "1" "a deactivated decoy is not listed"
expect "$(use "$FP2" engine /x 198.51.100.200)" '{"decoy": false}' "a deactivated decoy is not a decoy"

echo "PASS: security decoys native proof"
