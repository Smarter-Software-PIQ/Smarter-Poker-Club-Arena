#!/usr/bin/env bash
# origin-config-install.sh - install the reviewed static-origin Caddy config.
#
# Runs ON the Club Arena static origin as root. The one publisher pipes it over
# its existing pinned SSH session from the protected-main checkout
# (publish-club-arena-transaction.yml, job publish-to-origin):
#
#   ssh ci@origin sudo -n /bin/bash -s -- <target-base64> <target-sha256> \
#       <successor-sha256> <successor-base64> < .github/scripts/origin-config-install.sh
#
# TWO REVIEWED CONFIGS, ONE PER KIND OF HOST (2026-12-10, after the first
# publish). The target is the site-only config (the private-record preimage);
# the successor is infra/ca-origin/Caddyfile, the same site plus the private
# record gateway. The first run found the host already serving the gateway
# Caddyfile of 2026-11-05 (e0193cd9..., 5610 bytes), so the bootstrap had run
# by hand at some point. Installing the site-only target there would have
# removed the gateway. Each superseded hash therefore names which reviewed
# config replaces it: SUPERSEDED -> target, SUPERSEDED_BY_SUCCESSOR -> successor.
#
# WHY (2026-12-10). infra/ca-origin/ declared Strict-Transport-Security,
# X-Content-Type-Options and Referrer-Policy and the origin sent none of them:
# the only job that wrote /etc/caddy/Caddyfile was the private-record bootstrap
# (component private-record-bootstrap), which is held and has never run, and an
# ordinary publish only moved /srv/club-arena. This is the missing step.
#
# IT IS A COMPARE-AND-SWAP, NEVER AN OVERWRITE. The host file is replaced only
# when its bytes are exactly a config this route is reviewed to supersede. An
# unknown file (an aggregate with other sites, a hand edit) is left untouched
# and named. The target is validated by the host's own Caddy before the swap,
# and the previous bytes go back if the reload or the local proof refuses it.
#
# The last line of output is the verdict the publisher reads:
#   ORIGIN_CONFIG=current        already the target, or its reviewed successor
#   ORIGIN_CONFIG=installed      swapped, reloaded, serving
#   ORIGIN_CONFIG=refused-...    nothing on the host was changed (exit 3)
#   ORIGIN_CONFIG=restored       swap undone, previous config serving (exit 1)
#   ORIGIN_CONFIG=restore-failed the previous bytes could not be put back (exit 2)
set -uo pipefail

TARGET_BASE64="${1:-}"
TARGET_SHA="${2:-}"
SUCCESSOR_SHA="${3:-}"
SUCCESSOR_BASE64="${4:-}"

CADDYFILE="${ORIGIN_CADDYFILE:-/etc/caddy/Caddyfile}"
CADDY="${ORIGIN_CADDY:-/usr/bin/caddy}"
SYSTEMCTL="${ORIGIN_SYSTEMCTL:-/usr/bin/systemctl}"
CURL="${ORIGIN_CURL:-/usr/bin/curl}"
SITE=ca-static.smarter.poker

# Host configs this route may replace. Append the outgoing target's hash here
# in the same reviewed change that edits the target.
#   cbf77db4...  the bytes observed on the origin on 2026-10-27: the site
#                without security headers.
#   8e1db0be...  the 2026-12-10 target (HSTS, nosniff, Referrer-Policy only),
#                superseded on 2026-12-12 by the full 8-header policy.
SUPERSEDED=(
  cbf77db44f27c7d3640362be6e8271218a85ec3ba808973b89930515f2931d79
  8e1db0be9ffd8c60f6a28b13b5ddc27efba3261855cc3818a5e987bfcc601e2c
  4a55c5f155edb39f69a948a5a22644ded9250e119d01732894828221042c1b49
  63cf953611a246993d950ad8f75ab2decf811bca7ed05367fc4f4423e0cf111d
)
# Host configs the successor (infra/ca-origin/Caddyfile) may replace: earlier
# reviewed versions of that same gateway Caddyfile. Append the outgoing
# Caddyfile's hash here in the same reviewed change that edits it.
#   e0193cd9...  infra/ca-origin/Caddyfile as of 81f95acbe2 (2026-11-05): the
#                gateway config without security headers, observed on the
#                origin by the publish of 3ff0fcc899 on 2026-12-10.
#   93b3a31f...  the 2026-12-10 gateway Caddyfile (HSTS, nosniff, Referrer-Policy
#                only), superseded on 2026-12-12 by the full 8-header policy.
#   79c44ff0...  the 2026-12-12 8-header gateway Caddyfile, superseded on
#                2026-12-19 to add `precompressed br gzip` on `/assets/*` pool.
SUPERSEDED_BY_SUCCESSOR=(
  e0193cd9856ad1cd925959343ff0309cb31ffc073c394b0406a3bd175c851d70
  93b3a31fb5eae7a99c3ab4f2d1557d55e17b1b4159c7466cfe8b01529fbcca70
  79c44ff03495ed655c0eeb237b78cc10d06e912305e0ebe349b26b12a4ad1556
  52e1e9b1b6e85e59984591d05cefdc659253d055a51ca68eba4982e7c0aee822
)

