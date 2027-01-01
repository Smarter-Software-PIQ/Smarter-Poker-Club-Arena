-- Every kind of Diamond movement in random order, against an independent model of what is purchased.
-- lab.step raises at the first step where a figure differs.
\set VERBOSITY terse
set client_min_messages=error;
create table if not exists lab.model(u uuid, pack uuid, seq bigserial, left_ bigint, frozen boolean default false, primary key(pack));
create table if not exists lab.entry(ref text primary key,u uuid,amount bigint,used jsonb,back bigint default 0,backp bigint default 0,owed jsonb);
create table if not exists lab.mcover(id bigserial primary key,u uuid,pack uuid,kind text,by_pack uuid,amt bigint);
create table if not exists lab.seat(id uuid primary key,u uuid,used jsonb);
create table if not exists lab.card(pack uuid primary key,u uuid,total bigint,back bigint default 0);
create table if not exists lab.tally(k text primary key,n bigint default 0);
create or replace function lab.t(x text) returns void language sql as $$insert into lab.tally values(x,1) on conflict(k) do update set n=lab.tally.n+1$$;
create or replace function lab.mtake(p uuid,n bigint) returns jsonb language plpgsql as $$ declare m record; l bigint:=n; t bigint; o jsonb:='{}'; begin
 for m in select * from lab.model where u=p and not frozen and left_>0 order by seq loop exit when l<=0; t:=least(l,m.left_); update lab.model set left_=left_-t where pack=m.pack; o:=o||jsonb_build_object(m.pack::text,t); l:=l-t; end loop;
 return o; end $$;
-- After the wallet paid: Diamonds in dispute that went with it. They paid as rewards and come home to their pack.
-- A spin is paid before it wins, so it is measured against what the payment left (after_), never against the wallet with
-- its won Diamonds: those are rewards (Ruling 27, 5) and never stand in for the disputed ones that were spent.
create or replace function lab.mheld(p uuid,after_ bigint default null) returns jsonb language plpgsql as $$ declare o jsonb; begin select coalesce(jsonb_object_agg(x->>'p',(x->>'n')::bigint),'{}') into o from jsonb_array_elements(lab.mclip(p,after_)) x; if o<>'{}' then perform lab.t('disputed Diamonds spent'); end if; return o; end $$;
create or replace function lab.msum(o jsonb) returns bigint language sql as $$select coalesce(sum(value::bigint),0)::bigint from jsonb_each_text(o)$$;
-- Diamonds of a purchase come home. What its card refund already took from somebody else goes to them.
create or replace function lab.mhome(p uuid,n bigint) returns void language plpgsql as $$ declare c record; l bigint:=n; t bigint; begin
 for c in select * from lab.mcover where pack=p and amt>0 order by (kind<>'pack'),id loop exit when l<=0; t:=least(l,c.amt); update lab.mcover set amt=amt-t where id=c.id; l:=l-t;
  if c.kind='pack' then perform lab.mhome(c.by_pack,t); end if; end loop;
 update lab.model set left_=left_+l where pack=p; end $$;
-- What the packs count over the wallet is gone: oldest first, a pack in dispute last.
create or replace function lab.mclip(p uuid,after_ bigint default null) returns jsonb language plpgsql as $$ declare b bigint; m record; t bigint; o jsonb:='[]'; begin
 b:=(select coalesce(sum(left_),0) from lab.model where u=p)-coalesce(after_,lab.dia(p));
 for m in select * from lab.model where u=p and left_>0 order by frozen,seq loop exit when b<=0; t:=least(m.left_,b); update lab.model set left_=left_-t where pack=m.pack; b:=b-t; o:=o||jsonb_build_object('p',m.pack,'n',t,'f',m.frozen); end loop; return o; end $$;
