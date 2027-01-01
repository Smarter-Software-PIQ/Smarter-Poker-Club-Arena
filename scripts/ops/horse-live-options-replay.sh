#!/bin/bash
# Weekly all-live-options report, replay path (READ-ONLY): what did EACH Horse option that is ON change against people
# since an instant, including the options that keep no per-hand record?
#
#   GUARD_PSQL=<read-only psql command> bash scripts/ops/horse-live-options-replay.sh \
#     --since <ISO, UTC> --out <dir> [--cache <dir>] [--hist-days 18] [--options "optA optB ..."] [--max-nodes N]
#     [--until <ISO, UTC>: handed to the pull, which then reads no hand created at or after it]
#     [--full "optX optY ..."]
#
# Replaying every option over every decision costs (options x decisions) and does not fit one machine. So, two stages:
#   A. ONE base replay of every captured Horse decision of every people hand since --since (cash and tournaments,
#      nlh / plo4 / plo5 / plo6) with the switch rows exactly as production holds them. The replay's output lists, per
#      decision, every trace receipt of the decision.
#   B. PER OPTION that is ON (or --options): the decisions where one of the option's ACTED receipts fired in stage A
#      (scripts/ops/horse-option-acted-receipts.json: the receipts that mean "this option decided here"). Only those
#      decisions are replayed twice, with the option forced OFF and with production as it is, and the two arms are
#      written to <out>/opt-<option>/replay/out/people-onoff.jsonl. horse-live-options-report.mjs values them
#      (--replay-root <out>) with the option guard v2 code.
# An option with no acted receipt, or whose acted receipt fired on no decision, gets a status line saying so and no
# replay: the report names it. Each option's status is <out>/opt-<option>/status.json.
# --full names options with no acted receipt that are worth a whole replay each: EVERY decision of the option's games
# is replayed with it off and with production as it is (omaha* options: the Omaha games; holdem*: Hold'em; a name with
# "Tournament" in it: tournament hands only). That costs twice the base replay per option, so it is asked for by name.
# What stage B cannot see: a decision the option would change only under another random draw than the base arm's
# three seeds (the acted receipt is read over the base arm's seeds).
# The bet-read record: a live engine worker holds only the 72 hours before its last boot. Every replay here restarts
# the record at the engine's boot instants (--betread-boots, the boots pulled by horse-option-guard-replay.sh), so a
# replayed decision reads the record the live Horse had, not a 20-day one. <out>/base/replay/boots.json is the proof.
# It never writes to the database and never changes a switch. One replay at a time, nice -n 10; it waits while the
# 1-minute load is above 60. Re-runnable: finished stages are kept (delete <out> to start over).
set -euo pipefail
SINCE=""; OUT=""; CACHE=""; HDAYS=18; OPTIONS=""; MAXN=0; FULL=""; UNTIL=""
while [ $# -gt 0 ]; do
  case "$1" in
    --since) SINCE=$2; shift 2 ;;
    --out) OUT=$2; shift 2 ;;
    --cache) CACHE=$2; shift 2 ;;
    --hist-days) HDAYS=$2; shift 2 ;;
    --options) OPTIONS=$2; shift 2 ;;
    --max-nodes) MAXN=$2; shift 2 ;;
    --full) FULL=$2; shift 2 ;;
    --until) UNTIL=$2; shift 2 ;;
    *) echo "unknown argument $1" >&2; exit 64 ;;
  esac
