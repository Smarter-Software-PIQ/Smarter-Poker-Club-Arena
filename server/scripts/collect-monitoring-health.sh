#!/usr/bin/env bash
#
# collect-monitoring-health.sh - emits the money, settlement and cron gauges
# that fifteen alert rules were already written against.
#
# On 2026-09-04 three incidents produced fifteen rules across alert-rules.yml
# and slo-rules.yml: settlement failure rate, the money-alert backlog, the
# undeclared-trigger register, and pg_cron/Open Claw liveness. Every one of
# them was written as `metric > threshold`. None of the metrics had a producer.
# An absent metric compared against a threshold yields an empty vector in
# PromQL, which is indistinguishable from healthy: the rules loaded, showed
# green, and could not fire. They stayed that way for seven days while four of
# the conditions they describe were true.
#
# This script is that producer. It runs OUTSIDE the engine container on
# purpose. The engine's own /metrics would be the shorter path, but a collector
# that dies with the process it watches cannot report on it, and every gauge
# here describes database state that matters whether or not the engine is up.
# It also keeps this work off the authoritative event loop, which is single
# threaded and already the scarcest resource on the box.
#
# Output is a node_exporter textfile, the same mechanism verify-recovery-stack.sh
# already uses. Writes are atomic (write to $OUT.$$, then mv).
#
# FAIL CLOSED: on any error this exits non-zero and LEAVES THE OLD FILE ALONE.
# The file's embedded collection timestamp then ages, the *_stale_seconds
# recording rules climb, and CronMetricsBlind / MoneyHealthBlind /
# SettlementMetricsBlind fire. A collector that cannot read the database must
# never publish a zero: a zero here is an all-clear it has not earned.
#
# Credentials are read from the engine's existing environment file. This script
# does not create, rotate, or embed any credential.
#
# Usage:  collect-monitoring-health.sh        # write the textfile, or fail
#         DRY_RUN=1 collect-monitoring-health.sh   # print, write nothing

set -uo pipefail

ENV_FILE="${ENGINE_ENV_FILE:-/opt/club-arena/server/.env}"
TEXTFILE_DIR="${TEXTFILE_DIR:-/var/lib/node-exporter-textfile}"
OUT="${OUT:-$TEXTFILE_DIR/club_arena_money_health.prom}"
TIMEOUT_SEC="${TIMEOUT_SEC:-25}"
SETTLEMENT_WINDOW_MINUTES="${SETTLEMENT_WINDOW_MINUTES:-5}"

die() { printf 'collect-monitoring-health: %s\n' "$1" >&2; exit 1; }

# WORLD HUB WEB AVAILABILITY & VERCEL BILLING PAUSE PROBE (2026-12-02,
# incident e00ab6af PagerDeliveryFailing). On 2026-12-02 03:01-10:51 Central,
# Vercel paused smarter.poker with HTTP 402 (x-vercel-error: DEPLOYMENT_DISABLED)
# for an unpaid invoice; nothing on engine-01 probed smarter.poker directly, and
# Alertmanager webhook failures blinded the operational inbox until Vercel resumed.
# This probe runs independently into its own textfile before any database read so
# neither DB slowness nor Vercel pause can hide it, and a network error never
# publishes a fake healthy 0 (fail closed: omit paused/status gauges when collect_ok=0).
#
# WHY A FAILED PROBE NAMES ITS KIND (2026-12-09, incident 567fc8dd
# PagerDeliveryFailing). From 09:58:59 to about 12:06 Chicago the smarter.poker
# registration had lapsed and the registrar parked it: the name resolved to
# parking addresses that could not complete TLS for smarter.poker, so every
# Alertmanager POST to https://smarter.poker/api/internal/alertmanager-page died
# in the handshake (48 failed attempts in fifteen minutes) and the inbox heard
# nothing from Alertmanager between 15:51:48Z and 18:06:10Z. Vercel and the
# database were healthy the whole time, so the 402 and 503 diagnoses in
# PagerDeliveryFailing's description both pointed the wrong way. A transport
# failure now records curl's exit code and its kind (dns, connect, tls,
# timeout, other) beside collect_ok=0, and WorldHubUnreachableFromMonitoring
# alerts on it, so the next time the cause is named by the alarm itself.
#
# WHOSE ROAD IS DOWN (2026-12-18, incidents e2e05fc7 and e3a900aa). From
# 04:50:53 to about 10:18 Chicago the hosting provider had suspended the
# account for an unpaid invoice and blocked every server's public address.
# smarter.poker served players the whole time, yet the alarm said smarter.poker
# had not answered: one destination cannot tell "the destination is down" from
# "this host has no internet". Two control hosts on unrelated networks are
# asked the same question in the same run. The first is an address, not a name,
# so a resolver fault is not read as a lost connection. No answer from either
# is smarter_poker_monitoring_host_egress_ok 0, and the two rules named
# WorldHubUnreachableFromMonitoring then say which side failed.
WEB_HEALTH_OUT="${WEB_HEALTH_OUT:-$TEXTFILE_DIR/smarter_poker_web_health.prom}"
WORLD_HUB_HEALTH_URL="${WORLD_HUB_HEALTH_URL:-https://smarter.poker/api/health}"
WEB_HEALTH_TIMEOUT_SEC="${WEB_HEALTH_TIMEOUT_SEC:-10}"
EGRESS_CONTROL_URLS="${EGRESS_CONTROL_URLS:-https://1.1.1.1/cdn-cgi/trace https://dns.google/resolve?name=example.com}"
#
# THIS PROBE RUNS FIRST, AND ITS CALLS RUN TOGETHER (2026-12-18). The unit that
# runs this script is killed at TimeoutStartSec=45s. The probe used to follow
# two database reads of up to 25 s each and ask its hosts one after another, so
# with every destination black-holed it would have published at about 70 s, 25 s
# after the kill: the case it exists for was the one it could not report. Today
# it reported only because the lookups failed faster than they timed out. First
# and in parallel, the worst case is WEB_HEALTH_TIMEOUT_SEC, whatever else fails.
#
# NOTHING HERE TOUCHES A DISK BEFORE THE RESULT (2026-12-18). Every answer is
# read through a pipe. An answer that never arrived (no curl, no process) is
# UNKNOWN and its gauge is omitted; only curl's own "no answer" is a 0. A full
# disk must never be read as a lost connection.
#
# A NAME SERVER FAULT IS A THIRD SIDE. If neither dns.google nor smarter.poker
# resolves while the address 1.1.1.1 answers, this host's lookups are broken:
# smarter_poker_monitoring_host_dns_ok 0.
PROBE_FORMAT='sp-probe %{http_code} %{time_namelookup}'
CONTROL_FDS=()
for control_url in $EGRESS_CONTROL_URLS; do
  exec {control_fd}< <(curl -sS -o /dev/null -w "$PROBE_FORMAT\n" --max-time 5 "$control_url" 2>/dev/null)
  CONTROL_FDS+=("$control_fd")
done
WEB_CURL_EXIT=0
WEB_ANSWER=$(curl -sS -D - -o /dev/null -w "\n$PROBE_FORMAT\n" --max-time "$WEB_HEALTH_TIMEOUT_SEC" "$WORLD_HUB_HEALTH_URL" 2>/dev/null) || WEB_CURL_EXIT=$?
CONTROL_ANSWERS=""
control_index=0
for control_url in $EGRESS_CONTROL_URLS; do
  control_fd="${CONTROL_FDS[$control_index]}"
  control_index=$((control_index + 1))
  control_answer=""
  read -r -t 6 -u "$control_fd" control_answer || true
  exec {control_fd}<&-
  CONTROL_ANSWERS+="$control_url $control_answer"$'\n'
