#!/bin/bash
# Option guard, replay layer (READ-ONLY): what did one Horse option change against people since an
# instant, and what were the changed decisions worth from the decision on? The generalised lane
# tripwire (lane lead-18 tripwire.sh, Dec 10 2026) with the option as an argument.
#
#   GUARD_PSQL=<read-only psql command> bash scripts/ops/horse-option-guard-replay.sh \
#     --option <name> --since <ISO, UTC> --out <dir> [--mix-since <ISO>] [--cache <dir>] [--hist-days 18] [--horse-only-days 4] [--tournaments]
#     [--betread-every-hand <dir>] [--until <ISO, UTC>]
#
# --until <ISO> (pin31, 2026-12-26): the pull is bounded ABOVE. No hand created at or after the instant is read by any step: every
# read of hand_history carries `h.created_at < --until` ($UB below), the day lists end on the last day before it, and a cached day
# is neither read nor written for the day the instant falls in (a cached day is a whole day). Without it every step read up to
# NOW, so a look-back over development days also read the hands of every window that had opened since: the lane could not
# replay Nov 22 to Dec 21 on Dec 26 without reading hands of booked grading windows. What it does NOT bound: tables that hold
# no hand and are read as they stand today (the switch rows, runtime settings, engine boots, the stored opponent profiles,
# the solver store, and the bounty events of the tournaments the bounded hands belong to). tests/a-guard-pull-can-be-bounded-above.law.test.ts
#
# --tournaments (guard v2, 2026-12-11): the job and the valuation hands include people's tournament hands, and the
# bounty events of those hands are pulled (tournaments row, entry debits, registrations, collections, chests) so the
# replay rebuilds each bounty-event node's figures as of its decision (--bounty-asof). --bounty-asof is passed on a
# run with --tournaments. Without it the run is what it was before (cash hands, no --bounty-asof).
#
# --all-games: the job covers nlh, plo4, plo5 and plo6 whatever the option's name (the weekly report's base replay).
# --pull-only: stop after the read-only pulls (steps 1 to 5); horse-live-options-replay.sh replays from them.
#
# --betread-every-hand <dir>: an export of the PLO4/PLO5 cash hands the boot read does not load (no person dealt in),
# one q-YYYY-MM-DD.jsonl.gz per UTC day (the people-export shape plus `ca`, the created time in epoch ms). Handed to
# the replay unchanged: the live learner learns them since each boot in both arms, and each boot's 72 h go to the
# every-hand layer that option omahaBettorRecordCoversRaisesAndEveryHand reads. Without it the replay is as before.
#
# Steps, each SELECT-only inside BEGIN READ ONLY (q below; the server refuses a write):
#   1. the live switch rows, with <option> forced OFF: the replay's `off` arm is production without
#      the option, its `on` arm adds it (so the same run serves an option that is live ON or OFF). When <option> is
#      declared to pre-empt ON options (docs/horse-option-preemption.json) they are off in `off` too and an arm
#      `fallback` adds them back: "changed" is on vs fallback, the pair line on vs off (dead24, 2026-12-21);
#   2. the opponent-memory history (people hands, --hist-days before --since to now, one part per
#      UTC day; and the Horse-only hands of the job's games, --horse-only-days before --since to now: step 2a) and the bet-read export days (PLO cash) for the as-of memory, and the engine's boot
#      instants (engine_lifecycle_logs event 'boot', from 7 days before --since): a live worker's
#      bet-read record is memory only and is rebuilt at every boot from the 72 h before it, so the
#      replayed record restarts at the same instants (--betread-boots). It refuses to run when no
#      boot at or before --since is found (the record at the first decisions would be unknown);
#   3. the job: every captured Horse decision of every people cash hand since --since;
#   4. the full hands since --mix-since (shown cards, Horse cards, receipts, ca_hand_facts) for the
#      valuation;
#   5. the bounty events of the job's tournament hands (--tournaments), for --bounty-asof.
#   (3b) the live decision records of the job hands: `ov` is pinned into each node, `or` is checked against the replay.
# The replay reads, for each decision, the deciding Horse's own observer view (the replay's default arm: the memory the live
# worker decides in), not one memory of every people hand (inputs24, 2026-12-21: that memory held 12x to 54x the hands
# the live decision held). The valuation first runs the SELF-CHECK: the arm that equals production replays every job
# node and its actions are compared with the live ones; a replay that does not reproduce its own live arm gives
# NOT JUDGEABLE with the input named, never a value (docs/horse-root-causes.d/the-replay-did-not-hold-what-the-live-worker-held.md).
# Then server/scripts/horse-memory-replay.ts --arms on=<option> --betread-hand-asof --betread-boots [--bounty-asof]
# --platform-rows (replay35, 2026-12-25: a live worker holds the platform's shared row of every seated player; the guard
# never asked the replay to rebuild them, and with them and the Horse-only hands of step 2a the PLO4 cash self-check
# excess went from +2.5% to +0.9% +/- 0.2, n 5,338)
# (seeds 1,7,42, nice -n 10), and scripts/ops/horse-option-guard-replay.py writes <out>/guard.json and guard.txt.
# It never writes to the database and never changes a switch. Run it from a checkout whose server/
# has its dependencies installed. Mac load rule: refuses when the 1-minute load is above 60.
#
# EXIT (2026-12-18): 0 the figures are a result (including a true "nothing changed"); 3 load too high;
# 75 UNKNOWN: the replay does not reproduce the option's own live receipts on the same hands beyond the
#    tolerance (horse-option-guard-replay.py, "reconcile"), so its changed counts, a zero included, are
#    NOT a result and guard.txt says UNKNOWN where a count would stand;
# 76 DATABASE UNREACHABLE: a read got no answer from the database (connect timeout 15 s, 360 s wall clock a
#    read, 3 attempts: scripts/ops/horse-guard-db-read.py). Nothing was judged. Before this a dead
#    connection hung the run until a person killed it. Any other code: a step failed.
set -euo pipefail
OPTION=""; SINCE=""; OUT=""; MIX=""; CACHE=""; HDAYS=18; HODAYS=4; TOURN=no; ALLG=no; PULLONLY=no; EVERY=""; UNTIL=""
while [ $# -gt 0 ]; do
  case "$1" in
    --option) OPTION=$2; shift 2 ;;
    --since) SINCE=$2; shift 2 ;;
    --out) OUT=$2; shift 2 ;;
    --mix-since) MIX=$2; shift 2 ;;
    --cache) CACHE=$2; shift 2 ;;
    --hist-days) HDAYS=$2; shift 2 ;;
    --horse-only-days) HODAYS=$2; shift 2 ;;
    --betread-every-hand) EVERY=$2; shift 2 ;;
    --tournaments) TOURN=yes; shift ;;
    --all-games) ALLG=yes; shift ;;
    --pull-only) PULLONLY=yes; shift ;;
    --until) UNTIL=$2; shift 2 ;;
    *) echo "unknown argument $1" >&2; exit 64 ;;
  esac
