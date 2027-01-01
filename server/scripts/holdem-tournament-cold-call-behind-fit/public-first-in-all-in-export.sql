-- The read-only pull of HorseHoldemTournamentColdCallBehindByEventKind.data.ts (pull kind
-- 'nlh-tournament-first-in-all-in-public' of scripts/ops/horse-measured-table-pull.mjs; PLO lead-28, 2026-12-27; the
-- lane's refit pull repair28/refit/pull_public.py as a page of a window instead of a cursor). PUBLIC FIELDS ONLY: every
-- no-limit hold'em tournament hand (3+ dealt, no All-In-Or-Fold) whose preflop public action is folds, then an all in,
-- then an act after it: the big blind, each seat's user id (to count a player once), the preflop actions with their
-- public node (seats, the event's satellite and bounty flags) and which of the seated ids are Horses (counted apart by
-- the measurement only; no decision reads it). NO card, board, showdown, winner, pot or result is selected.
-- __FROM__ / __TO__ the page window.
with c as (select h.id, h.created_at from hand_history h
 where h.game_variant = 'nlh' and h.tournament_id is not null and jsonb_array_length(h.players) >= 3 and h.created_at >= '__FROM__'::timestamptz and h.created_at < '__TO__'::timestamptz),
 a as (select c.id, x.ord, x.v from c, jsonb_array_elements((select actions from hand_history where id = c.id)) with ordinality as x(v, ord) where x.v->>'stage' = 'preflop'),
 s as (select a.id, string_agg(case a.v->>'action' when 'fold' then 'f' when 'raise' then 'r' when 'all_in' then 'j' when 'call' then 'c' when 'check' then 'k' else 'x' end, '' order by a.ord) filter (where a.v ? 'publicNode') pat,
   bool_or(coalesce((a.v->'publicNode'->>'allInOrFold')::boolean, false)) aof,
   jsonb_agg(jsonb_strip_nulls(jsonb_build_object('stage','preflop','seat',a.v->'seat','action',a.v->>'action','amount',a.v->'amount','origin',a.v->>'origin','dead',a.v->'dead',
     'publicNode', case when a.v ? 'publicNode' then jsonb_build_object('seats',a.v->'publicNode'->'seats','allInOrFold',a.v->'publicNode'->'allInOrFold','tournamentStage',
       case when a.v->'publicNode' ? 'tournamentStage' and jsonb_typeof(a.v->'publicNode'->'tournamentStage') = 'object' then jsonb_build_object('satellite',a.v->'publicNode'->'tournamentStage'->'satellite','isPko',a.v->'publicNode'->'tournamentStage'->'isPko','isBounty',a.v->'publicNode'->'tournamentStage'->'isBounty','isMysteryBounty',a.v->'publicNode'->'tournamentStage'->'isMysteryBounty','lateRegistrationOpen',a.v->'publicNode'->'tournamentStage'->'lateRegistrationOpen','reentryOpen',a.v->'publicNode'->'tournamentStage'->'reentryOpen','rebuyOpen',a.v->'publicNode'->'tournamentStage'->'rebuyOpen') end) end)) order by a.ord) acts
   from a group by a.id)
select jsonb_build_object('id', q.cursor_id, 'created_at', q.cursor_at, 'big_blind', q.big_blind, 'players', q.players, 'actions', q.actions, 'horse', q.horse) as j
from (select c.id cursor_id, to_char(c.created_at at time zone 'UTC','YYYY-MM-DD HH24:MI:SS.US+00') cursor_at, (s.pat ~ '^f*j.' and not s.aof) scope,
   case when s.pat ~ '^f*j.' and not s.aof then h.big_blind end big_blind,
   case when s.pat ~ '^f*j.' and not s.aof then (select jsonb_agg(jsonb_build_object('seat', x->'seat', 'userId', x->>'userId')) from jsonb_array_elements(h.players) x) end players,
   case when s.pat ~ '^f*j.' and not s.aof then s.acts end actions,
   case when s.pat ~ '^f*j.' and not s.aof then (select jsonb_object_agg(p.id, p.is_horse) from profiles p where p.id::text in (select x->>'userId' from jsonb_array_elements(h.players) x)) end horse
  from c join hand_history h on h.id = c.id left join s on s.id = c.id order by c.created_at, c.id) q
where q.scope
order by q.cursor_at, q.cursor_id
