#!/bin/bash
# Step 1 of the first-in short-stack fit. Usage: DB=<psql wrapper> pull.sh <work folder>. Pull (SELECT only). Every NLH tournament hand by hour, 2026-12-14 06:00Z .. 2026-12-22 06:00Z (Dec 14 00:00 .. Dec 21 11:59 PM Chicago).
# Cards: hand class of HORSES only (profiles.is_horse = true). A person's class or cards are never selected.
D=${DB:?a psql -At wrapper for the read-only database}; W=${1:?work folder}; mkdir -p $W/raw; cd $W
one() { h=$1; f=raw/$h.jsonl.gz; [ -s $f ] && return 0
T="timestamptz '1970-01-01 00:00+00' + interval '1 hour' * $h"
for k in 1 2 3 4 5 6; do
$D -At -c "set statement_timeout='170s'; select row_to_json(t) from (select h.id, h.created_at ca, h.tournament_id tid, h.table_id tb, h.big_blind bb, h.small_blind sb, h.button_seat btn, h.has_human hh,
 (select jsonb_agg(jsonb_build_array((p->>'seat')::int, p->>'userId', p->'stack')) from jsonb_array_elements(h.players) p) pl,
 (select jsonb_agg(jsonb_build_array((a->>'seat')::int, a->>'action', a->'amount', left(a->>'stage',1), left(coalesce(a->>'origin','-'),2), a->'publicNode'->'pot', a->'publicNode'->'toCall', a->'publicNode'->'currentBet') order by o) from jsonb_array_elements(h.actions) with ordinality x(a,o)) act,
 (select jsonb_build_object('ts', (a->'publicNode'->'tournamentStage') - '{rules,status,version,ageMs,mysteryBountyStage}'::text[], 'seats', a->'publicNode'->'seats', 'ante', a->'publicNode'->'ante', 'at', a->'publicNode'->'anteType') from jsonb_array_elements(h.actions) with ordinality x(a,o) where a ? 'publicNode' order by o limit 1) n0,
 (select jsonb_agg(jsonb_build_array(f.seat, f.net, f.ev_net, f.was_all_in, f.all_in_street, f.all_in_equity, f.invested, case when p.is_horse then f.hand_class end)) from ca_hand_facts f left join profiles p on p.id=f.user_id where f.hand_id=h.id) f
 from hand_history h where h.tournament_id is not null and h.game_variant='nlh' and h.created_at >= $T and h.created_at < $T + interval '1 hour') t" 2>raw/$h.err | grep '^{' | gzip > raw/$h.tmp
if [ ! -s raw/$h.err ]; then mv raw/$h.tmp $f; rm -f raw/$h.err; echo "$h $(gzip -dc $f | wc -l)"; return 0; fi
sleep 20; done; echo "$h FAILED $(head -c 200 raw/$h.err)"; }
S=$(( $(date -u -j -f '%Y-%m-%d %H:%M' '2026-12-14 06:00' +%s) / 3600 )); E=$(( $(date -u -j -f '%Y-%m-%d %H:%M' '2026-12-22 06:00' +%s) / 3600 ))
for lane in 0 1 2; do ( for ((h=S+lane; h<E; h+=3)); do one $h; done ) & done; wait
$D -At -c "select id from profiles where is_horse" | grep -v SET > horses.txt
$D -At -c "select row_to_json(t) from (select id, tournament_type ty, is_pko, is_bounty, is_mystery_bounty mb, coalesce(all_in_or_fold,false) aof, coalesce(satellite_seats,0) sat, max_players mx, table_size ts, name from tournaments where started_at >= '2026-12-12' and game_type='NLH') t" | grep '^{' > tours.jsonl
echo PULL DONE
