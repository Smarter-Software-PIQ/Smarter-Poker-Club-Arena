#!/usr/bin/env bash
# PUT PLAYERS BACK ON THE LAST GOOD CLUB ARENA CLIENT (2026-12-25).
#
#   bash scripts/ops/undo-client.sh --by "<who>" --reason "<why>" [--to <full sha>] [--rehearse]
#
# Asks the one publisher (publish-club-arena.yml) to serve again a release the
# origin still holds. It checks that release's terms and database calls against
# the live database first, and changes nothing if they are refused. --rehearse
# does everything except the change. Runbook: docs/runbooks/players-locked-out.md
set -euo pipefail
REPO="${REPO:-Smarter-Software-PIQ/Smarter-Poker-Club-Arena}"
BY='' REASON='' TO=last-good MODE=apply
while [ $# -gt 0 ]; do
  case "$1" in
    --by) BY="${2:-}"; shift 2 ;;
    --reason) REASON="${2:-}"; shift 2 ;;
    --to) TO="${2:-}"; shift 2 ;;
    --rehearse) MODE=rehearse; shift ;;
    *) echo "unknown option $1; usage is at the top of $0" >&2; exit 2 ;;
  esac
done
if [ "${#BY}" -lt 3 ] || [ "${#REASON}" -lt 10 ]; then
  echo "say who (--by) and why (--reason, a sentence); both are recorded" >&2
  exit 2
fi
if [ "$TO" != last-good ] && ! [[ "$TO" =~ ^[0-9a-f]{40}$ ]]; then
  echo "--to is one full lowercase SHA" >&2
  exit 2
fi
# The client this is about: another publication can go out while the undo waits its turn.
FROM=$(curl -fsS -m 15 -H 'Cache-Control: no-cache' "https://ca-static.smarter.poker/build-info.json?undo=$RANDOM" | jq -r '.ca_sha // empty' || true)
[[ "$FROM" =~ ^[0-9a-f]{40}$ ]] || FROM=''
echo "players now have ${FROM:-a client that could not be read}"
SINCE=$(date -u +%Y-%m-%dT%H:%M:%SZ)
TIP=$(gh api "repos/$REPO/commits/main" --jq .sha)
jq -n --arg tip "$TIP" --arg to "$TO" --arg from "$FROM" --arg by "$BY" --arg why "$REASON" --arg mode "$MODE" \
  '{event_type:"publish-club-arena",client_payload:{ref_sha:$tip,component:"client-undo",undo_to:$to,undo_by:$by,undo_reason:$why,undo_mode:$mode} + (if $from == "" then {} else {undo_from:$from} end)}' \
  | gh api -X POST "repos/$REPO/dispatches" --input -
echo "asked the publisher ($MODE); following its run"
RUN=''
for _ in $(seq 1 90); do
  sleep 5
  if [ -z "$RUN" ]; then
    RUN=$(gh api "repos/$REPO/actions/workflows/publish-club-arena.yml/runs?event=repository_dispatch&per_page=5&created=>=$SINCE" \
      --jq '.workflow_runs[0].id // empty' || true)
    [ -z "$RUN" ] || echo "https://github.com/$REPO/actions/runs/$RUN"
    continue
  fi
  STATE=$(gh api "repos/$REPO/actions/runs/$RUN" --jq '.status + " " + (.conclusion // "")' || true)
  case "$STATE" in
    "completed success") echo "done; players now have:"; curl -fsS -m 15 https://smarter.poker/hub/club-arena/build-info.json; echo; exit 0 ;;
    completed*) echo "the undo did not finish ($STATE); its log says why, and whether anything changed" >&2; exit 1 ;;
  esac
done
echo "still running after 7 minutes; follow the run above" >&2
exit 3