-- A debt that a credit paid: whoever gave those Diamonds now stands behind the refund.
create or replace function lab.msettle(p uuid) returns void language plpgsql as $$ declare o jsonb:=lab.mclip(p); c record; t bigint; paid bigint; d record; i int:=0; begin
 for d in select k.pack,sum(k.amt) amt,min(k.id) id from lab.mcover k where k.u=p and k.kind='debt' and k.amt>0 group by 1 order by 3 loop
  paid:=d.amt-coalesce((select sum(amount) from diamond_debts where purchase_id=d.pack and settled_at is null),0);
  for c in select * from lab.mcover where pack=d.pack and kind='debt' and amt>0 order by id loop
   while paid>0 and c.amt>0 loop
    while i<jsonb_array_length(o) and (o->i->>'n')::bigint=0 loop i:=i+1; end loop;
    t:=least(paid,c.amt,coalesce((o->i->>'n')::bigint,paid)); insert into lab.mcover(u,pack,kind,by_pack,amt) values(p,d.pack,case when i<jsonb_array_length(o) then 'pack' else 'reward' end,(o->i->>'p')::uuid,t);
    if i<jsonb_array_length(o) then o:=jsonb_set(o,array[i::text,'n'],to_jsonb((o->i->>'n')::bigint-t)); end if;
    update lab.mcover set amt=amt-t where id=c.id; c.amt:=c.amt-t; paid:=paid-t; end loop; end loop; end loop; end $$;
-- One chair loses a part of its stack to another. Its purchased Diamonds go first, oldest pack first, and never come home.
create or replace function lab.mlose(a uuid,b uuid) returns void language plpgsql as $$ declare t bigint:=(select balance from poker_diamond_custody where id=a); n bigint; q bigint; m record; begin
 if t<1 then return; end if; n:=greatest(1,(t*random())::bigint); perform lab.hand(a,b,n); perform lab.t('arena hand');
 for m in select e.key pack,e.value::bigint held from lab.seat z cross join jsonb_each_text(z.used) e join lab.model d on d.pack=e.key::uuid where z.id=a order by d.seq loop exit when n<=0; q:=least(n,m.held);
  update lab.seat set used=used||jsonb_build_object(m.pack,m.held-q) where id=a; n:=n-q; if q>0 then perform lab.t('arena hand took purchased'); end if; end loop; end $$;
create or replace function lab.check(p uuid,what text) returns void language plpgsql as $$ declare a bigint; b bigint; bad text; begin
 perform lab.msettle(p);
 select coalesce(sum(left_) filter(where not frozen),0) into a from lab.model where u=p; b:=fn_ca_purchased_diamonds(p);
 if a<>b then raise exception 'after %: model purchased %, server %',what,a,b; end if;
 -- Pack by pack, a pack in dispute too. A total hides a pack that is wrong until a dispute or a refund shows it, hundreds of steps later.
 select string_agg(format('pack %s%s model %s, server %s',m.seq,case when m.frozen then ' in dispute' end,m.left_,x.left_),'; ' order by m.seq) into bad
  from lab.model m join diamond_purchase_lots l on l.purchase_id=m.pack cross join lateral (select greatest(l.issued-l.consumed-l.refunded-l.arena_reserved,0) left_) x
  where m.u=p and (m.left_<>x.left_ or m.frozen<>(l.frozen_at is not null));
 if bad is not null then raise exception 'after %: %',what,bad; end if;
 if lab.lots(p)>lab.dia(p) then raise exception 'after %: lots % over balance %',what,lab.lots(p),lab.dia(p); end if; end $$;
