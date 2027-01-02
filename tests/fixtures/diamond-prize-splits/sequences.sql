-- The shortest plays that once separated the model from production's functions, kept by name (issue #15756). Each is a
-- function that raises where a figure differs, and answers what the player is left with: purchased, in dispute, wallet.
-- Played after random.sql.
create or replace function lab.sbuy(w uuid,n int) returns uuid language plpgsql as $$ declare p uuid:=lab.rid(); begin perform lab.buy(w,n,p); insert into lab.model(u,pack,left_) values(w,p,n); insert into lab.card values(p,w,n); return p; end $$;
create or replace function lab.sfreeze(p uuid) returns void language plpgsql as $$ begin update diamond_purchase_lots set frozen_at=case when frozen_at is null then now() end where purchase_id=p; update lab.model set frozen=not frozen where pack=p; end $$;
create or replace function lab.sleft(w uuid) returns text language sql as $$select fn_ca_purchased_diamonds(w)||' purchased, '||fn_ca_purchased_diamonds(w,true)-fn_ca_purchased_diamonds(w)||' in dispute, rewards '||(lab.dia(w)>fn_ca_purchased_diamonds(w,true))$$;
-- A pack in dispute pays for a spin, the spin wins Diamonds, and the dispute is won. What was won is a reward.
create or replace function lab.seq_dispute() returns text language plpgsql as $$ declare w uuid:=lab.u(5); f uuid; begin
 perform lab.fund(1e6,0,0); f:=lab.sbuy(w,1000); perform lab.sfreeze(f);
 perform lab.mspin(w,1000,5); perform lab.check(w,'the spin');
 perform lab.sfreeze(f); perform lab.check(w,'the dispute'); return lab.sleft(w); end $$;
-- The same spin. Then the won Diamonds but 50 are spent, a pack is bought, and the card of an older spent pack is refunded.
-- The refund takes 50 rewards and 50 of the new pack.
create or replace function lab.seq_refund() returns text language plpgsql as $$ declare w uuid:=lab.u(5); r uuid; f uuid; n int; begin
 perform lab.fund(1e6,0,0); r:=lab.sbuy(w,100); perform lab.stake(w,100,'throwable','seq-1'); perform lab.mtake(w,100);
 f:=lab.sbuy(w,1000); perform lab.sfreeze(f); perform lab.mspin(w,1000,5); perform lab.check(w,'the spin');
 n:=lab.dia(w)-50; perform lab.stake(w,n,'throwable','seq-2'); perform lab.mtake(w,n); perform lab.check(w,'the spend');
 perform lab.sbuy(w,300); perform lab.check(w,'the purchase');
 perform lab.act(null); if fn_diamond_purchase_refund(r,100,100)->>'success'<>'true' then raise exception 'card refund refused'; end if;
 insert into lab.mcover(u,pack,kind,by_pack,amt) select w,r,'pack',(e->>'p')::uuid,(e->>'n')::bigint from jsonb_array_elements(lab.mclip(w)) e; insert into lab.mcover(u,pack,kind,amt) values(w,r,'reward',50);
 perform lab.check(w,'the card refund'); return lab.sleft(w); end $$;
-- The games' owner has only the 100 this spin paid, so the platform covers the rest of the prize: house_ of it from the house, then issued.
create or replace function lab.seq_cover(house_ bigint) returns text language plpgsql as $$ declare w uuid:=lab.u(5); f wheel_prize_financing; begin
 perform lab.fund(1e6,0,0); set local session_replication_role=replica; update profiles set diamonds=0,diamond_balance=0 where id=(select owner_id from unions where id=lab.un()); update ca_diamond_house set balance=house_ where id=1; set local session_replication_role=origin;
 perform lab.sbuy(w,100); perform lab.mspin(w,100,5); perform lab.check(w,'the covered prize'); select * into strict f from wheel_prize_financing where player_id=w; set constraints all immediate;
 if f.owner_cash+f.house_cash+f.issued<>f.prize or lab.dia(w)<>f.prize then raise exception 'financing % of wallet %',f,lab.dia(w); end if;
 return format('owner %s, house %s, rest issued %s, house left %s',f.owner_cash,f.house_cash,f.issued>0,(select balance from ca_diamond_house)); end $$;
