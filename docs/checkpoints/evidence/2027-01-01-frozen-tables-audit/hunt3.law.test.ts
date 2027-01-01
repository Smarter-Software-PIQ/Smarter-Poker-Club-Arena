import { readFileSync } from 'node:fs';
import { it } from 'vitest';
import { PromoStory } from './helpers/promoStory';
const fx = (n: string) => readFileSync('tests/fixtures/diamond-prize-splits/' + n, 'utf8');
const seeds = (process.env.SEEDS ?? '1,2,3').split(',').map(Number);
it('hunt', () => {
  const s = PromoStory.empty();
  try {
    for (const f of ['production-2026-12-31.sql', 'world.sql', 'play.sql']) s.play(fx(f));
    s.migrate('_chips_follow_the_diamonds_that_paid_for_them.sql');
    const rnd = fx('random.sql');
    const spinTake = "  o:=lab.mtake(w,n); pur:=lab.msum(o); rew:=n-pur; c0:=lab.chips(w); p0:=lab.promo(w);";
    if (rnd.split(spinTake).length !== 2) throw new Error('spin line');
    s.play(rnd.replace(spinTake, `  o:=lab.mtake(w,n); pur:=lab.msum(o); rew:=n-pur; c0:=lab.chips(w); p0:=lab.promo(w);
  -- The entry leaves the wallet before anything is won, so Diamonds in dispute that paid for it are gone by then.
  for s in select m.pack,m.left_ from lab.model m where m.u=w and m.frozen and m.left_>0 order by m.seq loop
   den:=least(s.left_,greatest((select coalesce(sum(left_),0) from lab.model where u=w)-(d-n),0)); update lab.model set left_=left_-den where pack=s.pack; end loop;`));
    // every pack, frozen or not, is compared after every step
    s.play(`create table if not exists ca_diamond_house(id int primary key, balance numeric, updated_at timestamptz);
      create table lab.tr(n bigserial, pack uuid, x text);
      create function lab.trl() returns trigger language plpgsql as $$ begin insert into lab.tr(pack,x) values(new.purchase_id, format('S i%s c%s r%s a%s%s', new.issued,new.consumed,new.refunded,new.arena_reserved,case when new.frozen_at is null then '' else 'F' end)); return null; end $$;
      create trigger trl after insert or update on diamond_purchase_lots for each row execute function lab.trl();
      create function lab.trc() returns trigger language plpgsql as $$ begin insert into lab.tr(pack,x) select l.purchase_id, format('cover%s %s by %s %s/%s', new.id, left(tg_op,1), coalesce(left((select purchase_id from diamond_purchase_lots where id=new.by_lot)::text,4),new.paid_by), new.returned, new.amount) from diamond_purchase_lots l where l.id=new.lot_id; return null; end $$;
      create trigger trc after insert or update on diamond_lot_covers for each row execute function lab.trc();
      create function lab.trm() returns trigger language plpgsql as $$ begin insert into lab.tr(pack,x) values(new.pack, format('M left %s', new.left_)); return null; end $$;
      create trigger trm after insert or update on lab.model for each row execute function lab.trm();
      create function lab.trk() returns trigger language plpgsql as $$ begin insert into lab.tr(pack,x) values(new.pack, format('Mc%s %s by %s open %s', new.id, left(tg_op,1), coalesce(left(new.by_pack::text,4),new.kind), new.amt)); return null; end $$;
      create trigger trk after insert or update on lab.mcover for each row execute function lab.trk();
      create function lab.trp() returns trigger language plpgsql as $$ begin insert into lab.tr(pack,x) values(new.id, format('RD %s', new.refunded_diamonds)); return null; end $$;
      create trigger trp after update of refunded_diamonds on diamond_purchases for each row execute function lab.trp();`);
    s.play(`create table lab.log(n bigserial, i int, u uuid, what text, d bigint);
      create or replace function lab.packs(p uuid) returns text language sql as $$select string_agg(format('%s%s model %s server %s', left(m.pack::text,4), case when m.frozen then 'F' else '' end, m.left_, greatest(l.issued-l.consumed-l.refunded-l.arena_reserved,0)), '; ' order by m.seq) from lab.model m join diamond_purchase_lots l on l.purchase_id=m.pack where m.u=p and (m.left_>0 or greatest(l.issued-l.consumed-l.refunded-l.arena_reserved,0)>0)$$;
      create or replace function lab.check(p uuid,what text) returns void language plpgsql as $$ declare a bigint; b bigint; bad text; begin
       perform lab.msettle(p); insert into lab.log(u,what,d) values(p,what,lab.dia(p)); insert into lab.tr(pack,x) select pack,'== '||what from lab.model where u=p;
       select string_agg(format('%s%s model %s server %s', left(m.pack::text,4), case when m.frozen then 'F' else '' end, m.left_, greatest(l.issued-l.consumed-l.refunded-l.arena_reserved,0)), '; ') into bad from lab.model m join diamond_purchase_lots l on l.purchase_id=m.pack where m.u=p and m.left_<>greatest(l.issued-l.consumed-l.refunded-l.arena_reserved,0);
       select coalesce(sum(left_) filter(where not frozen),0) into a from lab.model where u=p; b:=fn_ca_purchased_diamonds(p);
       if bad is not null or a<>b then raise exception 'DIFF after %: % || %', what, bad, (select string_agg(y, ' #### ') from (select left(m.pack::text,4)||': '||(select string_agg(t.x, ' > ' order by t.n) from lab.tr t where t.pack=m.pack) y from lab.model m join diamond_purchase_lots l on l.purchase_id=m.pack where m.u=p and m.left_<>greatest(l.issued-l.consumed-l.refunded-l.arena_reserved,0)) q); end if;
       if lab.lots(p)>lab.dia(p) then raise exception 'after %: lots over balance',what; end if; end $$;`);
    for (const seed of seeds) {
      let at = 0;
      for (let batch = 0; batch < 12; batch++) {
        try {
          s.play(`set client_min_messages=error; select setseed(${((seed * 13 + batch * 7) % 97) / 100}); ${Array.from({ length: 200 }, (_, k) => `select lab.safe(${seed * 100000 + batch * 200 + k});`).join('\n')}`);
          at = batch + 1;
        } catch (e) { console.log('SEED', seed, 'batch', batch, (((e as Error).message.match(/ERROR:[^\n]*/) ?? ['?'])[0]).slice(0, 9000)); break; }
      }
      console.log('SEED', seed, 'clean batches', at, s.play(`select n from lab.tally where k='spin'`));
      if (at < 12) break;
    }
  } finally { s.stop(); }
}, 3_000_000);
