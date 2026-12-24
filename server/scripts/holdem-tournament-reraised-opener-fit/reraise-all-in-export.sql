-- The read-only pull of HorseHoldemTournamentReraisedOpenerAllIn.data.ts (pull kind 'nlh-tournament-reraise' of
-- scripts/ops/horse-measured-table-pull.mjs; reraise25, 2026-12-22).
-- No-limit hold'em tournament hands, 3+ dealt, whose preflop starts with folds, a first-in raise, folds and a second raise. Compact public
-- rows, per-seat results, and a HORSE's own hand class and cards only: a person's class and cards are never selected, shown or not.
-- __HORSE_OWN_CARDS__ is horseOwnCardsSql('m') of scripts/ops/horse-audit-own-cards.mjs (is_horse re-joined); __FROM__ / __TO__ the page window.
with h as (
  select id, big_blind, small_blind, button_seat, created_at, actions, tournament_id, community_cards, showdown, winners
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
  select s.*, position('r' in pat) io from s where pat ~ '^f*rf*[rj]'
), o as (
  select m.id, __HORSE_OWN_CARDS__ as own from m
)
select json_build_object(
  'id', m.id, 't', h.created_at, 'bb', h.big_blind, 'sb', h.small_blind, 'btn', h.button_seat, 'tid', h.tournament_id, 'sbs', m.sbs, 'bbs', m.bbs,
  'aof', (vs[io]->'publicNode'->>'allInOrFold')::boolean,
  'ante', (vs[io]->'publicNode'->>'ante')::numeric,
  'seats0', vs[io]->'publicNode'->'seats',
  'acts', (select json_agg(json_build_array((v->>'seat')::int, v->>'action', (v->>'amount')::numeric, (v->'publicNode'->>'pot')::numeric, (v->'publicNode'->>'toCall')::numeric, (v->'publicNode'->>'currentBet')::numeric,
              (select e from jsonb_array_elements(v->'publicNode'->'seats') e where (e->>0)::int = (v->>'seat')::int)) order by o)
           from unnest(vs) with ordinality u(v, o)),
  'last', (select x.v->>'stage' from jsonb_array_elements(h.actions) with ordinality x(v, o) where x.v->>'action' in ('check', 'bet', 'call', 'raise', 'fold', 'all_in') order by x.o desc limit 1),
  'cc', to_jsonb(h.community_cards), 'sd', h.showdown is not null and h.showdown::text not in ('null', '[]'),
  'won', (select sum((x->>'amount')::numeric) from jsonb_array_elements(case when jsonb_typeof(h.winners) = 'array' then h.winners else '[]'::jsonb end) x),
  'facts', (select json_agg(json_build_array(f.seat, f.user_id, p.is_horse, case when p.is_horse then f.hand_class end, f.net, f.invested, null, f.position, case when p.is_horse then coalesce(o.own -> (f.user_id::text), to_jsonb(f.hole_cards)) end) order by f.seat) from ca_hand_facts f left join profiles p on p.id = f.user_id where f.hand_id = m.id)
) as j
from m join h on h.id = m.id join o on o.id = m.id
