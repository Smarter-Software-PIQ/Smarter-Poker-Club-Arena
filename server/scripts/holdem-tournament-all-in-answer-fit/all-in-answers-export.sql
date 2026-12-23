-- The read-only pull of HorseHoldemTournamentAllInAnswers.data.ts (pull kind 'nlh-tournament-all-in-answers' of
-- scripts/ops/horse-measured-table-pull.mjs; PLO lead-24 worker shortcalls24, 2026-12-21). No-limit hold'em tournament hands
-- (no satellite, no All-In-Or-Fold, entry / re-entry / rebuy closed) with a preflop all in: the blinds level, each seat's
-- stack and bet when the first player acts, the preflop actions, and the recorded equity of players all in preflop.
-- No hole card is selected; a player is a 12-character key, used only to count each player once. __FROM__ / __TO__ the page window.
with k as materialized (
  select distinct f.hand_id from public.ca_hand_facts f
  where f.played_at >= '__FROM__'::timestamptz and f.played_at < '__TO__'::timestamptz
    and f.game_variant = 'nlh' and f.tournament_id is not null and f.was_all_in and f.all_in_street = 'preflop'
), h as materialized (
  select h.id, h.created_at, h.big_blind, h.players, h.actions,
    jsonb_path_query_first(h.actions, '$[*] ? (exists (@.publicNode)).publicNode') pn
  from k join public.hand_history h on h.id = k.hand_id
  join public.tournaments t on t.id = h.tournament_id and coalesce(t.satellite_seats, 0) = 0 and not coalesce(t.all_in_or_fold, false)
)
select jsonb_build_object('bb', h.big_blind,
  'seats', (select jsonb_agg(jsonb_build_array(s->0, (select left(p->>'userId', 12) from jsonb_array_elements(h.players) p where p->'seat' = s->0 limit 1), s->1, s->2) order by o)
            from jsonb_array_elements(h.pn->'seats') with ordinality x(s, o)),
  'acts', (select jsonb_agg(jsonb_build_array(a->'seat', a->>'action', a->'amount', a->>'origin' = 'forced') order by o)
           from jsonb_array_elements(h.actions) with ordinality x(a, o) where a->>'stage' = 'preflop'),
  'eq', (select jsonb_object_agg(left(f.user_id::text, 12), f.all_in_equity) from public.ca_hand_facts f
         where f.hand_id = h.id and f.all_in_street = 'preflop' and f.all_in_equity is not null)) as j
from h
where h.pn is not null
  and not coalesce((h.pn #>> '{tournamentStage,lateRegistrationOpen}')::boolean, false)
  and not coalesce((h.pn #>> '{tournamentStage,reentryOpen}')::boolean, false)
  and not coalesce((h.pn #>> '{tournamentStage,rebuyOpen}')::boolean, false)
order by h.created_at, h.id
