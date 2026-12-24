#!/usr/bin/env node
/**
 * One activity cap covers every repeatable diamond reward: the real migration on a disposable local
 * PostgreSQL, over the production bodies it edits. Every payment below runs the installed award path.
 * PGUSER, PGPORT and PGHOST (loopback or a Unix socket) select the scratch cluster. No production URL,
 * password or member identifier is accepted.
 */
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {Client} from 'pg';

const host=process.env.PGHOST || '127.0.0.1';
assert.ok(['127.0.0.1','::1','localhost'].includes(host) || host.startsWith('/'),'Local Cluster Required');
const NAME=process.env.ACTIVITY_MIGRATION || '20261223065439_one_activity_cap_covers_every_repeatable_diamond_reward';
const slurp=path=>readFile(new URL('../../'+path,import.meta.url),'utf8');
const admin=new Client({host,database:'postgres'});
const db='test_activity_cap_'+randomUUID().replaceAll('-','');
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
 const desk=await slurp('supabase/migrations/20260930131500_every_diamond_staff_door_needs_a_live_session.sql');
 await root.query(desk.match(/CREATE OR REPLACE FUNCTION public\.fn_ca_diamond_adjustment_settle\([\s\S]*?END \$function\$;/)[0]);
 await root.query(await slurp('scripts/ci/fixtures/member-daily-rewards/issuers.sql'));
 for(const file of ['20261205234210_member_daily_rewards_share_one_journal','20261206064019_suppress_arena_check_in_entry_prompt',
  '20261207235143_preserve_verified_daily_mission_progress']) await root.query(await slurp('supabase/migrations/'+file+'.sql'));
 await root.query(await slurp('scripts/ci/fixtures/member-daily-rewards/live-20261222.sql'));
 await root.query(await slurp('supabase/migrations/20261223045500_daily_member_rewards_pay_a_weekly_check_in_ladder.sql'));
 await root.query(await slurp('scripts/ci/fixtures/diamond-activity-cap/live-20261223.sql'));
 const migration=NAME.startsWith('/') ? await readFile(NAME,'utf8') : await slurp('supabase/migrations/'+NAME+'.sql');
 const pins=[...migration.matchAll(/^-- @replaces-md5: (\S+)=([0-9a-f]{32})$/gm)];
 assert.equal(pins.length,15);
 for(const [,signature,hash] of pins)
  assert.equal((await one('SELECT md5(pg_get_functiondef($1::regprocedure)) h',[signature])).h,hash,'the fixture holds the production body of '+signature);

 // The defect, before the migration: 4,000 in one date from Challenges, and a survey that cannot be paid.
 const service=async(c)=>c.query(`SELECT set_config('request.jwt.claims','{"role":"service_role"}',false),set_config('request.jwt.claim.sub','',false)`);
 const person=async({vip=false,horse=false,tier=null}={})=>{
  const id=randomUUID();
  await root.query(`INSERT INTO public.profiles(id,is_vip,vip_tier,vip_expires_at,is_horse,lifetime_vip_since)
   VALUES($1,$2,$3,CASE WHEN $2 THEN now()+interval '20 days' END,$4,CASE WHEN $3='lifetime' THEN now()-interval '90 days' END)`,[id,vip,tier ?? (vip?'monthly':null),horse]);
  await root.query('INSERT INTO auth.users(id) VALUES($1)',[id]);
  return id;
 };
 const session=async(id)=>{
  const c=await connect();
  await c.query(`SELECT set_config('request.jwt.claims',$1,false),set_config('request.jwt.claim.sub',$2,false)`,[JSON.stringify({role:'authenticated',sub:id}),id]);
  return c;
 };
 await service(root);
 const award=async(id,action,ref,meta={},c=root)=>(await c.query('SELECT public.award_diamonds_v2($1,$2,$3,NULL,$4::jsonb) a',[id,action,ref,JSON.stringify(meta)])).rows[0].a;
 const earned=async id=>(await one('SELECT coalesce(sum(amount),0)::int n FROM public.diamond_transactions WHERE user_id=$1 AND amount>0',[id])).n;
 const balance=async id=>(await one('SELECT diamonds::int n FROM public.profiles WHERE id=$1',[id])).n;
 const counted=async id=>(await one('SELECT coalesce(sum(awarded),0)::int n FROM smarter_private.diamond_activity_days WHERE user_id=$1',[id])).n;
 {
  const before=await person();
  await assert.rejects(()=>award(before,'player_profile_survey','survey:'+before),/DR7:user_over_daily_cap/,'500 a date refused the 1,000 survey');
  assert.equal((await award(before,'easter_egg','egg:'+before,{egg_diamonds:500})).awarded,500);
 }

 await root.query(migration);
 if(process.argv.includes('--post-images')) {
  const out={};
  for(const [,signature] of pins) out[signature]=(await one('SELECT md5(pg_get_functiondef($1::regprocedure)) h',[signature])).h;
  console.log(JSON.stringify(out));
 }
 const proofs=[...migration.matchAll(/^-- @live-proof: (.+)$/gm)].map(m=>m[1]);
 assert.equal(proofs.length,8);
 for(const expression of proofs) assert.equal((await one('SELECT ('+expression+') passed')).passed,true,expression);
 for(const role of ['anon','authenticated','service_role']) {
  const {rows}=await root.query(`SELECT p.oid::regprocedure::text f FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
   WHERE n.nspname='smarter_private' AND (starts_with(p.proname,'diamond_activity') OR starts_with(p.proname,'diamond_challenge')) AND has_function_privilege($1,p.oid,'EXECUTE')`,[role]);
  assert.deepEqual(rows,[],role+' can execute no part of the cap');
 }
 await service(root);
 const day=(await one("SELECT ((now() AT TIME ZONE 'America/Chicago')::date)::text d")).d;

 // ── Limits, free and VIP, and a horse exactly as a person ──
 for(const [who,limit] of [[{},300],[{vip:true},600],[{horse:true},300],[{vip:true,horse:true},600],[{vip:true,horse:true,tier:'lifetime'},600]]) {
  const id=await person(who);
  let total=0;
  for(let i=0;i<20;i++) { const a=await award(id,'training_reward','t:'+id+':'+i,{reward_diamonds:50}); total+=a.awarded; if(!a.success) { assert.equal(a.reason,'daily_cap'); assert.equal(a.capped,true); break; } }
  assert.equal(total,limit,JSON.stringify(who));assert.equal(await earned(id),limit);assert.equal(await balance(id),limit);assert.equal(await counted(id),limit);
 }
 // The last payment before the limit pays the room and says so.
 {
  const id=await person();
  for(let i=0;i<5;i++) await award(id,'training_reward','t:'+id+':'+i,{reward_diamonds:50});
  await award(id,'gto_chart_study','c:'+id);await award(id,'venue_review','v:'+id);
  const last=await award(id,'training_reward','t:'+id+':last',{reward_diamonds:50});
  assert.deepEqual([last.success,last.awarded,last.requested,last.capped],[true,20,50,true]);
 }
 // Social: 50 inside the 300, whatever the mix, and it leaves the rest of the date open.
 {
  const id=await person();
  await root.query("UPDATE public.diamond_reward_catalog SET max_per_day=100 WHERE action_key IN ('social_post','video_watch')");
  let social=0;
  for(let i=0;i<4;i++) social+=(await award(id,'social_post','p:'+id+i)).awarded;
  for(let i=0;i<4;i++) social+=(await award(id,'video_watch','w:'+id+i)).awarded;
  assert.equal(social,50);
  assert.equal((await award(id,'reaction','r:'+id)).reason,'daily_cap');
  assert.equal((await award(id,'training_reward','t:'+id,{reward_diamonds:50})).awarded,50);
  await root.query("UPDATE public.diamond_reward_catalog SET max_per_day=2 WHERE action_key='social_post'");
 }
 // Easter eggs: 100 at most, not lifted by a multiplier, whole or deferred.
 {
  const id=await person();
  await root.query('UPDATE public.profiles SET diamond_multiplier=2 WHERE id=$1',[id]);
  assert.equal((await award(id,'easter_egg','e1:'+id,{egg_diamonds:500})).awarded,100);
  await root.query('UPDATE public.profiles SET diamond_multiplier=1 WHERE id=$1',[id]);
  for(let i=0;i<3;i++) await award(id,'training_reward','t:'+id+':'+i,{reward_diamonds:50});
  const held=await award(id,'easter_egg','e2:'+id,{egg_diamonds:100});
  assert.deepEqual([held.success,held.awarded,held.reason],[false,0,'daily_cap']);
  assert.equal(await earned(id),250);
  assert.equal((await one("SELECT count(*)::int n FROM public.diamond_transactions WHERE reference_id=$1",['e2:'+id])).n,0,'a deferred egg is not spent');
 }
 // Outside the cap: grants, referrals, purchases, PvP and tournament winnings, achievements, one-time trivia grants.
 const add=async(id,amount,type,ref)=>(await one('SELECT public.add_diamonds_to_balance($1,$2::int,$3,$3,$4) r',[id,amount,type,ref])).r;
 {
  const id=await person();
  for(let i=0;i<6;i++) await award(id,'training_reward','t:'+id+':'+i,{reward_diamonds:50});
  assert.equal((await award(id,'phone_verified','ph:'+id)).awarded,500);
  assert.equal((await award(id,'player_profile_survey','su:'+id)).awarded,1000);
  assert.equal((await award(id,'referral_qualified','rf:'+id)).awarded,500);
  assert.equal((await award(id,'first_training_session','fs:'+id)).awarded,15);
  assert.equal((await award(id,'achievement','ac:'+id,{achievement_diamonds:500})).awarded,500);
  for(const [amount,type,ref] of [[5000,'purchase','buy:'],[900,'pvp_win','pvp_match_win_'],[700,'tournament_prize','trivia_tourn_'],[500,'trivia_daily_bonus','trivia_streak_milestone:'],[7,'trivia_run','trivia_achievement:'],[1000,'daily_mission_milestone','daily_mission_milestones:']])
   assert.equal((await add(id,amount,type,ref+id)).success,true,type);
  assert.equal(await counted(id),300);
 }
 // The rolling window: thirty dates, the thirty-first is outside it.
 for(const [who,limit] of [[{},3000],[{vip:true},6000]]) {
  const id=await person(who);
  await root.query(`INSERT INTO smarter_private.diamond_activity_days(user_id,earned_on,kind,awarded)
   VALUES($1,$2::date-30,'trivia',200),($1,$2::date-29,'trivia',$3::int-60),($1,$2::date-1,'challenge',30)`,[id,day,limit]);
  assert.equal((await award(id,'training_reward','t1:'+id,{reward_diamonds:50})).awarded,30);
  const refused=await award(id,'training_reward','t2:'+id,{reward_diamonds:50});
  assert.deepEqual([refused.success,refused.reason],[false,'monthly_cap']);
  await root.query('UPDATE smarter_private.diamond_activity_days SET earned_on=earned_on-1 WHERE user_id=$1 AND earned_on=$2::date-29',[id,day]).catch(()=>{});
 }
 // A membership that lapses reads the free limits from then on, and nothing is taken back.
 {
  const id=await person({vip:true});
  for(let i=0;i<8;i++) await award(id,'training_reward','t:'+id+':'+i,{reward_diamonds:50});
  await root.query("UPDATE public.profiles SET vip_expires_at=now()-interval '1 minute' WHERE id=$1",[id]);
  const after=await award(id,'training_reward','tx:'+id,{reward_diamonds:50});
  assert.deepEqual([after.success,after.reason,after.daily_remaining],[false,'daily_cap',0]);
  assert.equal(await balance(id),400);
 }
 // Replays use no room, and the same reference raced by two connections pays once.
 {
  const id=await person();const a=await connect(),b=await connect();await service(a);await service(b);
  const raced=await Promise.all([a,b].map(c=>award(id,'training_reward','same:'+id,{reward_diamonds:50},c)));
  assert.deepEqual(raced.map(r=>r.awarded).sort((x,y)=>x-y),[0,50]);assert.equal(raced.find(r=>!r.awarded).reason,'duplicate');
  assert.equal((await award(id,'training_reward','same:'+id,{reward_diamonds:50})).reason,'duplicate');
  assert.equal(await counted(id),50);
 }
 // Many connections, different paths, one person: the total is the limit, never more.
 {
  const id=await person();const pool=await Promise.all(Array.from({length:8},connect));
  for(const c of pool) await service(c);
  const results=await Promise.all(pool.flatMap((c,i)=>Array.from({length:4},(_,j)=>
   i%2 ? c.query('SELECT public.add_diamonds_to_balance($1,37,$2,$2,$3) r',[id,'trivia_run','trivia_session_'+id+i+j]).then(r=>r.rows[0].r)
       : award(id,'training_reward','race:'+id+i+j,{reward_diamonds:50},c))));
  assert.ok(results.some(r=>r.error==='activity_limit' && r.limit_reached===true));
  const total=await earned(id);
  assert.ok(total<=300 && total>300-37,'raced total '+total);
  assert.equal(await counted(id),total);assert.equal(await balance(id),total);
 }
 // A path that pays without asking is refused whole: no balance, no journal row, no count.
 {
  const id=await person();
  await assert.rejects(()=>root.query(`WITH w AS (UPDATE public.profiles SET diamonds=diamonds+301 WHERE id=$1)
   INSERT INTO public.diamond_transactions(user_id,amount,type,transaction_type,reference_id,issuance_class) VALUES($1,301,'trivia_run','trivia_run',$2,'earned')`,[id,'raw:'+id]),
   error=>error.code==='P0407' && error.message.startsWith('DR7:user_over_daily_cap: promotional issuance refused ('));
  assert.deepEqual([await balance(id),await earned(id),await counted(id)],[0,0,0]);
 }

 // ── Challenges ──
 const challenge=async(id,reward,minutesAgo=10,tier='weekly')=>(await one(`INSERT INTO public.user_daily_challenges(user_id,challenge_id,tier_snapshot,assigned_date,completed,completed_at,diamond_reward_snapshot)
  VALUES($1,'c',$4,$5,true,now()-$3::int*interval '1 minute',$2) RETURNING id`,[id,reward,minutesAgo,tier,day])).id;
 const claim=async(c,id,ids,request=randomUUID())=>(await c.query('SELECT public.claim_daily_challenges($1,$2::uuid[],$3) r',[id,ids,request])).rows[0].r;
 const nextDate=async id=>root.query('UPDATE smarter_private.diamond_activity_days SET earned_on=earned_on-1 WHERE user_id=$1',[id]);
 {
  const id=await person(),mine=await session(id);
  const a=await challenge(id,140,50),b=await challenge(id,120,40),c=await challenge(id,150,30),d=await challenge(id,40,20);
  const request=randomUUID();
  const paid=await claim(mine,id,[a,b,c,d],request);
  assert.deepEqual(paid.claimedIds.sort(),[a,b,d].sort(),'one reward that does not fit does not block the next');
  assert.deepEqual(paid.limitedIds,[c]);assert.equal(paid.limitReached,true);
  assert.deepEqual([paid.diamonds,paid.diamondsCredited,paid.stats.totalDiamondsEarned,paid.vault.count,paid.vault.diamonds],[300,300,300,1,150]);
  // The same request again is the same receipt and uses no room.
  const replay=await claim(mine,id,[a,b,c,d],request);
  assert.equal(replay.replayed,true);assert.equal(replay.diamonds,300);assert.equal(await balance(id),300);
  // A claim with no room is a normal answer, and claiming again on the next date pays.
  const held=await claim(mine,id,[c]);
  assert.deepEqual([held.success,held.claimedIds,held.limitedIds,held.diamonds,held.limitReached],[true,[],[c],0,true]);
  assert.equal((await one('SELECT claimed FROM public.user_daily_challenges WHERE id=$1',[c])).claimed,false);
  await nextDate(id);
  const later=await claim(mine,id,[c]);
  assert.deepEqual([later.claimedIds,later.diamonds,later.limitReached],[[c],150,false]);
  assert.equal(await balance(id),450);assert.equal(later.stats.totalDiamondsEarned,450);
 }
 // A monthly reward larger than a date's limit is paid over dates and never twice.
 {
  const id=await person(),mine=await session(id);
  const big=await challenge(id,800,30,'monthly');
  const first=await claim(mine,id,[big]);
  assert.deepEqual([first.diamonds,first.claimedIds,first.limitedIds,first.vault.diamonds,first.vault.items[0].diamond_reward,first.stats.totalDiamondsEarned],[300,[],[big],500,500,300]);
  const board=(await mine.query("SELECT public.get_daily_challenge_dashboard_serialized_body('d','{}','w','{}','m','{}') r")).rows[0].r;
  assert.deepEqual([board.stats.totalDiamondsEarned,board.vault.diamonds,board.vault.items[0].diamond_reward],[300,500,500]);
  assert.equal((await claim(mine,id,[big])).diamonds,0);
  await nextDate(id);assert.equal((await claim(mine,id,[big])).diamonds,300);
  await nextDate(id);
  const done=await claim(mine,id,[big]);
  assert.deepEqual([done.diamonds,done.claimedIds,done.stats.totalDiamondsEarned,done.vault.count],[200,[big],800,0]);
  assert.equal(await balance(id),800);assert.deepEqual((await claim(mine,id,[big])).alreadyClaimedIds,[big]);
 }
 // Two devices claiming different rewards at once cannot pass the limit.
 {
  const id=await person(),x=await session(id),y=await session(id);
  const ids=[];for(let i=0;i<6;i++) ids.push(await challenge(id,100,60-i));
  const both=await Promise.all([claim(x,id,ids.slice(0,3)),claim(y,id,ids.slice(3))]);
  assert.equal(both[0].diamonds+both[1].diamonds,300);assert.equal(await balance(id),300);
 }
 // The single claim the horse run uses: same limits, the refusal it already defers on, parts, and one reference per part.
 {
  const id=await person({horse:true,vip:true,tier:'lifetime'});
  await root.query("CREATE OR REPLACE FUNCTION public.fn_caller_is_engine() RETURNS boolean LANGUAGE sql AS $$ SELECT coalesce(auth.role(),'')='service_role' $$");
  const single=async row=>(await one('SELECT public.claim_daily_challenge_serialized_body($1,$2,NULL) r',[id,row])).r;
  const small=await challenge(id,150,90),month=await challenge(id,800,80,'monthly'),late=await challenge(id,40,70);
  assert.deepEqual([(await single(small)).claimed,await balance(id)],[true,150]);
  const part=await single(month);
  assert.deepEqual([part.claimed,part.limitReached,part.diamonds],[false,true,450]);
  await assert.rejects(()=>single(late),error=>error.code==='P0407' && error.message.includes('DR7:user_over_daily_cap'));
  assert.equal((await one('SELECT claimed FROM public.user_daily_challenges WHERE id=$1',[late])).claimed,false);
  await nextDate(id);
  assert.deepEqual([(await single(month)).claimed,(await single(late)).claimed,await balance(id)],[true,true,990]);
  assert.deepEqual((await root.query('SELECT reference_id FROM public.diamond_transactions WHERE user_id=$1 ORDER BY 1',[id])).rows.map(r=>r.reference_id).sort(),
   ['challenge_claim:'+small+':diamonds','challenge_claim:'+month+':from:0:diamonds','challenge_claim:'+month+':from:450:diamonds','challenge_claim:'+late+':diamonds'].sort());
  assert.equal((await single(month)).alreadyClaimed,true);
 }

 // ── Trivia ──
 const run=async(id,diamonds,mode='arcade',total=10)=>{
  const grade={score:10,correct:total,graded_total:total,answered:total,total};
  const s=(await one('INSERT INTO public.trivia_sessions(user_id,mode,test_grade) VALUES($1,$2,$3) RETURNING id',[id,mode,grade])).id;
  for(let i=0;i<total;i++) await root.query("INSERT INTO public.trivia_session_answers VALUES($1,'correct',NULL)",[s]);
  const settle=async()=>(await one('SELECT public.award_trivia_run_before_phase9_v4($1,10,$2,$2,$2,$3,$2,$2,$4) r',[s,total,diamonds,s])).r;
  return {s,settle,result:await settle()};
 };
 {
  const id=await person();
  assert.deepEqual([(await run(id,40)).result.diamonds_awarded,await counted(id)],[40,40]);
  for(let i=0;i<5;i++) await award(id,'training_reward','t:'+id+':'+i,{reward_diamonds:50});
  const reduced=await run(id,30,'cash');
  assert.deepEqual([reduced.result.success,reduced.result.diamonds_awarded,reduced.result.limit_reached],[true,10,true]);
  const nothing=await run(id,10,'daily');
  assert.deepEqual([nothing.result.success,nothing.result.diamonds_awarded,nothing.result.daily_bonus_awarded,nothing.result.limit_reached],[true,0,0,true]);
  assert.equal((await one('SELECT status FROM public.trivia_sessions WHERE id=$1',[nothing.s])).status,'submitted');
  assert.equal((await nothing.settle()).replayed,true);
  assert.equal(await balance(id),300);
  // The wheel: with no room the spin is not taken, and it is there again when there is room.
  const score=(await one('SELECT id FROM public.trivia_scores WHERE session_id=$1',[nothing.s])).id;
  const spin=async()=>(await one('SELECT public.fn_trivia_prize_wheel_spin($1) r',[score])).r;
  assert.deepEqual(await spin(),{success:false,error:'activity_limit',limit_reached:true});
  assert.equal((await one('SELECT count(*)::int n FROM public.trivia_prize_wheel_spins WHERE score_id=$1',[score])).n,0);
  await nextDate(id);assert.equal((await spin()).success,true);assert.equal((await spin()).deduped,true);
 }
 // A wheel prize larger than the room pays the room, and the record says what was paid.
 {
  let checked=0;
  for(let i=0;i<40 && !checked;i++) {
   const id=await person();const r=await run(id,0,'daily');
   await root.query(`UPDATE smarter_private.diamond_activity_days SET awarded=297 WHERE user_id=$1`,[id]);
   const score=(await one('SELECT id FROM public.trivia_scores WHERE session_id=$1',[r.s])).id;
   const w=(await one('SELECT public.fn_trivia_prize_wheel_spin($1) r',[score])).r;
   if(w.prize_type==='diamonds') {checked++;assert.equal(w.prize_amount,3);assert.equal(await balance(id),13);}
  }
  assert.equal(checked,1);
 }

 // ── First purchase ──
 {
  const id=await person();
  for(let i=0;i<6;i++) await award(id,'training_reward','t:'+id+':'+i,{reward_diamonds:50});
  const buy=async()=>{const p=(await one("INSERT INTO public.diamond_purchases(user_id,package_name,diamonds_amount,bonus_diamonds,price_usd) VALUES($1,'starter',100,0,1) RETURNING id",[id])).id;
   return {p,settle:async()=>(await one('SELECT public.settle_diamond_card_purchase_atomic($1,$2,$3) r',[p,'cs_live_'+p,'pi_'+p])).r};};
  const first=await buy();const settled=await first.settle();
  assert.equal(settled.success,true);assert.equal(settled.new_balance,500);
  assert.equal((await first.settle()).duplicate,true);
  assert.equal((await (await buy()).settle()).new_balance,600);
  assert.equal((await one("SELECT count(*)::int n FROM public.diamond_transactions WHERE user_id=$1 AND transaction_type='first_purchase' AND amount=100",[id])).n,1);
  assert.equal(await counted(id),300);
 }

 // ── The lifetime grant ──
 {
  const grant=async id=>(await one("SELECT public.grant_lifetime_vip_monthly_diamonds($1,date_trunc('month',now() AT TIME ZONE 'America/Chicago')::date) r",[id])).r;
  const human=await person({vip:true,tier:'lifetime'}),horse=await person({vip:true,tier:'lifetime',horse:true}),held=await person({vip:true,tier:'lifetime',horse:true});
  assert.deepEqual([(await grant(human)).amount,(await grant(human)).duplicate,await balance(human)],[2000,true,2000]);
  assert.deepEqual(await grant(horse),{success:false,error:'not_eligible',reason:'lifetime_grant_stopped_for_horses'});
  assert.equal(await balance(horse),0);
  await root.query("INSERT INTO public.lifetime_vip_diamond_lots(user_id,grant_month,status) VALUES($1,date_trunc('month',now() AT TIME ZONE 'America/Chicago')::date,'active')",[held]);
  assert.equal((await grant(held)).duplicate,true,'a lot already granted is left alone');
 }

 // ── The check-in and its readouts sit inside the cap ──
 {
  await root.query("ALTER TABLE smarter_private.daily_v1_rollout DISABLE TRIGGER daily_reward_scheduled_cutover; UPDATE smarter_private.daily_v1_rollout SET starts_on=current_date-40,mode='active'; ALTER TABLE smarter_private.daily_v1_rollout ENABLE TRIGGER daily_reward_scheduled_cutover;");
  await root.query(`ALTER TABLE smarter_private.daily_v1_reward_terms DISABLE TRIGGER daily_reward_terms_are_versioned;
   UPDATE smarter_private.daily_v1_reward_terms SET effective_on='${day}' WHERE version=2; ALTER TABLE smarter_private.daily_v1_reward_terms ENABLE TRIGGER daily_reward_terms_are_versioned;`);
  const id=await person(),mine=await session(id);await mine.query('SET ROLE authenticated');
  const visit=async()=>(await mine.query("SELECT public.sp_daily_rewards_v1('hub','visit') s")).rows[0].s;
  assert.equal((await visit()).receipt.diamonds,5);assert.equal(await counted(id),5);
  await visit();assert.equal(await counted(id),5);
  const caps=(await one('SELECT public.fn_ca_daily_bonus_caps($1,false) c',[id])).c;
  assert.deepEqual([caps.daily_cap,caps.daily_used,caps.daily_remaining,caps.monthly_cap,caps.monthly_used],[300,5,295,3000,5]);
  const full=await person(),other=await session(full);
  for(let i=0;i<6;i++) await award(full,'training_reward','t:'+full+':'+i,{reward_diamonds:50});
  await other.query('SET ROLE authenticated');
  const refused=(await other.query("SELECT public.sp_daily_rewards_v1('hub','visit') s")).rows[0].s;
  assert.equal(refused.claimed,true);assert.equal(refused.receipt.diamonds,0);assert.equal(refused.receipt.fundingReason,'daily_cap');assert.equal(refused.funded,false);
 }
 // The limits are rows. A version in force is never rewritten, and a new one is dated after today.
 await assert.rejects(()=>root.query('UPDATE smarter_private.diamond_activity_terms SET daily_limit=9999,daily_limit_vip=9999'),/Never Rewritten/);
 await assert.rejects(()=>root.query("INSERT INTO smarter_private.diamond_activity_terms SELECT 2,current_date-3,daily_limit,daily_limit_vip,window30_limit,window30_limit_vip,social_daily_limit,easter_egg_max,'late' FROM smarter_private.diamond_activity_terms"),/Future Chicago Date/);
 await root.query("INSERT INTO smarter_private.diamond_activity_terms SELECT 2,$1::date+1,400,800,4000,8000,60,100,'test' FROM smarter_private.diamond_activity_terms",[day]);
 assert.equal((await one('SELECT daily_limit n FROM smarter_private.diamond_activity_allowance($1,$2,$3::date+1)',[randomUUID(),'trivia',day])).n,400);
 assert.equal((await one("SELECT ok FROM public.economy_invariants() WHERE check_name='easter_eggs_inside_the_activity_cap'")).ok,true);
 assert.match((await one("SELECT verdict FROM public.fn_ca_diamond_cap_headroom(1) WHERE engine='trivia'")).verdict,/diamond_activity_terms/);
 assert.equal((await one("SELECT count(*)::int n FROM public.test_incidents WHERE rule='DR7:ledger_write_failed'")).n,0);
 console.log('PASS PostgreSQL: one activity cap for free, VIP and horse accounts, social and egg limits, rolling window, VIP lapse, replays, races, refused bypass, Challenge claims with parts, trivia runs and wheel, first purchase, lifetime grant, check-in');
 // ── A budget line shows what was spent, and refuses nobody ──
 {
  const BUDGET=process.env.BUDGET_MIGRATION || '20261223071429_a_reward_budget_line_shows_what_was_spent';
  await root.query(await slurp('scripts/ci/fixtures/diamond-activity-cap/budgets-20261223.sql'));
  const budgets=await slurp('supabase/migrations/'+BUDGET+'.sql');
  const reviewed=[...budgets.matchAll(/^-- @replaces-md5: (\S+)=([0-9a-f]{32})$/gm)];
  assert.equal(reviewed.length,2);
  for(const [,signature,hash] of reviewed)
   assert.equal((await one('SELECT md5(pg_get_functiondef($1::regprocedure)) h',[signature])).h,hash,'the reviewed body of '+signature);
  const period=(await one("SELECT to_char(now() AT TIME ZONE 'America/Chicago','YYYY-MM') p")).p;
  const line=async(engine,p=period)=>one('SELECT * FROM public.diamond_reward_budgets WHERE engine=$1 AND period=$2',[engine,p]);
  const spent=async(engine,p=period)=>Number((await one('SELECT public.fn_ca_diamond_engine_spent($1,$2) n',[p,engine])).n);
  const appended=async engine=>Number((await one('SELECT coalesce(sum(amount),0) n FROM public.ca_diamond_engine_spend WHERE engine=$1 AND period=$2',[engine,period])).n);
  // The defect: the ledger has the awards above, and the column beside the plan says 0.
  const before=await appended('catalog_v2');
  assert.ok(before>0);assert.equal(Number((await line('catalog_v2')).spent_diamonds),0);
  await root.query("INSERT INTO public.diamond_reward_budgets(period,engine,budget_diamonds,spent_diamonds) VALUES('2026-09','daily_challenges',10,74505)");
  await root.query(budgets);
  if(process.argv.includes('--post-images')) {
   const out={};
   for(const [,signature] of reviewed) out[signature]=(await one('SELECT md5(pg_get_functiondef($1::regprocedure)) h',[signature])).h;
   console.log(JSON.stringify(out));
  }
  const checks=[...budgets.matchAll(/^-- @live-proof: (.+)$/gm)].map(m=>m[1]);
  assert.equal(checks.length,3);
  for(const expression of checks) assert.equal((await one('SELECT ('+expression+') passed')).passed,true,expression);
  await service(root);
  assert.equal(await spent('daily_challenges','2026-09'),74505,'the opening figure is kept');
  assert.equal(await spent('catalog_v2'),before);
  await assert.rejects(()=>root.query('SELECT spent_diamonds FROM public.diamond_reward_budgets'),/does not exist/,'the old name is an error, not a 0');
  // A plan of nothing is passed by the first award: it is paid, counted once, and named by the report.
  await root.query("UPDATE public.diamond_reward_budgets SET budget_diamonds=0 WHERE engine='catalog_v2' AND period=$1",[period]);
  const id=await person();
  const paid=await award(id,'training_reward','budget:'+id,{reward_diamonds:50});
  await award(id,'training_reward','budget:'+id,{reward_diamonds:50});
  assert.equal(paid.awarded,50);assert.equal(await balance(id),50);
  assert.equal(await spent('catalog_v2'),before+50);assert.equal(await appended('catalog_v2'),before+50);
  const report=await one('SELECT * FROM public.fn_ca_diamond_budget_reality($1) WHERE engine=$2',[period,'catalog_v2']);
  assert.equal(Number(report.actual),before+50);assert.match(report.verdict,/BUDGETED ZERO, ISSUED/);
  // A month with no line yet opens one, carrying the last plan forward.
  await root.query("DELETE FROM public.diamond_reward_budgets WHERE engine='catalog_v2' AND period>='2026-12'");
  await root.query("INSERT INTO public.diamond_reward_budgets(period,engine,budget_diamonds) VALUES('2026-11','catalog_v2',777) ON CONFLICT(period,engine) DO UPDATE SET budget_diamonds=777");
  assert.equal((await award(id,'training_reward','budget2:'+id,{reward_diamonds:50})).awarded,50);
  const opened=await line('catalog_v2');
  assert.deepEqual([Number(opened.budget_diamonds),Number(opened.issued_before_ledger)],[777,0]);
  assert.equal(await spent('catalog_v2'),before+100);
  assert.equal((await one("SELECT count(*)::int n FROM public.test_incidents WHERE rule='DR7:ledger_write_failed'")).n,0);
  console.log('PASS PostgreSQL: a reward budget line shows what was spent, opens itself each month and refuses nobody');
 }
} finally {
 for(const c of connections) await c.end().catch(()=>{});
 await admin.query('DROP DATABASE IF EXISTS '+db+' WITH (FORCE)').catch(()=>{});
 await admin.end();
}
// The free first week pays the VIP double (20261223120116), on top of the cap, in its own scratch database.
await import('./test-free-week-daily-double-postgres.mjs');
