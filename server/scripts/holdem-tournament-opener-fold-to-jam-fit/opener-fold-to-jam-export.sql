-- Read-only export for the measured "opener folds to a blind's all-in re-raise" table
-- (server/src/engine/HorseHoldemTournamentOpenerFoldToJam.data.ts). One row per event: a no-limit hold'em
-- tournament hand dealt to three or more, everybody before the opener folded, one non-all-in first-in raise, then one
-- all-in re-raise with nobody else in, then the opener's answer. PUBLIC ACTIONS AND AMOUNTS ONLY: no hole card is read.
-- __FROM__ / __TO__ are replaced by the runner (6-hour windows).
with h as materialized (
  select id, big_blind, created_at, actions
  from hand_history
  where tournament_id is not null and game_variant = 'nlh'
    and created_at >= '__FROM__'::timestamptz and created_at < '__TO__'::timestamptz
    and coalesce(horse_exploit_dealt_count, jsonb_array_length(players)) >= 3
), a as (
  select h.id, h.big_blind, h.created_at, x.ord, x.v
  from h, jsonb_array_elements(h.actions) with ordinality as x(v, ord)
  where x.v->>'stage' = 'preflop' and x.v ? 'publicNode'
), s as (
  select id, min(big_blind) bb, min(created_at) t,
    string_agg(case v->>'action' when 'fold' then 'f' when 'raise' then 'r' when 'all_in' then 'j' when 'call' then 'c' when 'check' then 'k' else 'x' end, '' order by ord) pat,
    array_agg(v order by ord) vs
  from a group by id
), m as (
  select id, bb, t, vs, position('r' in pat) io, position('j' in pat) ij, length(substring(pat from '^f*rf*jf*[fcj]')) ir
  from s where pat ~ '^f*rf*jf*[fcj]'
)
select json_build_object(
  'id', id, 't', t, 'bb', bb,
  'aof', (vs[io]->'publicNode'->>'allInOrFold')::boolean,
  'fmt', vs[io]->'publicNode'->'tournamentStage'->>'format',
  'seats', jsonb_array_length(vs[io]->'publicNode'->'seats'),
  'o_uid', vs[io]->>'userId',
  'o_horse', (select p.is_horse from profiles p where p.id = (vs[io]->>'userId')::uuid),
  'o_seat', (vs[io]->>'seat')::int,
  'o_amt', (vs[io]->>'amount')::numeric,
  'o_row', (select e from jsonb_array_elements(vs[io]->'publicNode'->'seats') e where (e->>0)::int = (vs[io]->>'seat')::int),
  'o_behind', (select count(*) from jsonb_array_elements(vs[io]->'publicNode'->'seats') e where (e->>0)::int <> (vs[io]->>'seat')::int and (e->>6)::int = 0),
  'j_seat', (vs[ij]->>'seat')::int,
  'j_amt', (vs[ij]->>'amount')::numeric,
  'j_row', (select e from jsonb_array_elements(vs[ij]->'publicNode'->'seats') e where (e->>0)::int = (vs[ij]->>'seat')::int),
  'j_pot', (vs[ij]->'publicNode'->>'pot')::numeric,
  'j_cb', (vs[ij]->'publicNode'->>'currentBet')::numeric,
  'r_seat', (vs[ir]->>'seat')::int,
  'r_act', vs[ir]->>'action',
  'r_toCall', (vs[ir]->'publicNode'->>'toCall')::numeric,
  'r_pot', (vs[ir]->'publicNode'->>'pot')::numeric
) as j
from m
