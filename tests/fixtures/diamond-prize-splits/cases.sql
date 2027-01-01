-- One line per case: PASS or FAIL, its name, and the figures. Every case is rolled back.
\set ON_ERROR_STOP off
\set VERBOSITY terse
set client_min_messages=error;
create or replace function lab.want(u uuid,p bigint,r bigint,prize numeric,what text) returns text language plpgsql as $$
declare w numeric:=case when p<=0 then prize else ceil(prize*100*r/(p+r))/100 end; got numeric:=lab.promo(u); lk int;
begin perform lab.act(null); select (fn_ca_promo_untracked_leak_check()->>'leak_count')::int into lk;
 return case when got=w and lk=0 and prize>0 then 'PASS ' else 'FAIL ' end||what||format(': prize %s, promo %s (owed %s), regular %s, leaks %s',round(prize,2),round(got,2),round(w,2),round(prize-got,2),lk); end $$;
create or replace function lab.hold(u uuid,p int,r bigint) returns void language plpgsql as $$ begin if r>0 then perform lab.reward(u,r); end if; if p>0 then perform lab.buy(u,p); end if; end $$;
create or replace function lab.wheel(p int,r int,what text,w int default 2) returns text language plpgsql as $$ declare u uuid:=lab.u(5); j jsonb; begin
 perform lab.hold(u,p,r); j:=lab.spin(u,p+r,w); if j->>'ok'<>'true' then return 'FAIL '||what||j::text; end if; set constraints all immediate; return lab.want(u,p,r,lab.chips(u),what); end $$;