done
[[ "$SINCE" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]+(Z|[+-][0-9]{2}:[0-9]{2})$ ]] || { echo "--since <ISO with zone>" >&2; exit 64; }
[ -n "$OUT" ] || { echo "--out <dir>" >&2; exit 64; }
[[ "$HDAYS" =~ ^[0-9]+$ ]] && [[ "$MAXN" =~ ^[0-9]+$ ]] || { echo "--hist-days / --max-nodes take a number" >&2; exit 64; }
[[ "$OPTIONS" =~ ^[A-Za-z0-9\ ]*$ ]] && [[ "$FULL" =~ ^[A-Za-z0-9\ ]*$ ]] || { echo "--options / --full take option names separated by spaces" >&2; exit 64; }
: "${GUARD_PSQL:?set GUARD_PSQL to a read-only psql command for production}"
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
mkdir -p "$OUT"; OUT=$(cd "$OUT" && pwd)
B=$OUT/base; R=$B/replay
say() { echo "$(date -u +%H:%M:%SZ) $*"; }
wait_load() {
  command -v sysctl >/dev/null 2>&1 || return 0
  while :; do
    load=$(sysctl -n vm.loadavg 2>/dev/null | awk '{print int($2)}' || echo 0)
    [ "${load:-0}" -gt 60 ] || return 0
    say "load $load > 60: waiting"; sleep 60
  done
}
# one replay: job, switch rows, arms (may be empty), output file, log
replay() {
  local job=$1 sw=$2 arms=$3 outl=$4 log=$5
  wait_load
  ( cd $ROOT/server && TMPDIR=$R/tmp SUPABASE_URL=https://supabase.invalid SUPABASE_SERVICE_ROLE_KEY=invalid SUPABASE_ANON_KEY=invalid \
      EQUITY_GOVERNOR=off NODE_ENV=test exec nice -n 10 node --max-old-space-size=8192 --import tsx scripts/horse-memory-replay.ts \
      --job $job --switch $sw --out $outl.tmp --history $R/hist --betread $R/betread --betread-hand-asof \
      --betread-boots $R/boots.json --observer-boots $R/boots.json --runtime-settings $R/runtime-settings.json --platform-rows \
      $( ls $R/hud/part*.jsonl.gz >/dev/null 2>&1 && echo "--hud-asof $R/hud --hud-population $R/hud-population.json --hud-stored $R/hud-stored.jsonl.gz" ) $( [ -s $R/solver-store.json.gz ] && echo "--solver-store $R/solver-store.json.gz --push-fold-charts $R/push-fold-charts.json.gz" ) --bounty-asof $R/bounty-events.json --seeds 1,7,42 ${arms:+--arms $arms} ) > $log 2>&1 &
  local pid=$!
  # the replay can sit idle after writing every node (an open handle): stop it once 'done N nodes' is logged and the file is whole
  while kill -0 $pid 2>/dev/null; do
    local n; n=$(sed -n 's/^done \([0-9]*\) nodes.*/\1/p' $log 2>/dev/null || true)
    if [ -n "$n" ] && [ "$(wc -l < $outl.tmp 2>/dev/null || echo 0)" -ge $((n+1)) ]; then sleep 2; kill $pid 2>/dev/null || true; break; fi
    sleep 5
  done
  grep -q '^done [0-9]* nodes' $log || { say "replay failed:"; grep -v Deprecation $log | tail -20; return 1; }
  mv $outl.tmp $outl
}

# 0. the pulls (once): switch rows, history, bet-read days, job hands, full hands, bounty events
if [ ! -s $B/pull.done ]; then
  bash $ROOT/scripts/ops/horse-option-guard-replay.sh --option liveOptionsBase --since "$SINCE" --out $B --hist-days $HDAYS \
    --tournaments --all-games --pull-only ${CACHE:+--cache $CACHE} ${UNTIL:+--until "$UNTIL"}
  date -u +%FT%TZ > $B/pull.done
fi
mkdir -p $R/tmp $R/out
[ -s $R/boots.json ] || { echo "no boots.json from the pull: refusing to replay with a record that never restarts" >&2; exit 1; }

# A. the base replay: production as it is
if [ ! -s $R/out/base.jsonl ]; then
  ( cd $R && python3 "$ROOT/scripts/ops/horse-option-guard-replay.py" mkjob --ext ext/people.jsonl.gz --records ext/records.jsonl.gz --out job-people.json )
  say "base replay start"
  replay $R/job-people.json $R/switch-live.json "" $R/out/base.jsonl $R/out/base.log
  say "base replay $(grep '^done' $R/out/base.log | cut -c1-60)"
fi