verdict() { echo "ORIGIN_CONFIG=$1"; }
sha_of() { sha256sum -- "$1" | cut -d' ' -f1; }

SHA_RE='^[0-9a-f]{64}$'
if ! [[ "$TARGET_SHA" =~ $SHA_RE ]] || ! [[ "$SUCCESSOR_SHA" =~ $SHA_RE ]] || [ -z "$TARGET_BASE64" ]; then
  echo 'the installer was not handed a target and two sha256 values; nothing changed' >&2
  verdict refused-bad-input
  exit 3
fi
if [ "$(id -u)" != "0" ] && [ -z "${ORIGIN_CADDYFILE:-}" ]; then
  echo "running as uid $(id -u), not root; $CADDYFILE cannot be replaced; nothing changed" >&2
  verdict refused-not-root
  exit 3
fi
if [ ! -f "$CADDYFILE" ] || [ -L "$CADDYFILE" ]; then
  echo "$CADDYFILE is not a regular file ($(ls -ld -- "$CADDYFILE" 2>&1 || true)); nothing changed" >&2
  verdict refused-unreadable-host-config
  exit 3
fi

DIRECTORY="$(dirname -- "$CADDYFILE")"
NEXT="$(mktemp "$DIRECTORY/.Caddyfile.next.XXXXXX")" || { verdict refused-no-staging; exit 3; }
KEPT="$(mktemp "$DIRECTORY/.Caddyfile.kept.XXXXXX")" || { rm -f -- "$NEXT"; verdict refused-no-staging; exit 3; }
trap 'rm -f -- "$NEXT" "$KEPT"' EXIT

if ! printf '%s' "$TARGET_BASE64" | base64 -d > "$NEXT" 2>/dev/null || [ "$(sha_of "$NEXT")" != "$TARGET_SHA" ]; then
  echo 'the target did not arrive as the bytes that were reviewed; nothing changed' >&2
  verdict refused-target-transport
  exit 3
fi

BEFORE="$(sha_of "$CADDYFILE")"
if [ "$BEFORE" = "$TARGET_SHA" ]; then
  echo "host config is already the reviewed target (${TARGET_SHA:0:12})"
  verdict current
  exit 0
fi
if [ "$BEFORE" = "$SUCCESSOR_SHA" ]; then
  echo "host config is the reviewed successor (${SUCCESSOR_SHA:0:12}), which carries the same headers; left as is"
  verdict current
  exit 0
fi
# Which reviewed config replaces this host file, if any.
INSTALL_SHA=""
for OLD in "${SUPERSEDED[@]}"; do
  if [ "$BEFORE" = "$OLD" ]; then INSTALL_SHA="$TARGET_SHA"; fi
done
for OLD in "${SUPERSEDED_BY_SUCCESSOR[@]}"; do
  if [ "$BEFORE" = "$OLD" ]; then INSTALL_SHA="$SUCCESSOR_SHA"; fi
done
if [ -z "$INSTALL_SHA" ]; then
  echo "host config sha256 $BEFORE ($(wc -c < "$CADDYFILE") bytes) is not a config this route is reviewed to replace; nothing changed. Review the host file, then add its hash to SUPERSEDED or correct the target." >&2
  verdict refused-unknown-host-config
  exit 3