begin; select lab.fund(1e6,0,0); select lab.wheel(1000,500,'wheel 1000+500'); rollback;
begin; select lab.fund(1e6,0,0); select lab.wheel(500,1000,'wheel 500+1000'); rollback;
begin; select lab.fund(1e6,0,0); select lab.wheel(500,500,'wheel exact half'); rollback;
begin; select lab.fund(1e6,0,0); select lab.wheel(1,999,'wheel 1 purchased in 1000'); rollback;
begin; select lab.fund(1e6,0,0); select lab.wheel(999,1,'wheel 1 reward in 1000'); rollback;
begin; select lab.fund(1e6,0,0); select lab.wheel(1000,0,'wheel all purchased'); rollback;
begin; select lab.fund(1e6,0,0); select lab.wheel(0,1000,'wheel all reward'); rollback;
begin; select lab.fund(1e6,0,0); select lab.wheel(25,25,'wheel prize under 1 chip',3); rollback;
begin; select lab.fund(2,3,4); select lab.wheel(1000,500,'several banks 1000+500'); select 'legs '||string_agg(idempotency_key||'='||amount,' ' order by idempotency_key) from (select substr(idempotency_key,50) idempotency_key,amount from chip_ledger where category='wheel_prize') x; rollback;
begin; select lab.fund(2,3,4); select lab.wheel(0,1500,'several banks all reward'); rollback;
begin; select lab.fund(0,1e6,0); select lab.wheel(0,1000,'club bank pays an all reward prize'); rollback;
-- welcome
begin; select lab.fund(1e6,0,0); select lab.buy(lab.u(5),1000) is null; select lab.spin(lab.u(5),100,2,null,'welcome')->>'ok'; select lab.want(lab.u(5),0,100,lab.chips(lab.u(5)),'welcome with 1000 purchased in the wallet'); rollback;
-- daily
begin; select lab.fund(1e6,0,0); select lab.buy(lab.u(5),1000) is null; set local session_replication_role=replica;
insert into ca_daily_bonus_claims(id,user_id,bonus_date,slot,request_id,tile,granted,result) values('00000000-0000-4000-8000-0000000000c1',lab.u(5),current_date,7,gen_random_uuid(),'{}','{"kind":"free_spin","ticket_id":"00000000-0000-4000-8000-0000000000c2","funded_by":"mint","entry_diamonds":100,"quantity":1}','{"streak":10}');
insert into diamond_bonus_spin_tickets(id,user_id,claim_id,bonus_date,streak,entry_diamonds) values('00000000-0000-4000-8000-0000000000c2',lab.u(5),'00000000-0000-4000-8000-0000000000c1',current_date,10,100); set local session_replication_role=origin;
select lab.spin(lab.u(5),100,2,null,'daily','00000000-0000-4000-8000-0000000000c2')->>'ok'; select lab.want(lab.u(5),0,100,lab.chips(lab.u(5)),'daily with '||lab.lots(lab.u(5))||' purchased still in the wallet'); rollback;
-- games
create or replace function lab.game(p int,r int,ord int,what text,den bigint default null,staged boolean default false,oneby boolean default false,up int default null) returns text language plpgsql as $$ declare u uuid:=lab.u(5); j jsonb; a uuid; g jsonb; i int; begin
 perform lab.hold(u,p,r); j:=lab.spin(u,p+r,ord,up); a:=(j#>>'{bonus,id}')::uuid; if a is null then return 'FAIL '||what||left(j::text,300); end if;
 g:=lab.play(a,den,staged); if g->>'ok'<>'true' then return 'FAIL '||what||left(g::text,300); end if;
 if staged then for i in 1..200 loop perform lab.act(u); set local role authenticated; g:=fn_wheel_plinko_release(a,gen_random_uuid(),not oneby); reset role; if g->>'ok'<>'true' then return 'FAIL rel '||left(g::text,300); end if; exit when g->>'complete'='true'; end loop; end if;
 set constraints all immediate; return lab.want(u,p,r,lab.chips(u),what)||' shown '||coalesce(g->>'prize_split','none'); end $$;
begin; select lab.fund(1e6,0,0); select lab.game(1000,500,1,'plinko 1000+500'); rollback;
begin; select lab.fund(1e6,0,0); select lab.game(1000,500,4,'crash 1000+500'); rollback;
begin; select lab.fund(1e6,0,0); select lab.game(1000,500,7,'donkey cross 1000+500'); rollback;
begin; select lab.fund(1e6,0,0); select lab.game(1000,500,10,'mines 1000+500'); rollback;
begin; select lab.fund(1e6,0,0); select lab.game(700,1300,12,'super crash 700+1300',null,false,false,2); rollback;
begin; select lab.fund(1e6,0,0); select lab.game(10,90,1,'plinko drop by drop 10+90',1,true,true); select 'rows '||count(*)||' restricted '||sum(restricted) from diamond_chip_prize_splits; rollback;
begin; select lab.fund(1e6,0,0); select lab.game(700,300,1,'plinko drop by drop 700+300',100,true,true); select 'notice principal '||string_agg(data->>'principal',',') from notifications where type='promo_play_through' and data ? 'plinko_award_id'; rollback;
begin; select lab.fund(1e6,0,0); select lab.game(700,300,1,'plinko drop all 700+300',100,true,false); rollback;
begin; select lab.fund(1e6,0,0); select lab.game(1000,0,1,'plinko all purchased drop by drop',100,true,true); select 'promo notices for an all purchased game '||count(*) from notifications where type='promo_play_through'; rollback;
-- waits, claimed later
begin; select lab.fund(0,0,0); update ca_mint_policy set rolling_24h_cap_chips=0.01,per_operation_cap_chips=0.01; select lab.hold(lab.u(5),1000,500); select 'reserved '||(j->>'chip_prize_reserved')||' split '||coalesce(j->>'prize_split','none') from lab.spin(lab.u(5),1500,2) j; select lab.fund(1e6,0,0); select lab.act(lab.u(5)); select fn_wheel_claim_chip_prize(lab.cl(),(select prize_key from wheel_midway_prize_claims))->>'paid'; select fn_wheel_claim_chip_prize(lab.cl(),(select prize_key from wheel_midway_prize_claims))->>'paid'; set constraints all immediate; select lab.want(lab.u(5),1000,500,lab.chips(lab.u(5)),'waited prize claimed twice'); rollback;
-- replay
begin; select lab.fund(1e6,0,0); select lab.hold(lab.u(5),1000,500); select lab.spin(lab.u(5),1500,2,null,'paid',null,'00000000-0000-4000-8000-00000000abcd')->>'ok'; select lab.act(lab.u(5)); select 'replayed '||(j->>'replayed')||' '||coalesce(j->>'prize_split','none') from fn_wheel_spin_v7(lab.cl(),'00000000-0000-4000-8000-00000000abcd','c7',1500,'paid',null) j; select lab.want(lab.u(5),1000,500,lab.chips(lab.u(5)),'replayed request'); rollback;
-- VIP and other rewards
create or replace function lab.kind(k text) returns text language plpgsql as $$ declare u uuid:=lab.u(5); b bigint; begin perform lab.reward(u,500,k,'k:'||k); b:=lab.dia(u); b:=b-b%2; perform lab.spin(u,b,2); return lab.want(u,0,b,lab.chips(u),'reward kind '||k); end $$;
begin; select lab.fund(1e6,0,0); select lab.kind('vip_daily'); rollback;
begin; select lab.fund(1e6,0,0); select lab.kind('vip_stipend'); rollback;
begin; select lab.fund(1e6,0,0); select lab.kind('vip_membership'); rollback;
-- gift
begin; select lab.fund(1e6,0,0); select lab.hold(lab.u(6),300,200); insert into friendships(user_id,friend_id,status) values(lab.u(5),lab.u(6),'accepted'); select lab.act(lab.u(6)); select 'gift over reward '||(send_wallet_diamond_transfer(lab.u(5),300,null,'gift-ref-000000001')->>'success'),'gift within '||(send_wallet_diamond_transfer(lab.u(5),200,null,'gift-ref-000000002')->>'success'); select 'giver keeps purchased '||lab.lots(lab.u(6))||' of '||lab.dia(lab.u(6)); select lab.spin(lab.u(5),200,2)->>'ok'; select lab.want(lab.u(5),0,200,lab.chips(lab.u(5)),'gift received'); rollback;
-- won cards
begin; select lab.fund(1e6,0,0); select lab.hold(lab.u(5),1000,0); select lab.act(null); select lab.reward(lab.u(1),100000) is null; create temp table w as select lab.spin(lab.u(5),1000,5) j; select lab.act(lab.u(5)); select 'cards '||coalesce(fn_wheel_diamond_cards_pick((select (j#>>'{outcome,cards,award_id}')::uuid from w),1::smallint)->>'ok','?'); select 'won '||lab.dia(lab.u(5))||' purchased '||lab.lots(lab.u(5)); create temp table b as select lab.dia(lab.u(5)) d; select lab.spin(lab.u(5),(select d-d%2 from b),2)->>'ok'; select lab.want(lab.u(5),0,(select d from b),lab.chips(lab.u(5)),'won cards'); rollback;
-- conversion
create or replace function lab.conv(p int,r int,o text,what text,ok boolean) returns text language plpgsql as $$ declare u uuid:=lab.u(5); j jsonb; d0 bigint; l0 bigint; begin perform lab.hold(u,p,r); d0:=lab.dia(u);l0:=lab.lots(u); perform lab.act(null); j:=fn_micro_task_convert_diamonds(u,o,gen_random_uuid());
 return case when (j->>'success')::boolean=ok and lab.lots(u)=l0 and (ok or (lab.dia(u)=d0 and lab.chips(u)=0)) and lab.promo(u)=lab.chips(u) then 'PASS ' else 'FAIL ' end||what||': '||coalesce(j->>'error',j->>'chips')||' lots '||l0||' -> '||lab.lots(u); end $$;
begin; select lab.fund(1e6,0,0); select lab.conv(300,500,'chips_500','conversion covered by rewards',true); rollback;
begin; select lab.fund(1e6,0,0); select lab.conv(300,300,'chips_500','conversion not covered by rewards',false); rollback;
-- refunds
create or replace function lab.stake(u uuid,n int,k text,ref text) returns void language plpgsql as $$ declare j jsonb; begin perform lab.act(null); j:=add_diamonds_to_balance(u,-n::bigint,k,'lab',ref); if j->>'success'<>'true' then raise exception '%',j; end if; end $$;
begin; select lab.hold(lab.u(5),60,100); select lab.stake(lab.u(5),100,'pvp_stake','pvp_stake_m1_'||lab.u(5)); select lab.reward(lab.u(5),100,'pvp_refund','pvp_refund_m1_'||lab.u(5)) is null; select case when lab.lots(lab.u(5))=60 and lab.dia(lab.u(5))=160 then 'PASS' else 'FAIL' end||' refunded entry: purchased '||lab.lots(lab.u(5)); select lab.reward(lab.u(5),100,'pvp_refund','pvp_tie_refund_m1_'||lab.u(5)) is null; select case when lab.lots(lab.u(5))=60 then 'PASS' else 'FAIL' end||' refunded twice: purchased '||lab.lots(lab.u(5))||' of '||lab.dia(lab.u(5)); rollback;
begin; select lab.hold(lab.u(5),60,100); select deduct_diamonds(lab.u(5),100::bigint,'x','tournament_entry',null,'{}','trivia_tourn_entry_t1_'||lab.u(5),0)->>'purchased_consumed'; select lab.reward(lab.u(5),100,'tournament_entry_refund','trivia_nightly_noshow_t1_'||lab.u(5)) is null; select case when lab.lots(lab.u(5))=60 then 'PASS' else 'FAIL' end||' tournament entry returned: purchased '||lab.lots(lab.u(5)); rollback;
begin; select lab.hold(lab.u(5),60,100); select lab.reward(lab.u(5),100,'pvp_refund','pvp_refund_nobody') is null; select case when lab.lots(lab.u(5))=60 then 'PASS' else 'FAIL' end||' unproven refund is reward'; rollback;
-- card refund
begin; select lab.fund(1e6,0,0); select lab.reward(lab.u(5),500) is null; select lab.buy(lab.u(5),1000,'00000000-0000-4000-8000-0000000000aa') is null; select lab.spin(lab.u(5),1500,2)->>'ok'; select lab.act(null); select fn_diamond_purchase_refund('00000000-0000-4000-8000-0000000000aa',1000,1000)->>'success'; select lab.reward(lab.u(5),5000,'adjustment') is null; update diamond_purchase_lots set frozen_at=now() where user_id=lab.u(5); select case when unrestricted_chips_won=10 then 'PASS' else 'FAIL' end||' card refund after a mixed spin: regular chips in the alert '||unrestricted_chips_won from diamond_refund_unrestricted_spin_alerts union all select 'FAIL card refund after a mixed spin: no alert' where not exists(select 1 from diamond_refund_unrestricted_spin_alerts); rollback;
begin; select lab.buy(lab.u(5),1000,'00000000-0000-4000-8000-0000000000aa') is null; select lab.stake(lab.u(5),1000,'throwable','x1'); select lab.buy(lab.u(5),1000) is null; select lab.act(null); select fn_diamond_purchase_refund('00000000-0000-4000-8000-0000000000aa',1000,1000)->>'success'; select lab.reward(lab.u(5),1000,'vip_stipend') is null; select case when lab.lots(lab.u(5))=0 then 'PASS' else 'FAIL' end||' a refund of a spent pack leaves no purchased Diamonds behind: purchased '||lab.lots(lab.u(5))||' of '||lab.dia(lab.u(5)); rollback;
-- defect a
create or replace function lab.boom() returns trigger language plpgsql as $$ begin if new.issued=500 then raise exception 'forced'; end if; return new; end $$;
begin; select lab.fund(1e6,0,0); select lab.buy(lab.u(5),1000) is null; select lab.buy(lab.u(5),500) is null; create trigger zz_boom before update on diamond_purchase_lots for each row execute function lab.boom(); select case when (j->>'purchased_consumed')::int=0 then 'PASS' else 'FAIL' end||' failed lot write claims nothing: '||(j->>'purchased_consumed') from deduct_diamonds(lab.u(5),1500::bigint,'x','wheel_spin',null,'{}','bm',0) j; rollback;
-- arena
begin; select lab.hold(lab.u(5),1000,500); update diamond_purchase_lots set arena_reserved=400 where user_id=lab.u(5); set local session_replication_role=replica; update profiles set diamonds=1100 where id=lab.u(5); select case when fn_wheel_purchased_balance(lab.u(5))=600 and fn_wheel_purchased_available(lab.u(5))=600 and fn_ca_giftable_balance(lab.u(5))=500 then 'PASS' else 'FAIL' end||format(' arena held: purchased %s %s giftable %s',fn_wheel_purchased_balance(lab.u(5)),fn_wheel_purchased_available(lab.u(5)),fn_ca_giftable_balance(lab.u(5))); update diamond_purchase_lots set arena_reserved=0,frozen_at=now() where user_id=lab.u(5); update profiles set diamonds=1500 where id=lab.u(5); select case when fn_wheel_purchased_balance(lab.u(5))=0 and fn_ca_giftable_balance(lab.u(5))=500 then 'PASS' else 'FAIL' end||' frozen Diamonds are neither purchased available nor giftable'; rollback;