-- One spin of n Diamonds and everything it wins, on the server and on the model. want names a wheel place, or any.
create or replace function lab.mspin(w uuid,n bigint,want int default null) returns void language plpgsql as $$
declare d bigint:=lab.dia(w); j jsonb; a uuid; g jsonb; o jsonb; k text; c0 numeric; p0 numeric; s record; rew bigint; pur bigint; prize numeric; den bigint;
begin
  o:=lab.mtake(w,n); pur:=lab.msum(o); rew:=n-pur; perform lab.mheld(w,d-n); c0:=lab.chips(w); p0:=lab.promo(w);
  j:=lab.spin(w,n,want); if j->>'ok'<>'true' then raise exception 'spin refused %',j->>'error'; end if;
  if (j->>'purchased_diamonds_used')::bigint<>pur then raise exception 'spin used % purchased, model %',j->>'purchased_diamonds_used',pur; end if;
  perform lab.t('spin '||case when pur=0 then 'reward' when rew=0 then 'purchased' else 'mixed' end);
  a:=(j#>>'{bonus,id}')::uuid;
  if a is not null then
   select game into k from wheel_bonus_awards where id=a; perform lab.t('game '||k);
   if k='plinko' then den:=(array[1,2,4,5,10,20,25,50,100,250,500])[1+(random()*10)::int]; n:=(select base_diamonds from wheel_bonus_awards where id=a); if n%den<>0 or n/den>100 then den:=n; end if;
    g:=lab.play(a,den,true); for z in 1..101 loop perform lab.act(w); set local role authenticated; g:=fn_wheel_plinko_release(a,lab.rid(),random()<0.05); reset role; if g->>'ok'<>'true' then raise exception 'plinko %',g; end if; exit when g->>'complete'='true'; end loop;
   else g:=lab.play(a); end if;
   if g->>'ok'<>'true' then raise exception 'game %',g; end if;
  elsif j#>>'{outcome,cards,award_id}' is not null then perform lab.act(w); g:=fn_wheel_diamond_cards_pick((j#>>'{outcome,cards,award_id}')::uuid,(random()*2)::smallint); if g->>'ok'<>'true' then g:=fn_wheel_diamond_cards_pick((j#>>'{outcome,cards,award_id}')::uuid,1::smallint); end if; if g->>'ok'<>'true' then raise exception 'cards %',g; end if; perform lab.t('cards'); end if;
  prize:=lab.chips(w)-c0;
  if prize>0 then
   select sum(x1.prize) prize,sum(regular) regular,sum(restricted) restricted,count(*) parts into s from diamond_chip_prize_splits x1 where spin_id=(j->>'spin_id')::uuid;
   if s.prize<>prize or s.regular+s.restricted<>prize then raise exception 'split % of prize %',s,prize; end if;
   if lab.promo(w)-p0<>s.restricted then raise exception 'promo % owed %',lab.promo(w)-p0,s.restricted; end if;
   if s.regular>prize*pur/(pur+rew) or s.regular<=prize*pur/(pur+rew)-0.01 then raise exception 'regular % is not the purchased share of %: % and %',s.regular,prize,pur,rew; end if;
   if s.parts>1 then perform lab.t('prize in parts'); end if;
   if exists(select 1 from diamond_chip_prize_splits x1 join chip_ledger l on l.idempotency_key like x1.prize_key||':%' and l.idempotency_key ~ ':(bank|union|platform)$' where x1.spin_id=(j->>'spin_id')::uuid) then perform lab.t('bank or platform paid'); end if;
  end if;
end $$;
create or replace function lab.step(i int) returns void language plpgsql as $$
declare w uuid:=lab.u(10+(random()*9)::int); r float:=random(); d bigint; n bigint; j jsonb; o jsonb; k text; pk uuid; s record; x record; rew bigint; pur bigint; den bigint; v uuid; what text;
begin
 perform lab.act(null);
 if i%7=0 then perform lab.fund((random()*40)::int,(random()*40)::int,(random()*40)::int); elsif i%3=0 then perform lab.fund(1e6,0,0); end if;
 d:=lab.dia(w);
 if random()<0.42 then r:=1; end if;
 if d<200 then r:=(array[random()*0.2,random()*0.2,0.31,0.52])[1+(random()*3)::int]; end if;
 if random()<0.2 then r:=(array[0.425,0.45,0.49,0.49,0.55])[1+(random()*4)::int]; end if;
 if d<2 and r>=0.2 and r<>0.31 and r<>0.52 then return; end if;
 if r<0.10 then what:='reward'; perform lab.reward(w,1+(random()*1500)::int,(array['vip_daily','vip_stipend','adjustment','referral'])[1+(random()*3)::int],'r'||i);
  -- a multiplier or a cap never matters to the model: everything here is a reward
 elsif r<0.20 then what:='buy'; pk:=lab.rid(); n:=1+(random()*1500)::int; perform lab.buy(w,n::int,pk); insert into lab.model(u,pack,left_) values(w,pk,n); insert into lab.card values(pk,w,n);
 elsif r<0.24 then what:='spend'; n:=1+(random()*least(d-1,300))::int; perform lab.stake(w,n::int,'throwable','s'||i); perform lab.mtake(w,n);
 elsif r<0.30 then what:='stake'; n:=1+(random()*least(d-1,300))::int; perform lab.stake(w,n::int,'pvp_stake','pvp_stake_'||i||'_'||w); o:=lab.mtake(w,n); o:=o||lab.mheld(w); insert into lab.entry values('pvp_stake_'||i||'_'||w,w,n,o,0,0,o);
 elsif r<0.36 then what:='return';
  select * into x from lab.entry e where e.u=w order by random() limit 1;
  if found then n:=x.amount; k:=(array['pvp_refund_','pvp_tie_refund_'])[1+(random())::int]||substr(x.ref,11);
   if not exists(select 1 from diamond_transactions where reference_id=k) then
    -- sometimes a part, and sometimes twice under the two names a refund can carry
    if random()<0.5 then n:=greatest(1,(n*random())::bigint); end if;
    perform lab.reward(w,n,'pvp_refund',k); n:=least(n,x.amount-x.back);
    if n>0 then pur:=div((x.back+n)::numeric*lab.msum(x.used),x.amount)::bigint-x.backp; update lab.entry set back=back+n,backp=backp+pur where ref=x.ref;
     -- newest pack first
     for s in select m.pack from lab.model m where x.used ? m.pack::text order by m.seq desc loop
      exit when pur<=0; select least(pur,(e.owed->>s.pack::text)::bigint) into den from lab.entry e where e.ref=x.ref;
      perform lab.mhome(s.pack,den); update lab.entry set owed=owed||jsonb_build_object(s.pack::text,(owed->>s.pack::text)::bigint-den) where ref=x.ref; pur:=pur-den; end loop;
    end if; perform lab.t('returned'); end if; end if;
  what:='return';
 elsif r<0.39 then what:='convert'; j:=fn_micro_task_convert_diamonds(w,(array['chips_100','chips_500'])[1+(random())::int],lab.rid()); perform lab.t('convert '||(j->>'success'));
 elsif r<0.42 then what:='gift'; v:=lab.u(10+(random()*9)::int); if v<>w then insert into friendships(user_id,friend_id,status) select w,v,'accepted' where not exists(select 1 from friendships f where (f.user_id=w and f.friend_id=v) or (f.user_id=v and f.friend_id=w));
   perform lab.act(w); j:=send_wallet_diamond_transfer(v,1+(random()*50)::int,null,'gift-rand-'||lpad(i::text,8,'0')); perform lab.t('gift '||coalesce(j->>'success','?')); perform lab.check(v,'gift received'); end if;
 elsif r<0.43 then what:='dispute'; select pack into pk from lab.model m where m.u=w and left_>0 order by random() limit 1; if pk is not null then update diamond_purchase_lots set frozen_at=case when frozen_at is null then now() end where purchase_id=pk; update lab.model set frozen=not frozen where pack=pk; end if;
 elsif r<0.47 then what:='card refund'; select * into x from lab.card c where c.u=w and c.back<c.total order by random() limit 1;
  if found then n:=case when random()<0.4 then x.back+1+((x.total-x.back-1)*random())::bigint else x.total end; rew:=(select coalesce(sum(amount),0) from diamond_debts where purchase_id=x.pack and settled_at is null);
   j:=fn_diamond_purchase_refund(x.pack,x.total::int,n::int); if j->>'success'<>'true' then raise exception 'card refund %',j; end if;
   rew:=(select coalesce(sum(amount),0) from diamond_debts where purchase_id=x.pack and settled_at is null)-rew; n:=n-x.back; update lab.card set back=back+n where pack=x.pack;
   -- what the pack still has pays first. Then the other packs, then rewards. What nobody has is a debt.
   select least(left_,n) into pur from lab.model where pack=x.pack; update lab.model set left_=left_-pur where pack=x.pack; n:=n-pur-rew;
   for s in select (e->>'p')::uuid p,(e->>'n')::bigint n from jsonb_array_elements(lab.mclip(w)) e loop insert into lab.mcover(u,pack,kind,by_pack,amt) values(w,x.pack,'pack',s.p,s.n); n:=n-s.n; end loop;
   insert into lab.mcover(u,pack,kind,amt) select w,x.pack,y.k1,y.a1 from (values('reward',n),('debt',rew)) y(k1,a1) where a1>0; if n<0 then raise exception 'card refund took % too many',-n; end if;
   perform lab.t('card refund, its Diamonds '||case when pur>0 then 'there' else 'gone' end); if rew>0 then perform lab.t('card refund left a debt'); end if; end if;
 elsif r<0.51 then what:='arena seat'; n:=1+(random()*least(d-1,400))::int; if not exists(select 1 from lab.seat where u=w) and not exists(select 1 from diamond_debts where user_id=w and settled_at is null)
   and d-(select coalesce(sum(left_),0) from lab.model where u=w and frozen)>=n then pk:=lab.live(lab.sit(w,n,'seat'||i)); insert into lab.seat values(pk,w,lab.mtake(w,n)); perform lab.t('arena seat taken'); end if;
 elsif r<0.57 then what:='arena release'; select * into x from lab.seat where u=w; if found then
  -- A top-up, then a hand against somebody else who is seated, then the chair is left.
  n:=1+(random()*300)::int; if random()<0.3 and not exists(select 1 from diamond_debts where user_id=w and settled_at is null) and d-(select coalesce(sum(left_),0) from lab.model where u=w and frozen)>=n then
   perform lab.topup(x.id,n); select coalesce(jsonb_object_agg(k2,v2),'{}') into o from (select key k2,sum(value::bigint) v2 from (select * from jsonb_each_text(x.used) union all select * from jsonb_each_text(lab.mtake(w,n))) y group by key) z; x.used:=o; update lab.seat set used=o where id=x.id; perform lab.t('arena top-up'); end if;
  select * into s from lab.seat where u<>w order by random() limit 1;
  if found then if random()<0.5 then perform lab.mlose(x.id,s.id); else perform lab.mlose(s.id,x.id); end if; select * into x from lab.seat where id=x.id; end if;
  perform lab.stand(x.id); for s in select key::uuid p,value::bigint n from jsonb_each_text(x.used) loop perform lab.mhome(s.p,s.n); end loop; delete from lab.seat where id=x.id; perform lab.t('arena seat left'); end if;
 else what:='spin';
  n:=2*(1+(random()*least((d-2)/2,1200))::int); if n>d then n:=n-2; end if; if n<2 then return; end if;
  perform lab.mspin(w,n);
 end if;
 perform lab.t(what); perform lab.check(w,what||' '||i);
 set constraints all immediate; set constraints all deferred;
end $$;

create or replace function lab.safe(i int) returns void language plpgsql as $$ declare m text; begin perform lab.step(i);
exception when others then get stacked diagnostics m=message_text; if m='These Chips Are Reserved For Open Game Rounds' then perform set_config('role','postgres',true); perform lab.t('host short of cover, undone whole'); else raise; end if; end $$;

-- A Plinko game of 300 purchased and 700 reward Diamonds, four drops of 250, every one paid by the store named:
-- the playing club's bank, the union's, or neither, so the platform issues it. A drop pays at least its stake, so
-- each one owes at least 1.75 promo chips and has a grant of its own. Under 1 chip they share the grant of the day.
create or replace function lab.paidby(w uuid,payer text) returns text language plpgsql as $$ declare a uuid; g jsonb; got text; begin
 perform lab.fund(1e6,0,0); perform lab.reward(w,700); perform lab.buy(w,300);
 g:=lab.spin(w,1000,1); a:=(g#>>'{bonus,id}')::uuid; if a is null then raise exception 'no Plinko award: %',g; end if;
 -- Starting the game drops the first ball.
 perform lab.fund(0,case payer when 'bank' then 1e6 else 0 end,case payer when 'union' then 1e6 else 0 end);
 g:=lab.play(a,250,true); if g->>'ok'<>'true' then raise exception 'plinko %',g; end if;
 for i in 1..3 loop perform lab.act(null); perform lab.fund(0,case payer when 'bank' then 1e6 else 0 end,case payer when 'union' then 1e6 else 0 end);
  perform lab.act(w); set local role authenticated; g:=fn_wheel_plinko_release(a,lab.rid(),false); reset role; if g->>'ok'<>'true' then raise exception 'drop %: %',i,g; end if; end loop;
 if g->>'complete'<>'true' then raise exception 'not four drops: %',g; end if; set constraints all immediate;
 select string_agg(k||' '||n,', ' order by k) into got from (select split_part(l.idempotency_key,':',4) k,count(*) n from chip_ledger l join ca_promo_play_through_grants p on p.source_ref='chip_ledger:'||l.id
  where l.idempotency_key like 'plinko-drop:'||a||':%' group by 1) x;
 return got; end $$;