done
[[ "$OPTION" =~ ^[A-Za-z0-9]+$ ]] || { echo "--option <name> (letters and digits)" >&2; exit 64; }
[[ "$SINCE" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]+(Z|[+-][0-9]{2}:[0-9]{2})$ ]] || { echo "--since <ISO with zone>" >&2; exit 64; }
[ -n "$OUT" ] || { echo "--out <dir>" >&2; exit 64; }
[ -z "$MIX" ] || [[ "$MIX" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]+(Z|[+-][0-9]{2}:[0-9]{2})$ ]] || { echo "--mix-since <ISO with zone>" >&2; exit 64; }
[[ "$HDAYS" =~ ^[0-9]+$ ]] || { echo "--hist-days <n>" >&2; exit 64; }
[ -z "$UNTIL" ] || [[ "$UNTIL" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]+(Z|[+-][0-9]{2}:[0-9]{2})$ ]] || { echo "--until <ISO with zone>" >&2; exit 64; }
# UB: the upper bound of EVERY read of hand_history (empty without --until). UNTIL_DAY: the UTC day the instant falls in when it
# is not a midnight (that day is pulled in part, so it is never read from or written to the whole-day cache).
UB=""; UNTIL_DAY=""
if [ -n "$UNTIL" ]; then
  UNTIL_DAY=$(python3 - "$SINCE" "$UNTIL" <<'PY'
import datetime as d, sys
iso = lambda s: d.datetime.fromisoformat(s.replace("Z", "+00:00")).astimezone(d.timezone.utc)
s, u = iso(sys.argv[1]), iso(sys.argv[2])
if u <= s: sys.exit(3)
print("" if u == u.replace(hour=0, minute=0, second=0, microsecond=0) else u.date())
PY
  ) || { echo "--until must be after --since" >&2; exit 64; }
  UB=" and h.created_at < timestamptz '$UNTIL'"
fi
[[ "$HODAYS" =~ ^[0-9]+$ ]] || { echo "--horse-only-days <n>" >&2; exit 64; }
[ -z "$EVERY" ] || [ -d "$EVERY" ] || { echo "--betread-every-hand <dir>" >&2; exit 64; }
: "${GUARD_PSQL:?set GUARD_PSQL to a read-only psql command for production}"
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
# Every read goes through the bounded reader: connect timeout, wall clock, bounded retry, exit 76 when the
# database does not answer. q() below is unchanged; only what $GUARD_PSQL runs is.
export GUARD_PSQL_RAW=$GUARD_PSQL
GUARD_PSQL="python3 $ROOT/scripts/ops/horse-guard-db-read.py"
if command -v sysctl >/dev/null 2>&1; then
  load=$(sysctl -n vm.loadavg 2>/dev/null | awk '{print int($2)}' || echo 0)
  if [ "${load:-0}" -gt 60 ]; then echo "load $load > 60: wait" >&2; exit 3; fi