done
WEB_HEALTH_RENDERED=$(CONTROL_ANSWERS="$CONTROL_ANSWERS" WEB_ANSWER="$WEB_ANSWER" WEB_COLLECTED_AT="$(date +%s)" WEB_CURL_EXIT="$WEB_CURL_EXIT" python3 - <<'PY'
import os, re, sys

PROBE = re.compile(r"sp-probe (\d{3}) ([\d.]+)\s*$")

def answer(text):
    """(http code, name resolved) or None when curl never reported."""
    m = PROBE.search(text)
    return (int(m.group(1)), float(m.group(2)) > 0) if m else None

ts = int(os.environ["WEB_COLLECTED_AT"])
headers = os.environ.get("WEB_ANSWER") or ""
hub = answer(headers)
if hub is None:
    # The probe itself did not run. Publish nothing: the last reading goes
    # stale and RoadProbeMetricsStale says so.
    sys.exit("smarter.poker probe produced no reading")
code = hub[0]
collect_ok = 1 if 100 <= code <= 599 else 0
exit_raw = (os.environ.get("WEB_CURL_EXIT") or "0").strip()
curl_exit = int(exit_raw) if exit_raw.isdigit() else 0
# curl exit codes: 6 could not resolve host; 7 could not connect; 28 timed out;
# 35/51/53/54/58/59/60/64/66/77/80/82/83/90/91 are TLS handshake, certificate
# or pinning failures (a parked or hijacked name lands here).
TLS_EXITS = {35, 51, 53, 54, 58, 59, 60, 64, 66, 77, 80, 82, 83, 90, 91}
if collect_ok:
    kind = "none"
elif curl_exit == 6:
    kind = "dns"
elif curl_exit == 7:
    kind = "connect"
elif curl_exit == 28:
    kind = "timeout"
elif curl_exit in TLS_EXITS:
    kind = "tls"
else:
    kind = "other"
lines = []
if collect_ok:
    vercel_err = ""
    for line in headers.splitlines():
        m = re.match(r"^\s*x-vercel-error\s*:\s*(.+?)\s*$", line, re.IGNORECASE)
        if m:
            vercel_err = m.group(1).strip().upper()
    paused = 1 if (code == 402 or vercel_err in ("DEPLOYMENT_DISABLED", "DEPLOYMENT_PAUSED")) else 0
    lines += [
        "# HELP smarter_poker_web_http_status Last HTTP status code returned by smarter.poker/api/health.",
        "# TYPE smarter_poker_web_http_status gauge",
        f"smarter_poker_web_http_status {code}",
        "# HELP smarter_poker_web_deployment_paused 1 when smarter.poker returned HTTP 402 or x-vercel-error DEPLOYMENT_DISABLED/DEPLOYMENT_PAUSED, else 0.",
        "# TYPE smarter_poker_web_deployment_paused gauge",
        f"smarter_poker_web_deployment_paused {paused}",
    ]
lines += [
    "# HELP smarter_poker_web_health_collected_timestamp_seconds Unix time the World Hub web availability probe ran.",
    "# TYPE smarter_poker_web_health_collected_timestamp_seconds gauge",
    f"smarter_poker_web_health_collected_timestamp_seconds {ts}",
    "# HELP smarter_poker_web_health_collect_ok 1 when smarter.poker answered with an HTTP status code, else 0.",
    "# TYPE smarter_poker_web_health_collect_ok gauge",
    f"smarter_poker_web_health_collect_ok {collect_ok}",
    "# HELP smarter_poker_web_probe_curl_exit_code curl exit code of the last smarter.poker/api/health probe (0 when it answered).",
    "# TYPE smarter_poker_web_probe_curl_exit_code gauge",
    f"smarter_poker_web_probe_curl_exit_code {0 if collect_ok else curl_exit}",
    "# HELP smarter_poker_web_probe_failure 1 for the kind of transport failure of the last smarter.poker probe (dns, connect, tls, timeout, other); all 0 when it answered.",
    "# TYPE smarter_poker_web_probe_failure gauge",
]
lines += [f'smarter_poker_web_probe_failure{{kind="{k}"}} {1 if kind == k else 0}'
          for k in ("dns", "connect", "tls", "timeout", "other")]
controls = []
for row in (os.environ.get("CONTROL_ANSWERS") or "").splitlines():
    url, _, rest = row.partition(" ")
    if url:
        controls.append((url, answer(rest)))
read = [a for _, a in controls]
if any(a and 100 <= a[0] <= 599 for a in read):
    egress_ok = 1
elif read and all(read):
    egress_ok = 0
else:
    egress_ok = None
# Only a control that is a NAME says anything about lookups.
named = [a for u, a in controls if not re.match(r"https?://[\d.]+(?:[:/]|$)", u)]
if (hub[1] and curl_exit != 6) or any(a and a[1] for a in named):
    dns_ok = 1
elif named and all(named):
    dns_ok = 0
else:
    dns_ok = None
if egress_ok is not None:
    lines += [
        "# HELP smarter_poker_monitoring_host_egress_ok 1 when an independent outside host answered this monitoring host in the same run, 0 when none did; absent when that could not be read.",
        "# TYPE smarter_poker_monitoring_host_egress_ok gauge",
        f"smarter_poker_monitoring_host_egress_ok {egress_ok}",
    ]
if dns_ok is not None:
    lines += [
        "# HELP smarter_poker_monitoring_host_dns_ok 1 when this monitoring host resolved smarter.poker or an independent name in the same run, 0 when it resolved neither; absent when that could not be read.",
        "# TYPE smarter_poker_monitoring_host_dns_ok gauge",
        f"smarter_poker_monitoring_host_dns_ok {dns_ok}",
    ]
print("\n".join(lines))
PY
) || WEB_HEALTH_RENDERED=""
if [ -n "${DRY_RUN:-}" ]; then
  printf '%s\n' "$WEB_HEALTH_RENDERED"
elif [ -n "$WEB_HEALTH_RENDERED" ]; then
  mkdir -p "$TEXTFILE_DIR" || die "cannot create $TEXTFILE_DIR"
  WEB_TMP="$WEB_HEALTH_OUT.$$"
  if printf '%s\n' "$WEB_HEALTH_RENDERED" > "$WEB_TMP"; then
    mv -f "$WEB_TMP" "$WEB_HEALTH_OUT" || rm -f "$WEB_TMP"
  else
    rm -f "$WEB_TMP"
  fi
fi

[ -r "$ENV_FILE" ] || die "cannot read $ENV_FILE (set ENGINE_ENV_FILE)"

# Read only the two keys needed, without sourcing the file: the engine env
# carries values with characters that a `source` would execute.
read_key() {
  sed -n "s/^[[:space:]]*$1[[:space:]]*=[[:space:]]*//p" "$ENV_FILE" \
    | tail -n 1 | sed -e 's/^"//' -e 's/"$//' -e "s/^'//" -e "s/'$//" -e 's/[[:space:]]*$//'
}

SUPABASE_URL="$(read_key SUPABASE_URL)"
SERVICE_KEY="$(read_key SUPABASE_SERVICE_ROLE_KEY)"
[ -n "$SUPABASE_URL" ] || die "SUPABASE_URL is not set in $ENV_FILE"
[ -n "$SERVICE_KEY" ] || die "SUPABASE_SERVICE_ROLE_KEY is not set in $ENV_FILE"
SUPABASE_URL="${SUPABASE_URL%/}"

