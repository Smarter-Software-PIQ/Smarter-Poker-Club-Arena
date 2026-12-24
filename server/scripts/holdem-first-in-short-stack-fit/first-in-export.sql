-- The rows of the first-in short-stack fit (HorseHoldemFirstInShortStackPrice.data.ts; PLO lead-24 firstin24, 2026-12-22).
-- One json row per NLH tournament hand: public actions, the first public snapshot, end stacks, results. SELECT only.
-- CARDS: the hand class of HORSES only (profiles.is_horse = true); a person's class or cards are never selected.
select row_to_json(t) as j from (select h.id, h.created_at ca, h.tournament_id tid, h.table_id tb, h.big_blind bb, h.small_blind sb, h.button_seat btn, h.has_human hh,
 (select coalesce(tr.all_in_or_fold, false) from public.tournaments tr where tr.id = h.tournament_id) aof,
 (select tr.tournament_type from public.tournaments tr where tr.id = h.tournament_id) ty,
 (select jsonb_agg(jsonb_build_array((p->>'seat')::int, p->>'userId', p->'stack')) from jsonb_array_elements(h.players) p) pl,
 (select jsonb_agg(pr.id) from public.profiles pr where pr.is_horse and pr.id::text in (select p->>'userId' from jsonb_array_elements(h.players) p)) hz,
 (select jsonb_agg(jsonb_build_array((a->>'seat')::int, a->>'action', a->'amount', left(a->>'stage',1), left(coalesce(a->>'origin','-'),2), a->'publicNode'->'pot', a->'publicNode'->'toCall', a->'publicNode'->'currentBet') order by o) from jsonb_array_elements(h.actions) with ordinality x(a,o)) act,
 (select jsonb_build_object('ts', (a->'publicNode'->'tournamentStage') - '{rules,status,version,ageMs,mysteryBountyStage}'::text[], 'seats', a->'publicNode'->'seats', 'ante', a->'publicNode'->'ante', 'at', a->'publicNode'->'anteType') from jsonb_array_elements(h.actions) with ordinality x(a,o) where a ? 'publicNode' order by o limit 1) n0,
 (select jsonb_agg(jsonb_build_array(f.seat, f.net, f.ev_net, f.was_all_in, f.all_in_street, f.all_in_equity, f.invested, case when p.is_horse then f.hand_class end)) from public.ca_hand_facts f left join public.profiles p on p.id=f.user_id where f.hand_id=h.id) f
 from public.hand_history h where h.tournament_id is not null and h.game_variant='nlh' and h.created_at >= '__FROM__' and h.created_at < '__TO__') t
