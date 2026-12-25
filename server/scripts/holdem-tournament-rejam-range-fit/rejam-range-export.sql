-- Read-only export for the measured re-jam range (holdemTournamentRejamCallReadsMeasuredRange). Keyset paged by
-- (created_at, id); :t0 / :t1 bound the FIT window, :after_ts / :after_id are the last row of the page before.
-- The rows hold hole cards: keep them in a private work folder, never commit them. The fit reads SHOWN hands only.
select h.id, h.created_at, h.ended_at, h.table_id, h.tournament_id, h.hand_number, h.game_variant, h.small_blind, h.big_blind, h.button_seat,
 h.board, h.community_cards, h.players, h.actions, h.hole_cards, h.showdown, h.winners, h.pots, h.pot_size, h.public_memory_domain, h.engine_build,
 (select jsonb_object_agg(f.user_id, jsonb_build_object('c',case when exists (select 1 from profiles hp where hp.id = f.user_id and hp.is_horse) or exists (select 1 from jsonb_array_elements(case when jsonb_typeof(h.showdown) = 'array' then h.showdown else '[]'::jsonb end) sd where sd->>'user_id' = f.user_id::text and sd->>'mucked' = 'false') then f.hole_cards end,'net',f.net,'net_bb',f.net_bb,'pos',f.position,'eff',f.effective_stack_bb_at_deal,'inv',f.invested,'aieq',f.all_in_equity,'ev',f.ev_net)) from ca_hand_facts f where f.hand_id = h.id) facts,
 (select jsonb_object_agg(p.id, p.is_horse) from profiles p where p.id in (select (x->>'userId')::uuid from jsonb_array_elements(h.players) x)) horse
 from hand_history h
 where h.has_human and h.game_variant = 'nlh' and h.tournament_id is not null
   and h.created_at >= :t0 and h.created_at < :t1 and (h.created_at, h.id) > (:after_ts, :after_id)
 order by h.created_at, h.id limit 120;