fi
R=$OUT/replay; mkdir -p $R/hist $R/betread $R/ext $R/out $R/tmp $OUT/full
# A read inside a pipeline (q ... | gzip) hands its exit code to the pipeline, which may hide it: the reader
# also leaves this mark, and the run then ends 76 whatever the failing step's own code was.
export GUARD_DB_UNREACHABLE_MARK=$R/database-unreachable; rm -f "$GUARD_DB_UNREACHABLE_MARK"
trap 'rc=$?; if [ -e "$GUARD_DB_UNREACHABLE_MARK" ]; then echo "DATABASE UNREACHABLE: $(cat "$GUARD_DB_UNREACHABLE_MARK"). Nothing was judged; run again when the database answers." >&2; exit 76; fi; exit $rc' EXIT
[ -n "$CACHE" ] && mkdir -p $CACHE/hist-whole $CACHE/betread-whole
# an empty answer is an answer (a week with no hand): grep's exit 1 on no line must not end the run under pipefail; a
# failed read still does (pipefail keeps psql's own code, and the bounded reader's mark makes it 76)
# Each read is its own read-only transaction, opened by a string of its own. A default for LATER transactions, set in the
# same string as the read, protected nothing: that string was already one read-write transaction (2026-12-25).
q() { $GUARD_PSQL -X -q -At -v ON_ERROR_STOP=1 -c "BEGIN READ ONLY" -c "SET LOCAL statement_timeout = '300s'" -c "$1" -c "ROLLBACK" | { grep -v '^SET$' || true; }; }
days() { python3 - "$1" "$2" "$UNTIL" <<'PY'
import datetime as d, sys
s = d.datetime.fromisoformat(sys.argv[1].replace('Z', '+00:00')).astimezone(d.timezone.utc).date() - d.timedelta(int(sys.argv[2]))
e = d.datetime.now(d.timezone.utc).date()
if len(sys.argv) > 3 and sys.argv[3]:
    u = d.datetime.fromisoformat(sys.argv[3].replace('Z', '+00:00')).astimezone(d.timezone.utc) - d.timedelta(microseconds=1)
    e = min(e, u.date())
print(' '.join(str(s + d.timedelta(n)) for n in range((e - s).days + 1)))
PY
}
# --cache keeps a UTC day only once it is over (replayaudit24, 2026-12-21): a day written while it was still running was
# read back later as the whole day (the lane's caches held 299 of the 1,290 people hands of Dec 17). The folders are named
# *-whole so a cache written before this rule is never read.
TODAY=$(date -u +%Y-%m-%d); YDAY=$(python3 -c "import datetime as d;print(d.datetime.now(d.timezone.utc).date()-d.timedelta(1))")
# the games the option can touch: omaha/plo options replay PLO hands, holdem options NLH, others all
case "$OPTION" in
  omaha*|plo*) GV="'plo4','plo5','plo6'" ;;
  holdem*) GV="'nlh'" ;;
  *) GV="'plo4','plo5','plo6','nlh'" ;;
esac
[ "$ALLG" = no ] || GV="'plo4','plo5','plo6','nlh'"
# cash only unless --tournaments
if [ "$TOURN" = yes ]; then TSQL="true"; else TSQL="h.tournament_id is null"; fi
echo "option $OPTION since $SINCE${UNTIL:+ until $UNTIL} mix-since ${MIX:-$SINCE} tournaments $TOURN build $(git -C $ROOT rev-parse --short=12 HEAD)"

# 1. switch rows, option forced off
q "select coalesce(jsonb_agg(jsonb_build_object('option',option,'state',state) order by option),'[]') from ca_horse_style_switch" > $R/switch-live.json
# the published runtime settings every live decision carries: the one game an omaha* option is confined to, the ten-hand
# window's games, tuned constants (replayaudit24, 2026-12-21: without them the replay ran PLO5-only options in PLO4)
q "select v.settings from ca_engine_runtime_settings_versions v join ca_engine_runtime_settings_active a on a.version = v.version" > $R/runtime-settings.json
python3 -c "import json,sys; d=json.load(open(sys.argv[1])); assert isinstance(d,dict) and d, 'no published runtime settings'; print('runtime settings', len(d))" $R/runtime-settings.json
# The ON options this option is declared to pre-empt (docs/horse-option-preemption.json, dead24 2026-12-21) are
# forced off in the base arm too, and added back in the `fallback` arm (production without the option) and the `on`
# arm (production): otherwise a pre-empted option makes the same decision in the off arm and the replay calls it
# "no change" (river bluff, Dec 14-17: 2 of 6 people-folds bets hidden by the range option).
python3 - $R/switch-live.json $R/switch-rows.json "$OPTION" $ROOT/docs/horse-option-preemption.json $R/preempted.json <<'PY'
import json, sys
live_rows = json.load(open(sys.argv[1])); opt = sys.argv[3]
live = {r['option']: r['state'] for r in live_rows}
try: rec = json.load(open(sys.argv[4]))
except (OSError, ValueError) as e: sys.exit(f"docs/horse-option-preemption.json unreadable ({e}): refusing to replay without knowing which options {opt} pre-empts")
pre = sorted({e['then'] for e in rec.get('preemptions', []) if e.get('first') == opt and live.get(e.get('then')) in ('on', 'on_shadow')})
off = {opt, *pre}
rows = [r for r in live_rows if r['option'] not in off] + [{'option': o, 'state': 'off'} for o in sorted(off)]
json.dump(sorted(rows, key=lambda r: r['option']), open(sys.argv[2], 'w'))
json.dump(pre, open(sys.argv[5], 'w'))
print(f"switch rows {len(rows)}; {opt} live state {live.get(opt, 'absent')}, forced off in the off arm"
      + (f"; it pre-empts {', '.join(pre)} (ON): off in the base arm too, back on in the fallback and on arms" if pre else ''))
PY
PRE=$(python3 -c "import json,sys;print('+'.join(json.load(open(sys.argv[1]))))" $R/preempted.json)
if [ -n "$PRE" ]; then ARMS="on=$OPTION+$PRE,fallback=$PRE"; else ARMS="on=$OPTION"; fi

