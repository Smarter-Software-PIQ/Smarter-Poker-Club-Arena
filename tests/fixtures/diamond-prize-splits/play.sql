-- Buys, credits, spins and plays through the player's own doors. Purchases, prizes and refunds are production's own functions.
drop schema if exists lab cascade; create schema lab; grant usage on schema lab to public;
create function lab.u(i int) returns uuid language sql immutable as $$select ('d0000000-0000-4000-8000-0000000000'||lpad(i::text,2,'0'))::uuid$$;
create function lab.cl() returns uuid language sql immutable as $$select 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid$$;
create function lab.un() returns uuid language sql immutable as $$select 'fade0000-0000-0000-0000-000000000001'::uuid$$;
create function lab.act(u uuid) returns void language plpgsql as $$ begin
 perform set_config('request.jwt.claim.sub',coalesce(u::text,''),true),set_config('request.jwt.claim.role',case when u is null then 'service_role' else 'authenticated' end,true),
 set_config('request.jwt.claims',case when u is null then '{"role":"service_role"}' else jsonb_build_object('sub',u,'role','authenticated','session_id',u)::text end,true); end $$;
create function lab.fund(promo numeric,club numeric,bank numeric) returns void language plpgsql as $$ begin
 set local session_replication_role=replica;
 update union_wallets set promo_wallet=promo,chip_balance=bank where union_id=lab.un(); update clubs set chip_treasury=club where id=lab.cl();
 set local session_replication_role=origin; end $$;
create function lab.reward(u uuid,n bigint,k text default 'adjustment',ref text default gen_random_uuid()::text) returns jsonb language plpgsql as $$ declare r jsonb; begin perform lab.act(null);
 r:=add_diamonds_to_balance(u,n,k,'lab',ref); if r->>'success'<>'true' then raise exception 'reward %',r; end if; return r; end $$;
create function lab.buy(u uuid,n int,ref uuid default gen_random_uuid()) returns uuid language plpgsql as $$ declare r jsonb; begin perform lab.act(null);
 insert into diamond_purchases(id,user_id,package_name,diamonds_amount,bonus_diamonds,price_usd,status) values(ref,u,'lab',n,0,n/100.0,'completed');
 r:=add_diamonds_to_balance(u,n::bigint,'purchase','lab',ref::text); if r->>'success'<>'true' then raise exception 'buy %',r; end if;
 insert into diamond_purchase_lots(user_id,purchase_id,issued,settled_at,created_at) values(u,ref,n,now(),clock_timestamp());
 if to_regprocedure('fn_ca_clip_purchase_lots(uuid)') is not null then execute 'select fn_ca_clip_purchase_lots($1)' using u; end if; return ref; end $$;
create function lab.spin(u uuid,entry bigint,want integer default null,want_up integer default null,mode text default 'paid',ticket uuid default null,pid uuid default gen_random_uuid()) returns jsonb language plpgsql as $$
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
declare a wheel_bonus_awards; seed text:=md5(random()::text)||md5(random()::text); id uuid:=gen_random_uuid(); r jsonb;
begin select * into a from wheel_bonus_awards w where w.id=p_award;
 insert into diamond_game_commits(id,user_id,game,server_seed,server_seed_hash) values(id,a.user_id,a.game,seed,encode(extensions.digest(seed,'sha256'),'hex'));
 perform lab.act(a.user_id); set local role authenticated;
 if staged then r:=fn_wheel_plinko_begin(p_award,id,'c7',false,coalesce(denom,a.base_diamonds),null,gen_random_uuid(),false);
 else r:=fn_wheel_bonus_start(p_award,id,'c7',false,case a.game when 'mines' then '6' when 'crossing' then 'road' end,case when a.game='plinko' then coalesce(denom,a.base_diamonds) end,null,null,null); end if;
 reset role; return r; end $$;
create function lab.chips(u uuid) returns numeric language sql as $$select chip_balance from club_members where user_id=u and club_id=lab.cl()$$;
create function lab.promo(u uuid) returns numeric language sql as $$select coalesce(sum(amount),0) from ca_promo_play_through_grants where user_id=u$$;
create function lab.lots(u uuid) returns bigint language sql as $$select coalesce(sum(issued-consumed-refunded-arena_reserved),0)::bigint from diamond_purchase_lots where user_id=u$$;
create function lab.dia(u uuid) returns bigint language sql as $$select diamonds::bigint from profiles where id=u$$;
