-- Buys, credits, spins and plays through the player's own doors. Purchases, prizes and refunds are production's own functions.
\set ON_ERROR_STOP on
drop schema if exists lab cascade; create schema lab; grant usage on schema lab to public;
create function lab.u(i int) returns uuid language sql immutable as $$select ('d0000000-0000-4000-8000-0000000000'||lpad(i::text,2,'0'))::uuid$$;
create function lab.cl() returns uuid language sql immutable as $$select 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid$$;
create function lab.un() returns uuid language sql immutable as $$select 'fade0000-0000-0000-0000-000000000001'::uuid$$;
-- An id drawn from random(), so setseed repeats a whole play: the purchases, the seeds of the wheel and every game.
create function lab.rid() returns uuid language sql volatile as $$select md5(random()::text||random()::text)::uuid$$;
create function lab.act(u uuid) returns void language plpgsql as $$ begin
 perform set_config('request.jwt.claim.sub',coalesce(u::text,''),true),set_config('request.jwt.claim.role',case when u is null then 'service_role' else 'authenticated' end,true),
 set_config('request.jwt.claims',case when u is null then '{"role":"service_role"}' else jsonb_build_object('sub',u,'role','authenticated','session_id',u)::text end,true); end $$;
create function lab.fund(promo numeric,club numeric,bank numeric) returns void language plpgsql as $$ begin
 set local session_replication_role=replica;
 update union_wallets set promo_wallet=promo,chip_balance=bank where union_id=lab.un(); update clubs set chip_treasury=club where id=lab.cl();
 set local session_replication_role=origin; end $$;
create function lab.reward(u uuid,n bigint,k text default 'adjustment',ref text default lab.rid()::text) returns jsonb language plpgsql as $$ declare r jsonb; begin perform lab.act(null);
 r:=add_diamonds_to_balance(u,n,k,'lab',ref); if r->>'success'<>'true' then raise exception 'reward %',r; end if; return r; end $$;
create function lab.buy(u uuid,n int,ref uuid default lab.rid()) returns uuid language plpgsql as $$ declare r jsonb; begin perform lab.act(null);
 insert into diamond_purchases(id,user_id,package_name,diamonds_amount,bonus_diamonds,price_usd,status) values(ref,u,'lab',n,0,n/100.0,'completed');
 r:=add_diamonds_to_balance(u,n::bigint,'purchase','lab',ref::text); if r->>'success'<>'true' then raise exception 'buy %',r; end if;
 insert into diamond_purchase_lots(user_id,purchase_id,issued,settled_at,created_at) values(u,ref,n,now(),clock_timestamp());
 if to_regprocedure('fn_ca_settle_lot_covers(uuid)') is not null then execute 'select fn_ca_settle_lot_covers($1)' using u;
 elsif to_regprocedure('fn_ca_clip_purchase_lots(uuid)') is not null then execute 'select fn_ca_clip_purchase_lots($1)' using u; end if; return ref; end $$;
create function lab.spin(u uuid,entry bigint,want integer default null,want_up integer default null,mode text default 'paid',ticket uuid default null,pid uuid default lab.rid()) returns jsonb language plpgsql as $$
declare n bigint; po smallint; ps text; seed text; r jsonb; d record; i integer:=0;
begin
 perform set_config('diamond.wheel_award','',true);
 select count(*)+1 into n from wheel_spins where user_id=u;
 select outcome_ord,case when outcome_ord=12 and receipt_v2#>>'{secondary,outcome,kind}'='bonus' then receipt_v2#>>'{secondary,outcome,game}' end into po,ps from wheel_spins where user_id=u order by nonce desc limit 1;
 loop i:=i+1; seed:=md5(u||':'||n||':'||i||':'||pid)||md5(i||'x'||n); exit when want is null;
  select * into d from fn_diamond_sealed_wheel_draw(seed,'c7',n,po,ps);
  exit when d.ord=want and (want_up is null or d.upgrade_ord=want_up);
  if i>60000 then raise exception 'no seed'; end if; end loop;
 insert into wheel_seed_commits(id,user_id,server_seed,server_seed_hash) values(pid,u,seed,encode(extensions.digest(seed,'sha256'),'hex'));
 perform lab.act(u); set local role authenticated; r:=fn_wheel_spin_v7(lab.cl(),pid,'c7',entry,mode,ticket); reset role; return r; end $$;
