-- The read-only pull of the No Limit Hold'em cash tables measured on the Horses' own play (pull kind 'nlh-cash-horse-cards'
-- of scripts/ops/horse-measured-table-pull.mjs; PLO/NLH lane worker cashtwo25, 2026-12-22). Read by
-- scripts/ops/holdem-cash-four-bet-range-fit.mjs and scripts/ops/holdem-cash-turn-wager-range-fit.mjs.
-- NLH cash hands, one board, no bomb pot, that reached the turn or saw three or more preflop raises. Compact public rows
-- (every action with the pot of its public node), the first node's seats, the board, and per seat: the account, whether it
-- is a Horse, its all-in-adjusted result in big blinds and a HORSE's own cards only: a person's cards are never selected.
-- __HORSE_OWN_CARDS__ is horseOwnCardsSql('m') of scripts/ops/horse-audit-own-cards.mjs (is_horse re-joined);
-- __FROM__ / __TO__ the page window.
with h as (
  select id, big_blind, button_seat, created_at, actions, community_cards, has_human, players, public_memory_domain
  from hand_history
  where tournament_id is null and game_variant = 'nlh'
    and (bomb_pot is null or bomb_pot::text in ('null', 'false'))
    and (rit_boards is null or rit_boards::text in ('null', '[]'))
    and coalesce(cardinality(community_cards2), 0) = 0
    and created_at >= '__FROM__'::timestamptz and created_at < '__TO__'::timestamptz
), m as (
  select h.id from h
  where exists (select 1 from jsonb_array_elements(h.actions) a where a->>'stage' = 'turn')
     or (select count(*) from jsonb_array_elements(h.actions) a
          where a->>'stage' = 'preflop' and a->>'action' in ('raise', 'all_in')) >= 3
), o as (
  select m.id, __HORSE_OWN_CARDS__ as own from m
)
select json_build_object(
  'id', h.id, 't', h.created_at, 'bb', h.big_blind, 'btn', h.button_seat, 'hh', h.has_human,
  'speed', h.public_memory_domain->>'speed', 'dealt', jsonb_array_length(h.players), 'board', h.community_cards,
  'seats0', (select a->'publicNode'->'seats' from jsonb_array_elements(h.actions) with ordinality x(a, n)
              where a ? 'publicNode' order by n limit 1),
  'acts', (select json_agg(json_build_array((a->>'seat')::int, a->>'action', (a->>'amount')::numeric, left(a->>'stage', 1),
              (a->'publicNode'->>'pot')::numeric, a->'dead', a->'isFullRaise') order by n)
           from jsonb_array_elements(h.actions) with ordinality x(a, n)),
  'facts', (select json_agg(json_build_array(f.seat, f.user_id, p.is_horse, f.ev_net_bb,
              case when p.is_horse then coalesce(o.own -> (f.user_id::text), to_jsonb(f.hole_cards)) else null end))
            from ca_hand_facts f left join profiles p on p.id = f.user_id
            where f.hand_id = m.id
              and f.played_at >= '__FROM__'::timestamptz - interval '2 hours'
              and f.played_at < '__TO__'::timestamptz + interval '6 hours')
) as j
from m join h on h.id = m.id join o on o.id = m.id
