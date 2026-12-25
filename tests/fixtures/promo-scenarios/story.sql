-- The verbs a promo story is told in: l_new, l_promo, l_dep, l_buy, l_hand, l_leave, l_fee, l_settle, l_show.
create or replace function lu(l text) returns uuid language sql immutable as $$select md5('u'||l)::uuid$$;
create or replace function lt(l text) returns uuid language sql immutable as $$select md5('t'||l)::uuid$$;
create or replace function cl() returns uuid language sql immutable as $$select md5('club')::uuid$$;
create or replace function bal(l text) returns numeric language sql as $$select chip_balance from club_members where user_id=lu(l)$$;
create or replace function l_new(l text,days int default 30) returns void language sql as $$
 insert into profiles(id,username,created_at) values(lu(l),l,now()-make_interval(days=>days));
 insert into club_members(club_id,user_id,chip_balance,status) values(cl(),lu(l),0,'active');$$;
create or replace function l_led(l text,ft text,fe uuid,tt text,te uuid,cat text,a numeric) returns uuid language plpgsql as $$
declare i uuid:=gen_random_uuid(); begin
 insert into chip_ledger(id,from_type,from_entity_id,to_type,to_entity_id,category,amount,club_id,performed_by,status,created_at) values(i,ft,fe,tt,te,cat,a,cl(),lu(l),'posted',clock_timestamp()); return i; end$$;
create or replace function l_promo(l text,a numeric) returns void language plpgsql as $$begin
 update club_members set chip_balance=chip_balance+a where user_id=lu(l);
 perform l_led(l,'promo_wallet',cl(),'player_wallet',lu(l),'promo_send',a); perform pg_sleep(0.002); end$$;
create or replace function l_dep(l text,a numeric,cat text default 'agent_send',src text default 'agent') returns void language plpgsql as $$begin
 update club_members set chip_balance=chip_balance+a where user_id=lu(l);
 perform l_led(l,'agent_wallet',case when src='self' then lu(l) else lu('agent') end,'player_wallet',lu(l),cat,a); end$$;
create or replace function l_buy(l text,t text,a numeric) returns text language plpgsql as $$
declare b numeric:=bal(l); i uuid; s uuid:=gen_random_uuid(); oc uuid:=gen_random_uuid(); m numeric; begin
 perform fn_ca_promo_assert_stake_cap(cl(),lu(l),lt(t));
 i:=l_led(l,'player_wallet',lu(l),'table_stack',lt(t),'buyin',a);
 update club_members set chip_balance=chip_balance-a where user_id=lu(l);
 insert into table_seats(id,table_id,seat_number,user_id,stack,club_id,occupancy_id,joined_at) values(s,lt(t),1,lu(l),a,cl(),oc,now());
 insert into cash_participant_funding_receipts(operation_kind,operation_key,user_id,table_id,seat_id,occupancy_id,seat_joined_at,source_ledger_id,account_type,account_entity_id,funding_club_id,asset,amount,balance_before,balance_after)
  values('buyin',i::text,lu(l),lt(t),s,oc,now(),i,'player_wallet',lu(l),cl(),'chips',a,b,b-a);
 m:=fn_ca_promo_fund_from_balance(i,b,'table_stack',lt(t));
 return format('buy-in %s: promo used %s, own/other used %s',a,m,a-m); exception when others then return 'REFUSED: '||sqlerrm; end$$;
create or replace function l_hand(l text,t text,contrib numeric,net numeric) returns void language plpgsql as $$
declare h uuid:=gen_random_uuid(); b numeric; begin
 select stack into b from table_seats where user_id=lu(l) and table_id=lt(t) and left_at is null;
 insert into hand_atomic_commits values(h,lt(t),1,clock_timestamp());
 perform fn_ca_promo_accept_cash_hand(h,lt(t),jsonb_build_array(jsonb_build_object('user_id',lu(l),'stack_before',b,'stack',b+net)),jsonb_build_object('contributions',jsonb_build_object(lu(l)::text,contrib)),'{}');
 perform fn_ca_promo_profit_finish_cash(h);
 update table_seats set stack=b+net where user_id=lu(l) and table_id=lt(t) and left_at is null; end$$;
create or replace function l_leave(l text,t text) returns void language plpgsql as $$
declare b numeric; begin select stack into b from table_seats where user_id=lu(l) and table_id=lt(t) and left_at is null;
 update table_seats set left_at=now(),stack=0 where user_id=lu(l) and table_id=lt(t) and left_at is null;
 update club_members set chip_balance=chip_balance+b where user_id=lu(l);
 if b>0 then perform l_led(l,'table_stack',lt(t),'player_wallet',lu(l),'table_cashout',b); end if; end$$;
create or replace function l_fee(l text,a numeric) returns void language sql as $$insert into lab_fees values(cl(),lu(l),clock_timestamp(),a)$$;
create or replace function l_out(l text,a numeric) returns text language plpgsql as $$begin
 begin
  insert into cashout_requests(id,club_id,player_id,amount,status,created_at) values(gen_random_uuid(),cl(),lu(l),a,'pending',now());
  update club_members set chip_balance=chip_balance-a where user_id=lu(l);
  perform l_led(l,'player_wallet',lu(l),'escrow',lu(l),'escrow_hold',a);
  set constraints all immediate; set constraints all deferred;
  return format('CASHOUT %s ALLOWED',a);
 exception when others then return format('CASHOUT %s REFUSED: %s',a,sqlerrm); end; end$$;
create or replace function l_show(l text) returns text language plpgsql as $$declare s jsonb; tp numeric; tw numeric; st numeric; begin
 s:=fn_ca_promo_play_through_summary(cl(),lu(l));
 select coalesce(sum(c.amount),0) into tp from ca_promo_principal_custody c join ca_promo_play_through_grants g on g.id=c.grant_id where g.user_id=lu(l) and g.closed_at is null and c.kind='table_stack';
 select coalesce(sum(c.amount),0) into tw from ca_promo_profit_custody c join ca_promo_profit_gates w on w.grant_id=c.grant_id and w.unlocked_at is null where c.user_id=lu(l) and c.kind='table_stack';
 select coalesce(sum(stack),0) into st from table_seats where user_id=lu(l) and left_at is null;
 return format('wallet %s [promo %s | locked wins %s | cashable %s]  table %s [promo %s | locked wins %s]  fees %s/%s  winfees %s/%s promo_only=%s',s->>'wallet',s->>'wallet_locked',s->>'wallet_profit_locked',s->>'cashable',st,tp,tw,s->>'fee_progress',s->>'fee_target',s->>'profit_fee_progress',s->>'profit_fee_target',fn_ca_is_promo_only_player(cl(),lu(l))); end$$;
create or replace function l_settle(l text) returns void language plpgsql as $$begin perform set_config('app.ca_promo_fee_state','live',true); perform fn_ca_promo_play_through_settle(cl(),lu(l)); perform fn_ca_promo_profit_settle(cl(),lu(l)); end$$;
insert into tables(id,big_blind) values(lt('small'),0.5),(lt('big'),10);
