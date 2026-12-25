-- Pull kind nlh-all-in-or-fold (scripts/ops/horse-measured-table-pull.mjs): every All-In-Or-Fold tournament hand dealt in the page:
-- the stacks and posts before the first decision, the answers in order, and each seat's class. A Horse's own class is read on every
-- hand; a person's class only where hand_history.showdown has him with mucked = false (a card he did not show is never selected).
with h as materialized (
  select h.id, h.tournament_id, h.created_at, h.big_blind, h.actions, h.showdown
  from public.hand_history h
  join public.tournaments t on t.id = h.tournament_id
  where t.all_in_or_fold and t.game_type = 'NLH'
    and h.created_at >= '__FROM__'::timestamptz and h.created_at < '__TO__'::timestamptz
)
select jsonb_build_object('id', h.id, 't', h.tournament_id, 'at', h.created_at, 'bb', h.big_blind,
  'seats', (select a->'publicNode'->'seats' from jsonb_array_elements(h.actions) a where a ? 'publicNode' limit 1),
  'acts', (select jsonb_agg(jsonb_build_array((a->>'seat')::int, a->>'action', a->>'origin') order by o)
           from jsonb_array_elements(h.actions) with ordinality q(a, o) where a->>'action' in ('fold', 'all_in', 'call')),
  'who', (select jsonb_agg(jsonb_build_array(f.seat, substr(md5(f.user_id::text), 1, 12), p.is_horse,
            case when p.is_horse or exists (select 1
                from jsonb_array_elements(case when jsonb_typeof(h.showdown) = 'array' then h.showdown else '[]'::jsonb end) sd
                where sd->>'user_id' = f.user_id::text and sd->>'mucked' = 'false')
              then f.hand_class end) order by f.seat)
          from public.ca_hand_facts f join public.profiles p on p.id = f.user_id where f.hand_id = h.id)) j
from h order by h.created_at, h.id
