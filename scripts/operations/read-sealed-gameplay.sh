#!/usr/bin/env bash
# Read the original receiver's immutable observation, even hours after thaw.
# Dispatch intent has already been proved. Never fetch by branch or latest.
set -euo pipefail
output="$1"
[[ "$RUN_KEY" =~ ^[1-9][0-9]*-[1-9][0-9]*$ && "$RUN_KEY" == "$INTENT_KEY" ]]
[[ "$TARGET_SHA" =~ ^[0-9a-f]{40}$ ]]
instance="$(printf '%s\n' "$SEALED_RECEIPT" | jq -er --arg run "$RUN_KEY" --arg sha "$TARGET_SHA" '
  select(.gameplayCapture=="receiver-v1" and .result=="sealed" and .runId==$run and
    .sha==$sha and .completionRuntime.instanceId==.instanceId) |
  .instanceId | select(type=="string" and length>0)')"
dir="$(mktemp -d "$RUNNER_TEMP/sealed-gameplay.XXXXXX")"
# The browser lock may also be free immediately. In that case the receiver
# is still observing. Only wait for its artifact, never repeat the observation.
deadline=$((SECONDS + 540))
while ((SECONDS < deadline)); do
  if gh run download "${RUN_KEY%-*}" -R "$GITHUB_REPOSITORY" \
      -n "post-thaw-gameplay-$RUN_KEY" -D "$dir"; then
    jq -es --arg run "$RUN_KEY" --arg sha "$TARGET_SHA" --arg instance "$instance" '
      length == 1 and (.[0] |
        .runId==$run and .targetSha==$sha and .instanceId==$instance and
        .censusInObservationWindow==true and (.secondsSinceThaw|type=="number") and
        .secondsSinceThaw>=120 and .secondsSinceThaw<=600 and
        (.tables|type=="array") and any(.tables[]; .evidence=="advanced") and
        all(.tables[]; .evidence!="awaiting post-thaw hand") and
        (.lightning==null or (.lightning|type=="array")) and
        all((.lightning // [])[]; .settled_at!=null))' "$dir/gameplay.json" >/dev/null
    cp "$dir/gameplay.json" "$output"
    exit 0
  fi
  sleep 30
done
echo "::error::No successful in-window gameplay observation for $RUN_KEY."
exit 1
