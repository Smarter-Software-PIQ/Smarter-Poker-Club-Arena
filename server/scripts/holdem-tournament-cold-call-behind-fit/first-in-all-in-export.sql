-- The read-only pull of HorseHoldemTournamentColdCallBehind.data.ts (pull kind 'nlh-tournament-first-in-all-in' of
-- scripts/ops/horse-measured-table-pull.mjs; PLO lead-24 worker coldcall24, 2026-12-22). Every no-limit hold'em tournament
-- hand (no All-In-Or-Fold, 3+ dealt) whose first voluntary preflop action is an all in: the blinds level, the tournament
-- stage flags, each seat's stack and bet when the first player acts, the preflop actions, and per seat a 12-character
-- player key (used only to count each player once), the net and the all-in-luck-removed net of the hand, and the hand
-- class of a HORSE only (profiles.is_horse re-joined here): a person's cards or class are never selected.
-- __FROM__ / __TO__ the page window.
with h as materialized (
  select id, created_at, big_blind, tournament_id, actions
  from public.hand_history
  where tournament_id is not null and game_variant = 'nlh' and jsonb_array_length(players) >= 3
    and created_at >= '__FROM__'::timestamptz and created_at < '__TO__'::timestamptz
), a as materialized (
  select h.id, x.ord, x.v from h, jsonb_array_elements(h.actions) with ordinality as x(v, ord)
  where x.v->>'stage' = 'preflop'
), s as materialized (
  select id,
    string_agg(case v->>'action' when 'fold' then 'f' when 'raise' then 'r' when 'all_in' then 'j' when 'call' then 'c' when 'check' then 'k' else 'x' end, '' order by ord) filter (where v ? 'publicNode') pat,
    (array_agg(v->'publicNode' order by ord) filter (where v ? 'publicNode'))[1] pn,
    jsonb_agg(jsonb_build_array(v->'seat', v->>'action', v->'amount') order by ord) filter (where v ? 'publicNode') acts,
    max((v->>'seat')::int) filter (where v->>'action' = 'sb') sbs,
    max((v->>'seat')::int) filter (where v->>'action' = 'bb') bbs
  from a group by id
)
select jsonb_build_object('id', left(s.id::text, 13), 't', to_char(h.created_at at time zone 'UTC', 'MMDDHH24MI'), 'tid', left(h.tournament_id::text, 8), 'bb', h.big_blind, 'sbs', s.sbs, 'bbs', s.bbs,
  'st', (select jsonb_build_array(ts->'lateRegistrationOpen', ts->'reentryOpen', ts->'rebuyOpen', coalesce((ts->>'isPko')::boolean, false) or coalesce((ts->>'isBounty')::boolean, false) or coalesce((ts->>'isMysteryBounty')::boolean, false), coalesce((ts->>'satellite')::boolean, false), ts->'playersLeft', ts->'spotsPaid', ts->>'format') from (select s.pn->'tournamentStage' ts) q),
  'seats', (select jsonb_agg(jsonb_build_array(e->0, e->1, e->2, e->3) order by o) from jsonb_array_elements(s.pn->'seats') with ordinality z(e, o)),
  'acts', s.acts,
  'who', (select jsonb_agg(jsonb_build_array(f.seat, left(f.user_id::text, 12), case when p.is_horse then 1 else 0 end, case when p.is_horse then f.hand_class end, round(f.net, 2), round(f.ev_net, 2)) order by f.seat) from public.ca_hand_facts f left join public.profiles p on p.id = f.user_id where f.hand_id = s.id)
) as j
from s join h on h.id = s.id
where s.pat ~ '^f*j' and not coalesce((s.pn->>'allInOrFold')::boolean, false)
order by h.created_at, h.id