# 2. history (one part per UTC day) and bet-read days
# hist_day <which hands> <UTC day>: the history rows of one day, in the shape the replay's memory learns (one query text
# for the people hands and the Horse-only hands, so the two can never drift apart)
hist_day() {
  q "select row_to_json(t) from (select h.id, h.created_at, h.game_variant gv, h.table_id tid, h.hand_number hn, (h.tournament_id is not null) tourney,
   h.public_memory_domain pmd, h.big_blind bb, h.community_cards cc, h.showdown sd, jsonb_array_length(h.players) np,
   (select jsonb_agg(jsonb_build_object('seat',p->'seat','userId',p->>'userId')) from jsonb_array_elements(h.players) p) pl,
   (select jsonb_agg((a - 'publicNode' - 'observationIdentity') || case when a->>'stage'='river' then jsonb_build_object('publicNode', a->'publicNode') else '{}'::jsonb end order by o)
     from jsonb_array_elements(h.actions) with ordinality t(a,o)) act
   from hand_history h where $1
    and h.created_at >= timestamptz '$2 00:00+00' and h.created_at < timestamptz '$2 00:00+00' + interval '1 day'$UB order by h.created_at, h.id) t"
}
i=0
for day in $(days "$SINCE" "$HDAYS"); do
  f=$(printf 'part%05d.jsonl.gz' $i); i=$((i+1))
  if [ -n "$CACHE" ] && [ -s $CACHE/hist-whole/h-$day.jsonl.gz ] && [[ "$day" < "$YDAY" ]] && [ "$day" != "$UNTIL_DAY" ]; then cp $CACHE/hist-whole/h-$day.jsonl.gz $R/hist/$f; continue; fi
  hist_day "h.has_human and h.game_variant in ('nlh','plo4','plo5','plo6')" "$day" | gzip > $R/hist/$f
  if [ -n "$CACHE" ] && [[ "$day" < "$TODAY" ]] && [ "$day" != "$UNTIL_DAY" ]; then cp $R/hist/$f $CACHE/hist-whole/h-$day.jsonl.gz; fi
done
# 2a. THE HORSE-ONLY HANDS A LIVE HORSE LEARNED FROM (replay35, 2026-12-25). A live Horse's observer view learns every
#     hand it is dealt, a person in it or not; the history above is the people hands only. Dec 18-25 PLO4 cash had
#     83,543 Horse-only hands and 1,618 with a person, so the replayed memory held 2 hands (median) of a Horse opponent
#     where the live record (`or`) says 14, and equalled the live count on 30% of PLO4 Horse opponents (with these
#     hands: 74%; PLO4 cash self-check excess +2.5% -> +1.8% +/- 0.3, n 5,338;
#     docs/horse-root-causes.d/the-replay-memory-never-saw-a-horse-only-hand.md). They are pulled for the games and
#     formats of the job only, and only for the days a live memory can still hold: a boot rebuilds the record from the
#     72 h before it, so --horse-only-days (default 4, never under 4 unless 0) before --since to now. Their parts are
#     numbered from 50000 (the replay reads every part<digits>.jsonl.gz) and cached apart, by games and formats.
#     --horse-only-days 0 leaves them out BY NAME (history-meta.json says so and the valuation prints it).
HO=0; j=50000; HOTAG=$(echo "$GV" | tr -d "' " | tr ',' '-')-$TOURN
if [ "$HODAYS" -gt 0 ]; then
  [ "$HODAYS" -ge 4 ] || { echo "--horse-only-days must be at least 4 (a boot rebuilds the record from the 72 h before it), or 0 to leave the Horse-only hands out by name" >&2; exit 64; }
  [ -n "$CACHE" ] && mkdir -p $CACHE/hist-horse-only-whole/$HOTAG
  for day in $(days "$SINCE" "$HODAYS"); do
    f=$(printf 'part%05d.jsonl.gz' $j); j=$((j+1)); c=$CACHE/hist-horse-only-whole/$HOTAG/h-$day.jsonl.gz
    if [ -n "$CACHE" ] && [ -s $c ] && [[ "$day" < "$YDAY" ]] && [ "$day" != "$UNTIL_DAY" ]; then cp $c $R/hist/$f
    else
      hist_day "not h.has_human and $TSQL and h.game_variant in ($GV)" "$day" | gzip > $R/hist/$f
      if [ -n "$CACHE" ] && [[ "$day" < "$TODAY" ]] && [ "$day" != "$UNTIL_DAY" ]; then cp $R/hist/$f $c; fi
    fi
    HO=$((HO + $(gzip -dc $R/hist/$f | wc -l | tr -d ' ')))
  done
fi
printf '{"horseOnlyDays": %s, "horseOnlyHands": %s, "games": "%s", "tournaments": "%s"}\n' "$HODAYS" "$HO" "$(echo "$GV" | tr -d "'")" "$TOURN" > $R/history-meta.json
echo "Horse-only history: days $HODAYS, hands $HO (games $(echo "$GV" | tr -d "'"), tournaments $TOURN)"
for day in $(days "$SINCE" "$HDAYS"); do
  g=$R/betread/p-$day.json
  if [ -n "$CACHE" ] && [ -s $CACHE/betread-whole/p-$day.json ] && [[ "$day" < "$YDAY" ]] && [ "$day" != "$UNTIL_DAY" ]; then cp $CACHE/betread-whole/p-$day.json $g; continue; fi
  q "select coalesce(jsonb_agg(x order by x->>'id'),'[]'::jsonb) from (select jsonb_build_object('id', h.id, 'gv', h.game_variant, 'cc', to_jsonb(h.community_cards), 'cc2', h.community_cards2 is not null, 'bomb', h.bomb_pot is not null,
     'players', (select jsonb_agg(jsonb_build_object('seat',(p->>'seat')::int,'userId',p->>'userId')) from jsonb_array_elements(h.players) p),
     'shown', (select coalesce(jsonb_object_agg(s->>'user_id', h.hole_cards->(s->>'user_id')),'{}'::jsonb) from jsonb_array_elements(coalesce(h.showdown,'[]'::jsonb)) s where (s->>'mucked')::boolean is not true and h.hole_cards ? (s->>'user_id')),
     'actions', (select jsonb_agg(jsonb_build_object('seat',(a->>'seat')::int,'action',a->>'action','amount',a->'amount','stage',a->>'stage','origin',a->>'origin','dead',coalesce((a->>'dead')::boolean,false),'pot',a->'publicNode'->'pot','toCall',a->'publicNode'->'toCall') order by o) from jsonb_array_elements(h.actions) with ordinality t(a,o))) x
     from hand_history h where h.has_human and h.tournament_id is null and h.game_variant in ('plo4','plo5','plo6','nlh')
      and h.created_at >= timestamptz '$day 00:00+00' and h.created_at < timestamptz '$day 00:00+00' + interval '1 day'$UB) q" > $g
  if [ -n "$CACHE" ] && [[ "$day" < "$TODAY" ]] && [ "$day" != "$UNTIL_DAY" ]; then cp $g $CACHE/betread-whole/p-$day.json; fi
