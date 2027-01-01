-- Every kind of Diamond movement in random order, against an independent model of what is purchased.
-- lab.step raises at the first step where a figure differs.
\set VERBOSITY terse
set client_min_messages=error;
create table if not exists lab.model(u uuid, pack uuid, seq bigserial, left_ bigint, frozen boolean default false, primary key(pack));
create table if not exists lab.entry(ref text primary key,u uuid,amount bigint,used jsonb,back bigint default 0,backp bigint default 0,owed jsonb);
create table if not exists lab.tally(k text primary key,n bigint default 0);
create or replace function lab.t(x text) returns void language sql as $$insert into lab.tally values(x,1) on conflict(k) do update set n=lab.tally.n+1$$;
create or replace function lab.mtake(p uuid,n bigint) returns jsonb language plpgsql as $$ declare m record; l bigint:=n; t bigint; o jsonb:='{}'; begin
 for m in select * from lab.model where u=p and not frozen and left_>0 order by seq loop exit when l<=0; t:=least(l,m.left_); update lab.model set left_=left_-t where pack=m.pack; o:=o||jsonb_build_object(m.pack::text,t); l:=l-t; end loop; return o; end $$;
create or replace function lab.msum(o jsonb) returns bigint language sql as $$select coalesce(sum(value::bigint),0)::bigint from jsonb_each_text(o)$$;
create or replace function lab.check(p uuid,what text) returns void language plpgsql as $$ declare a bigint; b bigint; bad text; begin
 b:=(select coalesce(sum(left_),0) from lab.model where u=p)-lab.dia(p); if b>0 then perform lab.t('disputed Diamonds spent'); for bad,a in select pack::text,least(left_,b) from lab.model where u=p and frozen and left_>0 order by seq loop exit when b<=0; a:=least(a,b); update lab.model set left_=left_-a where pack=bad::uuid; b:=b-a; end loop; end if;
 select coalesce(sum(left_) filter(where not frozen),0) into a from lab.model where u=p; b:=fn_ca_purchased_diamonds(p);
 if a<>b then raise exception 'after %: model purchased %, server %',what,a,b; end if;
 if lab.lots(p)>lab.dia(p) then raise exception 'after %: lots % over balance %',what,lab.lots(p),lab.dia(p); end if; end $$;
create or replace function lab.step(i int) returns void language plpgsql as $$
declare w uuid:=lab.u(10+(random()*9)::int); r float:=random(); d bigint; n bigint; j jsonb; a uuid; g jsonb; o jsonb; k text; pk uuid; c0 numeric; p0 numeric; s record; x record; rew bigint; pur bigint; prize numeric; den bigint; v uuid; what text;
begin
 perform lab.act(null);
 if i%7=0 then perform lab.fund((random()*40)::int,(random()*40)::int,(random()*40)::int); elsif i%3=0 then perform lab.fund(1e6,0,0); end if;
 d:=lab.dia(w);
 if random()<0.45 then r:=1; end if;
 if d<200 then r:=random()*0.2; end if;
 if r<0.10 then what:='reward'; perform lab.reward(w,1+(random()*1500)::int,(array['vip_daily','vip_stipend','adjustment','referral'])[1+(random()*3)::int],'r'||i);
  -- a multiplier or a cap never matters to the model: everything here is a reward
 elsif r<0.20 then what:='buy'; pk:=gen_random_uuid(); n:=1+(random()*1500)::int; perform lab.buy(w,n::int,pk); insert into lab.model(u,pack,left_) values(w,pk,n);
 elsif r<0.24 then what:='spend'; n:=1+(random()*least(d-1,300))::int; perform lab.stake(w,n::int,'throwable','s'||i); perform lab.mtake(w,n);
 elsif r<0.30 then what:='stake'; n:=1+(random()*least(d-1,300))::int; perform lab.stake(w,n::int,'pvp_stake','pvp_stake_'||i||'_'||w); o:=lab.mtake(w,n); insert into lab.entry values('pvp_stake_'||i||'_'||w,w,n,o,0,0,o);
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
      update lab.model set left_=left_+den where pack=s.pack; update lab.entry set owed=owed||jsonb_build_object(s.pack::text,(owed->>s.pack::text)::bigint-den) where ref=x.ref; pur:=pur-den; end loop;
    end if; perform lab.t('returned'); end if; end if;
  what:='return';
 elsif r<0.39 then what:='convert'; j:=fn_micro_task_convert_diamonds(w,(array['chips_100','chips_500'])[1+(random())::int],gen_random_uuid()); perform lab.t('convert '||(j->>'success'));
 elsif r<0.42 then what:='gift'; v:=lab.u(10+(random()*9)::int); if v<>w then insert into friendships(user_id,friend_id,status) select w,v,'accepted' where not exists(select 1 from friendships f where (f.user_id=w and f.friend_id=v) or (f.user_id=v and f.friend_id=w));
   perform lab.act(w); j:=send_wallet_diamond_transfer(v,1+(random()*50)::int,null,'gift-rand-'||lpad(i::text,8,'0')); perform lab.t('gift '||coalesce(j->>'success','?')); perform lab.check(v,'gift received'); end if;
 elsif r<0.43 then what:='dispute'; select pack into pk from lab.model m where m.u=w and left_>0 order by random() limit 1; if pk is not null then update diamond_purchase_lots set frozen_at=case when frozen_at is null then now() end where purchase_id=pk; update lab.model set frozen=not frozen where pack=pk; end if;
 else what:='spin';
  n:=2*(1+(random()*least((d-2)/2,1200))::int); if n>d then n:=n-2; end if; if n<2 then return; end if;
  o:=lab.mtake(w,n); pur:=lab.msum(o); rew:=n-pur; c0:=lab.chips(w); p0:=lab.promo(w);
  j:=lab.spin(w,n); if j->>'ok'<>'true' then raise exception 'spin refused %',j->>'error'; end if;
  if (j->>'purchased_diamonds_used')::bigint<>pur then raise exception 'spin used % purchased, model %',j->>'purchased_diamonds_used',pur; end if;
  perform lab.t('spin '||case when pur=0 then 'reward' when rew=0 then 'purchased' else 'mixed' end);
  a:=(j#>>'{bonus,id}')::uuid;
  if a is not null then
   select game into k from wheel_bonus_awards where id=a; perform lab.t('game '||k);
   if k='plinko' then den:=(array[1,2,4,5,10,20,25,50,100,250,500])[1+(random()*10)::int]; n:=(select base_diamonds from wheel_bonus_awards where id=a); if n%den<>0 or n/den>100 then den:=n; end if;
    g:=lab.play(a,den,true); for z in 1..101 loop perform lab.act(w); set local role authenticated; g:=fn_wheel_plinko_release(a,gen_random_uuid(),random()<0.05); reset role; if g->>'ok'<>'true' then raise exception 'plinko %',g; end if; exit when g->>'complete'='true'; end loop;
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
 end if;
 perform lab.t(what); perform lab.check(w,what||' '||i);
 set constraints all immediate; set constraints all deferred;
end $$;

create or replace function lab.safe(i int) returns void language plpgsql as $$ declare m text; begin perform lab.step(i);
exception when others then get stacked diagnostics m=message_text; if m='These Chips Are Reserved For Open Game Rounds' then perform set_config('role','postgres',true); perform lab.t('host short of cover, undone whole'); else raise; end if; end $$;
