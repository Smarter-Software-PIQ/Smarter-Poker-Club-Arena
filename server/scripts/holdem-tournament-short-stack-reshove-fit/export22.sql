-- reshove22 fit export (people's cards are never selected: hole cards only where profiles.is_horse)
-- reshove20 fit export (read-only): NLH tournament hands, 3+ dealt, preflop starts folds then a first-in raise (^f*r).
-- Kept: every hand with a person dealt in; every hand where an all in follows the open (re-shove responses); 1 in 4 of the rest (md5).
-- Compact public rows + per-seat facts (net, invested, is_horse) + hole cards (horse_dealt_hole_cards; ca_hand_facts). __FROM__/__TO__ replaced.
with h as (
  select id, big_blind, small_blind, button_seat, created_at, actions, tournament_id, has_human
  from hand_history
  where tournament_id is not null and game_variant = 'nlh' and jsonb_array_length(players) >= 3
    and created_at >= '__FROM__'::timestamptz and created_at < '__TO__'::timestamptz
), a as (
  select h.id, x.ord, x.v from h, jsonb_array_elements(h.actions) with ordinality as x(v, ord)
  where x.v->>'stage' = 'preflop'
), s as (
  select id,
    string_agg(case v->>'action' when 'fold' then 'f' when 'raise' then 'r' when 'all_in' then 'j' when 'call' then 'c' when 'check' then 'k' else 'x' end, '' order by ord) filter (where v ? 'publicNode') pat,
    array_agg(v order by ord) filter (where v ? 'publicNode') vs,
    max((v->>'seat')::int) filter (where v->>'action' = 'sb') sbs,
    max((v->>'seat')::int) filter (where v->>'action' = 'bb') bbs
  from a group by id
), m as (
  select s.* from s join h on h.id = s.id
  where pat ~ '^f*r' and (h.has_human or pat ~ '^f*r[fc]*j' or left(md5(s.id::text), 1) in ('0','1','2','3'))
)
select json_build_object(
  'id', m.id, 't', h.created_at, 'bb', h.big_blind, 'sb', h.small_blind, 'btn', h.button_seat, 'tid', h.tournament_id, 'sbs', m.sbs, 'bbs', m.bbs, 'hh', h.has_human,
  'aof', (vs[1]->'publicNode'->>'allInOrFold')::boolean,
  'st', (select json_build_array(ts->>'format', ts->>'isPko', ts->>'isBounty', ts->>'isMysteryBounty', ts->>'satellite', ts->>'inMoney', ts->>'finalTable', ts->>'nearBubble', ts->>'playersLeft', ts->>'spotsPaid') from (select vs[1]->'publicNode'->'tournamentStage' ts) q),
  'seats0', vs[1]->'publicNode'->'seats',
  'acts', (select json_agg(json_build_array((v->>'seat')::int, v->>'action', (v->>'amount')::numeric, (v->'publicNode'->>'pot')::numeric, (v->'publicNode'->>'toCall')::numeric, (v->'publicNode'->>'currentBet')::numeric,
              (select e from jsonb_array_elements(v->'publicNode'->'seats') e where (e->>0)::int = (v->>'seat')::int)) order by o)
           from unnest(vs) with ordinality u(v, o)),
  'facts', (select json_agg(json_build_array(f.seat, f.user_id, p.is_horse, f.net, f.invested, case when p.is_horse then coalesce((select to_jsonb(d.hole_cards) from smarter_private.horse_dealt_hole_cards d where d.hand_id = m.id and d.user_id = f.user_id), f.hole_cards) else null end)) from ca_hand_facts f left join profiles p on p.id = f.user_id where f.hand_id = m.id)
) as j
from m join h on h.id = m.id
;
