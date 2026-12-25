#!/usr/bin/env bash
# origin-security-headers.sh - does the static origin SEND its security headers?
#
# Read-only: HTTPS GETs against one base URL. Three outcomes, three exit codes
# (CLAUDE.md 10.86 rule 1: "I could not tell" has its own name):
#
#   0  PRESENT         every header below is on every path read
#   1  MISSING         a path answered 200 without a header, or with a weaker one
#   3  COULD NOT READ  a path did not answer 200; this says nothing about the
#                      headers and must never be reported as "missing" or "ok"
#
# WHY (2026-12-10). An OWASP ZAP passive scan on 2026-12-08 found that
# https://ca-static.smarter.poker sent no Strict-Transport-Security, no
# X-Content-Type-Options and no Referrer-Policy although infra/ca-origin/
# declared all three: the only job that wrote /etc/caddy/Caddyfile was the
# held private-record bootstrap, so the declaration never reached the host.
# Players arrive through smarter.poker, which sends them; the direct origin
# was the gap. Readers: the publisher (publish-to-origin, after it installs
# the config) and the hourly production-integrity audit (origin-contract.sh).
set -uo pipefail

BASE="${1:-https://ca-static.smarter.poker}"
BASE="${BASE%/}"
TRIES="${ORIGIN_HEADER_TRIES:-3}"
PAUSE="${ORIGIN_HEADER_PAUSE:-5}"
# One year. The declared value is the apex's own (two years); anything under a
# year is treated as not sent.
MIN_HSTS_MAX_AGE=31536000
PATHS=(/build-info.json /)

WORK="$(mktemp -d)"
trap 'rm -rf -- "$WORK"' EXIT

MISSING=0
UNREAD=0

# The LAST value of one header in the final response block, lower-cased name.
# A CONNECT proxy prints its own status block first; it carries none of these.
value_of() {
  tr -d '\r' < "$WORK/headers" \
    | awk -v name="$1" 'BEGIN { IGNORECASE = 1 }
        tolower(substr($0, 1, length(name) + 1)) == name ":" {
          v = substr($0, length(name) + 2); sub(/^[ \t]+/, "", v); sub(/[ \t]+$/, "", v); last = v; found = 1
        }
        END { if (found) print last }'
}

read_path() {
  local url="$1" code attempt
  for attempt in $(seq 1 "$TRIES"); do
    : > "$WORK/headers"
    code="$(curl -sS -o /dev/null -D "$WORK/headers" -w '%{http_code}' --max-time 15 \
      -H 'Cache-Control: no-cache' "$url?headers=$RANDOM" 2> "$WORK/curl-error" || true)"
    if [ "$code" = "200" ]; then return 0; fi
    LAST_READ="HTTP ${code:-none} $(tr '\n' ' ' < "$WORK/curl-error" | cut -c1-160)"
    if [ "$attempt" != "$TRIES" ]; then sleep "$PAUSE"; fi
  done
  return 1
}

report() { printf '  %-18s %-28s %s\n' "$1" "$2" "$3"; }

echo "origin security headers at $BASE"
for path in "${PATHS[@]}"; do
  LAST_READ=''
  if ! read_path "$BASE$path"; then
    UNREAD=1
    report "$path" '(all headers)' "COULD NOT READ: $LAST_READ"
    continue
  fi

  hsts="$(value_of strict-transport-security)"
  age="$(printf '%s' "$hsts" | grep -oiE 'max-age=[0-9]+' | head -1 | cut -d= -f2)"
  if [ -z "$hsts" ]; then
    MISSING=1; report "$path" strict-transport-security MISSING
  elif [ -z "$age" ] || [ "$age" -lt "$MIN_HSTS_MAX_AGE" ]; then
    MISSING=1; report "$path" strict-transport-security "TOO WEAK: $hsts"
  else
    report "$path" strict-transport-security "present: $hsts"
  fi

  nosniff="$(value_of x-content-type-options)"
  if [ -z "$nosniff" ]; then
    MISSING=1; report "$path" x-content-type-options MISSING
  elif [ "$(printf '%s' "$nosniff" | tr '[:upper:]' '[:lower:]')" != "nosniff" ]; then
    MISSING=1; report "$path" x-content-type-options "WRONG: $nosniff"
  else
    report "$path" x-content-type-options "present: $nosniff"
  fi

  referrer="$(value_of referrer-policy)"
  if [ -z "$referrer" ]; then
    MISSING=1; report "$path" referrer-policy MISSING
  elif [ "$(printf '%s' "$referrer" | tr '[:upper:]' '[:lower:]')" != "strict-origin-when-cross-origin" ]; then
    MISSING=1; report "$path" referrer-policy "WRONG: $referrer"
  else
    report "$path" referrer-policy "present: $referrer"
  fi

  csp="$(value_of content-security-policy)"
  if [ -z "$csp" ]; then
    MISSING=1; report "$path" content-security-policy MISSING
  elif ! printf '%s' "$csp" | grep -qi "frame-ancestors 'self'" || ! printf '%s' "$csp" | grep -qi "object-src 'none'"; then
    MISSING=1; report "$path" content-security-policy "TOO WEAK: $csp"
  else
    report "$path" content-security-policy "present"
  fi

  xfo="$(value_of x-frame-options)"
  if [ -z "$xfo" ]; then
    MISSING=1; report "$path" x-frame-options MISSING
  elif [ "$(printf '%s' "$xfo" | tr '[:upper:]' '[:lower:]')" != "sameorigin" ]; then
    MISSING=1; report "$path" x-frame-options "WRONG: $xfo"
  else
    report "$path" x-frame-options "present: $xfo"
  fi

  perm="$(value_of permissions-policy)"
  if [ -z "$perm" ]; then
    MISSING=1; report "$path" permissions-policy MISSING
  elif ! printf '%s' "$perm" | grep -qi "usb=()"; then
    MISSING=1; report "$path" permissions-policy "TOO WEAK: $perm"
  else
    report "$path" permissions-policy "present"
  fi

  coop="$(value_of cross-origin-opener-policy)"
  if [ -z "$coop" ]; then
    MISSING=1; report "$path" cross-origin-opener-policy MISSING
  elif [ "$(printf '%s' "$coop" | tr '[:upper:]' '[:lower:]')" != "same-origin-allow-popups" ]; then
    MISSING=1; report "$path" cross-origin-opener-policy "WRONG: $coop"
  else
    report "$path" cross-origin-opener-policy "present: $coop"
  fi

  corp="$(value_of cross-origin-resource-policy)"
  if [ -z "$corp" ]; then
    MISSING=1; report "$path" cross-origin-resource-policy MISSING
  elif [ "$(printf '%s' "$corp" | tr '[:upper:]' '[:lower:]')" != "same-site" ]; then
    MISSING=1; report "$path" cross-origin-resource-policy "WRONG: $corp"
  else
    report "$path" cross-origin-resource-policy "present: $corp"
  fi
done

if [ "$MISSING" = "1" ]; then
  echo 'origin security headers: MISSING'
  exit 1
fi
if [ "$UNREAD" = "1" ]; then
  echo 'origin security headers: COULD NOT READ'
  exit 3
fi
echo 'origin security headers: PRESENT'
exit 0
