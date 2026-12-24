-- reraise20 fit export (read-only): NLH tournament hands, 3+ dealt, folds, ONE first-in raise, folds, then a RE-RAISE (raise or all in). Compact public rows + per-seat facts. __FROM__/__TO__ replaced.

with h as materialized (
  select id, big_blind, small_blind, button_seat, created_at, actions, tournament_id, showdown
  from hand_history
  where tournament_id is not null and game_variant = 'nlh'
    and created_at >= '__FROM__'::timestamptz and created_at < '__TO__'::timestamptz
    and coalesce(horse_exploit_dealt_count, jsonb_array_length(players)) >= 3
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
  select s.*, position('r' in pat) io from s where pat ~ '^f*rf*[rj]'
)
select json_build_object(
  'id', m.id, 't', h.created_at, 'bb', h.big_blind, 'sb', h.small_blind, 'btn', h.button_seat, 'tid', h.tournament_id, 'sbs', m.sbs, 'bbs', m.bbs,
  'aof', (vs[io]->'publicNode'->>'allInOrFold')::boolean,
  'ante', (vs[io]->'publicNode'->>'ante')::numeric,
  'st', (select json_build_array(ts->>'format', ts->>'isPko', ts->>'isBounty', ts->>'isMysteryBounty', ts->>'satellite', ts->>'inMoney', ts->>'finalTable', ts->>'nearBubble', ts->>'playersLeft', ts->>'spotsPaid', ts->>'entrants', ts->>'currentLevel', ts->>'rebuyOpen', ts->>'lateRegistrationOpen') from (select vs[io]->'publicNode'->'tournamentStage' ts) q),
  'seats0', vs[io]->'publicNode'->'seats',
  'acts', (select json_agg(json_build_array((v->>'seat')::int, v->>'action', (v->>'amount')::numeric, (v->'publicNode'->>'pot')::numeric, (v->'publicNode'->>'toCall')::numeric, (v->'publicNode'->>'currentBet')::numeric,
              (select e from jsonb_array_elements(v->'publicNode'->'seats') e where (e->>0)::int = (v->>'seat')::int), v->>'origin') order by o)
           from unnest(vs) with ordinality u(v, o)),
  'facts', (select json_agg(json_build_array(f.seat, f.user_id, p.is_horse, case when p.is_horse or exists (select 1 from jsonb_array_elements(case when jsonb_typeof(h.showdown) = 'array' then h.showdown else '[]'::jsonb end) sd where sd->>'user_id' = f.user_id::text and sd->>'mucked' = 'false') then f.hand_class end, f.net, f.invested, f.saw_flop, f.position)) from ca_hand_facts f left join profiles p on p.id = f.user_id where f.hand_id = m.id)
) as j
from m join h on h.id = m.id
;