# B. per option
[ -n "$OPTIONS" ] || OPTIONS=$(python3 -c "
import json,sys
print(' '.join(sorted(r['option'] for r in json.load(open(sys.argv[1])) if r['state']=='on')))" $R/switch-live.json)
for OPT in $OPTIONS; do
  D=$OUT/opt-$OPT; mkdir -p $D/replay/out
  [ ! -s $D/status.json ] || continue
  # the option's acted receipts
  read -r KEYS PREF SRC <<<"$(python3 -c "
import json,sys
o=json.load(open(sys.argv[1]))['options'].get(sys.argv[2]) or {}
print(','.join(o.get('keys') or []) or '-', ','.join(o.get('prefixes') or []) or '-', o.get('source') or 'absent')" $ROOT/scripts/ops/horse-option-acted-receipts.json $OPT)"
  st() { python3 -c "
import json,sys
json.dump({'option':sys.argv[1],'actedSource':sys.argv[2],'actedNodes':int(sys.argv[3]),'replayed':sys.argv[4]=='yes','why':sys.argv[5]}, open(sys.argv[6],'w'))" "$OPT" "$SRC" "$1" "$2" "$3" $D/status.json; }
  if [ "$KEYS" = - ] && [ "$PREF" = - ]; then
    case " $FULL " in
      *" $OPT "*)
        case "$OPT" in omaha*|plo*) VAR=plo4,plo5,plo6 ;; holdem*) VAR=nlh ;; *) VAR="" ;; esac
        case "$OPT" in *Tournament*) TONLY=--tournaments-only ;; *) TONLY="" ;; esac
        N=$( cd $R && python3 "$ROOT/scripts/ops/horse-option-guard-replay.py" mkjob --ext ext/people.jsonl.gz --records ext/records.jsonl.gz --out $D/replay/job.json \
              --variants "$VAR" $TONLY | sed -n 's/^job hands [0-9]* nodes \([0-9]*\)$/\1/p' )
        SRC="$SRC, every decision of its games replayed" ;;
      *) st 0 no "no acted receipt is declared for the option ($SRC)"; say "$OPT: no acted receipt ($SRC)"; continue ;;
    esac
  else
  [ "$KEYS" != - ] || KEYS=""; [ "$PREF" != - ] || PREF=""
  N=$( cd $R && python3 "$ROOT/scripts/ops/horse-option-guard-replay.py" mkjob --ext ext/people.jsonl.gz --records ext/records.jsonl.gz --out $D/replay/job.json \
        --base out/base.jsonl --keys "$KEYS" --prefixes "$PREF" | sed -n 's/^acted nodes \([0-9]*\)$/\1/p' )
  fi
  if [ "${N:-0}" -eq 0 ]; then st 0 no "its acted receipt fired on no decision in the window"; say "$OPT: acted on 0 decisions"; rm -f $D/replay/job.json; continue; fi
  if [ "$MAXN" -gt 0 ] && [ "$N" -gt "$MAXN" ]; then st $N no "acted on $N decisions, above --max-nodes $MAXN: not replayed"; say "$OPT: $N acted decisions > max"; rm -f $D/replay/job.json; continue; fi
  # the ON options $OPT is declared to pre-empt (docs/horse-option-preemption.json) are off in the base arm too and
  # back on in `fallback` (production without $OPT) and `on` (production): dead24, 2026-12-21
  python3 - $R/switch-live.json $D/replay/switch-rows.json "$OPT" $ROOT/docs/horse-option-preemption.json $D/replay/preempted.json <<'PY'
import json, sys
live_rows = json.load(open(sys.argv[1])); opt = sys.argv[3]
live = {r['option']: r['state'] for r in live_rows}
rec = json.load(open(sys.argv[4]))
pre = sorted({e['then'] for e in rec.get('preemptions', []) if e.get('first') == opt and live.get(e.get('then')) in ('on', 'on_shadow')})
off = {opt, *pre}
rows = [r for r in live_rows if r['option'] not in off] + [{'option': o, 'state': 'off'} for o in sorted(off)]
json.dump(sorted(rows, key=lambda r: r['option']), open(sys.argv[2], 'w'))
json.dump(pre, open(sys.argv[5], 'w'))
PY
  PRE=$(python3 -c "import json,sys;print('+'.join(json.load(open(sys.argv[1]))))" $D/replay/preempted.json)
  if [ -n "$PRE" ]; then ARMS="on=$OPT+$PRE,fallback=$PRE"; else ARMS="on=$OPT"; fi
  if replay $D/replay/job.json $D/replay/switch-rows.json "$ARMS" $D/replay/out/people-onoff.jsonl $D/replay/out/node.log; then
    ln -sfn $B/full $D/full
    st $N yes "-"; say "$OPT: acted on $N decisions, replayed"
  else
    st $N no "the replay failed (see replay/out/node.log)"; say "$OPT: replay FAILED"
  fi
  rm -f $D/replay/job.json
done
say "done"
