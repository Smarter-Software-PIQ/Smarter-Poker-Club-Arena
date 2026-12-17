#!/usr/bin/env bash
# COLLECT THE SWEEP SHARDS (2026-12-17).
#
# Called by Post-Deploy E2E's client job ("Run the specs that need a deployed
# page") where the sequential sweep invocation used to be. The sweep now runs
# in the parallel `production-e2e-sweep-shard` jobs of the same run, each on
# its own isolated production account. This waits, bounded, until every shard
# job of this run has finished, downloads each shard's artifact and merges the
# reports into e2e-report/sweep.json with scripts/ci/merge-sweep-shards.mjs,
# which fails closed on a missing shard or a different live SHA.
#
# Usage: collect-sweep-shards.sh <expected-live-sha> <shard-ids-csv> [wait-seconds]
# Exit: the merge's exit code (0 merged and green, 1 incomplete or a shard failed).
set -uo pipefail
LIVE="${1:?expected live SHA}"
IDS="${2:?shard ids}"
WAIT_S="${3:-4200}"
: "${GITHUB_REPOSITORY:?}" "${GITHUB_RUN_ID:?}" "${GH_TOKEN:?}"
EXPECTED=$(awk -F, '{print NF}' <<<"$IDS")
PREFIX='Client browser sweep shard '
deadline=$(( $(date +%s) + WAIT_S ))

while :; do
  state=$(gh api "repos/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID/jobs?filter=latest&per_page=100" \
    --jq "[.jobs[] | select(.name | startswith(\"$PREFIX\")) | .status]" 2>/dev/null) || state=''
  if [ -n "$state" ]; then
    seen=$(jq length <<<"$state")
    finished=$(jq '[.[] | select(. == "completed")] | length' <<<"$state")
    if [ "$seen" -ge "$EXPECTED" ] && [ "$finished" -eq "$seen" ]; then
      echo "all $seen sweep shard jobs have finished"
      break
    fi
    echo "waiting for sweep shards: $finished of $seen finished (expect $EXPECTED)"
  else
    echo "the run's job list could not be read; asking again"
  fi
  if [ "$(date +%s)" -ge "$deadline" ]; then
    echo "::error::The sweep shards did not all finish within ${WAIT_S}s; merging what exists, and any missing shard fails the sweep."
    break
  fi
  sleep 30
done

rm -rf sweep-shards && mkdir -p sweep-shards
artifacts=$(gh api "repos/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID/artifacts?per_page=100" \
  --jq '[.artifacts[] | select(.expired | not) | {id, name}]' 2>/dev/null) || artifacts='[]'
for id in ${IDS//,/ }; do
  # The newest attempt of this shard's artifact (a person may re-run one shard).
  aid=$(jq -r --arg p "post-deploy-sweep-shard-$id-attempt-" \
    '[.[] | select(.name | startswith($p)) | {id, a: (.name | ltrimstr($p) | tonumber)}] | sort_by(.a) | last | .id // empty' <<<"$artifacts")
  if [ -z "$aid" ]; then
    echo "::warning::sweep shard $id uploaded no artifact"
    continue
  fi
  mkdir -p "sweep-shards/$id"
  if gh api "repos/$GITHUB_REPOSITORY/actions/artifacts/$aid/zip" > "sweep-shards/$id.zip"; then
    unzip -q -o "sweep-shards/$id.zip" -d "sweep-shards/$id" || echo "::warning::sweep shard $id artifact could not be unpacked"
  else
    echo "::warning::sweep shard $id artifact could not be downloaded"
  fi
done

node scripts/ci/merge-sweep-shards.mjs sweep-shards "$LIVE" "$IDS" e2e-report
