#!/usr/bin/env bash
# Take the client release the "Client browser verification" job of this run
# saved (scripts/ci/pinned-client-release.mjs). The shards start beside that
# job, so its artifact can be a few minutes away.
#
# Usage: receive-pinned-client-release.sh <dir> [wait-seconds]
# Always exits 0. No <dir>/pin.json afterwards means there is none to take, and
# the shard follows the public address, which certifies nothing across a publish.
set -uo pipefail
DIR="${1:?directory}"
WAIT_S="${2:-720}"
: "${GITHUB_REPOSITORY:?}" "${GITHUB_RUN_ID:?}" "${GITHUB_RUN_ATTEMPT:?}" "${GH_TOKEN:?}"
NAME="pinned-client-release-attempt-$GITHUB_RUN_ATTEMPT"
deadline=$(( $(date +%s) + WAIT_S ))
ZIP="$(mktemp)"
while :; do
  id=$(gh api "repos/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID/artifacts?name=$NAME&per_page=1" \
    --jq '[.artifacts[] | select(.expired | not) | .id][0] // empty' 2>/dev/null) || id=''
  if [ -n "$id" ] && gh api "repos/$GITHUB_REPOSITORY/actions/artifacts/$id/zip" > "$ZIP" 2>/dev/null; then
    rm -rf "$DIR" && mkdir -p "$DIR"
    if unzip -q -o "$ZIP" -d "$DIR" && [ -f "$DIR/pin.json" ]; then
      rm -f "$DIR/documents.log"
      echo "took the saved client release (artifact $id)"
      exit 0
    fi
    rm -rf "$DIR"
  fi
  if [ "$(date +%s)" -ge "$deadline" ]; then
    echo "::warning::The client job saved no release within ${WAIT_S}s; this shard follows the public address."
    exit 0
  fi
  sleep 15
done
