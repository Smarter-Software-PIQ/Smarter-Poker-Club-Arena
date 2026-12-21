#!/bin/bash
# Option guard, replay layer (READ-ONLY): what did one Horse option change against people since an
# instant, and what were the changed decisions worth from the decision on? The generalised lane
# tripwire (lane lead-18 tripwire.sh, Dec 10 2026) with the option as an argument.
#
#   GUARD_PSQL=<read-only psql command> bash scripts/ops/horse-option-guard-replay.sh \
#     --option <name> --since <ISO, UTC> --out <dir> [--mix-since <ISO>] [--cache <dir>] [--hist-days 18] [--tournaments]
#     [--betread-every-hand <dir>]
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
# Steps, each SELECT-only behind `SET default_transaction_read_only = on`:
#   1. the live switch rows, with <option> forced OFF: the replay's `off` arm is production without
#      the option, its `on` arm adds it (so the same run serves an option that is live ON or OFF). When <option> is
#      declared to pre-empt ON options (docs/horse-option-preemption.json) they are off in `off` too and an arm
#      `fallback` adds them back: "changed" is on vs fallback, the pair line on vs off (dead24, 2026-12-21);
#   2. the opponent-memory history (people hands, --hist-days before --since to now, one part per
#      UTC day) and the bet-read export days (PLO cash) for the as-of memory, and the engine's boot
#      instants (engine_lifecycle_logs event 'boot', from 7 days before --since): a live worker's
#      bet-read record is memory only and is rebuilt at every boot from the 72 h before it, so the
#      replayed record restarts at the same instants (--betread-boots). It refuses to run when no
#      boot at or before --since is found (the record at the first decisions would be unknown);
#   3. the job: every captured Horse decision of every people cash hand since --since;
#   4. the full hands since --mix-since (shown cards, Horse cards, receipts, ca_hand_facts) for the
#      valuation;
#   5. the bounty events of the job's tournament hands (--tournaments), for --bounty-asof.
# Then server/scripts/horse-memory-replay.ts --arms on=<option> --betread-hand-asof --betread-boots [--bounty-asof]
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
OPTION=""; SINCE=""; OUT=""; MIX=""; CACHE=""; HDAYS=18; TOURN=no; ALLG=no; PULLONLY=no; EVERY=""
while [ $# -gt 0 ]; do
  case "$1" in
    --option) OPTION=$2; shift 2 ;;
    --since) SINCE=$2; shift 2 ;;
    --out) OUT=$2; shift 2 ;;
    --mix-since) MIX=$2; shift 2 ;;
    --cache) CACHE=$2; shift 2 ;;
    --hist-days) HDAYS=$2; shift 2 ;;
    --betread-every-hand) EVERY=$2; shift 2 ;;
    --tournaments) TOURN=yes; shift ;;
    --all-games) ALLG=yes; shift ;;
    --pull-only) PULLONLY=yes; shift ;;
    *) echo "unknown argument $1" >&2; exit 64 ;;
  esac
done
[[ "$OPTION" =~ ^[A-Za-z0-9]+$ ]] || { echo "--option <name> (letters and digits)" >&2; exit 64; }
[[ "$SINCE" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]+(Z|[+-][0-9]{2}:[0-9]{2})$ ]] || { echo "--since <ISO with zone>" >&2; exit 64; }
[ -n "$OUT" ] || { echo "--out <dir>" >&2; exit 64; }
[ -z "$MIX" ] || [[ "$MIX" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]+(Z|[+-][0-9]{2}:[0-9]{2})$ ]] || { echo "--mix-since <ISO with zone>" >&2; exit 64; }
[[ "$HDAYS" =~ ^[0-9]+$ ]] || { echo "--hist-days <n>" >&2; exit 64; }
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
[ -n "$CACHE" ] && mkdir -p $CACHE/hist $CACHE/betread
q() { $GUARD_PSQL -X -q -At -v ON_ERROR_STOP=1 -c "SET default_transaction_read_only = on; SET statement_timeout = '300s'; $1" | grep -v '^SET$'; }
days() { python3 - "$1" "$2" <<'PY'
import datetime as d, sys
s = d.datetime.fromisoformat(sys.argv[1].replace('Z', '+00:00')).astimezone(d.timezone.utc).date() - d.timedelta(int(sys.argv[2]))
e = d.datetime.now(d.timezone.utc).date()
print(' '.join(str(s + d.timedelta(n)) for n in range((e - s).days + 1)))
PY
}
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
echo "option $OPTION since $SINCE mix-since ${MIX:-$SINCE} tournaments $TOURN build $(git -C $ROOT rev-parse --short=12 HEAD)"

