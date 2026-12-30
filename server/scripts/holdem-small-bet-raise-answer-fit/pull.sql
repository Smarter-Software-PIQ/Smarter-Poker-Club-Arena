-- No-limit hold'em hands with a person dealt in and a raise on the flop or turn: public actions, seats and stacks only. NO CARDS.
-- __FROM__ / __TO__: the page window.
select h.id, extract(epoch from h.created_at)::bigint ts, h.button_seat btn, (h.tournament_id is not null) trn,
 (select jsonb_agg(jsonb_build_array((p->>'seat')::int, p->>'userId', coalesce(pr.is_horse,false)))
    from jsonb_array_elements(h.players) p left join profiles pr on pr.id::text = p->>'userId') pl,
 (select jsonb_agg(jsonb_build_array((a->>'seat')::int, a->>'action', a->'amount', left(a->>'stage',1)) order by o)
    from jsonb_array_elements(h.actions) with ordinality x(a,o)) act,
 (select a->'publicNode'->'seats' from jsonb_array_elements(h.actions) with ordinality x(a,o) where a ? 'publicNode' order by o limit 1) s0
from hand_history h
where h.game_variant = 'nlh' and h.bomb_pot is null and h.has_human
  and h.created_at >= '__FROM__' and h.created_at < '__TO__'
  and exists (select 1 from jsonb_array_elements(h.actions) a where a->>'stage' in ('flop','turn') and a->>'action' in ('raise','all_in'))
