#!/bin/zsh
# Protected install of ONE merged migration through the apply-merged-migration
# workflow: dry run, then real run. Avoids :44 to :04 UTC (database DDL break).
#
# EACH DISPATCH FOLLOWS ITS OWN RUN (2026-12-11). Runs used to be found by the
# first job's name, "Apply <file>". A run held by the workflow's per-migration
# concurrency group is `waiting` with no jobs at all, so the real run of
# 20261211004823 (run 48689220909, created 3 s after its dispatch) was invisible
# for the three minutes the driver looked, and a correct install was marked
# failed ("no real run appeared"). Each dispatch now carries a one-time 32-hex
# intent_nonce; the workflow's run-name appends it, so the title
# "Apply Merged Migration <file> <nonce>" names this dispatch and no other (the
# merge dispatcher may dispatch the same file). own_run.py finds that run in any
# status. A run gets APPEAR_DEADLINE seconds to appear and RUN_DEADLINE seconds
# to finish; past either, the outcome is unknown and the job stops (exit 3 / 4)
# rather than guessing.
R=Smarter-Software-PIQ/Smarter-Poker-Club-Arena
F="$1"; LOG="$2"; O=${0:A:h}
APPEAR_DEADLINE=900; RUN_DEADLINE=9000; POLL=20
gh_() { env -u GH_TOKEN -u GITHUB_TOKEN gh "$@"; }
wait_window() { while :; do M=$(date -u +%M); M=${M#0}; if [ "$M" -ge 44 ] || [ "$M" -lt 5 ]; then sleep 30; else break; fi; done; }
own_run() { gh_ api "repos/$R/actions/workflows/apply-merged-migration.yml/runs?event=repository_dispatch&per_page=100" 2>/dev/null | python3 -B "$O/own_run.py" "$1"; }
wait_run() { local start=$SECONDS S; while :; do S=$(gh_ run view -R $R "$1" --json status,conclusion --jq '.status+"/"+(.conclusion//"-")' 2>/dev/null); case "$S" in completed/*) echo "$S"; return 0;; esac; [ $((SECONDS - start)) -ge $RUN_DEADLINE ] && { echo "unfinished/${S:-unreadable}"; return 1; }; sleep $POLL; done; }
for MODE in dry real; do
  wait_window
  N=$(python3 -c 'import secrets; print(secrets.token_hex(16))') || exit 2
  TITLE="Apply Merged Migration $F $N"
  if [ "$MODE" = dry ]; then P="{\"event_type\":\"apply-merged-migration\",\"client_payload\":{\"migration\":\"$F\",\"dry_run\":true,\"intent_nonce\":\"$N\"}}"; else P="{\"event_type\":\"apply-merged-migration\",\"client_payload\":{\"migration\":\"$F\",\"intent_nonce\":\"$N\"}}"; fi
  echo "$P" | gh_ api repos/$R/dispatches --input - >> "$LOG" 2>&1 && echo "$(date -u +%FT%TZ) dispatched $MODE $F nonce=$N" >> "$LOG"
  RUN=""; start=$SECONDS
  while [ $((SECONDS - start)) -lt $APPEAR_DEADLINE ]; do sleep $POLL; RUN=$(own_run "$TITLE") && [ -n "$RUN" ] && break; RUN=""; done
  [ -z "$RUN" ] && { echo "$(date -u +%FT%TZ) STOP: no $MODE run titled with nonce $N appeared for $F within ${APPEAR_DEADLINE}s" >> "$LOG"; exit 3; }
  OUT=$(wait_run "$RUN") || { echo "$(date -u +%FT%TZ) STOP: $F $MODE run=$RUN did not finish within ${RUN_DEADLINE}s ($OUT); outcome unknown" >> "$LOG"; exit 4; }
  echo "$(date -u +%FT%TZ) $F $MODE run=$RUN $OUT" >> "$LOG"
  case "$OUT" in *success*) ;; *) echo "$(date -u +%FT%TZ) STOP: $F $MODE failed ($OUT)" >> "$LOG"; exit 1;; esac
done
echo "$(date -u +%FT%TZ) INSTALLED $F" >> "$LOG"