# 1. switch rows, option forced off
q "select coalesce(jsonb_agg(jsonb_build_object('option',option,'state',state) order by option),'[]') from ca_horse_style_switch" > $R/switch-live.json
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
i=0
for day in $(days "$SINCE" "$HDAYS"); do
  f=$(printf 'part%05d.jsonl.gz' $i); i=$((i+1))
  if [ -n "$CACHE" ] && [ -s $CACHE/hist/h-$day.jsonl.gz ] && [[ "$day" < "$YDAY" ]]; then cp $CACHE/hist/h-$day.jsonl.gz $R/hist/$f; continue; fi
  q "select row_to_json(t) from (select h.id, h.created_at, h.game_variant gv, h.table_id tid, h.hand_number hn, (h.tournament_id is not null) tourney,
   h.public_memory_domain pmd, h.big_blind bb, h.community_cards cc, h.showdown sd, jsonb_array_length(h.players) np,
   (select jsonb_agg(jsonb_build_object('seat',p->'seat','userId',p->>'userId')) from jsonb_array_elements(h.players) p) pl,
   (select jsonb_agg((a - 'publicNode' - 'observationIdentity') || case when a->>'stage'='river' then jsonb_build_object('publicNode', a->'publicNode') else '{}'::jsonb end order by o)
     from jsonb_array_elements(h.actions) with ordinality t(a,o)) act
   from hand_history h where h.has_human and h.game_variant in ('nlh','plo4','plo5','plo6')
    and h.created_at >= timestamptz '$day 00:00+00' and h.created_at < timestamptz '$day 00:00+00' + interval '1 day' order by h.created_at, h.id) t" | gzip > $R/hist/$f
  [ -n "$CACHE" ] && cp $R/hist/$f $CACHE/hist/h-$day.jsonl.gz
done
for day in $(days "$SINCE" "$HDAYS"); do
  g=$R/betread/p-$day.json
  if [ -n "$CACHE" ] && [ -s $CACHE/betread/p-$day.json ] && [[ "$day" < "$YDAY" ]]; then cp $CACHE/betread/p-$day.json $g; continue; fi
  q "select coalesce(jsonb_agg(x order by x->>'id'),'[]'::jsonb) from (select jsonb_build_object('id', h.id, 'gv', h.game_variant, 'cc', to_jsonb(h.community_cards),
     'players', (select jsonb_agg(jsonb_build_object('seat',(p->>'seat')::int,'userId',p->>'userId')) from jsonb_array_elements(h.players) p),
     'shown', (select coalesce(jsonb_object_agg(s->>'user_id', h.hole_cards->(s->>'user_id')),'{}'::jsonb) from jsonb_array_elements(coalesce(h.showdown,'[]'::jsonb)) s where (s->>'mucked')::boolean is not true and h.hole_cards ? (s->>'user_id')),
     'actions', (select jsonb_agg(jsonb_build_object('seat',(a->>'seat')::int,'action',a->>'action','amount',a->'amount','stage',a->>'stage','origin',a->>'origin','dead',coalesce((a->>'dead')::boolean,false),'pot',a->'publicNode'->'pot','toCall',a->'publicNode'->'toCall') order by o) from jsonb_array_elements(h.actions) with ordinality t(a,o))) x
     from hand_history h where h.has_human and h.tournament_id is null and h.game_variant in ('plo4','plo5','plo6')
      and h.created_at >= timestamptz '$day 00:00+00' and h.created_at < timestamptz '$day 00:00+00' + interval '1 day') q" > $g
  [ -n "$CACHE" ] && cp $g $CACHE/betread/p-$day.json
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
    and h.created_at >= timestamptz '$SINCE'" | gzip > $R/ext/people.jsonl.gz
