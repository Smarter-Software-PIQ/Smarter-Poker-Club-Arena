#!/usr/bin/env node
/**
 * The Reward Integrity report judges each payment by the terms in force on the date it was earned: the
 * real migration on a disposable local PostgreSQL, over the production body it replaces. The payments
 * it must accept are made by the installed reward functions. PGUSER, PGPORT and PGHOST (loopback or a
 * Unix socket) select the scratch cluster. No production URL, password or member identifier is accepted.
 */
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {Client} from 'pg';

const host=process.env.PGHOST || '127.0.0.1';
assert.ok(['127.0.0.1','::1','localhost'].includes(host) || host.startsWith('/'),'Local Cluster Required');
const slurp=path=>readFile(new URL('../../'+path,import.meta.url),'utf8');
const migration=name=>slurp('supabase/migrations/'+name+'.sql');
const admin=new Client({host,database:'postgres'});
const db='test_reward_report_'+randomUUID().replaceAll('-','');
const connections=[];
const connect=async()=>{const c=new Client({host,database:db});await c.connect();connections.push(c);return c;};
await admin.connect();
try {
 await admin.query('CREATE DATABASE '+db);
 const root=await connect();
 const one=async(sql,args=[])=>(await root.query(sql,args)).rows[0];

 // ── The database as it is when this migration installs ──
 let schema=await slurp('scripts/ci/fixtures/member-daily-rewards/schema.sql');
 for(const role of ['anon','authenticated','service_role'])
  if((await one('SELECT exists(SELECT FROM pg_roles WHERE rolname=$1) found',[role])).found) schema=schema.replace('CREATE ROLE '+role+';','');
 await root.query(schema);
 const desk=await migration('20260930131500_every_diamond_staff_door_needs_a_live_session');
 await root.query(desk.match(/CREATE OR REPLACE FUNCTION public\.fn_ca_diamond_adjustment_settle\([\s\S]*?END \$function\$;/)[0]);
 await root.query(await slurp('scripts/ci/fixtures/member-daily-rewards/issuers.sql'));
 for(const name of ['20261205234210_member_daily_rewards_share_one_journal','20261206064019_suppress_arena_check_in_entry_prompt',
  '20261207235143_preserve_verified_daily_mission_progress']) await root.query(await migration(name));
 await root.query(await slurp('scripts/ci/fixtures/member-daily-rewards/live-20261222.sql'));
 await root.query(await migration('20261223045500_daily_member_rewards_pay_a_weekly_check_in_ladder'));
 await root.query(await slurp('scripts/ci/fixtures/diamond-activity-cap/live-20261223.sql'));
 await root.query(await slurp('scripts/ci/fixtures/reward-integrity/native-classifiers.sql'));
 await root.query(`ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS username text;
  CREATE TABLE IF NOT EXISTS public.training_user_achievements(id uuid DEFAULT gen_random_uuid(),user_id uuid,achievement_id text,
   achievement_key text,progress numeric,target numeric,unlocked boolean,unlocked_at timestamptz)`);
 await root.query(await slurp('scripts/ci/fixtures/reward-integrity/preimage.sql'));
 const report=await migration('20261223131443_the_reward_report_judges_by_the_terms_in_force');
 await assert.rejects(()=>root.query(report),/Install 20261223045500 and 20261223065439 first/);
 await root.query('ROLLBACK');
 await root.query(await migration('20261223065439_one_activity_cap_covers_every_repeatable_diamond_reward'));
 await root.query("SELECT set_config('request.jwt.claims','{\"role\":\"service_role\"}',false),set_config('request.jwt.claim.sub','',false)");

 // The ladder is in force today and the programme's opening terms before it, as on 24 December.
 const day=(await one("SELECT ((now() AT TIME ZONE 'America/Chicago')::date)::text d")).d;
 await root.query(`ALTER TABLE smarter_private.daily_v1_rollout DISABLE TRIGGER daily_reward_scheduled_cutover; UPDATE smarter_private.daily_v1_rollout SET starts_on=current_date-40,mode='active'; ALTER TABLE smarter_private.daily_v1_rollout ENABLE TRIGGER daily_reward_scheduled_cutover;
  ALTER TABLE smarter_private.daily_v1_reward_terms DISABLE TRIGGER daily_reward_terms_are_versioned;
  UPDATE smarter_private.daily_v1_reward_terms SET effective_on='${day}' WHERE version=2; ALTER TABLE smarter_private.daily_v1_reward_terms ENABLE TRIGGER daily_reward_terms_are_versioned;`);

 const person=async({vip=false,tier=null}={})=>{
  const id=randomUUID();
  await root.query("INSERT INTO public.profiles(id,username,is_vip,vip_tier,vip_expires_at) VALUES($1::uuid,left($1::uuid::text,8),$2,$3,CASE WHEN $2 THEN now()+interval '20 days' END)",[id,vip,tier ?? (vip?'monthly':null)]);
  await root.query('INSERT INTO auth.users(id) VALUES($1)',[id]);
  return id;
 };
 const member=id=>root.query("INSERT INTO smarter_private.daily_v1_members VALUES($1,$2::date-40,0,0,0) ON CONFLICT DO NOTHING",[id,day]);
 const streak=async(id,n)=>{await member(id);await root.query(`INSERT INTO smarter_private.daily_v1_days(user_id,lane,reward_date,ordinal,items,diamonds)
  SELECT $1,'hub',$2::date-i,100-i,'{}',0 FROM generate_series(1,$3::int) i`,[id,day,n]);};
 const visit=async id=>{
  const c=await connect();
  await c.query('SELECT set_config($1,$2,false),set_config($3,$4,false)',['request.jwt.claims',JSON.stringify({role:'authenticated',sub:id}),'request.jwt.claim.sub',id]);
  await c.query('SET ROLE authenticated');
  return (await c.query("SELECT public.sp_daily_rewards_v1('hub','visit') s")).rows[0].s.receipt.diamonds;
 };
 // A finished mission on an earlier or the present date, written as the issuer writes it.
 let ordinal=200;
 const mission=async(id,back,amount,{vip=false,wallet=amount}={})=>{
  await member(id);
  await root.query("INSERT INTO smarter_private.daily_v1_answers(user_id,reward_date,objective,owner,source_ref) SELECT $1,$2::date-$3::int,n,'daily_v1','proof:'||n FROM generate_series(0,1) n ON CONFLICT DO NOTHING",[id,day,back]);
  await root.query("INSERT INTO smarter_private.daily_v1_days(user_id,lane,reward_date,ordinal,items,diamonds,funding_reason) VALUES($1,'missions',$2::date-$3::int,$4,ARRAY['mission-seal','mission-diamonds'],$5,'funded')",[id,day,back,ordinal++,amount]);
  await root.query(`INSERT INTO public.diamond_transactions(user_id,amount,type,transaction_type,reference_id,issuance_class,created_at,metadata)
   VALUES($1::uuid,$2::bigint,'daily_v1_mission','daily_v1_mission','challenge_claim:daily_v1_mission:'||$1::uuid||':'||($3::date-$4::int),'promotional',now()-$4::int*interval '1 day',jsonb_build_object('is_vip',$5::boolean,'awarded',$2::bigint))`,[id,wallet,day,back,vip]);
 };
 const read=async()=>(await one('SELECT smarter_private.reward_integrity_snapshot_at_v1(clock_timestamp(),NULL,NULL) r')).r;
 const check=(r,key)=>r.integrity.checks.find(c=>c.key===key);
 const counts=r=>['mission_receipts','checkin_receipts','monthly_caps'].map(key=>check(r,key).count);

 // ── Correct payments ──
 const free=await person(),vip=await person({vip:true}),old=await person(),both=await person();
 await streak(free,6);assert.equal(await visit(free),40,'a free day 7');
 await streak(vip,6);assert.equal(await visit(vip),80,'a VIP day 7');
 await mission(old,3,4);
 await visit(both);await mission(both,0,5);await mission(vip,0,10,{vip:true});
 // The closed December cases: one paid 4, one paid a wrong 5, two unpaid.
 const cases=[];
 for(let i=0;i<4;i++) {
  const id=await person();cases.push(id);await member(id);
  await root.query("INSERT INTO smarter_private.daily_v1_answers(user_id,reward_date,objective,owner,source_ref) SELECT $1,'2026-12-06',n,'daily_v1','case:'||n FROM generate_series(0,1) n",[id]);
  if(i<2) {
   await root.query("INSERT INTO smarter_private.daily_v1_days(user_id,lane,reward_date,ordinal,items,diamonds,funding_reason) VALUES($1,'missions','2026-12-06',1,ARRAY['mission-seal','mission-diamonds'],$2,'funded')",[id,4+i]);
   await root.query("INSERT INTO public.diamond_transactions(user_id,amount,type,transaction_type,reference_id,issuance_class,created_at,metadata) VALUES($1::uuid,$2::bigint,'daily_v1_mission','daily_v1_mission','challenge_claim:daily_v1_mission:'||$1::uuid||':2026-12-06','promotional','2026-12-06T20:00:00Z','{\"is_vip\":false}')",[id,4+i]);
  }
 }
 // The missions check looks back 30 dates, so the case paid 5 leaves it on 2027-01-06.
 const recent=(await one("SELECT ($1::date-30<='2026-12-06'::date)::int n",[day])).n;
 const closed=async()=>(await one("SELECT smarter_private.reward_integrity_snapshot_at_v1('2027-06-01T12:00:00Z',(SELECT array_agg(md5(g::text)) FROM generate_series(1,4) g),(SELECT array_agg(md5('Dec7-mission-recovery:'||u||':2026-12-06')) FROM unnest($1::uuid[]) u)) r",[cases])).r;
 const closedBefore=await closed();
 const before=await read();
 assert.equal(check(before,'mission_receipts').count,2+recent,'the defect: both correct missions of the new terms are reported as wrong, beside the one that is');
 assert.equal(check(before,'checkin_receipts'),undefined);

 await root.query(report);
 if(process.argv.includes('--post-image')) console.log((await one("SELECT md5(pg_get_functiondef('smarter_private.reward_integrity_snapshot_at_v1(timestamptz,text[],text[])'::regprocedure)) h")).h);
 for(const [,proof] of report.matchAll(/^-- @live-proof: (.+)$/gm)) assert.equal((await one('SELECT ('+proof+') ok')).ok,true,proof);
 let r=await read();
 assert.deepEqual(counts(r),[recent,0,0],'day 7 at 40, a VIP 80, an old 4 and both missions are right; the one flagged is the closed case paid 5');
 for(const key of ['checkin_receipts','monthly_caps']) assert.equal(check(r,key).status,'pass',key);
 assert.deepEqual(r.monthlyCap,{free:3000,vip:6000});
 // Nothing else in the report moved.
 const rest=x=>JSON.stringify({...x,generatedAt:0,monthlyCap:0,topEarners:x.topEarners.map(({cappedDiamonds,monthlyCap,overCap,overCapBy,capStatus,...e})=>e),
  integrity:{...x.integrity,historical:{...x.integrity.historical,missionUnpaidDiamonds:0},checks:x.integrity.checks.filter(c=>!['mission_receipts','checkin_receipts','monthly_caps'].includes(c.key)).map(c=>c.key==='mission_pending'?{...c,reason:0}:c)}});
 const {integrity:{historical}}=before;historical.missionUnpaidDiamonds=0;
 assert.deepEqual(JSON.parse(rest(r)),JSON.parse(rest(before)));

 const closedAfter=await closed();
 assert.deepEqual([closedAfter.integrity.historical.missionPaid,closedAfter.integrity.historical.missionUnpaid,closedAfter.integrity.historical.missionMismatch],[1,2,1]);
 assert.equal(closedAfter.integrity.outstandingEarned.diamonds,8);
 for(const key of ['historical_missions','historical_duplicates','historical_mismatch','historical_streak']) assert.deepEqual(check(closedAfter,key),check(closedBefore,key),key);
 assert.deepEqual(closedAfter.integrity.outstandingEarned,closedBefore.integrity.outstandingEarned);
 // Outside the closed cases a 2026-12-06 mission paid 5 is a wrong amount too; take these out of the counts below.
 await root.query('BEGIN; SET LOCAL session_replication_role=replica');
 await root.query('DELETE FROM smarter_private.daily_v1_answers WHERE user_id=ANY($1)',[cases]);
 await root.query('DELETE FROM smarter_private.daily_v1_days WHERE user_id=ANY($1)',[cases]);
 await root.query('DELETE FROM public.diamond_transactions WHERE user_id=ANY($1)',[cases]);
 await root.query('COMMIT');
 assert.deepEqual(counts(await read()),[0,0,0]);

 // ── Wrong payments, one at a time, are each still flagged ──
 const flagged=async(label,index,change)=>{
  await root.query('BEGIN');
  try {
   await root.query("SET LOCAL session_replication_role=replica");
   await change();
   const expected=[0,0,0];expected[index]=1;
   const now=await read();
   assert.deepEqual(counts(now),expected,label);
   assert.equal(check(now,['mission_receipts','checkin_receipts','monthly_caps'][index]).status,'attention',label);
  } finally {await root.query('ROLLBACK');}
 };
 const pay=(id,amount)=>root.query("UPDATE public.diamond_transactions SET amount=$2 WHERE user_id=$1 AND transaction_type='daily_v1_checkin'",[id,amount])
  .then(()=>root.query("UPDATE smarter_private.daily_v1_days SET diamonds=$2 WHERE user_id=$1 AND lane='hub' AND reward_date=$3",[id,amount,day]));
 await flagged('a free day 7 paid 41',1,()=>pay(free,41));
 await flagged('a free day 7 paid the VIP 80',1,()=>pay(free,80));
 await flagged('a VIP day 7 paid the free 40',1,()=>pay(vip,40));
 await flagged('a day 7 paid the day 6 amount',1,()=>pay(free,15));
 await flagged('a wallet that differs from the journal',1,()=>root.query("UPDATE public.diamond_transactions SET amount=39 WHERE user_id=$1 AND transaction_type='daily_v1_checkin'",[free]));
 await flagged('a journal with no wallet credit',1,()=>root.query("DELETE FROM public.diamond_transactions WHERE user_id=$1 AND transaction_type='daily_v1_checkin'",[free]));
 await flagged('a wallet credit the journal does not hold',1,()=>root.query("UPDATE smarter_private.daily_v1_days SET diamonds=0,funding_reason=NULL WHERE user_id=$1 AND reward_date=$2 AND lane='hub'",[free,day]));
 const wrong=await person();
 await flagged('an old date paid the new 5',0,()=>mission(wrong,3,5));
 await flagged('a new date paid the old 4',0,()=>mission(wrong,0,4));
 await flagged('a free mission paid the VIP 10',0,()=>mission(wrong,0,10));
 await flagged('a mission whose wallet differs',0,()=>mission(wrong,0,5,{wallet:6}));

 // ── The activity cap, by the terms of each date ──
 const active=(id,amount,back=0,kind='trivia')=>root.query('INSERT INTO smarter_private.diamond_activity_days(user_id,earned_on,kind,awarded) VALUES($1,$2::date-$3::int,$4,$5)',[id,day,back,kind,amount]);
 const receipt=(id,is)=>root.query("INSERT INTO public.diamond_transactions(user_id,amount,type,transaction_type,reference_id,issuance_class,metadata) VALUES($1,1,'training_reward','training_reward',$2,'promotional',$3::jsonb)",[id,'r:'+randomUUID(),JSON.stringify(is===null?{}:{is_vip:is})]);
 const inside=async(label,change,status='pass')=>{
  await root.query('BEGIN');
  try {await root.query("SET LOCAL session_replication_role=replica");await change();const now=await read();
   assert.equal(check(now,'monthly_caps').count,0,label);assert.equal(check(now,'monthly_caps').status,status,label);return now;
  } finally {await root.query('ROLLBACK');}
 };
 await inside('300 in a date',async()=>{await active(wrong,300);await receipt(wrong,false);});
 await flagged('301 in a date for a free member',2,async()=>{await active(wrong,301);await receipt(wrong,false);});
 const lapsed=await person(),life=await person({vip:true,tier:'lifetime'});
 await inside('600 for a member who was a VIP when paid and is not now',async()=>{await active(lapsed,600);await receipt(lapsed,true);});
 await inside('600 for Lifetime VIP',()=>active(life,600));
 await flagged('601 for Lifetime VIP',2,()=>active(life,601));
 await flagged('51 social',2,()=>active(life,51,0,'social'));
 await inside('no evidence of the rate is unknown, not healthy',async()=>{await active(wrong,400);await receipt(wrong,null);},'unknown');
 const window=async(id,extra)=>{for(let i=0;i<10;i++) await active(id,300,i+1);if(extra) await active(id,extra);await receipt(id,false);};
 // The terms began today; date them back so earlier dates are judged too.
 await root.query('ALTER TABLE smarter_private.diamond_activity_terms DISABLE TRIGGER USER; UPDATE smarter_private.diamond_activity_terms SET effective_on=effective_on-60; ALTER TABLE smarter_private.diamond_activity_terms ENABLE TRIGGER USER');
 const early=async id=>root.query("INSERT INTO public.diamond_transactions(user_id,amount,type,transaction_type,reference_id,issuance_class,created_at,metadata) SELECT $1::uuid,1,'training_reward','training_reward','w:'||$1::uuid||':'||i,'promotional',now()-i*interval '1 day','{\"is_vip\":false}' FROM generate_series(1,10) i",[id]);
 await inside('3,000 in 30 dates',async()=>{await window(wrong,0);await early(wrong);});
 await flagged('3,001 in 30 dates',2,async()=>{await window(wrong,1);await early(wrong);});
 // A later version of the terms judges its own dates only.
 await root.query('BEGIN');
 await root.query('SET LOCAL session_replication_role=replica');
 await root.query("INSERT INTO smarter_private.daily_v1_reward_terms SELECT 3,$1::date+1,ARRAY[7,7,7,7,7,7,7],ARRAY[9,9,9,9,9,9,9],6,12,daily_limit,daily_limit_vip,window7_limit,window7_limit_vip,window30_limit,window30_limit_vip,'test' FROM smarter_private.daily_v1_reward_terms WHERE version=2",[day]);
 assert.deepEqual(counts(await read()),[0,0,0]);
 await root.query('ROLLBACK');

 // ── The free week, once its answer is installed: paid at the VIP rate without being a VIP ──
 {
  const id=await person();await streak(id,6);assert.equal(await visit(id),40);
  await root.query('BEGIN');await root.query('SET LOCAL session_replication_role=replica');
  await pay(id,80);
  assert.equal(counts(await read())[1],1);
  await root.query(`CREATE FUNCTION public.fn_vip_trial_window(p uuid) RETURNS TABLE(status text,started_at timestamptz,ends_at timestamptz) LANGUAGE sql STABLE AS $$ SELECT 'recorded',now()-interval '1 day',now()+interval '6 days' WHERE p='${id}' $$`);
  assert.equal(counts(await read())[1],0);
  await root.query('ROLLBACK');
 }
 // Paid what was left of the limits is right; the full amount beyond them is not.
 {
  const id=await person();await member(id);
  await root.query('BEGIN');await root.query('SET LOCAL session_replication_role=replica');
  await root.query("INSERT INTO smarter_private.daily_v1_days(user_id,lane,reward_date,ordinal,items,diamonds,funding_reason) VALUES($1,'missions',$2::date-20,1,'{}',597,'staff_correction')",[id,day]);
  const right=async(paid)=>(await one("SELECT smarter_private.daily_v1_paid_right($1,'mission',$2,$3,now(),'{\"is_vip\":false}') ok",[id,day,paid])).ok;
  assert.deepEqual([await right(3),await right(5),await right(4)],[true,true,false],'with and without the later correction');
  await root.query("UPDATE smarter_private.daily_v1_days SET funding_reason='funded' WHERE user_id=$1",[id]);
  assert.deepEqual([await right(3),await right(5)],[true,false]);
  await root.query('ROLLBACK');
 }

 // The service door still answers, and only for the service.
 await root.query('SET ROLE service_role');
 assert.equal((await one('SELECT public.reward_integrity_snapshot_v1() r')).r.schemaVersion,'reward-integrity-v1');
 await assert.rejects(()=>root.query('SELECT * FROM smarter_private.diamond_activity_over_cap(now())'),/permission denied/);
 await root.query('RESET ROLE');
 console.log('PASS PostgreSQL: the reward report accepts what the terms owe on each date, and flags every wrong amount, link and cap');
} finally {
 for(const c of connections) await c.end().catch(()=>{});
 await admin.query('DROP DATABASE IF EXISTS '+db+' WITH (FORCE)').catch(()=>{});
 await admin.end();
}
