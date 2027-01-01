-- Jackpot money in the bank, a mini prize, and eight tables of six. At every table one player and two
-- people since removed from the club have sat, been dealt in, and left.
set client_min_messages=error;
set session_replication_role=replica;
update bbj_pools set main_balance=500000.37, backup_balance=90000.11;
insert into bbj_mini_tiers(tier_id,amount,enabled) values('load',501.01,true) on conflict do nothing;
insert into auth.users(id) select load.id('stranger '||n) from generate_series(1,2) n;
insert into profiles(id,username,display_name) select load.id('stranger '||n),'stranger'||n,'Stranger '||n from generate_series(1,2) n;
insert into club_members(club_id,user_id,role,status,chip_balance,joined_at) select load.id('club'),load.id('stranger '||n),'player','active',400,now()-interval '9 days' from generate_series(1,2) n;
set session_replication_role=origin;
select set_config('request.jwt.claims','{"role":"service_role"}',false);
do $$declare t int;w text;s record;begin for t in 1..8 loop foreach w in array array['player '||(48+t),'stranger 1','stranger 2'] loop
  perform atomic_table_buyin(load.id(w),load.id('table '||t),1,40,false,load.id('club'),gen_random_uuid());
  select * into s from table_seats where table_id=load.id('table '||t) and left_at is null;
  perform fn_cashout_seat_occupancy(s.user_id,s.table_id,s.seat_number,s.occupancy_id,'forced');
 end loop;end loop;end$$;
select count(atomic_table_buyin(load.id('player '||n),load.id('table '||((n-1)/6+1)),(n-1)%6+1,400,false,load.id('club'),gen_random_uuid())) from generate_series(1,48) n;
set session_replication_role=replica;
delete from club_members where user_id in (load.id('stranger 1'),load.id('stranger 2'));
set session_replication_role=origin;
