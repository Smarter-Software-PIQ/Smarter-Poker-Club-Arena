-- Pull kind nlh-satellite (scripts/ops/horse-measured-table-pull.mjs): No Limit Hold'em satellites that completed, from ten
-- minutes before entry closed. One row per satellite whose entry closed in the page, one per hand dealt in the page.
-- Public facts only: no card is selected.
with e as (
  select t.id, t.started_at, t.starting_chips, t.blind_structure::jsonb levels,
         (select min(x.entry_closed_at) from public.tournament_satellite_entitlements x where x.tournament_id = t.id) closed,
         (select count(*) from public.tournament_satellite_entitlements x where x.tournament_id = t.id and x.award_kind = 'seat_or_cash') seats
  from public.tournaments t
  where coalesce(t.satellite_seats, 0) > 0 and t.game_type = 'NLH' and t.status = 'COMPLETED'
    and t.started_at >= '__FROM__'::timestamptz - interval '12 hours' and t.started_at < '__TO__'::timestamptz
)
select jsonb_build_object('kind', 'event', 't', e.id, 'started', e.started_at, 'closed', e.closed, 'chips', e.starting_chips, 'seats', e.seats,
  'levels', (select jsonb_agg(jsonb_build_array((l->>'bigBlind')::numeric, (l->>'durationMinutes')::numeric) order by o) from jsonb_array_elements(e.levels) with ordinality q(l, o)),
  'players', (select jsonb_agg(jsonb_build_array(p.user_id, p.position, p.eliminated_at) order by p.user_id) from public.tournament_players p where p.tournament_id = e.id)) j
from e where e.closed >= '__FROM__'::timestamptz and e.closed < '__TO__'::timestamptz
union all
select jsonb_build_object('kind', 'hand', 'id', h.id, 't', h.tournament_id, 'tb', h.table_id, 'at', h.created_at, 'bb', h.big_blind, 'btn', h.button_seat,
  'pl', (select jsonb_agg(jsonb_build_array((p->>'seat')::int, p->>'userId', (p->>'stack')::numeric, coalesce(f.net, 0)) order by (p->>'seat')::int)
         from jsonb_array_elements(h.players) p left join public.ca_hand_facts f on f.hand_id = h.id and f.user_id::text = p->>'userId'),
  'a', (select jsonb_agg(jsonb_build_array((a->>'seat')::int, a->>'action', coalesce((a->>'amount')::numeric, 0)) order by o)
        from jsonb_array_elements(h.actions) with ordinality x(a, o) where a->>'stage' = 'preflop' and a->>'seat' is not null)) j
from e join public.hand_history h on h.tournament_id = e.id
where h.created_at >= '__FROM__'::timestamptz and h.created_at < '__TO__'::timestamptz and h.created_at >= e.closed - interval '10 minutes'
