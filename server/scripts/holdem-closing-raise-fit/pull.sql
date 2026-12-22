-- Hands for fit.py (SELECT only; run per few days, save each result's JSON array as one file in PULL_DIR).
-- NLH cash hands with two or more wagers on the flop or turn. A person's cards are returned ONLY when he showed them
-- (hand_history.showdown, not mucked); the Horses' own cards from ca_hand_facts. :from / :to / :human are literals.
with c as materialized (
  select h.* from hand_history h
  where h.tournament_id is null and h.game_variant = 'nlh' and h.has_human = :human
    and h.created_at >= :from and h.created_at < :to and jsonb_array_length(to_jsonb(h.community_cards)) >= 3),
k as materialized (
  select distinct id from (
    select c.id from c, jsonb_array_elements(c.actions) a
    where a->>'action' in ('bet','raise','all_in') and a->>'stage' in ('flop','turn')
    group by c.id, a->>'stage' having count(*) >= 2) q)
select c.id, extract(epoch from c.created_at)::bigint t, c.has_human hh, c.big_blind bb,
 (select jsonb_agg(jsonb_build_array((p->>'seat')::int, p->>'userId', coalesce(pr.is_horse,false)))
    from jsonb_array_elements(c.players) p left join profiles pr on pr.id::text = p->>'userId') pl,
 (select jsonb_agg(jsonb_build_array((a->>'seat')::int, a->>'action', a->'amount', left(a->>'stage',1),
    a->'publicNode'->'bombPot') order by o) from jsonb_array_elements(c.actions) with ordinality x(a,o)) act,
 (select a->'publicNode'->'deductions'->'rake' from jsonb_array_elements(c.actions) x(a) where a ? 'publicNode' limit 1) rk,
 (select a->'publicNode'->'seats' from jsonb_array_elements(c.actions) with ordinality x(a,o) where a ? 'publicNode' order by o limit 1) s0,
 (select jsonb_agg(sd->>'user_id') from jsonb_array_elements(case when jsonb_typeof(c.showdown)='array' then c.showdown else '[]'::jsonb end) sd
    where not coalesce((sd->>'mucked')::boolean,false)) shown,
 (select jsonb_object_agg(f.user_id, (select string_agg((q->>'rank')||left(q->>'suit',1),'') from jsonb_array_elements(f.hole_cards) q))
    from ca_hand_facts f join profiles p on p.id = f.user_id
    where f.hand_id = c.id and jsonb_typeof(f.hole_cards) = 'array' and jsonb_array_length(f.hole_cards) = 2
      and (p.is_horse or exists (select 1 from jsonb_array_elements(case when jsonb_typeof(c.showdown)='array' then c.showdown else '[]'::jsonb end) sd
            where sd->>'user_id' = f.user_id::text and not coalesce((sd->>'mucked')::boolean,false)))) hole,
 c.community_cards board,
 (select jsonb_agg(jsonb_build_array(w->>'userId', w->'amount')) from jsonb_array_elements(coalesce(c.winners,'[]'::jsonb)) w) aw
from c join k on k.id = c.id;
