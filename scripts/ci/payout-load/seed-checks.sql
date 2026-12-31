-- What the scheduled checks read before they can answer: the rake rules in force and the jackpot meter's opening reading.
insert into ca_rake_rules(id,bbj_min_pot_bb,max_rake_cap_bb,no_flop_no_drop,heads_up_percent,max_rake_percent,heads_up_cap_factor,bbj_min_players_dealt,short_handed_min_seats,tier_priced_big_blinds,bbj_ineligible_variants,short_handed_cap_factor,short_handed_max_players)
 values(1,10,10,true,5,10,0.5,3,9,'{3}','{plo6,short_deck}',1,3) on conflict do nothing;
select count(fn_bbj_open_pool_baseline(id)) from bbj_pools;