create function lab.play(p_award uuid,denom bigint default null,staged boolean default false) returns jsonb language plpgsql as $$
declare a wheel_bonus_awards; seed text:=md5(random()::text)||md5(random()::text); id uuid:=lab.rid(); r jsonb;
begin select * into a from wheel_bonus_awards w where w.id=p_award;
 insert into diamond_game_commits(id,user_id,game,server_seed,server_seed_hash) values(id,a.user_id,a.game,seed,encode(extensions.digest(seed,'sha256'),'hex'));
 perform lab.act(a.user_id); set local role authenticated;
 if staged then r:=fn_wheel_plinko_begin(p_award,id,'c7',false,coalesce(denom,a.base_diamonds),null,lab.rid(),false);
 else r:=fn_wheel_bonus_start(p_award,id,'c7',false,case a.game when 'mines' then '6' when 'crossing' then 'road' end,case when a.game='plinko' then coalesce(denom,a.base_diamonds) end,null,null,null); end if;
 reset role; return r; end $$;
create function lab.chips(u uuid) returns numeric language sql as $$select chip_balance from club_members where user_id=u and club_id=lab.cl()$$;
create function lab.promo(u uuid) returns numeric language sql as $$select coalesce(sum(amount),0) from ca_promo_play_through_grants where user_id=u$$;
create function lab.lots(u uuid) returns bigint language sql as $$select coalesce(sum(issued-consumed-refunded-arena_reserved),0)::bigint from diamond_purchase_lots where user_id=u$$;
create function lab.dia(u uuid) returns bigint language sql as $$select diamonds::bigint from profiles where id=u$$;
create or replace function lab.stake(u uuid,n int,k text,ref text) returns void language plpgsql as $$ declare j jsonb; begin perform lab.act(null); j:=add_diamonds_to_balance(u,-n::bigint,k,'lab',ref); if j->>'success'<>'true' then raise exception '%',j; end if; end $$;
-- The Diamond arena, the club shop, merchandise and the club and union Diamond Costs, each through its own functions.
create function lab.age(u uuid) returns void language sql as $$update diamond_purchase_lots set created_at=created_at-interval '60 days' where user_id=u and created_at>now()-interval '30 days'$$;
create function lab.arena() returns uuid language plpgsql as $$ declare c uuid:='002c2d27-9584-4e52-835a-bb2be148fc81'; t uuid:='d1000000-0000-4000-8000-000000000002'; begin
 if exists(select 1 from tables where id=t) then return t; end if;
 set local session_replication_role=replica; insert into clubs(id,name,asset,is_platform,owner_id,chip_treasury,chip_pool,promo_balance,insurance_balance) values(c,'Lab Arena','diamonds',true,lab.u(1),0,0,0,0);
 insert into ca_arena_settings(id,club_id,settlement_window_days) values(1,c,7); insert into tables(id,club_id,name,min_buy_in,max_buy_in,status,game_variant,game_type) values(t,c,'Lab Arena Table',1,1000000,'waiting',null,'cash');
 set local session_replication_role=origin; return t; end $$;
create function lab.sit(u uuid,n bigint,k text default 'seat') returns uuid language plpgsql as $$ declare j jsonb; begin perform lab.age(u); perform lab.act(null); j:=fn_poker_diamond_reserve(u,'cash_seat',lab.arena(),k,n,lab.rid()); return (j->>'custody_id')::uuid; end $$;
create function lab.leave(c uuid) returns void language plpgsql as $$ begin perform lab.act(null); perform fn_poker_diamond_release(c,lab.rid()); end $$;
create function lab.cardback(pack uuid) returns void language plpgsql as $$ declare n int; begin perform lab.act(null); select (diamonds_amount+bonus_diamonds)::int into n from diamond_purchases where id=pack;
 if fn_diamond_purchase_refund(pack,n,n)->>'success'<>'true' then raise exception 'card refund refused'; end if; end $$;
create function lab.shop(u uuid,n int) returns uuid language plpgsql as $$ declare i uuid:=lab.rid(); j jsonb; p uuid; begin perform lab.act(null);
 insert into club_shop_items(id,club_id,name,price,is_active,stackable,category,grant_spec) values(i,lab.cl(),'Lab Item',n,true,true,'Time Banks','{"type":"time_bank","qty":1}'); j:=fn_purchase_club_shop_item_diamonds_v2(lab.cl(),u,i,'lab-shop-charge-'||i,n);
 if j->>'success'<>'true' then raise exception 'shop %',j; end if; p:=(j->>'purchase_id')::uuid; insert into club_shop_inventory(user_id,club_id,item_id,purchase_id) select u,lab.cl(),i,p where not exists(select 1 from club_shop_inventory where purchase_id=p); return p; end $$;