done
echo "history parts $i, bet-read days $(ls $R/betread | wc -l | tr -d ' ')"
# the engine boots: the live bet-read record restarts at each (72 h rebuild), so the replayed one does too
q "select coalesce(jsonb_agg(to_char(created_at at time zone 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') order by created_at), '[]'::jsonb)
   from engine_lifecycle_logs where event = 'boot' and created_at >= timestamptz '$SINCE' - interval '7 days'" > $R/boots.json
python3 - $R/boots.json "$SINCE" "$HDAYS" <<'PY'
import datetime as d, json, sys
iso = lambda s: d.datetime.fromisoformat(s.replace('Z', '+00:00'))
boots = [iso(b) for b in json.load(open(sys.argv[1]))]
since = iso(sys.argv[2])
before = [b for b in boots if b <= since]
if not before:
    sys.exit(f"no engine boot at or before --since in engine_lifecycle_logs (boots found: {len(boots)}): the live bet-read record at the first decisions is unknown; refusing to replay")
if int(sys.argv[3]) < 4:
    sys.exit("--hist-days must be at least 4: a boot rebuilds the record from the 72 h before it")
print(f"engine boots {len(boots)} ({len(before)} at or before --since, the last {before[-1].isoformat()}); the bet-read record restarts at each from the 72 h before it")
PY

# 3. the job hands: every people cash hand since --since
q "select jsonb_build_object(
  'handId', h.id, 'tableId', h.table_id, 'tournamentId', h.tournament_id, 'variant', h.game_variant,
  'handNumber', h.hand_number, 'createdAt', h.created_at, 'startedAt', h.started_at, 'endedAt', h.ended_at, 'engineBuild', h.engine_build,
  'hasHuman', h.has_human, 'bigBlind', h.big_blind, 'smallBlind', h.small_blind, 'buttonSeat', h.button_seat,
  'board', h.board, 'bombPot', h.bomb_pot is not null, 'runItTwice', h.community_cards2 is not null,
  'publicMemoryDomain', h.public_memory_domain,
  'players', (select coalesce(jsonb_agg(jsonb_build_object('seat', (pl->>'seat')::int, 'userId', pl->>'userId',
                'isHorse', coalesce(p.is_horse, false)) order by (pl->>'seat')::int), '[]'::jsonb)
              from jsonb_array_elements(h.players) pl
              left join public.profiles p on p.id = case when pl->>'userId' ~ '^[0-9a-f-]{36}\$' then (pl->>'userId')::uuid end),
  'horseHoleCards', (select coalesce(jsonb_object_agg(k.uid, k.cards), '{}'::jsonb) from (
                      select pl->>'userId' uid,
                        coalesce((select f.hole_cards from public.ca_hand_facts f where f.hand_id = h.id and f.user_id = p.id),
                                 h.hole_cards->(pl->>'userId')) cards
                      from jsonb_array_elements(h.players) pl
                      join public.profiles p on p.id = case when pl->>'userId' ~ '^[0-9a-f-]{36}\$' then (pl->>'userId')::uuid end
                      where p.is_horse) k where k.cards is not null),
  'actions', (select coalesce(jsonb_agg((x.e - 'observationIdentity') || jsonb_build_object('ord', x.o) order by x.o), '[]'::jsonb)
              from jsonb_array_elements(h.actions) with ordinality x(e, o))
  ) from hand_history h where h.has_human and $TSQL and h.game_variant in ($GV)
    and h.created_at >= timestamptz '$SINCE'$UB" | gzip > $R/ext/people.jsonl.gz
echo "job hands $(gzip -dc $R/ext/people.jsonl.gz | wc -l | tr -d ' ')"
# 3b. the live decision records of the job hands (inputs24, 2026-12-21): the record-only input fields the replay pins
#     (`ov`, the Horse's own judged VPIP at a floored table, which the stored public node leaves out) or checks (`or`,
#     the hands of each opponent the deciding memory held). Seats and counts only: no person id, no card.
#     Each kept field is copied WHOLE (replay33, 2026-12-25): the old jsonb_strip_nulls(...) here also removed the null
#     INSIDE a value, so `ov: {h: 0, v: null}` (a Horse with no judged hand yet) reached the replay as `{h: 0}`, which the
#     pin refuses: 195 of 17,232 nodes replayed with no own figure (PLO6 preflop excess +49% +/- 9, n 32).
q "select jsonb_build_object('h', r.hand_id, 'd', (select coalesce(jsonb_agg((select jsonb_object_agg(kv.key, kv.value) from jsonb_each(e) kv
     where kv.key in ('o', 's', 'a', 'or', 'ov', 'w', 'hi', 'om', 'r', 'b', 'op', 'tc', 'el', 'rs'))), '[]'::jsonb) from jsonb_array_elements(r.decisions) e where e ? 'o'))
   from ca_horse_decision_records r join hand_history h on h.id = r.hand_id
   where h.has_human and $TSQL and h.game_variant in ($GV) and h.created_at >= timestamptz '$SINCE'$UB" | gzip > $R/ext/records.jsonl.gz