echo "job hands $(gzip -dc $R/ext/people.jsonl.gz | wc -l | tr -d ' ')"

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
  and h.created_at >= timestamptz '$MS' and h.created_at >= timestamptz '$SINCE' - interval '14 days') t" | gzip > $OUT/full/f-all.jsonl.gz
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
                   and h.game_variant in ($GV) and h.created_at >= timestamptz '$SINCE')" > $R/bounty-events.json
else
  echo '{}' > $R/bounty-events.json
fi
echo "bounty events $(python3 -c "import json,sys;print(len(json.load(open(sys.argv[1]))))" $R/bounty-events.json)"

if [ "$PULLONLY" = yes ]; then echo "pull only: done"; exit 0; fi

# 6. job file, replay (off arm = production without the option and the options it pre-empts; fallback adds those
#    back = production without the option; on adds the option too = production)
( cd $R && python3 "$ROOT/scripts/ops/horse-option-guard-replay.py" mkjob --ext ext/people.jsonl.gz --out job-people.json )
export TMPDIR=$R/tmp SUPABASE_URL=https://supabase.invalid SUPABASE_SERVICE_ROLE_KEY=invalid SUPABASE_ANON_KEY=invalid EQUITY_GOVERNOR=off NODE_ENV=test
log=$R/out/node.log; outl=$R/out/people-onoff.jsonl
if [ "$TOURN" = yes ]; then BOUNTY="--bounty-asof $R/bounty-events.json"; else BOUNTY=""; fi
( cd $ROOT/server && exec nice -n 10 node --max-old-space-size=8192 --import tsx scripts/horse-memory-replay.ts --job $R/job-people.json \
    --switch $R/switch-rows.json --out $outl.tmp --history $R/hist --betread $R/betread --betread-hand-asof --betread-boots $R/boots.json \
    $BOUNTY --seeds 1,7,42 \
    ${EVERY:+--betread-every-hand "$EVERY"} --arms "$ARMS" ) > $log 2>&1 &
pid=$!
# the replay can sit idle after writing every node (an open handle): stop it once 'done N nodes' is logged and the file is whole
while kill -0 $pid 2>/dev/null; do
  n=$(sed -n 's/^done \([0-9]*\) nodes.*/\1/p' $log)
  if [ -n "$n" ] && [ "$(wc -l < $outl.tmp)" -ge $((n+1)) ]; then sleep 2; kill $pid 2>/dev/null || true; break; fi
  sleep 5
done
grep -q '^done [0-9]* nodes' $log || { echo "replay failed:"; grep -v Deprecation $log | tail -20; exit 1; }
mv $outl.tmp $outl
echo "replay $(grep '^done' $log)"

# 7. valuation (the legacy figures; guard v2 values the same decisions with horse-option-guard.mjs --replay-dir)
# Exit 75 from the valuation = UNKNOWN (the replay does not reproduce the option's live receipts): passed on.
set +e
nice -n 10 python3 "$ROOT/scripts/ops/horse-option-guard-replay.py" value --replay $R --full $OUT/full --option "$OPTION" \
  --since "$SINCE" --mix-since "$MS" --json $OUT/guard.json > $OUT/guard.txt; vrc=$?
set -e
cat $OUT/guard.txt
exit $vrc
