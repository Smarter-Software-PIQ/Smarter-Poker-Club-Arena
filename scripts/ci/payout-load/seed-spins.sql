set client_min_messages=error;
set session_replication_role=replica;
insert into spin_bonus_pools(club_id,balance,total_deposited,total_drawn,spin_count,bonus_count,seeded_amount,ceiling_amount,highest_stake,surplus_returned,is_active,owner_kind,offered_max_stake,seed_returned_amount,required_seed_at_activation)
 values(load.id('union'),5000,5000,0,0,0,0,1000000,10,0,true,'union',100,0,0);
update clubs set spins_enabled=true;
insert into users(id,username) select id,'load'||n from load.who on conflict do nothing;
set session_replication_role=origin;
create function load.spin_open(g uuid,buy numeric) returns jsonb language sql as $$select fn_create_seat_first_game_atomic(g,jsonb_build_object('club_id',load.id('union'),'union_id',load.id('union'),
 'name','Load Spin '||left(g::text,8),'game_type','NLH','variant','spin','tournament_type','SPIN','buy_in_amount',buy,'buy_in_fee',0,'guaranteed_prize',0,'starting_chips',1000,'max_players',3,'min_players',3,'table_size',3,
 'current_players',0,'status','REGISTERING','blind_structure','[{"level":1,"smallBlind":10,"bigBlind":20,"ante":0,"duration":300,"durationMinutes":5}]'::jsonb,'payout_structure','[{"place":1,"percentage":100}]'::jsonb,
 'start_time',date_trunc('day',now())+interval '2 days','late_reg_levels',0,'late_reg_mins',0,'satellite_target_id',NULL,'satellite_seats',NULL,'short_description',NULL,'spin_multiplier',NULL,'spin_locked_tiers',NULL))$$;
create function load.spin_rules(buy numeric) returns jsonb language sql as $$select jsonb_build_object('version',1,'buy_in',buy,'seats',3,'rake_rate',fn_spin_rake_rate(buy),'starting_chips',1000,'tiers',jsonb_agg(jsonb_build_object('multiplier',m,'freq',f,'reserveThresholdX',0,
 'blind_structure',(select jsonb_agg(jsonb_build_object('level',i,'smallBlind',i*10,'bigBlind',i*20,'ante',0,'duration',180)||case when i=12 then '{"spinContinuation":{"version":1,"anchorLevel":12,"anchorBigBlind":240,"growth":1.4,"roundBigTo":10}}'::jsonb else '{}' end order by i) from generate_series(1,12) i),
 'payout_structure',case when m=10 then '[{"place":1,"percentage":80},{"place":2,"percentage":20}]'::jsonb else '[{"place":1,"percentage":100}]'::jsonb end) order by m)) from (values(2,181),(10,19)) t(m,f)$$;
-- The hands themselves are not played: the first player to sit wins every chip. The money that follows is real.
create function load.spin_played(g uuid) returns void language plpgsql as $$declare t uuid;w uuid;s uuid;begin
 perform set_config('session_replication_role','replica',true);
 select id into t from tables where tournament_id=g; select user_id into w from table_seats where table_id=t and seat_number=1; select user_id into s from table_seats where table_id=t and seat_number=2;
 update tournament_players set chips=case when user_id=w then 3000 else 0 end,status=case when user_id=w then 'playing' else 'eliminated' end,position=case when user_id=w then null when user_id=s then 2 else 3 end,
  elimination_sequence=case when user_id=w then null when user_id=s then 2 else 1 end,eliminated_at=case when user_id=w then null else now() end where tournament_id=g;
 update table_seats set stack=case when seat_number=1 then 3000 else 0 end where table_id=t;
 update tournaments set current_players=1 where id=g;
 perform set_config('session_replication_role','origin',true);end$$;
