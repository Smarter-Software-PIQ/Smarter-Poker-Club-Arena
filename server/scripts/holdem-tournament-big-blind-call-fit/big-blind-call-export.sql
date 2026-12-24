-- The read-only pull of HorseHoldemTournamentBigBlindCall.data.ts (pull kind 'nlh-tournament-big-blind-call' of
-- scripts/ops/horse-measured-table-pull.mjs; bbcall24 2026-12-22, the shape of the re-shove export beside it).
-- No-limit hold'em tournament hands, 3+ dealt, whose preflop starts with folds then a first-in raise (^f*r). Kept: every hand
-- where only folds stand between that raise and a call or an all in (the big blind's answers); 1 in 4 of the rest (md5 of
-- the id: the opening ranges are read on that 1 in 4 alone, so an answered open never counts more).
-- Compact public rows + per-seat facts (net, invested, is_horse) + a HORSE's own cards only: people's cards are never
-- selected. __HORSE_OWN_CARDS__ is horseOwnCardsSql('m') of scripts/ops/horse-audit-own-cards.mjs (is_horse re-joined);
-- __FROM__ / __TO__ the page window.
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
  where pat ~ '^f*r' and (pat ~ '^f*rf*[cj]' or left(md5(s.id::text), 1) in ('0','1','2','3'))
), o as (
  select m.id, __HORSE_OWN_CARDS__ as own from m
)
select json_build_object(
  'id', m.id, 't', h.created_at, 'bb', h.big_blind, 'sb', h.small_blind, 'btn', h.button_seat, 'tid', h.tournament_id, 'sbs', m.sbs, 'bbs', m.bbs, 'hh', h.has_human,
  'aof', (vs[1]->'publicNode'->>'allInOrFold')::boolean,
  'st', (select json_build_array(ts->>'format', ts->>'isPko', ts->>'isBounty', ts->>'isMysteryBounty', ts->>'satellite', ts->>'inMoney', ts->>'finalTable', ts->>'nearBubble', ts->>'playersLeft', ts->>'spotsPaid') from (select vs[1]->'publicNode'->'tournamentStage' ts) q),
  'seats0', vs[1]->'publicNode'->'seats',
  'acts', (select json_agg(json_build_array((v->>'seat')::int, v->>'action', (v->>'amount')::numeric, (v->'publicNode'->>'pot')::numeric, (v->'publicNode'->>'toCall')::numeric, (v->'publicNode'->>'currentBet')::numeric,
              (select e from jsonb_array_elements(v->'publicNode'->'seats') e where (e->>0)::int = (v->>'seat')::int)) order by o)
           from unnest(vs) with ordinality u(v, o)),
  'facts', (select json_agg(json_build_array(f.seat, f.user_id, p.is_horse, f.net, f.invested, case when p.is_horse then coalesce(o.own -> (f.user_id::text), to_jsonb(f.hole_cards)) else null end)) from ca_hand_facts f left join profiles p on p.id = f.user_id where f.hand_id = m.id)
) as j
from m join h on h.id = m.id join o on o.id = m.id