fi
if [ "$INSTALL_SHA" = "$SUCCESSOR_SHA" ]; then
  if [ -z "$SUCCESSOR_BASE64" ] || ! printf '%s' "$SUCCESSOR_BASE64" | base64 -d > "$NEXT" 2>/dev/null \
    || [ "$(sha_of "$NEXT")" != "$SUCCESSOR_SHA" ]; then
    echo 'the host runs the gateway config and the reviewed successor did not arrive as the bytes that were reviewed; nothing changed' >&2
    verdict refused-target-transport
    exit 3
  fi
  echo "host config ${BEFORE:0:12} is an earlier gateway config; installing the reviewed successor ${SUCCESSOR_SHA:0:12}"
fi

if ! VALIDATION="$("$CADDY" validate --config "$NEXT" --adapter caddyfile 2>&1)"; then
  printf '%s\n' "$VALIDATION" | tail -5 >&2
  echo 'the host Caddy rejected the reviewed target; nothing changed' >&2
  verdict refused-invalid-target
  exit 3
fi

if ! { cp -p -- "$CADDYFILE" "$KEPT" && chown --reference="$CADDYFILE" "$NEXT" && chmod --reference="$CADDYFILE" "$NEXT"; }; then
  echo 'could not keep the previous config beside the new one; nothing changed' >&2
  verdict refused-no-staging
  exit 3
fi
if [ "$(sha_of "$CADDYFILE")" != "$BEFORE" ]; then
  echo 'the host config changed while it was being validated; nothing changed by this run' >&2
  verdict refused-unknown-host-config
  exit 3
fi

put_back() {
  # Only undo our own write: a third party's bytes are never overwritten.
  if [ "$(sha_of "$CADDYFILE")" != "$INSTALL_SHA" ]; then
    echo "the host config is no longer this run's target; it is left for review" >&2
    verdict restore-failed
    exit 2
  fi
  if mv -f -- "$KEPT" "$CADDYFILE" && sync -f "$CADDYFILE" && "$SYSTEMCTL" reload caddy; then
    echo "previous config (${BEFORE:0:12}) is back and reloaded: $1" >&2
    verdict restored
    exit 1
  fi
  echo "the previous config could not be put back and reloaded: $1" >&2
  verdict restore-failed
  exit 2
}

if ! mv -f -- "$NEXT" "$CADDYFILE"; then
  # rename(2) is atomic: on failure the previous bytes are still in place.
  if [ "$(sha_of "$CADDYFILE")" = "$BEFORE" ]; then
    echo 'the swap itself failed; the previous config is untouched' >&2
    verdict refused-swap-failed
    exit 3
  fi
  put_back 'swap failed'
fi
sync -f "$CADDYFILE" || true

if ! RELOAD="$("$SYSTEMCTL" reload caddy 2>&1)"; then
  printf '%s\n' "$RELOAD" | tail -5 >&2
  put_back 'Caddy refused to reload the target'
fi

# Local proof, on the host, of what the reload now serves. The header block is
# read through here-strings, never piped into `head -1` or `grep -q`: under
# pipefail a reader that exits on its first match can close the pipe before the
# writer finishes, the writer dies of SIGPIPE, and a served header reads as
# missing (seen on 2026-12-10, PR #13092 Client Unit Tests shard 1: 'restored'
# where 'installed' was right; reproduced at a few per 10,000 such pipelines
# under load on Linux). Unreadable is not missing: the publisher's own read from
# outside decides that case.
PROOF=could-not-read
for _ in 1 2 3 4 5; do
  if HEADERS="$("$CURL" -sS -o /dev/null -D - --max-time 5 --resolve "$SITE:443:127.0.0.1" \
    "https://$SITE/build-info.json" 2>/dev/null | tr -d '\r')" \
    && grep -q ' 200' <<< "${HEADERS%%$'\n'*}"; then
    PROOF=present
    for NAME in strict-transport-security x-content-type-options referrer-policy content-security-policy x-frame-options permissions-policy cross-origin-opener-policy cross-origin-resource-policy; do
      if ! grep -qi "^$NAME:" <<< "$HEADERS"; then PROOF=missing; fi
    done
    break
  fi
  sleep 1
done
echo "local proof after reload: $PROOF"
if [ "$PROOF" = "missing" ]; then
  put_back 'Caddy reloaded the target and still sent no security headers'
fi

verdict installed
exit 0
