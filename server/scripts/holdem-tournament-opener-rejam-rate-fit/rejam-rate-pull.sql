-- Read-only pull for the measured all-in re-raise rate (holdemTournamentOpenerCallsAReJamOnItsMeasuredRate; worker spinsfix26,
-- 2026-12-22). No-limit hold'em tournament hands with a person seated and two or three players dealt: the event's kind,
-- who is a person, and the PREFLOP public actions with the stacks at the first decision. No hole card, no board, no result:
-- the rate is a count of public actions. __FROM__ / __TO__ bound the page (hand_history.created_at).
select jsonb_build_object(
 'id', h.id, 't', h.created_at, 'tid', h.tournament_id, 'tt', t.tournament_type, 'mp', t.max_players, 'bb', h.big_blind,
 'pl', (select jsonb_agg(jsonb_build_object('s', (pl->>'seat')::int, 'u', pl->>'userId', 'h', coalesce(p.is_horse, true)) order by (pl->>'seat')::int)
        from jsonb_array_elements(h.players) pl left join public.profiles p on p.id::text = pl->>'userId'),
 'seats', (select a#>'{publicNode,seats}' from jsonb_array_elements(h.actions) with ordinality x(a, o)
        where a->>'stage' = 'preflop' and a ? 'publicNode' order by o limit 1),
 'ac', (select jsonb_agg(jsonb_build_object('s', (a->>'seat')::int, 'a', a->>'action', 'm', a->'amount') order by o)
        from jsonb_array_elements(h.actions) with ordinality x(a, o) where a->>'stage' = 'preflop')
) as j
from public.hand_history h join public.tournaments t on t.id = h.tournament_id
where h.created_at >= '__FROM__' and h.created_at < '__TO__' and h.has_human and h.game_variant = 'nlh'
  and h.tournament_id is not null and jsonb_array_length(h.players) between 2 and 3
order by h.created_at;
