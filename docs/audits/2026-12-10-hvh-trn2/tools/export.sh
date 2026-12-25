#!/bin/zsh
# Read-only export of the HVH-TRN2 sample, one day per query. Sample: has_human OR SNG/SPIN OR abs(hashtext(id))%15=0
cd ${0:a:h}
for d in 01 02 03 04 05 06 07 08 09; do
  n=$(printf "%02d" $((10#$d + 1)))
  a="2026-12-${d} 06:00Z"; b="2026-12-${n} 06:00Z"
  W="h.created_at >= '$a' and h.created_at < '$b' and h.game_variant='nlh' and (h.has_human or t.tournament_type in ('SNG','SPIN') or abs(hashtext(h.id::text)) % 15 = 0)"
  [ -s hands_$d.jsonl ] || { cat > q_h_$d.sql <<SQL
select json_build_object('id',h.id,'tid',h.tournament_id,'table',h.table_id,'t',h.created_at,'hn',h.hand_number,'bb',h.big_blind,'sb',h.small_blind,'btn',h.button_seat,'hum',h.has_human,
 'players',(select jsonb_agg(p - 'username' - 'cards') from jsonb_array_elements(h.players) p),
 'board',h.board,'cc',h.community_cards,'pots',h.pots,'hole',h.hole_cards,'rit',h.rit_boards,'bomb',h.bomb_pot,
 'actions',(select jsonb_agg(case when a->>'stage' in ('preflop','flop') and a ? 'publicNode' then (a - 'observationIdentity') || jsonb_build_object('publicNode',(a->'publicNode') - 'deductions') else a - 'publicNode' - 'observationIdentity' end order by o) from jsonb_array_elements(h.actions) with ordinality x(a,o)))
from hand_history h join tournaments t on t.id=h.tournament_id where $W;
SQL
  ./psql.sh q_h_$d.sql > hands_$d.tmp && mv hands_$d.tmp hands_$d.jsonl; echo "$(date) hands $d $(wc -l < hands_$d.jsonl)"; }
  [ -s facts_$d.jsonl ] || { cat > q_f_$d.sql <<SQL
select json_build_object('h',f.hand_id,'u',f.user_id,'s',f.seat,'c',f.hole_cards) from ca_hand_facts f join hand_history h on h.id=f.hand_id join tournaments t on t.id=h.tournament_id
where f.played_at >= timestamptz '$a' - interval '1 hour' and f.played_at < timestamptz '$b' + interval '1 hour' and f.hole_cards is not null and $W;
SQL
  ./psql.sh q_f_$d.sql > facts_$d.tmp && mv facts_$d.tmp facts_$d.jsonl; echo "$(date) facts $d $(wc -l < facts_$d.jsonl)"; }
  sleep 5
done
echo DONE