echo "job hands with a live decision record $(gzip -dc $R/ext/records.jsonl.gz | wc -l | tr -d ' ')"
# 3c. the opponent HUD the live PLO4/PLO5 and NLH decisions carried (omahaOpponentLifetimeHud; inputs24, 2026-12-21): every
#     PLO4/PLO5/NLH cash hand of every person dealt into a job hand, all time, public projection only (seats, stacks, public
#     actions with pot and price, who showed and the hand name: never a card), one part per 7 days from the first such
#     hand, and the stored population rows ('*'). The replay installs the packet as of each decision (--hud-asof). A
#     Horse opponent's profile would hold his hands with a person only: step 3d lays his stored one over it. Without it the river decisions that carried a live packet disagreed with
#     live 12-13% beyond their own draws (Dec 21) and every PLO river verdict was NOT JUDGEABLE. NLH was left out on the
#     word of a comment ("PLO4/PLO5 cash only") although the profile family exists: with it and the shown NLH bets, NLH
#     river decisions facing a bet reproduce live (replayaudit24, Dec 21).
mkdir -p $R/hud; rm -f $R/hud/part*.jsonl.gz
HUDV="'plo4','plo5','nlh'"
if [[ "$GV" == *plo4* || "$GV" == *plo5* || "$GV" == *nlh* ]]; then
  # the people of the job, read once: as a subquery of every weekly read it made one week's read run for minutes
  PPL=$(q "select coalesce(string_agg(quote_literal(u), ','), '''none''') from (select distinct pl->>'userId' u from hand_history h cross join lateral jsonb_array_elements(h.players) pl join profiles p on p.id::text = pl->>'userId'
       where h.has_human and $TSQL and h.game_variant in ($HUDV) and h.created_at >= timestamptz '$SINCE'$UB and not coalesce(p.is_horse, false)) x")
  FIRST=$(q "select coalesce(to_char(min(h.created_at) at time zone 'UTC', 'YYYY-MM-DD'), '') from hand_history h where h.has_human and h.tournament_id is null
     and h.game_variant in ($HUDV)$UB and exists (select 1 from jsonb_array_elements(h.players) pl where pl->>'userId' in ($PPL))")
  i=0
  if [ -n "$FIRST" ]; then
    for wk in $(python3 -c "import datetime as d,sys
s=d.date.fromisoformat(sys.argv[1]); e=d.datetime.now(d.timezone.utc).date()
if sys.argv[2]: e=min(e,(d.datetime.fromisoformat(sys.argv[2].replace('Z','+00:00')).astimezone(d.timezone.utc)-d.timedelta(microseconds=1)).date())
while s<=e: print(s); s+=d.timedelta(7)" "$FIRST" "$UNTIL"); do
      q "select row_to_json(t) from (select h.id, h.created_at, h.ended_at, h.game_variant, h.tournament_id, h.bomb_pot, h.community_cards,
           h.community_cards2, h.community_cards3, h.big_blind,
           (select jsonb_agg(jsonb_build_object('seat', p->'seat', 'userId', p->>'userId', 'stack', p->'stack')) from jsonb_array_elements(h.players) p) players,
           (select jsonb_agg(jsonb_build_object('seat', a->'seat', 'userId', a->>'userId', 'action', a->>'action', 'amount', a->'amount', 'stage', a->>'stage', 'dead', a->'dead',
              'publicNode', case when a ? 'publicNode' then jsonb_build_object('pot', a->'publicNode'->'pot', 'toCall', a->'publicNode'->'toCall',
                'currentBet', a->'publicNode'->'currentBet', 'seats', a->'publicNode'->'seats') end) order by o) from jsonb_array_elements(h.actions) with ordinality x(a, o)) actions,
           (select jsonb_agg(jsonb_build_object('user_id', s->>'user_id', 'mucked', s->'mucked', 'hand_name', s->>'hand_name')) from jsonb_array_elements(coalesce(h.showdown, '[]'::jsonb)) s) showdown,
           h.winners
         from hand_history h where h.has_human and h.tournament_id is null and h.game_variant in ($HUDV)
           and h.created_at >= timestamptz '$wk 00:00+00' and h.created_at < timestamptz '$wk 00:00+00' + interval '7 days'$UB
           and exists (select 1 from jsonb_array_elements(h.players) pl where pl->>'userId' in ($PPL))) t" | gzip > $R/hud/$(printf 'part%05d.jsonl.gz' $i)
      i=$((i+1))
    done
  fi
  q "select coalesce(jsonb_object_agg(p.family, p.profile), '{}'::jsonb) from opponent_hud_profiles p where p.user_id = '*' and p.family in ('plo4', 'plo5', 'nlh')" > $R/hud-population.json
  echo "HUD rows $(for f in $R/hud/part*.jsonl.gz; do [ -e "$f" ] && gzip -dc "$f"; done | wc -l | tr -d ' ') in $i parts (people of the job's PLO4/PLO5/NLH hands, all time)"
fi

# 3d. what else a live decision holds (checkgap24, 2026-12-22; server/src/benchmark/ReplayLiveDecisionInputs.ts):
#     the solver open-node store the worker loads at boot (a Hold'em Horse with the betting lead and nothing to call reads
#     his check / bet mix from it), and the stored lifetime profiles of the Horses dealt into the job's hands (their
#     profiles hold thousands of hands with no person in them, which 3c's rows lack). Without them the replay did not
#     reproduce decisions with nothing to call, and no bluff or value bet could be judged.
if [[ "$GV" == *nlh* ]]; then
  q "select jsonb_agg(jsonb_build_object('street', street, 'game_family', game_family, 'position', position, 'depth_bucket', depth_bucket,
       'texture_class', texture_class, 'facing', facing, 'hand_matrix', hand_matrix)) from gto_postflop_compact" | gzip > $R/solver-store.json.gz
  echo "solver open-node cells $(gzip -dc $R/solver-store.json.gz | python3 -c "import json,sys; r=json.load(sys.stdin); assert r, 'empty solver store'; print(len(r))")"
  # and the no-ante push/fold charts a short Hold'em stack answers from before the flop (the live loader's own row set)
  q "select jsonb_agg(jsonb_build_object('chart_id', chart_id, 'game_type', game_type, 'stack_depth', stack_depth, 'hero_position', hero_position,
       'villain_action', villain_action, 'hand_matrix', hand_matrix, 'created_at', created_at)) from memory_charts_gold
     where game_type in ('Cash', 'Tournament') and villain_action in ('fold_to_hero', 'sb_push')" | gzip > $R/push-fold-charts.json.gz
  echo "push/fold charts $(gzip -dc $R/push-fold-charts.json.gz | python3 -c "import json,sys; r=json.load(sys.stdin); assert r, 'no push/fold charts'; print(len(r))")"
