#!/usr/bin/env node
/**
 * The free first week pays the VIP double on daily rewards: the real migrations on a disposable local
 * PostgreSQL, over the production bodies they edit. Every payment runs the installed reward RPC.
 * PGUSER, PGPORT and PGHOST (loopback or a Unix socket) select the scratch cluster. No production URL,
 * password or member identifier is accepted.
 */
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {Client} from 'pg';

const host=process.env.PGHOST || '127.0.0.1';
assert.ok(['127.0.0.1','::1','localhost'].includes(host) || host.startsWith('/'),'Local Cluster Required');
const slurp=path=>readFile(new URL('../../'+path,import.meta.url),'utf8');
const migration=name=>slurp('supabase/migrations/'+name+'.sql');
const between=(sql,from,to)=>{const a=sql.indexOf(from),b=sql.indexOf(to,a);assert.ok(a>=0 && b>a,from);return sql.slice(a,b);};
const admin=new Client({host,database:'postgres'});
const db='test_daily_double_'+randomUUID().replaceAll('-','');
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
 await root.query(await migration('20261223065439_one_activity_cap_covers_every_repeatable_diamond_reward'));

 const double=await migration('20261223120116_the_free_week_pays_the_daily_double');
 await assert.rejects(()=>root.query(double),/Install 20261223065216 first/);
 await root.query('ROLLBACK');

 // The entitlement answer, as its own migration writes it, over what it reads. Its nine table-feature
 // readers are proved in tests/unit/vipEntitlement.pg.test.ts and have no part in a daily reward.
 const has=async(table,column)=>(await one('SELECT exists(SELECT FROM information_schema.columns WHERE table_schema=$1 AND table_name=$2 AND column_name=$3) found',['public',table,column])).found;
 for(const [column,type] of [['phone','text'],['phone_verified','boolean'],['vip_gift_id','uuid']])
  if(!await has('profiles',column)) await root.query(`ALTER TABLE public.profiles ADD COLUMN ${column} ${type}`);
 const reads=await slurp('tests/sql/vip-entitlement/fixture.sql');
 for(const [,name,statement] of reads.matchAll(/^(?=CREATE TABLE public\.(\w+))([\s\S]*?;)$/gm))
  if(!(await one('SELECT to_regclass($1) t',['public.'+name])).t) await root.query(statement);
 if(!(await one("SELECT to_regclass('public.table_seats') t")).t)
  await root.query('CREATE TABLE public.table_seats(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),table_id uuid,user_id uuid,joined_at timestamptz DEFAULT now())');
 await root.query(between(await migration('20261223044912_vip_monthly_allowances_have_one_server_source'),
  'CREATE FUNCTION public.fn_vip_monthly_allowances()','COMMENT ON FUNCTION public.fn_vip_monthly_allowances()'));
 const answer=await migration('20261223065216_the_first_week_is_free_and_one_function_answers_who_is_vip');
 await root.query(between(answer,'CREATE TABLE public.vip_trial_program','CREATE FUNCTION public.fn_vip_entitlement_meter('));

 for(const [,signature,hash] of double.matchAll(/^-- @replaces-md5: (\S+)=([0-9a-f]{32})$/gm))
  assert.equal((await one('SELECT md5(pg_get_functiondef($1::regprocedure)) h',[signature])).h,hash,signature);

 const service=c=>c.query(`SELECT set_config('request.jwt.claims','{"role":"service_role"}',false),set_config('request.jwt.claim.sub','',false)`);
 await service(root);
 await root.query("ALTER TABLE smarter_private.daily_v1_rollout DISABLE TRIGGER daily_reward_scheduled_cutover; UPDATE smarter_private.daily_v1_rollout SET starts_on=current_date-40,mode='active'; ALTER TABLE smarter_private.daily_v1_rollout ENABLE TRIGGER daily_reward_scheduled_cutover;");
 const day=(await one("SELECT ((now() AT TIME ZONE 'America/Chicago')::date)::text d")).d;
 await root.query(`ALTER TABLE smarter_private.daily_v1_reward_terms DISABLE TRIGGER daily_reward_terms_are_versioned;
  UPDATE smarter_private.daily_v1_reward_terms SET effective_on='${day}' WHERE version=2; ALTER TABLE smarter_private.daily_v1_reward_terms ENABLE TRIGGER daily_reward_terms_are_versioned;`);

 const person=async({vip=false,tier=null,ends="now()+interval '20 days'",horse=false}={})=>{
  const id=randomUUID();
  await root.query(`INSERT INTO public.profiles(id,is_vip,vip_tier,vip_expires_at,is_horse) VALUES($1,$2,$3,CASE WHEN $2 THEN ${ends} END,$4)`,[id,vip,tier ?? (vip?'monthly':null),horse]);
  await root.query('INSERT INTO auth.users(id) VALUES($1)',[id]);
  return id;
 };
 const week=(id,left)=>root.query(`INSERT INTO public.vip_trials(user_id,started_at,ends_at) VALUES($1,now()-interval '168 hours'+$2::interval,now()+$2::interval)
  ON CONFLICT (user_id) DO UPDATE SET started_at=EXCLUDED.started_at,ends_at=EXCLUDED.ends_at`,[id,left]);
 const pass=id=>root.query("INSERT INTO public.premium_feature_access(user_id,feature_key,expires_at,diamonds_spent) VALUES($1,'daily_unlock_all',now()+interval '20 hours',100)",[id]);
 // n earlier visits in a row, so today is streak day n+1.
 const streak=async(id,n)=>{
  await root.query("INSERT INTO smarter_private.daily_v1_members VALUES($1,$2::date-40,0,0,0)",[id,day]);
  await root.query(`INSERT INTO smarter_private.daily_v1_days(user_id,lane,reward_date,ordinal,items,diamonds)
   SELECT $1,'hub',$2::date-i,100-i,'{}',0 FROM generate_series(1,$3::int) i`,[id,day,n]);
 };
 const session=async id=>{
  const c=await connect();
  await c.query(`SELECT set_config('request.jwt.claims',$1,false),set_config('request.jwt.claim.sub',$2,false)`,[JSON.stringify({role:'authenticated',sub:id}),id]);
  await c.query('SET ROLE authenticated');
  return c;
 };
 const visit=async c=>(await c.query("SELECT public.sp_daily_rewards_v1('hub','visit') s")).rows[0].s;
 const balance=async id=>Number((await one('SELECT diamonds n FROM public.profiles WHERE id=$1',[id])).n);
 const caps=async id=>{const c=(await one('SELECT public.fn_ca_daily_bonus_caps($1,false) c',[id])).c;return [c.daily_cap,c.monthly_cap];};
 const shown=async(id,kind)=>(await one('SELECT smarter_private.daily_v1_owed($1,$2,$3::date,smarter_private.daily_v1_is_vip($1)) n',[id,kind,day])).n;

 // The defect, before the migration: a player on the week is paid the ordinary amount.
 {
  const id=await person();await week(id,'3 days');
  assert.equal((await one('SELECT state s FROM public.fn_vip_entitlement($1)',[id])).s,'trial');
  assert.equal((await visit(await session(id))).receipt.diamonds,5);
 }

 await root.query(double);
 await service(root);
 const proofs=[...double.matchAll(/^-- @live-proof: (.+)$/gm)].map(m=>m[1]);
 assert.equal(proofs.length,2);
 for(const expression of proofs) assert.equal((await one('SELECT ('+expression+') passed')).passed,true,expression);

 // ── Who is paid the double: what is shown, what is paid and the cap agree ──
 const who=[
  ['free',{},null,5,300],
  ['monthly VIP',{vip:true},null,10,600],
  ['Lifetime VIP',{vip:true,tier:'lifetime',ends:'NULL::timestamptz'},null,10,600],
  ['Lifetime VIP horse',{vip:true,tier:'lifetime',ends:'NULL::timestamptz',horse:true},null,10,600],
  ['expired VIP',{vip:true,ends:"now()-interval '1 minute'"},null,5,300],
  ['free week',{},id=>week(id,'3 days'),10,600],
  ['free week that ended',{},id=>week(id,'-1 minute'),5,300],
  ['pass',{},pass,5,300],
  ['pass during the week',{},async id=>{await week(id,'3 days');await pass(id);},10,600],
 ];
 for(const [label,profile,before,amount,cap] of who) {
  const id=await person(profile);if(before) await before(id);
  assert.equal(await shown(id,'checkin'),amount,label+': shown');
  assert.equal(await shown(id,'mission'),amount,label+': mission shown');
  assert.deepEqual(await caps(id),[cap,cap*10],label+': cap');
  // The programme pays members; a horse keeps the reward run it has. Its rate and cap are the same answer.
  if(profile.horse) continue;
  const mine=await session(id),paid=await visit(mine);
  assert.equal(paid.receipt.diamonds,amount,label+': paid');
  assert.equal((await visit(mine)).receipt.diamonds,amount,label+': once a date');
  assert.equal(await balance(id),amount,label+': wallet');
 }

 // A week that is not open yet and a seat: nothing doubles until the switch, and the seat after it does.
 {
  const id=await person();
  await root.query("INSERT INTO public.anti_cheat_device_sightings(user_id,device_id) VALUES($1,$2)",[id,'d-'+id]);
  await root.query("INSERT INTO public.table_seats(table_id,user_id,joined_at) VALUES(gen_random_uuid(),$1,now()-interval '1 hour')",[id]);
  assert.equal(await shown(id,'checkin'),5);
  await root.query("UPDATE public.vip_trial_program SET opened_at=now()-interval '2 hours'");
  assert.equal(await shown(id,'checkin'),10);
  assert.equal((await visit(await session(id))).receipt.diamonds,10);
  await root.query('UPDATE public.vip_trial_program SET opened_at=NULL');
 }

 // ── The week ends in the middle of a streak ──
 {
  // Day 4 of the streak on the last minute of the week, then day 5 after it.
  const last=await person();await week(last,'1 minute');await streak(last,3);
  assert.equal((await visit(await session(last))).receipt.diamonds,20,'day 4 doubled');
  const next=await person();await week(next,'-1 second');await streak(next,4);
  assert.equal((await one('SELECT smarter_private.daily_v1_streak_day($1,$2::date) n',[next,day])).n,5,'the streak is not reset');
  assert.equal((await visit(await session(next))).receipt.diamonds,15,'day 5 at the ordinary amount');
  // Day 7, the largest check-in, on each side of the end.
  const inside=await person();await week(inside,'1 minute');await streak(inside,6);
  assert.equal((await visit(await session(inside))).receipt.diamonds,80);
  const outside=await person();await week(outside,'-1 second');await streak(outside,6);
  assert.equal((await visit(await session(outside))).receipt.diamonds,40);
 }
 {
  // The same person on the same date: paid double, then the week ends. Nothing is paid again or taken back,
  // the mission after it is the ordinary amount, and the cap is the ordinary one with the double counted in it.
  const id=await person();await week(id,'1 minute');await streak(id,3);
  const mine=await session(id);
  assert.equal((await visit(mine)).receipt.diamonds,20);
  await week(id,'-1 second');
  assert.equal((await visit(mine)).receipt.diamonds,20);
  assert.equal(await balance(id),20);
  assert.equal(await shown(id,'mission'),5);
  const c=(await one('SELECT public.fn_ca_daily_bonus_caps($1,false) c',[id])).c;
  assert.deepEqual([c.daily_cap,c.daily_used,c.daily_remaining],[300,20,280]);
 }
 {
  // Over the ordinary cap when the week ends: nothing more that date, and the balance stands.
  const id=await person();await week(id,'1 minute');
  const award=async ref=>(await one('SELECT public.award_diamonds_v2($1,$2,$3,NULL,$4::jsonb) a',[id,'training_reward',ref+id,JSON.stringify({reward_diamonds:50})])).a;
  for(let i=0;i<8;i++) assert.equal((await award('t'+i+':')).awarded,50);
  await week(id,'-1 second');
  const refused=await award('after:');
  assert.deepEqual([refused.success,refused.reason,refused.daily_remaining],[false,'daily_cap',0]);
  assert.equal(await balance(id),400);
 }
 // Two devices at the moment of the visit: one double, once.
 {
  const id=await person();await week(id,'1 day');
  const [a,b]=await Promise.all([session(id),session(id)]);
  await Promise.all([visit(a),visit(b)]);
  assert.equal(await balance(id),10);
 }
 // The receipt still says what the account is: a player on the week is not a VIP.
 assert.equal((await one("SELECT count(*)::int n FROM public.diamond_transactions t JOIN public.vip_trials v ON v.user_id=t.user_id WHERE t.metadata->>'is_vip'='true'")).n,0);
 console.log('PASS PostgreSQL: the free week pays the daily double, a pass does not, and the week can end mid-streak');
} finally {
 for(const c of connections) await c.end().catch(()=>{});
 await admin.query('DROP DATABASE IF EXISTS '+db+' WITH (FORCE)').catch(()=>{});
 await admin.end();
}
