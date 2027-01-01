#!/usr/bin/env node
/**
 * One pack bonus, decided by the server: the real migration on a disposable local PostgreSQL, over the
 * production settlement, refund, dispute and app store bodies. PGUSER, PGPORT and PGHOST (loopback or
 * a Unix socket) select the scratch cluster. No production URL, password or member identifier is accepted.
 */
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {Client} from 'pg';

const host=process.env.PGHOST || '127.0.0.1';
assert.ok(['127.0.0.1','::1','localhost'].includes(host) || host.startsWith('/'),'Local Cluster Required');
const slurp=path=>readFile(new URL('../../'+path,import.meta.url),'utf8');
const migrationFile=name=>slurp('supabase/migrations/'+name+'.sql');
const admin=new Client({host,database:'postgres'});
const db='test_pack_bonus_'+randomUUID().replaceAll('-','');
const connections=[];
const connect=async()=>{const c=new Client({host,database:db});await c.connect();connections.push(c);
 await c.query(`SELECT set_config('request.jwt.claims','{"role":"service_role"}',false),set_config('request.jwt.claim.sub','',false)`);return c;};
await admin.connect();
try {
 await admin.query('CREATE DATABASE '+db);
 const root=await connect();
 const one=async(sql,args=[],c=root)=>(await c.query(sql,args)).rows[0];

 // ── The database as it is when this migration installs ──
 let schema=await slurp('scripts/ci/fixtures/member-daily-rewards/schema.sql');
 for(const role of ['anon','authenticated','service_role'])
  if((await one('SELECT exists(SELECT FROM pg_roles WHERE rolname=$1) found',[role])).found) schema=schema.replace('CREATE ROLE '+role+';','');
 await root.query(schema);
 const desk=await migrationFile('20260930131500_every_diamond_staff_door_needs_a_live_session');
 await root.query(desk.match(/CREATE OR REPLACE FUNCTION public\.fn_ca_diamond_adjustment_settle\([\s\S]*?END \$function\$;/)[0]);
 await root.query(await slurp('scripts/ci/fixtures/member-daily-rewards/issuers.sql'));
 for(const file of ['20261205234210_member_daily_rewards_share_one_journal','20261206064019_suppress_arena_check_in_entry_prompt',
  '20261207235143_preserve_verified_daily_mission_progress']) await root.query(await migrationFile(file));
 await root.query(await slurp('scripts/ci/fixtures/member-daily-rewards/live-20261222.sql'));
 await root.query(await migrationFile('20261223045500_daily_member_rewards_pay_a_weekly_check_in_ladder'));
 await root.query(await slurp('scripts/ci/fixtures/diamond-activity-cap/live-20261223.sql'));
 await root.query(await migrationFile('20261223065439_one_activity_cap_covers_every_repeatable_diamond_reward'));
 await root.query(await slurp('scripts/ci/fixtures/diamond-pack-bonus/live-20261223.sql'));
 for(const [signature,md5] of [['fn_diamond_purchase_refund(uuid,integer,integer)','6479190df115aca3e095a71efb6d64d5'],
  ['fn_diamond_purchase_dispute(uuid,text,text,integer,timestamptz)','5c8fff2e9ba7b2e8961c9df345b921d1'],['fn_iap_settle_event(jsonb)','9cad271a4730cb9924c9e2be31f2e4da']])
  assert.equal((await one('SELECT md5(pg_get_functiondef($1::regprocedure)) h',['public.'+signature])).h,md5,'the fixture holds the production body of '+signature);

 const PACKS={micro:[100,1],small:[500,5],medium:[1000,10],standard:[2500,25],large:[5000,50],value:[10000,100],premium:[25000,250],whale:[50000,500]};
 const LADDER={micro:0,small:0,medium:0,standard:125,large:500,value:1000,premium:2500,whale:5000};
 // A first purchase: doubled up to 2,500 extra, or its percentage when that is more ($250 and up here).
 const FIRST={micro:100,small:500,medium:1000,standard:2500,large:2500,value:2500,premium:2500,whale:5000};
 const DOUBLED=key=>!['premium','whale'].includes(key);
 const person=async({vip=false,bought=false}={})=>{
  const id=randomUUID();
  await root.query(`INSERT INTO public.profiles(id,is_vip,vip_tier,vip_expires_at) VALUES($1,$2,CASE WHEN $2 THEN 'monthly' END,CASE WHEN $2 THEN now()+interval '20 days' END)`,[id,vip]);
  await root.query('INSERT INTO auth.users(id) VALUES($1)',[id]);
  if(bought) await root.query("INSERT INTO public.diamond_purchases(user_id,package_name,diamonds_amount,price_usd,status,completed_at) VALUES($1,'Micro',100,1,'completed',now()-interval '40 days')",[id]);
  return id;
 };
 const open=async(user,cart,{bonus=null,snapshot=true}={})=>{
  const lines=Object.entries(cart),sum=pick=>lines.reduce((n,[key,q])=>n+pick(key)*q,0);
  return (await one(`INSERT INTO public.diamond_purchases(user_id,package_name,diamonds_amount,bonus_diamonds,price_usd,metadata) VALUES($1,$2,$3,$4,$5,$6) RETURNING id`,
   [user,lines.map(([key,q])=>key[0].toUpperCase()+key.slice(1)+(q>1?' x'+q:'')).join(', '),sum(k=>PACKS[k][0]),bonus ?? sum(k=>LADDER[k]),sum(k=>PACKS[k][1]),
    snapshot?{cart_snapshot:lines.map(([id,quantity])=>({kind:'diamonds',id,quantity}))}:{}])).id;
 };
 const freeze=async(p,user,c=root)=>(await one('SELECT public.fn_diamond_pack_freeze($1,$2) r',[p,user],c)).r;
 const settle=async(p,c=root)=>(await one('SELECT public.settle_diamond_card_purchase_atomic($1,$2,$3) r',[p,'cs_live_'+p,'pi_'+p],c)).r;
 const refund=async(p,charge,back)=>(await one('SELECT public.fn_diamond_purchase_refund($1,$2,$3) r',[p,charge,back])).r;
 const row=async p=>one('SELECT * FROM public.diamond_purchases WHERE id=$1',[p]);
 const balance=async id=>(await one('SELECT diamonds::int n FROM public.profiles WHERE id=$1',[id])).n;
 const credited=async p=>(await one("SELECT coalesce(sum(amount),0)::int n FROM public.diamond_transactions WHERE reference_id=$1::text AND transaction_type='purchase'",[p])).n;
 const lot=async p=>one('SELECT issued,refunded,frozen_at IS NOT NULL frozen FROM public.diamond_purchase_lots WHERE purchase_id=$1',[p]);

 // The defect, before the migration: a paid cart of two packs is refused.
 const early=await person({bought:true}),cartBefore=await open(early,{medium:2},{bonus:0});
 assert.deepEqual([(await settle(cartBefore)).error,await balance(early)],['settlement_refused',0]);
 // A checkout already open when the migration installs, at the number it was shown.
 const waiting=await person({bought:true}),openBefore=await open(waiting,{value:1},{bonus:500});

 const migration=await migrationFile('20261223112304_a_diamond_pack_pays_one_bonus_decided_by_the_server');
 await root.query(migration);
 const proofs=[...migration.matchAll(/^-- @live-proof: (.+)$/gm)].map(m=>m[1]);
 assert.equal(proofs.length,5);
 for(const expression of proofs) assert.equal((await one('SELECT ('+expression+') passed')).passed,true,expression);
 for(const role of ['anon','authenticated','service_role']) {
  const {rows}=await root.query(`SELECT p.oid::regprocedure::text f FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
   WHERE n.nspname='smarter_private' AND starts_with(p.proname,'diamond_pack') AND has_function_privilege($1,p.oid,'EXECUTE')`,[role]);
  assert.deepEqual(rows,[],role+' can execute no part of the rules');
 }
 assert.equal((await settle(cartBefore)).success,true,'the refused cart settles on the next delivery');
 assert.equal(await balance(early),2000+100);
 assert.equal((await settle(openBefore)).success,true);assert.equal((await row(openBefore)).bonus_diamonds,1000,'never less than it was shown');

 // ── Every pack, for each kind of buyer: what is offered is what is frozen is what is credited ──
 const offers=async id=>(await one('SELECT public.fn_diamond_pack_offers($1) r',[id])).r;
 for(const [who,expected,kind] of [
  [{bought:true},LADDER,null],
  [{bought:true,vip:true},Object.fromEntries(Object.entries(PACKS).map(([k,[d]])=>[k,d/10])),'vip'],
  [{},FIRST,'first_purchase'],
  [{vip:true},FIRST,'first_purchase']])
  for(const key of Object.keys(PACKS)) {
   const id=await person(who),p=await open(id,{[key]:1}),label=JSON.stringify(who)+' '+key;
   assert.equal((await offers(id)).packages[key].bonus,expected[key],label);
   assert.equal((await freeze(p,id)).bonus,expected[key],label);
   assert.equal((await settle(p)).success,true,label);
   const r=await row(p);
   assert.deepEqual([r.status,r.bonus_diamonds,r.metadata.pack_bonus.kind],['completed',expected[key],
    kind==='first_purchase' && !DOUBLED(key) ? (who.vip?'vip':'ladder') : kind ?? (expected[key]?'ladder':'none')],label);
   assert.equal(await credited(p),PACKS[key][0]+expected[key],label);assert.equal((await lot(p)).issued,PACKS[key][0]+expected[key],label);
   // The 100-diamond first purchase reward is its own line and is paid as well.
   assert.equal(await balance(id),PACKS[key][0]+expected[key]+100,label);
  }
 assert.deepEqual(Object.fromEntries(Object.entries((await offers(null)).packages).map(([k,v])=>[k,v.bonus])),LADDER,'a visitor sees the ladder');

 // ── A cart: by the price of each pack, not by the total ──
 {
  const id=await person({bought:true}),p=await open(id,{medium:3,standard:2});await freeze(p,id);await settle(p);
  assert.deepEqual([(await row(p)).bonus_diamonds,await credited(p)],[250,8250]);
  const fresh=await person(),f=await open(fresh,{medium:3,standard:2});await freeze(f,fresh);await settle(f);
  assert.equal(await credited(f),10500,'a first cart gets one double, 2,500 at most');
  const big=await person(),b=await open(big,{whale:10,value:1});await freeze(b,big);await settle(b);
  assert.equal((await row(b)).bonus_diamonds,51000,'the percentage when it is more');
  const after=await open(big,{medium:1});assert.equal((await freeze(after,big)).bonus,0,'and the first purchase is used all the same');
 }

 // ── Replay, and the second purchase ──
 {
  const id=await person(),p=await open(id,{medium:1});await freeze(p,id);await settle(p);
  for(let i=0;i<3;i++) assert.equal((await settle(p)).duplicate,true);
  assert.equal(await balance(id),2100);
  const next=await open(id,{medium:1});assert.equal((await freeze(next,id)).kind,'none');await settle(next);
  assert.equal(await balance(id),3100);
  assert.equal((await freeze(p,id)).error,'purchase_not_pending','a settled purchase is never quoted again');
  assert.equal((await freeze(await open(id,{medium:1}),await person())).error,'purchase_not_pending','nobody quotes for somebody else');
 }

 // ── VIP is frozen with the quote, both ways ──
 {
  const id=await person({bought:true,vip:true}),p=await open(id,{medium:1});await freeze(p,id);
  await root.query("UPDATE public.profiles SET is_vip=false,vip_expires_at=now()-interval '1 day' WHERE id=$1",[id]);
  await settle(p);assert.equal(await credited(p),1100);
  const q=await open(id,{medium:1});await freeze(q,id);
  await root.query("UPDATE public.profiles SET is_vip=true,vip_tier='monthly',vip_expires_at=now()+interval '1 day' WHERE id=$1",[id]);
  assert.equal((await freeze(q,id)).bonus,100,'handing an open checkout back quotes it again');
  await settle(q);assert.equal(await credited(q),1100);
 }

 // ── The same purchase delivered eight times at once, and eight first purchases at once ──
 {
  const clients=[];for(let i=0;i<8;i++) clients.push(await connect());
  const id=await person(),p=await open(id,{large:1});await freeze(p,id);
  const same=await Promise.all(clients.map(c=>settle(p,c)));
  assert.equal(same.filter(r=>r.duplicate===false).length,1);assert.equal(await balance(id),7600);
  const many=await person({vip:true}),all=[];
  for(let i=0;i<8;i++) {const x=await open(many,{medium:1});assert.equal((await freeze(x,many)).kind,'first_purchase');all.push(x);}
  const results=await Promise.all(all.map((x,i)=>settle(x,clients[i])));
  assert.ok(results.every(r=>r.success===true));
  const rows=await Promise.all(all.map(row));
  assert.equal(rows.filter(r=>r.metadata.pack_bonus.kind==='first_purchase').length,1);
  assert.equal(rows.filter(r=>r.metadata.pack_bonus.kind==='vip' && r.metadata.pack_bonus.double_already_used && r.bonus_diamonds===100).length,7);
  assert.equal(await balance(many),2000+7*1100+100);
  await assert.rejects(()=>root.query('INSERT INTO smarter_private.diamond_first_pack_doubles(user_id,purchase_id,bonus) VALUES($1,$2,1)',[many,randomUUID()]),/duplicate key/);
  assert.equal((await one('SELECT count(*)::int n FROM smarter_private.diamond_first_pack_doubles WHERE user_id=$1',[many])).n,1);
 }

 // ── Refund: whole, in parts, after spending, and before settlement ──
 {
  const id=await person(),p=await open(id,{medium:1});await freeze(p,id);await settle(p);
  assert.equal((await refund(p,1000,1000)).refunded_diamonds,2000);
  assert.equal(await balance(id),100,'base and double are taken back; the first purchase reward is not part of the pack');
  assert.equal((await refund(p,1000,1000)).refunded_diamonds,2000);assert.equal(await balance(id),100);
  assert.equal((await lot(p)).refunded,2000);assert.equal((await settle(p)).success,false);
  const again=await open(id,{medium:1});assert.equal((await freeze(again,id)).kind,'none','a refund does not give the double back');

  const vip=await person({bought:true,vip:true}),v=await open(vip,{large:1});await freeze(v,vip);await settle(v);
  await refund(v,5000,2500);assert.equal(await balance(vip),2750+100);await refund(v,5000,5000);assert.equal(await balance(vip),100);

  const spent=await person(),s=await open(spent,{medium:1});await freeze(s,spent);await settle(s);
  await root.query('UPDATE public.profiles SET diamonds=300,diamond_balance=300 WHERE id=$1',[spent]);
  const back=await refund(s,1000,1000);assert.deepEqual([back.balance_applied,back.chargeback_debt_amount,await balance(spent)],[300,1700,0]);

  const never=await person(),n=await open(never,{medium:1});await freeze(n,never);await refund(n,1000,1000);
  assert.equal((await settle(n)).terminal_refund,true);assert.equal(await balance(never),0);
  const real=await open(never,{medium:1});assert.equal((await freeze(real,never)).kind,'first_purchase','nothing was credited, so nothing was used');
 }

 // ── Dispute ──
 {
  const dispute=async(p,event,cents)=>(await one('SELECT public.fn_diamond_purchase_dispute($1,$2,$3,$4) r',[p,'dp_'+p,event,cents])).r;
  const id=await person(),p=await open(id,{large:1});await freeze(p,id);await settle(p);
  await dispute(p,'charge.dispute.created',5000);assert.equal((await lot(p)).frozen,true);
  const taken=await dispute(p,'charge.dispute.funds_withdrawn',5000);
  assert.equal(taken.reversal.refunded_diamonds,7500);assert.equal(await balance(id),100);
  assert.equal((await dispute(p,'charge.dispute.funds_withdrawn',5000)).duplicate,true);assert.equal(await balance(id),100);
  assert.equal((await dispute(p,'charge.dispute.closed:lost',5000)).reversal_stands,true);
 }

 // ── App store purchases settle through the same function ──
 {
  const event=async(user,key,txn)=>(await one('SELECT public.fn_iap_settle_event($1) r',[{id:'evt_'+txn,type:'NON_RENEWING_PURCHASE',app_user_id:user,
   product_id:'poker.smarter.clubarena.diamonds.'+key,transaction_id:txn,store:'APP_STORE',environment:'PRODUCTION',price:PACKS[key][1]}])).r;
  const id=await person({vip:true});
  assert.equal((await event(id,'medium','t1'+id)).success,true);assert.equal(await balance(id),2100);
  assert.equal((await event(id,'medium','t1'+id)).duplicate,true);
  await event(id,'medium','t2'+id);assert.equal(await balance(id),3200);
  const card=await open(id,{medium:1});assert.equal((await freeze(card,id)).kind,'vip','the double was used in the app');
 }

 // ── A row that disagrees with the package table or with its own quote is still refused ──
 {
  const id=await person({bought:true}),tampered=async change=>{const p=await open(id,{medium:1});await freeze(p,id);await root.query('UPDATE public.diamond_purchases SET '+change+' WHERE id=$1',[p]);return settle(p);};
  for(const change of ['bonus_diamonds=9000','diamonds_amount=9000','price_usd=1',`metadata=metadata||'{"cart_snapshot":[{"id":"nothing","quantity":1}]}'`,
   `metadata=metadata||'{"cart_snapshot":[{"id":"medium","quantity":-1}]}'`])
   assert.equal((await tampered(change)).refused_by,'DR8:purchase_price_disagrees_with_package',change);
  assert.equal((await settle(await open(id,{medium:1},{bonus:9000}))).error,'settlement_refused','an unquoted row cannot name its own bonus');
  assert.equal(await balance(id),0);
  // A refused first purchase credits nothing and uses nothing.
  const fresh=await person(),held=await open(fresh,{medium:1});await freeze(held,fresh);
  await root.query('UPDATE public.diamond_purchases SET price_usd=1 WHERE id=$1',[held]);
  assert.equal((await settle(held)).error,'settlement_refused');assert.equal((await offers(fresh)).first_purchase,true);
  assert.equal((await settle(await open(id,{medium:1},{snapshot:false}))).success,true,'a row with no cart is the pack it is named after');
 }

 // ── The rules: a version is never edited, and an open checkout keeps the one it was quoted under ──
 {
  const id=await person({bought:true}),p=await open(id,{large:1});await freeze(p,id);
  await assert.rejects(()=>root.query('UPDATE smarter_private.diamond_pack_bonus_terms SET vip_percent=50'),/Never Rewritten/);
  await assert.rejects(()=>root.query('DELETE FROM smarter_private.diamond_pack_bonus_terms'),/Never Rewritten/);
  await root.query("UPDATE public.diamond_packages SET bonus_diamonds=4000 WHERE package_key='micro'");
  assert.equal((await one("SELECT bonus_diamonds n FROM public.diamond_packages WHERE package_key='micro'")).n,0,'a bonus cannot be typed in');
  await root.query("INSERT INTO smarter_private.diamond_pack_bonus_terms VALUES (2,25,2,50,4,4,0,2500,'test')");
  assert.equal((await one("SELECT bonus_diamonds n FROM public.diamond_packages WHERE package_key='large'")).n,200);
  await settle(p);assert.equal((await row(p)).bonus_diamonds,500);
  const later=await person(),q=await open(later,{large:1},{bonus:200});assert.equal((await freeze(q,later)).bonus,200,'a double set to zero is no double');
  assert.equal((await offers(later)).packages.large.first_purchase,false,'and is not offered');
 }
 // ── A VIP checkout never settles as a Diamond purchase (owner, 2026-12-31: VIP Diamonds are restricted) ──
 {
  const id=await person({bought:true,vip:true}),lots=async()=>(await one('SELECT count(*)::int n FROM public.diamond_purchase_lots WHERE user_id=$1',[id])).n;
  assert.equal((await settle(randomUUID())).error,'purchase_not_found','a VIP checkout has no Diamond purchase');
  const vipRow=async(name,diamonds,price,metadata={})=>(await one('INSERT INTO public.diamond_purchases(user_id,package_name,diamonds_amount,price_usd,metadata) VALUES($1,$2,$3,$4,$5) RETURNING id',[id,name,diamonds,price,metadata])).id;
  for(const purchase of [await vipRow('VIP Monthly',500,1),await vipRow('VIP Monthly',500,20),await vipRow('vip-monthly',0,20),
   await vipRow('VIP Monthly',500,20,{cart_snapshot:[{kind:'vip',id:'vip-monthly',quantity:1}]})])
   assert.equal((await settle(purchase)).refused_by,'DR8:purchase_price_disagrees_with_package','VIP is not a Diamond pack');
  await root.query('ALTER TABLE public.vip_subscriptions ADD COLUMN plan text,ADD COLUMN tier text,ADD COLUMN price_usd numeric,ADD COLUMN current_period_start timestamptz,ADD COLUMN current_period_end timestamptz,ADD COLUMN cancel_at_period_end boolean,ADD COLUMN canceled_at timestamptz,ADD COLUMN updated_at timestamptz');
  await root.query("INSERT INTO public.iap_products(product_id,kind,vip_tier,price_usd) VALUES('test.vip.monthly','vip','monthly',19.99)");
  for(const type of ['INITIAL_PURCHASE','RENEWAL']) {
   const r=(await one('SELECT public.fn_iap_settle_event($1) r',[{id:'evt_vip_'+type,type,app_user_id:id,product_id:'test.vip.monthly',transaction_id:'vip_'+type,original_transaction_id:'vip_first',store:'APP_STORE',environment:'PRODUCTION',price:19.99}])).r;
   assert.deepEqual([r.success,r.kind],[true,'vip'],type);
  }
  assert.deepEqual([await lots(),await balance(id)],[0,0],'and no VIP payment leaves a purchase lot');
 }
 console.log('PASS PostgreSQL: every pack for four kinds of buyer, carts, replay, VIP frozen both ways, eight settlements at once, one double per person, refund whole, partial, spent and before settlement, dispute, app store, tampered rows, VIP payments never a purchase, versioned rules');
} finally {
 for(const c of connections) await c.end().catch(()=>{});
 await admin.query('DROP DATABASE IF EXISTS '+db+' WITH (FORCE)');await admin.end();
}