fi
q "with ids as (select distinct pl->>'userId' u from hand_history h cross join lateral jsonb_array_elements(h.players) pl
     where h.has_human and h.tournament_id is null and h.game_variant in ($GV) and h.created_at >= timestamptz '$SINCE'$UB)
   select o.profile from opponent_hud_profiles o join ids on ids.u = o.user_id join profiles p on p.id::text = o.user_id
   where p.is_horse and o.family in ('plo4', 'plo5', 'nlh')" | gzip > $R/hud-stored.jsonl.gz
echo "stored HUD profiles $(gzip -dc $R/hud-stored.jsonl.gz | wc -l | tr -d ' ')"

# 4. the full hands for the valuation, since --mix-since (one file per Chicago day)
MS=${MIX:-$SINCE}
q "select row_to_json(t) from (select h.id, h.created_at ca, h.game_variant gv, h.big_blind bb, h.engine_build eb, h.community_cards cc, h.pot_size pot, h.table_id tid,
 (select jsonb_agg(jsonb_build_object('s',(p->>'seat')::int,'u',p->>'userId','h',coalesce(pr.is_horse,false),'st',p->'stack',
    'cards', case when pr.is_horse then (select f.hole_cards from ca_hand_facts f where f.hand_id=h.id and f.user_id=pr.id) else null end)) from jsonb_array_elements(h.players) p left join profiles pr on pr.id=case when p->>'userId' ~ '^[0-9a-f-]{36}\$' then (p->>'userId')::uuid end) pl,
 (select coalesce(jsonb_object_agg(s->>'user_id', h.hole_cards->(s->>'user_id')),'{}'::jsonb) from jsonb_array_elements(coalesce(h.showdown,'[]'::jsonb)) s where (s->>'mucked')::boolean is not true and h.hole_cards ? (s->>'user_id')) shown,
 (select jsonb_agg(jsonb_build_array((a->>'seat')::int, a->>'action', a->'amount', a->>'stage', a->>'origin', a->'publicNode'->'pot', a->'publicNode'->'toCall', a->'publicNode'->'currentBet') order by o) from jsonb_array_elements(h.actions) with ordinality x(a,o)) act,
 (select jsonb_agg(jsonb_build_object('r',r.receipt,'d',r.decisions)) from ca_horse_hand_receipts r where r.hand_id=h.id) rec,
 (select jsonb_agg(jsonb_build_object('u',f.user_id,'net',f.net_bb,'ev',f.ev_net_bb,'rake',f.rake_paid,'inv',f.invested,'ret',f.returned)) from ca_hand_facts f where f.hand_id=h.id) facts,
 h.winners w
 from hand_history h where h.has_human and $TSQL and h.game_variant in ($GV)
  and h.created_at >= timestamptz '$MS' and h.created_at >= timestamptz '$SINCE' - interval '14 days'$UB) t" | gzip > $OUT/full/f-all.jsonl.gz
echo "full hands $(gzip -dc $OUT/full/f-all.jsonl.gz | wc -l | tr -d ' ')"