# THE ADMISSION POLICY IS JUDGED ON ITS OWN, BEFORE ANYTHING ELSE CAN FAIL
# (incident 3aabeee7, 2026-11-19 23:02-23:17 CST). The policy used to be read
# at the END of this script and published in the money file, and its freshness
# was the money snapshot's timestamp. So when fn_monitoring_health_snapshot
# timed out under database load, `die` left nothing written, the snapshot
# timestamp aged past 180s and HorseFleetThroughputPolicyUnknown paged CRITICAL
# "policy cannot be read" - while the catalog-only policy RPC was answering in
# milliseconds the whole time (incident fa23c973, 2026-11-14, was the same
# shape). The snapshot's own staleness still pages as MoneyHealthBlind and its
# siblings; it is not this alarm's fact. The policy is now read first, written
# atomically to its OWN textfile with its OWN collection timestamp, and
# sp:lightning_admission_policy:readable judges it by that timestamp alone.
POLICY_OUT="${POLICY_OUT:-$TEXTFILE_DIR/club_arena_admission_policy.prom}"
# The relative cash baseline must not compare different installed admission
# contracts. An owner-approved pace change is not a loss of dealing capacity.
# This catalog-only RPC follows the installed function, including a body change
# at the same migration version. Failure is unknown, never fingerprint zero.
CASH_POLICY_BODY=$(curl -sS --max-time "$TIMEOUT_SEC" \
  -X POST "$SUPABASE_URL/rest/v1/rpc/fn_lightning_admission_policy" \
  -H "apikey: $SERVICE_KEY" \
  -H "Authorization: Bearer $SERVICE_KEY" \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json' -d '{}' 2>&1) || CASH_POLICY_BODY=''
# The engine's planned population/seat curve is a separate admission owner.
# Unknown/missing policy is not an old-policy sample and never becomes zero.
CASH_POPULATION_BODY=$(curl -sS --max-time "$TIMEOUT_SEC" \
  "http://127.0.0.1:8080/health" 2>/dev/null) || CASH_POPULATION_BODY=''
CASH_POLICY_RENDERED=$(POLICY_COLLECTED_AT="$(date +%s)" python3 - "$CASH_POLICY_BODY" 3<<<"$CASH_POPULATION_BODY" <<'PY'
import hashlib, json, os, sys
lines = []
ok = 0
try:
    rows = json.loads(sys.argv[1])
    if not isinstance(rows, list) or len(rows) != 1 or not isinstance(rows[0], dict):
        raise ValueError('policy row is unavailable')
    fingerprint = rows[0].get('fingerprint')
    if type(fingerprint) is not int or not 0 <= fingerprint < 2**52:
        raise ValueError('policy fingerprint is unavailable')
    # Health includes growing diagnostics; never put it in argv (Linux's
    # per-argument limit is 128 KiB). FD 3 streams it independently of the
    # Python program on stdin, with no intermediate health file.
    with os.fdopen(3) as health_stream:
        health = json.load(health_stream)
    schedule = health.get('horseWorkSchedule')
    if not isinstance(schedule, dict):
        raise ValueError('engine cash population policy is unavailable')
    # v1 compatibility is selected by a proven immutable release, but its
    # identity is the admission semantics, not that build. This fingerprint
    # was calculated with the engine's v1 algorithm over that release's full
    # 1,440-minute curve and variant/stake matrix (retained regression fixture).
    legacy_release = '3529e86663daa427b380a8ab9bd09347270c670e'
    legacy_population = 2624902867899093
    if 'policyFingerprint' in schedule:
        population = schedule['policyFingerprint']
        if type(population) is not int or not 0 <= population < 2**52:
            raise ValueError('engine cash population policy is unavailable')
    else:
        if health.get('releaseSha') != legacy_release:
            raise ValueError('engine cash population policy is unavailable')
        population = legacy_population
    # Keep the already-published key for these exact semantics, including a
    # routine replacement that adds the fingerprint field and a rollback.
    # The string is a stable wire alias, never the currently serving SHA.
    # Different population fingerprints or SQL definitions remain different
    # cohorts; unknown releases and malformed fields still fail closed.
    if population == legacy_population:
        population = 'legacy-release:' + legacy_release
    contract = schedule.get('cashAdmissionContract')
    if contract is None and health.get('releaseSha') == legacy_release:
        contract = 'cash-population/v1'
    if contract == 'cash-population/v1':
        # Exactly the existing legacy wire key, including migration-first and rollback.
        policy_key = f'{fingerprint}:{population}'
    elif contract == 'cash-hourly-tables/v1':
        hourly = rows[0].get('hourly_fingerprint')
        if rows[0].get('hourly_contract') != contract or type(hourly) is not int or not 0 <= hourly < 2**52:
            raise ValueError('hourly cash admission policy is unavailable')
        # Adoption is explicit before the first hand-boundary close. Never key
        # on the current instance, enablement row, wall clock or observed seats.
        policy_key = f'{fingerprint}:{population}:{contract}:{hourly}'
    else:
        raise ValueError('engine cash admission contract is unavailable')
    fingerprint = int(hashlib.sha256(policy_key.encode()).hexdigest()[:13], 16)
    lines = ['# HELP poker_lightning_admission_policy_fingerprint Exact 52-bit SQL admission and engine population-policy cohort; not a numeric capacity.',
             '# TYPE poker_lightning_admission_policy_fingerprint gauge',
             f'poker_lightning_admission_policy_fingerprint {fingerprint:d}']
    ok = 1
except Exception as exc:
    sys.stderr.write(f'collect-monitoring-health: cash admission policy unavailable: {exc}\n')
lines += ['# HELP poker_lightning_admission_policy_collected_timestamp_seconds Unix time this run judged the admission policy; its own freshness, independent of the money snapshot.',
          '# TYPE poker_lightning_admission_policy_collected_timestamp_seconds gauge',
          f'poker_lightning_admission_policy_collected_timestamp_seconds {int(os.environ["POLICY_COLLECTED_AT"])}']
lines += ['# HELP poker_lightning_admission_policy_collect_ok 1 when the installed admission contract was read this run, else 0.',
          '# TYPE poker_lightning_admission_policy_collect_ok gauge',
          f'poker_lightning_admission_policy_collect_ok {ok}']
print('\n'.join(lines))
PY
) || CASH_POLICY_RENDERED="poker_lightning_admission_policy_collected_timestamp_seconds $(date +%s)
poker_lightning_admission_policy_collect_ok 0"
if [ -n "${DRY_RUN:-}" ]; then
  printf '%s\n' "$CASH_POLICY_RENDERED"
else
  mkdir -p "$TEXTFILE_DIR" || die "cannot create $TEXTFILE_DIR"
  POLICY_TMP="$POLICY_OUT.$$"
  if printf '%s\n' "$CASH_POLICY_RENDERED" > "$POLICY_TMP"; then
    mv -f "$POLICY_TMP" "$POLICY_OUT" || rm -f "$POLICY_TMP"
  else
    rm -f "$POLICY_TMP"
  fi
fi

# THE NAMES THE PLATFORM STANDS ON ARE WATCHED BEFORE THEY LAPSE (2026-12-10,
# incident 567fc8dd). The smarter.poker registration (registrar NameCheap, not
# Vercel: Vercel only hosts the DNS zone, so its "renew" flag means nothing
# here) expired at 09:58:59 Chicago on 2026-12-09; the registrar parked the
# name and every web page, API call and Alertmanager delivery failed until it
# was renewed (now to 2027-12-09). Nothing had said a word about the date in
# the year before. This reads each production domain's expiration from public
# RDAP (the IANA bootstrap names each TLD's server) at most every six hours
# into its own textfile; DomainRegistrationExpiresWithin30Days and
# DomainRegistrationExpiresWithin7Days alert on it, and
# DomainRegistrationExpiryUnreadable says when the date cannot be read.
# bekavactrading.com is on the list because the delivery-loss email goes
# there (alertmanager.yml, email-delivery-loss); the PepNationLab names share
# the Vercel team. A failed lookup keeps the last expiration it read and says
# check_ok 0: it never invents a date and never drops a known one.
#
# THE EXPIRY READS NEVER STARVE THE MONEY GAUGES (2026-12-18). Both expiry
# blocks run before the money snapshot. One host after another at 20 s each,
# a few silent hosts outlived the unit's 45 s, so the run was killed before it
# wrote anything, every minute. Each block's reads now run together.
EXPIRY_READ_TIMEOUT_SEC="${EXPIRY_READ_TIMEOUT_SEC:-5}"
DOMAIN_EXPIRY_OUT="${DOMAIN_EXPIRY_OUT:-$TEXTFILE_DIR/smarter_poker_domain_expiry.prom}"
DOMAIN_EXPIRY_DOMAINS="${DOMAIN_EXPIRY_DOMAINS:-smarter.poker bekavactrading.com pepnationlab.com pepnationlabs.com pepnationrx.com}"
DOMAIN_EXPIRY_REFRESH_MIN="${DOMAIN_EXPIRY_REFRESH_MIN:-360}"
if [ -n "${DRY_RUN:-}" ] || [ ! -f "$DOMAIN_EXPIRY_OUT" ] \
   || [ -z "$(find "$DOMAIN_EXPIRY_OUT" -mmin "-$DOMAIN_EXPIRY_REFRESH_MIN" 2>/dev/null)" ]; then
  DOMAIN_TMPDIR=$(mktemp -d "${TMPDIR:-/tmp}/sp-domain-expiry.XXXXXX" 2>/dev/null || echo "/tmp/sp-domain-expiry.$$")
  mkdir -p "$DOMAIN_TMPDIR"
  curl -sS --max-time "$EXPIRY_READ_TIMEOUT_SEC" -o "$DOMAIN_TMPDIR/bootstrap.json" 'https://data.iana.org/rdap/dns.json' 2>/dev/null \
    || rm -f "$DOMAIN_TMPDIR/bootstrap.json"
  for domain in $DOMAIN_EXPIRY_DOMAINS; do
    base=""
    if [ -s "$DOMAIN_TMPDIR/bootstrap.json" ]; then
      base=$(DOMAIN="$domain" BOOT="$DOMAIN_TMPDIR/bootstrap.json" python3 -c '
import json, os
tld = os.environ["DOMAIN"].rsplit(".", 1)[-1].lower()
try:
    services = json.load(open(os.environ["BOOT"])).get("services", [])
except Exception:
    services = []
for tlds, urls in services:
    if tld in [t.lower() for t in tlds] and urls:
        print(next((u for u in urls if u.startswith("https://")), urls[0]))
        break
' 2>/dev/null)
    fi
    if [ -n "$base" ]; then
      { curl -sS --max-time "$EXPIRY_READ_TIMEOUT_SEC" -H 'Accept: application/rdap+json' \
        -o "$DOMAIN_TMPDIR/$domain.json" "${base%/}/domain/$domain" 2>/dev/null \
        || rm -f "$DOMAIN_TMPDIR/$domain.json"; } &
    fi
  done
  wait
  DOMAIN_EXPIRY_RENDERED=$(DOMAINS="$DOMAIN_EXPIRY_DOMAINS" DIR="$DOMAIN_TMPDIR" PREVIOUS="$DOMAIN_EXPIRY_OUT" python3 - <<'PY'
import json, os, re, time
from datetime import datetime

previous = {}
try:
    for line in open(os.environ["PREVIOUS"]):
        m = re.match(r'smarter_poker_domain_expiry_timestamp_seconds\{domain="([^"]+)"\} (\d+)', line)
        if m:
            previous[m.group(1)] = int(m.group(2))
except OSError:
    pass

def expiry(path):
    try:
        doc = json.load(open(path))
    except Exception:
        return None
    for event in doc.get("events") or []:
        if str(event.get("eventAction", "")).lower() == "expiration":
            raw = str(event.get("eventDate", "")).replace("Z", "+00:00")
            try:
                return int(datetime.fromisoformat(raw).timestamp())
            except ValueError:
                return None
    return None

lines = [
    "# HELP smarter_poker_domain_expiry_timestamp_seconds Registration expiration of a production domain, from public RDAP.",
    "# TYPE smarter_poker_domain_expiry_timestamp_seconds gauge",
]
ok_lines = [
    "# HELP smarter_poker_domain_expiry_check_ok 1 when the last RDAP lookup of the domain returned an expiration date, else 0.",
    "# TYPE smarter_poker_domain_expiry_check_ok gauge",
]
for domain in os.environ["DOMAINS"].split():
    value = expiry(os.path.join(os.environ["DIR"], domain + ".json"))
    ok_lines.append(f'smarter_poker_domain_expiry_check_ok{{domain="{domain}"}} {1 if value else 0}')
    value = value or previous.get(domain)
    if value:
        lines.append(f'smarter_poker_domain_expiry_timestamp_seconds{{domain="{domain}"}} {value}')
lines += ok_lines
lines += [
    "# HELP smarter_poker_domain_expiry_collected_timestamp_seconds When the domain expirations were last looked up.",
    "# TYPE smarter_poker_domain_expiry_collected_timestamp_seconds gauge",
    f"smarter_poker_domain_expiry_collected_timestamp_seconds {int(time.time())}",
]
print("\n".join(lines))
PY
  ) || DOMAIN_EXPIRY_RENDERED=""
  rm -rf "$DOMAIN_TMPDIR"
  if [ -n "${DRY_RUN:-}" ]; then
    printf '%s\n' "$DOMAIN_EXPIRY_RENDERED"
  elif [ -n "$DOMAIN_EXPIRY_RENDERED" ]; then
    mkdir -p "$TEXTFILE_DIR" || die "cannot create $TEXTFILE_DIR"
    DOMAIN_TMP="$DOMAIN_EXPIRY_OUT.$$"
    if printf '%s\n' "$DOMAIN_EXPIRY_RENDERED" > "$DOMAIN_TMP"; then
      mv -f "$DOMAIN_TMP" "$DOMAIN_EXPIRY_OUT" || rm -f "$DOMAIN_TMP"
    else
      rm -f "$DOMAIN_TMP"
    fi
  fi
fi

# A CERTIFICATE IS WATCHED BEFORE IT LAPSES TOO (2026-12-17). A lapsed TLS
# certificate fails every browser, API call and Alertmanager delivery the same
# way a lapsed registration did on 2026-12-09, and until now the only check
# was a weekly GitHub issue (scripts/ci/check-tls-dns-drift.mjs) that reaches
# no inbox. This reads the certificate each production host actually serves
# (the end date of the leaf in curl's handshake log) at most every six hours into
# its own textfile; TlsCertificateExpiresWithin21Days, TlsCertificateExpiresWithin7Days
# and TlsCertificateExpiryUnreadable alert on it. The hosts are the ones the
# platform and the engine stand on: the site, Commander, the event bus, the
# engine, the static origin and the Supabase sign-in domain. A failed read
# keeps the last end date it saw and says check_ok 0; it never invents one.
TLS_EXPIRY_OUT="${TLS_EXPIRY_OUT:-$TEXTFILE_DIR/smarter_poker_tls_cert_expiry.prom}"
TLS_EXPIRY_HOSTS="${TLS_EXPIRY_HOSTS:-smarter.poker commander.smarter.poker bus.smarter.poker engine.smarter.poker ca-static.smarter.poker auth.smarter.poker}"
TLS_EXPIRY_REFRESH_MIN="${TLS_EXPIRY_REFRESH_MIN:-360}"
if [ -n "${DRY_RUN:-}" ] || [ ! -f "$TLS_EXPIRY_OUT" ] \
   || [ -z "$(find "$TLS_EXPIRY_OUT" -mmin "-$TLS_EXPIRY_REFRESH_MIN" 2>/dev/null)" ]; then
  TLS_TMPDIR=$(mktemp -d "${TMPDIR:-/tmp}/sp-tls-expiry.XXXXXX" 2>/dev/null || echo "/tmp/sp-tls-expiry.$$")
  mkdir -p "$TLS_TMPDIR"
  for host in $TLS_EXPIRY_HOSTS; do
    # -k only so an expired or wrong certificate still shows its end date; a
    # HEAD request, nothing is sent and the body is discarded.
    curl -sS -k -v -I --max-time "$EXPIRY_READ_TIMEOUT_SEC" -o /dev/null "https://$host/" \
      2> "$TLS_TMPDIR/$host.tls" &
  done
  wait
  TLS_EXPIRY_RENDERED=$(HOSTS="$TLS_EXPIRY_HOSTS" DIR="$TLS_TMPDIR" PREVIOUS="$TLS_EXPIRY_OUT" python3 - <<'PY'
import os, re, time
from datetime import datetime, timezone

previous = {}
try:
    for line in open(os.environ["PREVIOUS"]):
        m = re.match(r'smarter_poker_tls_cert_expiry_timestamp_seconds\{(?:cert_)?host="([^"]+)"\} (\d+)', line)
        if m:
            previous[m.group(1)] = int(m.group(2))
except OSError:
    pass

def enddate(path):
    try:
        text = open(path, errors="replace").read()
    except OSError:
        return None
    m = re.search(r'expire date:\s*([A-Z][a-z]{2} +\d{1,2} \d{2}:\d{2}:\d{2} \d{4}) GMT', text)
    if not m:
        return None
    try:
        return int(datetime.strptime(m.group(1), "%b %d %H:%M:%S %Y").replace(tzinfo=timezone.utc).timestamp())
    except ValueError:
        return None

lines = [
    "# HELP smarter_poker_tls_cert_expiry_timestamp_seconds End date of the TLS certificate a production host serves.",
    "# TYPE smarter_poker_tls_cert_expiry_timestamp_seconds gauge",
]
ok_lines = [
    "# HELP smarter_poker_tls_cert_expiry_check_ok 1 when the last read of the host's certificate returned an end date, else 0.",
    "# TYPE smarter_poker_tls_cert_expiry_check_ok gauge",
]
for host in os.environ["HOSTS"].split():
    value = enddate(os.path.join(os.environ["DIR"], host + ".tls"))
    ok_lines.append(f'smarter_poker_tls_cert_expiry_check_ok{{cert_host="{host}"}} {1 if value else 0}')
    value = value or previous.get(host)
    if value:
        lines.append(f'smarter_poker_tls_cert_expiry_timestamp_seconds{{cert_host="{host}"}} {value}')
lines += ok_lines
lines += [
    "# HELP smarter_poker_tls_cert_expiry_collected_timestamp_seconds When the certificates were last read.",
    "# TYPE smarter_poker_tls_cert_expiry_collected_timestamp_seconds gauge",
    f"smarter_poker_tls_cert_expiry_collected_timestamp_seconds {int(time.time())}",
]
print("\n".join(lines))
PY
  ) || TLS_EXPIRY_RENDERED=""
  rm -rf "$TLS_TMPDIR"
  if [ -n "${DRY_RUN:-}" ]; then
    printf '%s\n' "$TLS_EXPIRY_RENDERED"
  elif [ -n "$TLS_EXPIRY_RENDERED" ]; then
    mkdir -p "$TEXTFILE_DIR" || die "cannot create $TEXTFILE_DIR"
    TLS_TMP="$TLS_EXPIRY_OUT.$$"
    if printf '%s\n' "$TLS_EXPIRY_RENDERED" > "$TLS_TMP"; then
      mv -f "$TLS_TMP" "$TLS_EXPIRY_OUT" || rm -f "$TLS_TMP"
    else
      rm -f "$TLS_TMP"
    fi
  fi
fi

BODY=$(curl -sS --max-time "$TIMEOUT_SEC" \
  -X POST "$SUPABASE_URL/rest/v1/rpc/fn_monitoring_health_snapshot" \
  -H "apikey: $SERVICE_KEY" \
  -H "Authorization: Bearer $SERVICE_KEY" \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json' \
  -d "{\"p_window_minutes\": $SETTLEMENT_WINDOW_MINUTES}" 2>&1) \
  || die "RPC call failed: $BODY"

RENDERED=$(COLLECTED_AT="$(date +%s)" python3 - "$BODY" <<'PY'
import json, os, sys

raw = sys.argv[1]
try:
    payload = json.loads(raw)
except Exception as exc:
    sys.stderr.write(f"response was not JSON: {exc}: {raw[:300]}\n")
    sys.exit(1)

if isinstance(payload, dict) and payload.get("message"):
    sys.stderr.write(f"PostgREST error: {payload.get('message')}\n")
    sys.exit(1)
if isinstance(payload, list):
    if not payload:
        sys.stderr.write("snapshot returned no rows\n")
        sys.exit(1)
    row = payload[0]
elif isinstance(payload, dict):
    row = payload
else:
    sys.stderr.write(f"unexpected snapshot shape: {type(payload).__name__}\n")
    sys.exit(1)

# name -> (column, help, prometheus type)
GAUGES = [
    ("poker_settlement_failure_rate", "settlement_failure_rate",
     "Share of terminal settlements in the window that ended failed (0 to 1)."),
    ("poker_settlement_window_hands", "settlement_window_hands",
     "Settlements that reached final in the window."),
    ("poker_settlement_stuck", "settlement_stuck",
     "Settlements in the window that are neither final nor failed."),
    ("poker_money_undeclared_triggers", "money_undeclared_triggers",
     "Live triggers on money or seat tables with no row in ca_declared_money_triggers."),
    ("poker_financial_alerts_unresolved", "financial_alerts_unresolved",
     "Unresolved rows in financial_alerts."),
    ("poker_financial_alerts_stale_critical", "financial_alerts_stale_critical",
     "Unresolved critical financial alerts older than 24 hours."),
    ("poker_financial_alerts_distinct_conditions", "financial_alerts_distinct_conditions",
     "Distinct sources among unresolved financial alerts."),
    ("poker_cron_pg_runs", "cron_pg_runs",
     "pg_cron job runs started in the last hour."),
    ("poker_cron_pg_failures", "cron_pg_failures",
     "pg_cron job runs in the last hour that did not succeed."),
    ("poker_cron_openclaw_stale", "cron_openclaw_stale",
     "Open Claw jobs past their own staleness threshold."),
    ("poker_cron_openclaw_worst_silence_minutes", "cron_openclaw_worst_silence_minutes",
     "Minutes since the last success of the most silent STALE Open Claw job."),
    ("poker_cron_jobs_skipping_all_work", "cron_jobs_skipping_all_work",
     "Jobs whose latest logged success skipped all their work and which have done none in 24h."),
]

lines = []
missing = []
for metric, column, help_text in GAUGES:
    if column not in row or row[column] is None:
        # failure_rate is NULL when nothing settled at all; that is a real
        # reading, not a gap, and 0 failures out of 0 is a 0 rate.
        if column == "settlement_failure_rate":
            value = 0.0
        else:
            missing.append(column)
            continue
    else:
        value = row[column]
    try:
        value = float(value)
    except (TypeError, ValueError):
        missing.append(column)
        continue
    lines.append(f"# HELP {metric} {help_text}")
    lines.append(f"# TYPE {metric} gauge")
    lines.append(f"{metric} {value:g}")

if missing:
    sys.stderr.write("snapshot is missing column(s): " + ", ".join(missing) + "\n")
    sys.exit(1)

collected = int(os.environ["COLLECTED_AT"])
lines.append("# HELP poker_health_collected_timestamp_seconds Unix time of the last successful money, settlement and cron health collection.")
lines.append("# TYPE poker_health_collected_timestamp_seconds gauge")
lines.append(f"poker_health_collected_timestamp_seconds {collected}")
print("\n".join(lines))
PY
) || die "could not render the snapshot"

# ── Client error gauges (2026-10-03) ─────────────────────────────────────
# What players' browsers report through public.fn_report_client_errors, read
# back as three gauges for the ClientErrorSpike alert. This half is NOT fail
# closed, on purpose: the money, settlement and cron gauges above must never be
# withheld because the client-error read failed, so a failure here only drops
# these series and sets poker_client_error_collect_ok to 0.
CLIENT_BODY=$(curl -sS --max-time "$TIMEOUT_SEC" \
  -X POST "$SUPABASE_URL/rest/v1/rpc/fn_client_error_health" \
  -H "apikey: $SERVICE_KEY" \
  -H "Authorization: Bearer $SERVICE_KEY" \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json' \
  -d '{}' 2>&1) || CLIENT_BODY=''
CLIENT_RENDERED=$(python3 - "$CLIENT_BODY" <<'PY'
import json, sys

GAUGES = [
    ("poker_client_errors_10m", "client_errors_10m",
     "Client errors reported by players' browsers in the last 10 minutes (occurrences, automated sessions excluded)."),
    ("poker_client_error_users_10m", "client_error_users_10m",
     "Distinct players who reported any client error in the last 10 minutes."),
    ("poker_client_error_top_code_users_10m", "client_error_top_code_users_10m",
     "Distinct players who hit the single most widespread client error code in the last 10 minutes."),
]

lines = []
collected = 1
try:
    payload = json.loads(sys.argv[1])
    row = payload[0] if isinstance(payload, list) else payload
    for metric, column, help_text in GAUGES:
        value = float(row[column])
        lines += [f"# HELP {metric} {help_text}", f"# TYPE {metric} gauge", f"{metric} {value:g}"]
except Exception as exc:
    sys.stderr.write(f"collect-monitoring-health: client error gauges skipped: {exc}\n")
    lines = []
    collected = 0
# A FREEZE REFUSAL IS COUNTED BY NAME (2026-11-07, migration 20261107210000).
# Real players refused by the maintenance freeze, read for the info alert
# PlayersRefusedDuringFreeze. Optional on purpose: a database that predates the
# migration has no such columns, and that must never drop the three gauges
# above, so these two are rendered only when both columns are present.
FREEZE_GAUGES = [
    ("poker_client_freeze_refusals_10m", "freeze_refusals_10m",
     "Entries refused by the maintenance freeze in real players' browsers in the last 10 minutes (occurrences; automated sessions and horses excluded)."),
    ("poker_client_freeze_refusal_users_10m", "freeze_refusal_users_10m",
     "Distinct real players refused by the maintenance freeze in the last 10 minutes."),
]
if collected:
    try:
        freeze_lines = []
        for metric, column, help_text in FREEZE_GAUGES:
            value = float(row[column])
            freeze_lines += [f"# HELP {metric} {help_text}", f"# TYPE {metric} gauge", f"{metric} {value:g}"]
        lines += freeze_lines
    except Exception as exc:
        sys.stderr.write(f"collect-monitoring-health: freeze refusal gauges skipped: {exc}\n")
lines += [
    "# HELP poker_client_error_collect_ok 1 when the client error gauges were read this run, else 0.",
    "# TYPE poker_client_error_collect_ok gauge",
    f"poker_client_error_collect_ok {collected}",
]
print("\n".join(lines))
PY
) || CLIENT_RENDERED='poker_client_error_collect_ok 0'
RENDERED="$RENDERED
$CLIENT_RENDERED"

# ── Players who could not enter a tournament (2026-12-24) ────────────────
# src/lib/entryCardWatch.ts reports a Sign Up card whose Confirm button is out
# of view, and a card closed and reopened within seconds. Neither is a failure,
# so neither reaches ClientErrorSpike. Distinct players behind each code in the
# last 10 minutes, for PlayersCouldNotEnterTournament. NOT fail closed, like the
# client error half: a failed read drops these series and sets
# poker_entry_card_collect_ok to 0, never the gauges above.
ENTRY_SINCE=$(python3 -c 'import datetime as d; print((d.datetime.now(d.timezone.utc)-d.timedelta(minutes=10)).strftime("%Y-%m-%dT%H:%M:%SZ"))')
ENTRY_BODY=$(curl -sS --max-time "$TIMEOUT_SEC" \
  "$SUPABASE_URL/rest/v1/client_error_events?select=user_id,code&code=in.(ENTRY_CONFIRM_HIDDEN,ENTRY_CARD_REOPENED)&automated=is.false&received_at=gte.$ENTRY_SINCE&limit=1000" \
  -H "apikey: $SERVICE_KEY" \
  -H "Authorization: Bearer $SERVICE_KEY" \
  -H 'Accept: application/json' 2>&1) || ENTRY_BODY=''
ENTRY_RENDERED=$(python3 - "$ENTRY_BODY" <<'PY'
import json, sys

GAUGES = [
    ("poker_entry_confirm_hidden_users_10m", "ENTRY_CONFIRM_HIDDEN",
     "Distinct players whose tournament entry card was open with Confirm out of view in the last 10 minutes."),
    ("poker_entry_card_reopened_users_10m", "ENTRY_CARD_REOPENED",
     "Distinct players who closed and reopened the same event's entry card within 15 seconds, in the last 10 minutes."),
]
lines = []
collected = 1
try:
    rows = json.loads(sys.argv[1])
    if not isinstance(rows, list):
        raise ValueError(f"expected rows, got {str(rows)[:200]}")
    for metric, code, help_text in GAUGES:
        users = len({row["user_id"] for row in rows if row["code"] == code})
        lines += [f"# HELP {metric} {help_text}", f"# TYPE {metric} gauge", f"{metric} {users}"]
except Exception as exc:
    sys.stderr.write(f"collect-monitoring-health: entry card gauges skipped: {exc}\n")
    lines = []
    collected = 0
lines += [
    "# HELP poker_entry_card_collect_ok 1 when the entry card gauges were read this run, else 0.",
    "# TYPE poker_entry_card_collect_ok gauge",
    f"poker_entry_card_collect_ok {collected}",
]
print("\n".join(lines))
PY
) || ENTRY_RENDERED='poker_entry_card_collect_ok 0'
RENDERED="$RENDERED
$ENTRY_RENDERED"

# ── Players the terms are keeping out (2026-12-24) ───────────────────────
# From 10:26 to 14:17 UTC the database refused the terms this client sends:
# 21 players could not enter Club Arena and nothing was raised, because they
# came a few an hour and ClientErrorSpike needs ten in ten minutes. Distinct
# players refused in the last 60 minutes, for PlayersLockedOutByTerms. NOT fail
# closed, like the two reads above.
TERMS_SINCE=$(python3 -c 'import datetime as d; print((d.datetime.now(d.timezone.utc)-d.timedelta(minutes=60)).strftime("%Y-%m-%dT%H:%M:%SZ"))')
TERMS_BODY=$(curl -sS --max-time "$TIMEOUT_SEC" \
  "$SUPABASE_URL/rest/v1/client_error_events?select=user_id&message=ilike.*Terms%20have%20changed*&automated=is.false&received_at=gte.$TERMS_SINCE&limit=1000" \
  -H "apikey: $SERVICE_KEY" \
  -H "Authorization: Bearer $SERVICE_KEY" \
  -H 'Accept: application/json' 2>&1) || TERMS_BODY=''
TERMS_RENDERED=$(python3 - "$TERMS_BODY" <<'PY'
import json, sys

lines = []
collected = 1
try:
    rows = json.loads(sys.argv[1])
    if not isinstance(rows, list):
        raise ValueError(f"expected rows, got {str(rows)[:200]}")
    users = len({row["user_id"] for row in rows if row["user_id"]})
    lines = [
        "# HELP poker_terms_refused_users_60m Distinct players the database refused when they accepted the terms, in the last 60 minutes.",
        "# TYPE poker_terms_refused_users_60m gauge",
        f"poker_terms_refused_users_60m {users}",
    ]
except Exception as exc:
    sys.stderr.write(f"collect-monitoring-health: terms gauge skipped: {exc}\n")
    collected = 0
lines += [
    "# HELP poker_terms_refused_collect_ok 1 when the terms gauge was read this run, else 0.",
    "# TYPE poker_terms_refused_collect_ok gauge",
    f"poker_terms_refused_collect_ok {collected}",
]
print("\n".join(lines))
PY
) || TERMS_RENDERED='poker_terms_refused_collect_ok 0'
RENDERED="$RENDERED
$TERMS_RENDERED"

# ── Players whose wheel cannot be read (2026-12-24) ──────────────────────
# One player's page refused one receipt on every visit from 2026-12-21 to 24. It is
# kept on the device and sent again, so the player cannot spin until it is fixed, and
# one player never reaches ClientErrorSpike's ten. Distinct players in the last 60
# minutes, for WheelReceiptUnreadable. NOT fail closed, like the reads above.
WHEEL_SINCE=$(python3 -c 'import datetime as d; print((d.datetime.now(d.timezone.utc)-d.timedelta(minutes=60)).strftime("%Y-%m-%dT%H:%M:%SZ"))')
WHEEL_BODY=$(curl -sS --max-time "$TIMEOUT_SEC" \
  "$SUPABASE_URL/rest/v1/client_error_events?select=user_id&code=eq.WheelReceiptUnverified&automated=is.false&received_at=gte.$WHEEL_SINCE&limit=1000" \
  -H "apikey: $SERVICE_KEY" \
  -H "Authorization: Bearer $SERVICE_KEY" \
  -H 'Accept: application/json' 2>&1) || WHEEL_BODY=''
WHEEL_RENDERED=$(python3 - "$WHEEL_BODY" <<'PY'
import json, sys

lines = []
collected = 1
try:
    rows = json.loads(sys.argv[1])
    if not isinstance(rows, list):
        raise ValueError(f"expected rows, got {str(rows)[:200]}")
    users = len({row["user_id"] for row in rows if row["user_id"]})
    lines = [
        "# HELP poker_wheel_receipt_unread_users_60m Distinct players whose Diamond Spins page could not read a wheel receipt, in the last 60 minutes.",
        "# TYPE poker_wheel_receipt_unread_users_60m gauge",
        f"poker_wheel_receipt_unread_users_60m {users}",
    ]
except Exception as exc:
    sys.stderr.write(f"collect-monitoring-health: wheel receipt gauge skipped: {exc}\n")
    collected = 0
lines += [
    "# HELP poker_wheel_receipt_unread_collect_ok 1 when the wheel receipt gauge was read this run, else 0.",
    "# TYPE poker_wheel_receipt_unread_collect_ok gauge",
    f"poker_wheel_receipt_unread_collect_ok {collected}",
]
print("\n".join(lines))
PY
) || WHEEL_RENDERED='poker_wheel_receipt_unread_collect_ok 0'
RENDERED="$RENDERED
$WHEEL_RENDERED"

# ── People who asked for an add-on in time and did not get it (2026-12-25) ──
# The engine counts the Horses an add-on break leaves behind. A person buys from the
# browser and a refused purchase leaves no row, so only the page can say it. Distinct
# players in the last 15 minutes under the code src/services/addOnNotServed.ts gives,
# for TournamentAddOnPeopleMissed. NOT fail closed, like the reads above.
ADDON_SINCE=$(python3 -c 'import datetime as d; print((d.datetime.now(d.timezone.utc)-d.timedelta(minutes=15)).strftime("%Y-%m-%dT%H:%M:%SZ"))')
ADDON_BODY=$(curl -sS --max-time "$TIMEOUT_SEC" \
  "$SUPABASE_URL/rest/v1/client_error_events?select=user_id&code=eq.ADDON_NOT_SERVED&automated=is.false&received_at=gte.$ADDON_SINCE&limit=1000" \
  -H "apikey: $SERVICE_KEY" \
  -H "Authorization: Bearer $SERVICE_KEY" \
  -H 'Accept: application/json' 2>&1) || ADDON_BODY=''
ADDON_RENDERED=$(python3 - "$ADDON_BODY" <<'PY'
import json, sys

lines = []
collected = 1
try:
    rows = json.loads(sys.argv[1])
    if not isinstance(rows, list):
        raise ValueError(f"expected rows, got {str(rows)[:200]}")
    users = len({row["user_id"] for row in rows if row["user_id"]})
    lines = [
        "# HELP poker_tournament_addon_people_missed_15m Distinct people who asked for a tournament add-on in time and did not get it, in the last 15 minutes.",
        "# TYPE poker_tournament_addon_people_missed_15m gauge",
        f"poker_tournament_addon_people_missed_15m {users}",
    ]
except Exception as exc:
    sys.stderr.write(f"collect-monitoring-health: add-on people gauge skipped: {exc}\n")
    collected = 0
lines += [
    "# HELP poker_tournament_addon_people_collect_ok 1 when the add-on people gauge was read this run, else 0.",
    "# TYPE poker_tournament_addon_people_collect_ok gauge",
    f"poker_tournament_addon_people_collect_ok {collected}",
]
print("\n".join(lines))
PY
) || ADDON_RENDERED='poker_tournament_addon_people_collect_ok 0'
RENDERED="$RENDERED
$ADDON_RENDERED"

# ── Repeatedly failing pg_cron jobs (2026-11-07) ─────────────────────────
# pg_cron job 117 failed every run for hours while the fleet gauge above only
# said "N failures in the last hour". public.fn_cron_failing_jobs() names each
# job failing repeatedly (>= 3 failed runs in a row for >= 10 minutes, or 18
# of its last 20 runs over >= 10 minutes); this renders one labelled series
# per job so PgCronJobFailingRepeatedly can say which. NOT fail closed, like
# the client error half: a database without the function (it predates
# migration 20261108020000) or a failed read drops these series and sets
# poker_cron_failing_collect_ok to 0, never the gauges above.
CRON_FAILING_BODY=$(curl -sS --max-time "$TIMEOUT_SEC" \
  -X POST "$SUPABASE_URL/rest/v1/rpc/fn_cron_failing_jobs" \
  -H "apikey: $SERVICE_KEY" \
  -H "Authorization: Bearer $SERVICE_KEY" \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json' \
  -d '{}' 2>&1) || CRON_FAILING_BODY=''
CRON_FAILING_RENDERED=$(python3 - "$CRON_FAILING_BODY" <<'PY'
import json, re, sys

def label(value):
    text = re.sub(r"[\x00-\x1f]", " ", str(value))[:120]
    return text.replace("\\", "\\\\").replace('"', '\\"')

lines = []
ok = 1
try:
    rows = json.loads(sys.argv[1])
    if not isinstance(rows, list):
        raise ValueError(f"expected a list, got {type(rows).__name__}")
    series = []
    for row in rows:
        name = label(row["jobname"])
        guard = "true" if row.get("is_guard") else "false"
        streak = float(row.get("failed_in_a_row") or 0)
        failed_of_20 = float(row.get("failed_of_last_20") or 0)
        series.append(f'poker_cron_job_failing_streak{{jobname="{name}",guard="{guard}"}} {streak:g}')
        series.append(f'poker_cron_job_failing_of_last_20{{jobname="{name}",guard="{guard}"}} {failed_of_20:g}')
    lines += [
        "# HELP poker_cron_jobs_failing_repeatedly pg_cron jobs failing repeatedly (fn_cron_failing_jobs).",
        "# TYPE poker_cron_jobs_failing_repeatedly gauge",
        f"poker_cron_jobs_failing_repeatedly {len(rows)}",
        "# HELP poker_cron_job_failing_streak Consecutive failed runs of a pg_cron job that is failing repeatedly; one series per failing job.",
        "# TYPE poker_cron_job_failing_streak gauge",
    ] + [s for s in series if s.startswith("poker_cron_job_failing_streak")] + [
        "# HELP poker_cron_job_failing_of_last_20 Failed runs among the last 20 of a pg_cron job that is failing repeatedly.",
        "# TYPE poker_cron_job_failing_of_last_20 gauge",
    ] + [s for s in series if s.startswith("poker_cron_job_failing_of_last_20")]
except Exception as exc:
    sys.stderr.write(f"collect-monitoring-health: cron failing-job gauges skipped: {exc}\n")
    lines = []
    ok = 0
lines += [
    "# HELP poker_cron_failing_collect_ok 1 when fn_cron_failing_jobs was read this run, else 0.",
    "# TYPE poker_cron_failing_collect_ok gauge",
    f"poker_cron_failing_collect_ok {ok}",
]
print("\n".join(lines))
PY
) || CRON_FAILING_RENDERED='poker_cron_failing_collect_ok 0'
RENDERED="$RENDERED
$CRON_FAILING_RENDERED"

# ── Reliability Controller health (2026-11-09) ───────────────────────────
# The Reliability Controller (smarter_private.reliability_*, pg_cron job
# reliability-controller-tick) lives in the same database as the inbox and the
# Messenger it reports through, so it cannot be the thing that says it has
# stopped. public.fn_reliability_controller_health() is read here and published
# for the ReliabilityController* rules in infra/monitoring/recovery-rules.yml,
# whose email route does not pass through the controller.
#
# NOT fail closed, like the two halves above, and all or nothing: a database
# without the function, a failed read, a heartbeat that has never ticked or an
# answer missing any column drops every reliability_controller_* series except
# _collect_ok, and ReliabilityControllerMetricsAbsent turns that absence into
# an email. Nothing here publishes a zero it did not read.
#
# The heartbeat is published twice on purpose. _age_seconds is the database's
# own reading at collection time. _timestamp_seconds lets Prometheus keep
# counting when this script stops refreshing the file (the fail-closed half
# above leaves the old file in place when the database cannot be reached), so
# a frozen file cannot hold the age at its last healthy value.
RELIABILITY_BODY=$(curl -sS --max-time "$TIMEOUT_SEC" \
  -X POST "$SUPABASE_URL/rest/v1/rpc/fn_reliability_controller_health" \
  -H "apikey: $SERVICE_KEY" \
  -H "Authorization: Bearer $SERVICE_KEY" \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json' \
  -d '{}' 2>&1) || RELIABILITY_BODY=''
RELIABILITY_RENDERED=$(python3 - "$RELIABILITY_BODY" <<'PY'
import json, math, sys

NOTIFY_MODES = ("observe", "critical_only", "all")
# metric, column, help
GAUGES = [
    ("reliability_controller_heartbeat_age_seconds", "heartbeat_age_seconds",
     "Seconds since smarter_private.reliability_tick last wrote its heartbeat, read by the database at collection time."),
    ("reliability_controller_heartbeat_timestamp_seconds", "heartbeat_at_unix",
     "Unix time of the last smarter_private.reliability_tick heartbeat."),
    ("reliability_controller_notifications_queued", "notifications_queued",
     "Reliability Controller notifications in state queued (not yet delivered to the Messenger)."),
    ("reliability_controller_notifications_failed_24h", "notifications_failed_24h",
     "Reliability Controller notifications created in the last 24 hours that ended in state failed."),
    ("reliability_controller_intake_rejections_24h", "intake_rejections_24h",
     "Rows written to smarter_private.reliability_intake_rejections in the last 24 hours."),
]

lines = []
ok = 1
try:
    payload = json.loads(sys.argv[1])
    if isinstance(payload, list):
        if len(payload) != 1:
            raise ValueError(f"expected one row, got {len(payload)}")
        row = payload[0]
    else:
        row = payload
    if not isinstance(row, dict) or "heartbeat_age_seconds" not in row:
        raise ValueError(f"not a health row: {str(payload)[:200]}")
    rendered = []
    for metric, column, help_text in GAUGES:
        if row.get(column) is None:
            raise ValueError(f"{column} is missing or null")
        value = float(row[column])
        if not math.isfinite(value) or value < 0:
            raise ValueError(f"{column} is not a non-negative number: {row[column]!r}")
        rendered += [f"# HELP {metric} {help_text}", f"# TYPE {metric} gauge", f"{metric} {value:.10g}"]
    paused = row.get("mutation_paused")
    if not isinstance(paused, bool):
        raise ValueError(f"mutation_paused is not a boolean: {paused!r}")
    mode = row.get("notify_mode")
    if mode not in NOTIFY_MODES:
        raise ValueError(f"notify_mode is not a known mode: {mode!r}")
    rendered += [
        "# HELP reliability_controller_mutation_paused 1 when smarter_private.reliability_settings.mutation_paused is true, else 0.",
        "# TYPE reliability_controller_mutation_paused gauge",
        f"reliability_controller_mutation_paused {1 if paused else 0}",
        "# HELP reliability_controller_notify_mode 1 on the series whose mode label is smarter_private.reliability_settings.notify_mode, 0 on the others.",
        "# TYPE reliability_controller_notify_mode gauge",
    ] + [f'reliability_controller_notify_mode{{mode="{m}"}} {1 if m == mode else 0}' for m in NOTIFY_MODES]
    lines = rendered
except Exception as exc:
    sys.stderr.write(f"collect-monitoring-health: reliability controller gauges skipped: {exc}\n")
    lines = []
    ok = 0
lines += [
    "# HELP reliability_controller_collect_ok 1 when fn_reliability_controller_health was read this run, else 0.",
    "# TYPE reliability_controller_collect_ok gauge",
    f"reliability_controller_collect_ok {ok}",
]
print("\n".join(lines))
PY
) || RELIABILITY_RENDERED='reliability_controller_collect_ok 0'
RENDERED="$RENDERED
$RELIABILITY_RENDERED"

# ── Engine release owner gauges (2026-11-06) ─────────────────────────────
# On 2026-11-05 release transaction 42099609162-1 sat as the runtime owner for
# 2 h 36 m, systemd restarted it 222 times, and five newer releases refused to
# compete with it. Nothing on /metrics could see it: the owner is a host
# systemd unit, not engine state. These gauges name every release unit that
# is not inactive, how long it has held that state and how often systemd has
# restarted it, so EngineReleaseOwnerStale and EngineReleaseOwnerLooping can
# name the run. Like the client error half this is NOT fail closed: a host
# without systemctl drops these series and sets the _collect_ok gauge to 0.
RELEASE_RENDERED=$(RELEASE_UNIT_GLOB="${RELEASE_UNIT_GLOB:-club-arena-engine-release-v1@*.service}" \
  python3 - <<'PY'
import os, re, subprocess, sys, time

def show(unit):
    out = subprocess.run(
        ["systemctl", "show", unit, "--property=ActiveState,SubState,NRestarts,StateChangeTimestampMonotonic"],
        capture_output=True, text=True, timeout=10, check=True).stdout
    return dict(line.split("=", 1) for line in out.splitlines() if "=" in line)

lines = []
ok = 1
try:
    listing = subprocess.run(
        ["systemctl", "list-units", "--all", "--plain", "--no-legend", "--no-pager",
         os.environ["RELEASE_UNIT_GLOB"]],
        capture_output=True, text=True, timeout=10, check=True).stdout
    units = [line.split()[0] for line in listing.splitlines() if line.strip()]
    counts = {"active": 0, "activating": 0, "auto-restart": 0, "failed": 0}
    owners = []
    # CLOCK_MONOTONIC in microseconds is the clock systemd stamps
    # StateChangeTimestampMonotonic with.
    now_us = int(time.clock_gettime(time.CLOCK_MONOTONIC) * 1_000_000)
    for unit in units:
        match = re.fullmatch(r"club-arena-engine-release-v1@([0-9]+-[0-9]+)\.service", unit)
        if not match:
            continue
        props = show(unit)
        state, sub = props.get("ActiveState", ""), props.get("SubState", "")
        bucket = "auto-restart" if sub == "auto-restart" else state
        if bucket in counts:
            counts[bucket] += 1
        if bucket in ("active", "activating", "auto-restart"):
            changed = int(props.get("StateChangeTimestampMonotonic") or 0)
            age = max(0, (now_us - changed) // 1_000_000) if changed else 0
            owners.append((match.group(1), bucket, age, int(props.get("NRestarts") or 0)))
    lines += ["# HELP club_arena_engine_release_units Engine release transaction units by state.",
              "# TYPE club_arena_engine_release_units gauge"]
    for bucket, value in counts.items():
        lines.append(f'club_arena_engine_release_units{{state="{bucket}"}} {value}')
    lines += ["# HELP club_arena_engine_release_owner_age_seconds Seconds a non-inactive release unit has held its current state.",
              "# TYPE club_arena_engine_release_owner_age_seconds gauge"]
    for run, bucket, age, _ in owners:
        lines.append(f'club_arena_engine_release_owner_age_seconds{{run="{run}",state="{bucket}"}} {age}')
    lines += ["# HELP club_arena_engine_release_owner_restarts Times systemd restarted a non-inactive release unit.",
              "# TYPE club_arena_engine_release_owner_restarts gauge"]
    for run, bucket, _, restarts in owners:
        lines.append(f'club_arena_engine_release_owner_restarts{{run="{run}",state="{bucket}"}} {restarts}')
except Exception as exc:
    sys.stderr.write(f"collect-monitoring-health: release owner gauges skipped: {exc}\n")
    lines = []
    ok = 0
lines += ["# HELP club_arena_engine_release_collect_ok 1 when the release owner gauges were read this run, else 0.",
          "# TYPE club_arena_engine_release_collect_ok gauge",
          f"club_arena_engine_release_collect_ok {ok}"]
print("\n".join(lines))
PY
) || RELEASE_RENDERED='club_arena_engine_release_collect_ok 0'
RENDERED="$RENDERED
$RELEASE_RENDERED"


if [ -n "${DRY_RUN:-}" ]; then
  printf '%s\n' "$RENDERED"
  exit 0
fi

mkdir -p "$TEXTFILE_DIR" || die "cannot create $TEXTFILE_DIR"
TMP="$OUT.$$"
printf '%s\n' "$RENDERED" > "$TMP" || { rm -f "$TMP"; die "cannot write $TMP"; }
mv -f "$TMP" "$OUT" || { rm -f "$TMP"; die "cannot move $TMP to $OUT"; }