create function lab.unshop(p uuid) returns void language plpgsql as $$ declare j jsonb; begin perform lab.act(null); j:=fn_refund_shop_purchase(lab.cl(),p,lab.u(1)); if j->>'success'<>'true' then raise exception 'shop refund %',j; end if; end $$;
create function lab.merch(u uuid,n int) returns uuid language plpgsql as $$ declare i text:='lab-'||lab.rid(); j jsonb; begin perform lab.act(null);
 insert into merchandise_items(id,name,price_usd,price_diamonds,stock,is_active) values(i,'Lab Shirt',greatest(n/100.0,0.5),n,5,true);
 j:=purchase_merch_with_diamonds_atomic(u,jsonb_build_array(jsonb_build_object('id',i,'qty',1)),'lab-merch-charge-'||i,md5(i)||md5(i),null,'manual'); if j->>'success'<>'true' then raise exception 'merch %',j; end if; return (j->>'order_id')::uuid; end $$;
create function lab.unmerch(o uuid) returns void language plpgsql as $$ declare j jsonb; begin perform lab.act(null); j:=refund_diamond_merch_order_atomic_v2(o,lab.u(1),(select fulfillment_version from merchandise_orders where id=o),'lab-merch-refund-'||o); if j->>'success'<>'true' then raise exception 'merch refund %',j; end if; end $$;
-- p_scope is a club or a union. The payer owns it for the length of the case.
create function lab.costs(u uuid,n int,k text default 'club') returns uuid language plpgsql as $$ declare q uuid:=lab.rid(); s uuid:=case k when 'club' then lab.cl() else lab.un() end; j jsonb; ctx text; kd text; begin perform lab.act(null);
 set local session_replication_role=replica; if k='club' then update clubs set owner_id=u where id=s; else update unions set owner_id=u where id=s; end if;
 insert into ca_commerce_products(sku,title,kind,scope_kind,term_kind,term_hours,capability_id) values('lab_'||k,'Lab',case k when 'club' then 'capacity' else 'union_back_office' end,k,'period',720,'lab') on conflict do nothing;
 insert into ca_commerce_settings(id,checkout_enabled) values(1,true) on conflict(id) do update set checkout_enabled=true; set local session_replication_role=origin;
 ctx:=md5(u::text||':'||fn_ca_commerce_catalog_version()||':'||coalesce((select trial_end::text from fn_ca_commerce_scope_trial(k,s)),'')||':'||coalesce((select string_agg(e.id::text,',' order by e.id) from ca_commerce_entitlements e where e.scope_kind=k and e.scope_id=s and e.state='effective' and (e.ends_at is null or e.ends_at>now())),''));
 insert into ca_commerce_quotes(id,actor_id,payer_id,scope_kind,scope_id,lines,basket_hash,context_hash,catalog_version,gross,net,expires_at) values(q,u,u,k,s,
  jsonb_build_array(jsonb_build_object('index',0,'sku','lab_'||k,'kind',case k when 'club' then 'capacity' else 'union_back_office' end,'capacity',50,'quantity',1,'gross',n,'net',n,'credit',0,'starts_at',now(),'ends_at',now()+interval '30 days')),'lab',ctx,fn_ca_commerce_catalog_version(),n,n,now()+interval '1 hour');
 j:=fn_ca_commerce_purchase_impl(u,q,'lab-costs-'||q,'purchase'); if j->>'success'<>'true' then raise exception 'costs %',j; end if; return (j->>'purchase_id')::uuid; end $$;