# 5. bounty events of the job's tournament hands (empty without --tournaments): ids of people, never cards
if [ "$TOURN" = yes ]; then
  MSX="(extract(epoch from %s)*1000)::bigint"
  q "select coalesce(jsonb_object_agg(t.id, jsonb_build_object('id', t.id, 'is_pko', t.is_pko, 'is_bounty', t.is_bounty,
     'is_mystery_bounty', t.is_mystery_bounty, 'is_rebuy', t.is_rebuy, 'is_reentry', t.is_reentry, 'bounty_amount', t.bounty_amount,
     'guaranteed_prize', t.guaranteed_prize, 'prize_pool', t.prize_pool, 'bounty_pool', t.bounty_pool,
     'mystery_activated_ms', $(printf "$MSX" t.mystery_bounty_activated_at),
     'ent', (select coalesce(jsonb_agg(jsonb_build_array($(printf "$MSX" w.created_at), w.user_id, w.category, abs(w.amount)::float8) order by w.created_at), '[]'::jsonb)
               from wallet_transactions w where w.related_entity_id = t.id and w.category in ('tournament_buyin','rebuy','addon') and lower(w.type) = 'debit'),
     'reg', (select coalesce(jsonb_agg(jsonb_build_array($(printf "$MSX" p.registered_at), p.user_id) order by p.registered_at), '[]'::jsonb)
               from tournament_players p where p.tournament_id = t.id),
     'ko', (select coalesce(jsonb_agg(jsonb_build_array($(printf "$MSX" b.created_at), b.eliminated_player_id, b.collector_player_id, coalesce(b.bounty_amount,0)::float8, coalesce(b.added_to_collector_bounty,0)::float8) order by b.created_at), '[]'::jsonb)
               from tournament_bounties b where b.tournament_id = t.id),
     'ch', (select coalesce(jsonb_agg(jsonb_build_array($(printf "$MSX" c.created_at), coalesce(c.amount_cents,0), c.status, $(printf "$MSX" a.reserved_at)) order by c.seq), '[]'::jsonb)
               from tournament_bounty_chests c left join tournament_bounty_awards a on a.id = c.award_id where c.tournament_id = t.id))), '{}'::jsonb)
   from tournaments t where (t.is_pko or t.is_bounty or t.is_mystery_bounty)
    and t.id in (select distinct h.tournament_id from hand_history h where h.has_human and h.tournament_id is not null
                   and h.game_variant in ($GV) and h.created_at >= timestamptz '$SINCE'$UB)" > $R/bounty-events.json
else
  echo '{}' > $R/bounty-events.json
fi
echo "bounty events $(python3 -c "import json,sys;print(len(json.load(open(sys.argv[1]))))" $R/bounty-events.json)"

if [ "$PULLONLY" = yes ]; then echo "pull only: done"; exit 0; fi

# 6. job file, replay (off arm = production without the option and the options it pre-empts; fallback adds those
#    back = production without the option; on adds the option too = production)
( cd $R && python3 "$ROOT/scripts/ops/horse-option-guard-replay.py" mkjob --ext ext/people.jsonl.gz --records ext/records.jsonl.gz --out job-people.json )
export TMPDIR=$R/tmp SUPABASE_URL=https://supabase.invalid SUPABASE_SERVICE_ROLE_KEY=invalid SUPABASE_ANON_KEY=invalid EQUITY_GOVERNOR=off NODE_ENV=test
log=$R/out/node.log; outl=$R/out/people-onoff.jsonl
if [ "$TOURN" = yes ]; then BOUNTY="--bounty-asof $R/bounty-events.json"; else BOUNTY=""; fi
( cd $ROOT/server && exec nice -n 10 node --max-old-space-size=8192 --import tsx scripts/horse-memory-replay.ts --job $R/job-people.json \
    --switch $R/switch-rows.json --out $outl.tmp --history $R/hist --betread $R/betread --betread-hand-asof --betread-boots $R/boots.json \
    --observer-boots $R/boots.json --runtime-settings $R/runtime-settings.json --platform-rows \
    $( ls $R/hud/part*.jsonl.gz >/dev/null 2>&1 && echo "--hud-asof $R/hud --hud-population $R/hud-population.json --hud-stored $R/hud-stored.jsonl.gz" ) \
    $( [ -s $R/solver-store.json.gz ] && echo "--solver-store $R/solver-store.json.gz --push-fold-charts $R/push-fold-charts.json.gz" ) \
    $BOUNTY --seeds 1,7,42 \
    ${EVERY:+--betread-every-hand "$EVERY"} --arms "$ARMS" ) > $log 2>&1 &
pid=$!
# the replay can sit idle after writing every node (an open handle): stop it once 'done N nodes' is logged and the file is whole
while kill -0 $pid 2>/dev/null; do
  # the log may not exist yet at the first look: a missing file must not end the run (set -e), it means "not done"
  n=$(sed -n 's/^done \([0-9]*\) nodes.*/\1/p' $log 2>/dev/null || true)
  if [ -n "$n" ] && [ "$(wc -l < $outl.tmp)" -ge $((n+1)) ]; then sleep 2; kill $pid 2>/dev/null || true; break; fi
  sleep 5
done
grep -q '^done [0-9]* nodes' $log || { echo "replay failed:"; grep -v Deprecation $log | tail -20; exit 1; }
mv $outl.tmp $outl
echo "replay $(grep '^done' $log)"

# 7. valuation (the legacy figures; guard v2 values the same decisions with horse-option-guard.mjs --replay-dir)
# Exit 75 from the valuation = UNKNOWN (the replay does not reproduce the option's live receipts): passed on.
# Exit 10 = a PART verdict (some of the option's cells judged, the others named NOT JUDGEABLE): the report is written, its
# figures are the judged cells' alone (ops exit legend: 10 = report written, flags to watch). Exit 0 = every cell judged.
set +e
nice -n 10 python3 "$ROOT/scripts/ops/horse-option-guard-replay.py" value --replay $R --full $OUT/full --option "$OPTION" \
  --since "$SINCE" --mix-since "$MS" --json $OUT/guard.json > $OUT/guard.txt; vrc=$?
set -e
cat $OUT/guard.txt
exit $vrc