create function lab.uncosts(p uuid,n int) returns void language plpgsql as $$ declare j jsonb; begin perform lab.act(null); j:=fn_ca_commerce_refund(p,0,n,'lab refund of the costs','lab-uncosts-'||lab.rid()); if j->>'success'<>'true' then raise exception 'costs refund %',j; end if; end $$;
-- A hand, a top-up and a tournament entry, each through its own function. The chairs and the event are placed by hand.
create function lab.live(c uuid) returns uuid language plpgsql as $$ declare x poker_diamond_custody; s uuid:=lab.rid(); o uuid; j timestamptz; begin
 set local session_replication_role=replica; update ca_arena_settings set cash_games_enabled=true where id=1;
 update tables set rake_percent=0,rake_cap_bb=0,bbj_percent=0,game_variant='nlh' where id=lab.arena();
 set local session_replication_role=replica; insert into ca_diamond_economics(name,scope,value_text,units,approved_quote,basis,approved_on,recorded_by) select v,'all','no','boolean','lab','lab',current_date,'lab' from unnest(array['bbj_enabled','cash_rake_enabled']) v where not exists(select 1 from ca_diamond_economics e where e.name=v);
 select * into x from poker_diamond_custody where id=c;
 insert into table_seats(id,active_game_scope,active_parent_key,table_id,user_id,seat_number,stack,joined_at) values(s,'lab:'||s,x.target_id::text,x.target_id,x.user_id,(select min(k) from generate_series(1,10) k where not exists(select 1 from table_seats z where z.table_id=x.target_id and z.left_at is null and z.seat_number=k)),x.balance,clock_timestamp()) returning occupancy_id,joined_at into o,j;
 update poker_diamond_custody set state='active',seat_id=s,seat_joined_at=j,occupancy_id=o where id=c; set local session_replication_role=origin; return c; end $$;
-- p_loser loses n to p_winner.
create function lab.hand(p_loser uuid,p_winner uuid,n bigint) returns void language plpgsql as $$ declare st jsonb; begin perform lab.act(null);
 select jsonb_agg(jsonb_build_object('user_id',x.user_id,'seat_id',x.seat_id,'seat_joined_at',x.seat_joined_at,'stack_before',x.balance,'stack',x.balance+case when x.id=p_winner then n else -n end)) into st from poker_diamond_custody x where x.id in (p_loser,p_winner);
 perform fn_poker_diamond_settle_cash_hand(lab.arena(),1000000+(select count(*) from poker_diamond_hand_receipts),st,0,0,null,0); end $$;
create function lab.topup(c uuid,n bigint) returns void language plpgsql as $$ declare x poker_diamond_custody; begin select * into x from poker_diamond_custody where id=c; perform lab.age(x.user_id); perform lab.act(null);
 perform fn_poker_diamond_top_up(x.user_id,x.target_id,n,x.balance,lab.rid()); end $$;
create function lab.stand(c uuid) returns void language plpgsql as $$ begin set local session_replication_role=replica; update table_seats set left_at=now(),active_game_scope=null,active_parent_key=null where id=(select seat_id from poker_diamond_custody where id=c); set local session_replication_role=origin; perform lab.leave(c); set local session_replication_role=replica; delete from table_seats where id=(select seat_id from poker_diamond_custody where id=c); set local session_replication_role=origin; end $$;
create function lab.enter(u uuid,n bigint,k text) returns uuid language plpgsql as $$ declare c uuid:=lab.sit(u,n,k); begin set local session_replication_role=replica; update poker_diamond_custody set purpose='tournament_entry',state='active' where id=c; set local session_replication_role=origin; return c; end $$;
create function lab.addon(c uuid,n bigint) returns void language plpgsql as $$ begin perform lab.age((select user_id from poker_diamond_custody where id=c)); perform lab.act(null); perform fn_poker_diamond_tournament_custody_add(c,n,lab.rid()); end $$;
-- The event keeps n of this entry for its prizes.
create function lab.drain(c uuid,n bigint) returns void language plpgsql as $$ declare x poker_diamond_custody; begin select * into x from poker_diamond_custody where id=c; perform lab.act(null); set local session_replication_role=replica;
 insert into poker_diamond_tournament_ledger(tournament_id,arena_id,user_id,custody_id,kind,amount,prize_part,idempotency_key,request,wallet_journal_id) values(x.target_id,x.arena_id,x.user_id,c,'entry',x.balance,x.balance,'lab:'||lab.rid(),'{}',lab.rid()); set local session_replication_role=origin;
 perform fn_poker_diamond_tournament_drain(x.target_id,'prize',n,'lab-drain:'||lab.rid(),'house',null); end $$;
create function lab.unenter(c uuid) returns void language plpgsql as $$ begin perform set_config('app.poker_diamond_tournament_release',c::text,true); perform lab.leave(c); end $$;
