#!/usr/bin/env node
/**
 * Starts with an empty local PostgreSQL test database. Two independent database connections
 * race member operations. No production URL, password or member identifier is accepted.
 * PGUSER, PGPORT and PGHOST (loopback or a Unix socket) may select the scratch cluster.
 */
import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {Client} from 'pg';

const host=process.env.PGHOST || '127.0.0.1';
assert.ok(['127.0.0.1','::1','localhost'].includes(host) || host.startsWith('/'), 'Local Cluster Required');
const admin=new Client({host,database:'postgres'});
const db='test_daily_rewards_'+randomUUID().replaceAll('-','');
const id='10000000-0000-4000-8000-000000000001';
const other='10000000-0000-4000-8000-000000000002';
const connections=[];
const slurp=path=>readFile(new URL(path,import.meta.url),'utf8');
async function member(uid) {
 const c=new Client({host,database:db});await c.connect();connections.push(c);
 await c.query("SELECT set_config('request.jwt.claim.sub',$1,false)",[uid]);
 return c;
}
async function rpc(c,l,a='status',opts={}) {
 const {day=null,item=null,objective=null,answer=null}=opts;
 return (await c.query('SELECT public.sp_daily_rewards_v1($1,$2,$3::date,$4,$5::int,$6) AS state',[l,a,day,item,objective,answer])).rows[0].state;
}
await admin.connect();
try {
 await admin.query('CREATE DATABASE '+db);
 const first=await member(id),second=await member(id);
 const one=async(sql,args=[]) => (await first.query(sql,args)).rows[0];
 // These roles are instance-level; support a fresh scratch cluster or an existing local Supabase cluster.
 let fixture=await slurp('../../scripts/ci/fixtures/member-daily-rewards/schema.sql');
 for(const role of ['anon','authenticated','service_role']) {
  if((await one('select exists(select from pg_roles where rolname=$1) found',[role])).found) fixture=fixture.replace('CREATE ROLE '+role+';','');
 }
 await first.query(fixture);
 const desk=await slurp('../../supabase/migrations/20260930131500_every_diamond_staff_door_needs_a_live_session.sql');
 const settlement=desk.match(/CREATE OR REPLACE FUNCTION public\.fn_ca_diamond_adjustment_settle\([\s\S]*?END \$function\$;/)?.[0];
 assert.ok(settlement,'canonical live-session settlement definition');
 await first.query(settlement);
 assert.equal((await one("SELECT md5(pg_get_functiondef('public.fn_ca_diamond_adjustment_settle(uuid)'::regprocedure)) h")).h,
  '909dd285ffdb39ea90ab00bb2302642d');
 const issuer=process.argv[2] ? await readFile(process.argv[2],'utf8') : await slurp('../../scripts/ci/fixtures/member-daily-rewards/issuers.sql');
 await first.query(issuer);
 const migration=await slurp('../../supabase/migrations/20261205234210_member_daily_rewards_share_one_journal.sql');
 await first.query(migration);
 const popupMigration=await slurp('../../supabase/migrations/20261206064019_suppress_arena_check_in_entry_prompt.sql');
 await first.query(popupMigration);
 // The fixture must reconstruct the captured native issuer, not a success-only substitute.
 for(const [signature,hash] of [
  ['public.award_diamonds_v2(uuid,text,text,text,jsonb)','cf1e0cb9ce77e2f354ca2445b184453b'],
  ['public.fn_ca_daily_bonus_caps(uuid,boolean)','a66987fab793c188ff6adeaa914e923b'],
  ['smarter_private.daily_v1_wallet_has_room(uuid,date)','20ebe9a5ce5e37fdc5c0b59ed9f88404']
 ]) assert.equal((await one('SELECT md5(pg_get_functiondef($1::regprocedure)) h',[signature])).h,hash,signature);
 const recoveryMigration=await slurp('../../supabase/migrations/20261207235143_preserve_verified_daily_mission_progress.sql');
 await first.query(recoveryMigration);
 for(const [,expression] of recoveryMigration.matchAll(/^-- @live-proof: (.+)$/gm)) {
  assert.equal((await one('SELECT ('+expression+') AS passed')).passed,true);
 }
 const liveProofs=[...migration.matchAll(/^-- @live-proof: (.+)$/gm)].map(match=>match[1]);
 assert.equal(liveProofs.length,3);
 for (const expression of liveProofs) assert.equal((await one('SELECT ('+expression+') AS passed')).passed,true);
 const day=(await one("SELECT ((now() AT TIME ZONE 'America/Chicago')::date)::text AS d")).d;
 assert.equal((await rpc(first,'hub')).program,'legacy');
 await first.query('INSERT INTO profiles(id,diamond_multiplier,is_vip,vip_tier) VALUES($1,3,true,\'lifetime\'),($2,1,false,NULL)',[id,other]);
 await first.query('INSERT INTO auth.users(id) VALUES ($1),($2)',[id,other]);
 await first.query("INSERT INTO club_members VALUES($1,true,'active',NULL)",[id]);
 // Travel To The Coordinated Cutover In This Disposable Database Only.
 await first.query("ALTER TABLE smarter_private.daily_v1_rollout DISABLE TRIGGER daily_reward_scheduled_cutover; UPDATE smarter_private.daily_v1_rollout SET starts_on=current_date-9,mode='active'; ALTER TABLE smarter_private.daily_v1_rollout ENABLE TRIGGER daily_reward_scheduled_cutover;");
 await first.query("INSERT INTO diamond_transactions(user_id,transaction_type,amount,created_at) SELECT $1,'daily_login',5,(current_date-i-12)::timestamp FROM generate_series(1,6)i",[id]);
 const ordinaryUser=await member(other);
 assert.equal((await rpc(ordinaryUser,'missions')).program,'daily_v1');
 assert.equal((await rpc(ordinaryUser,'arena')).eligible,false);
 assert.equal((await one('SELECT count(*)::int n FROM smarter_private.daily_v1_members')).n,0);
 await first.query('UPDATE profiles SET is_horse=true WHERE id=$1',[other]);
 assert.equal((await rpc(ordinaryUser,'missions')).program,'legacy');
 await first.query('UPDATE profiles SET is_horse=false WHERE id=$1',[other]);
 assert.equal((await one("SELECT has_function_privilege('anon','public.sp_daily_rewards_v1(text,text,date,text,integer,text)','EXECUTE') AS allowed")).allowed,false);
 // Existing Private Schema Grants Survive. Every Raw Reward Relation And Internal Helper Is Private.
 assert.equal((await one("SELECT has_schema_privilege('authenticated','smarter_private','USAGE') AND has_function_privilege('authenticated','smarter_private.existing_member_read()','EXECUTE') AS allowed")).allowed,true);
 for (const role of ['anon','authenticated','service_role']) {
  const {rows:relations}=await first.query("SELECT c.oid FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='smarter_private' AND c.relkind IN ('r','v') AND starts_with(c.relname,'daily_v1_')");
  const {rows:helpers}=await first.query("SELECT p.oid FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='smarter_private' AND starts_with(p.proname,'daily_v1_')");
  assert.equal(relations.length,12); assert.equal(helpers.length,17);
  for (const {oid} of relations) assert.equal((await one("SELECT has_table_privilege($1::name,$2::oid,'SELECT,INSERT,UPDATE,DELETE') AS allowed",[role,oid])).allowed,false);
  for (const {oid} of helpers) assert.equal((await one("SELECT has_function_privilege($1::name,$2::oid,'EXECUTE') AS allowed",[role,oid])).allowed,false);
 }
 await first.query('SET ROLE authenticated');await second.query('SET ROLE authenticated');
 // A cached client on each device can still ask to present the automatic dialog.
 // The read must leave a new member's first reward available for a manual claim.
 const beforePopup=await rpc(first,'arena');
 const requests=await Promise.all([rpc(first,'arena','shown',{day}),rpc(second,'arena','shown',{day})]);
 for(const response of requests) {
  assert.deepEqual(response,{...beforePopup,canShow:false,newVisit:false,accepted:false});
 }
 await first.query('RESET ROLE');
 for(const table of ['daily_v1_members','daily_v1_days','daily_v1_shown','daily_v1_ownership']) {
  assert.equal((await one('SELECT count(*)::int n FROM smarter_private.'+table)).n,0);
 }
 await first.query('SET ROLE authenticated');
 assert.equal((await rpc(first,'hub')).claimed,false);
 const visits=await Promise.all([rpc(first,'hub','visit'),rpc(second,'hub','visit')]);assert.equal(visits.filter(x=>x.newVisit).length,1);
 assert.deepEqual(visits[0].receipt.items,['stamp-7']);
 const chosen=await Promise.all(visits.map((s,i)=>rpc([first,second][i],'hub','claim',{day,item:s.choices[i]})));
 assert.deepEqual(chosen[0].receipt,chosen[1].receipt);
 assert.equal(chosen[0].receipt.items.length,2);
 const skin=chosen[0].receipt.items[1];assert.equal((await rpc(first,'hub','equip',{item:skin})).equipped[0].item,skin);
 const shown=await rpc(first,'arena','shown');assert.equal(shown.canShow,false);
 const arena=await Promise.all([rpc(first,'arena','claim',{day,item:'arena-bank'}),rpc(second,'arena','claim',{day,item:'arena-rabbit'})]);
 assert.deepEqual(arena[0].receipt,arena[1].receipt);
 await first.query('RESET ROLE');
 assert.equal((await one('SELECT count(*)::int n FROM feature_purchases')).n,1);
 const answers=(await first.query("SELECT n,correct FROM smarter_private.daily_v1_tasks WHERE slot=1 ORDER BY n")).rows;
 const answer=i=>({day,objective:i,answer:answers[i].correct || 'The River Completes A Straight.'});
 assert.equal((await rpc(first,'missions','answer',{day,objective:0,answer:'Incorrect'})).ok,false);
 await rpc(first,'missions','answer',answer(0));
 // Fail the ledger INSERT *after* the wallet UPDATE, under a real member JWT and role.
 await first.query(`CREATE FUNCTION public.test_refuse_mission_wallet() RETURNS trigger LANGUAGE plpgsql AS $$
 BEGIN RAISE EXCEPTION 'fixture wallet guard' USING ERRCODE='42501'; END $$;
 CREATE TRIGGER test_refuse_mission_wallet BEFORE INSERT ON public.diamond_transactions FOR EACH ROW
 WHEN (NEW.transaction_type='daily_v1_mission') EXECUTE FUNCTION public.test_refuse_mission_wallet();`);
 const pending=await rpc(second,'missions','answer',answer(1));
 assert.equal(pending.accepted,true);
 assert.equal(pending.tasks.filter(t=>t.completed).length,2);
 assert.equal(pending.receipt.fundingReason,'issuer_unavailable');
 assert.deepEqual(pending.receipt.items,['mission-seal']);
 assert.equal(pending.diamonds,0);
 assert.equal((await rpc(second,'missions','history')).history[0].fundingReason,'issuer_unavailable');
 assert.equal((await one('SELECT diamonds::int AS balance FROM public.profiles WHERE id=$1',[id])).balance,0);
 await first.query('DROP TRIGGER test_refuse_mission_wallet ON public.diamond_transactions');
 // An unexpected data-integrity error must still abort the issuer transaction.
 await first.query(`CREATE FUNCTION public.test_journal_constraint() RETURNS trigger LANGUAGE plpgsql AS $$
 BEGIN RAISE EXCEPTION 'fixture constraint' USING ERRCODE='23514'; END $$;
 CREATE TRIGGER test_journal_constraint BEFORE UPDATE ON smarter_private.daily_v1_days FOR EACH ROW
 WHEN (NEW.diamonds=4) EXECUTE FUNCTION public.test_journal_constraint();`);
 await assert.rejects(()=>rpc(second,'missions','claim',{day}),error=>error.code==='23514');
 assert.equal((await one('SELECT diamonds::int AS balance FROM public.profiles WHERE id=$1',[id])).balance,0);
 await first.query('DROP TRIGGER test_journal_constraint ON smarter_private.daily_v1_days');
 // Move only the disposable member's synthetic rows across midnight, then unwind to retry today's receipt.
 await first.query('BEGIN');
 const yesterday=(await one("SELECT ($1::date-1)::text d",[day])).d;
 await first.query("UPDATE smarter_private.daily_v1_days SET reward_date=$2 WHERE user_id=$1 AND lane='missions'",[id,yesterday]);
 await first.query('UPDATE smarter_private.daily_v1_answers SET reward_date=$2 WHERE user_id=$1',[id,yesterday]);
 const archivedPending=await rpc(first,'missions','history');
 assert.equal(archivedPending.claimed,false);
 assert.equal(archivedPending.history[0].date,yesterday);
 assert.equal(archivedPending.history[0].fundingReason,'issuer_unavailable');
 assert.equal((await rpc(first,'missions','claim',{day:yesterday})).error,'reward_date_changed');
 await first.query('ROLLBACK');
 const paid=await Promise.all([rpc(first,'missions','claim',{day}),rpc(second,'missions','sync')]);
 assert.deepEqual(paid[0].receipt,paid[1].receipt);
 assert.equal(paid[0].diamonds,4);assert.equal(paid[0].remaining7,8);
 await rpc(first,'missions','answer',answer(2));
 assert.equal((await one("SELECT sum(amount)::int amount FROM diamond_transactions WHERE transaction_type='daily_v1_mission'")).amount,4);
 const reference=(await one("SELECT reference_id FROM diamond_transactions WHERE transaction_type='daily_v1_mission'")).reference_id;
 assert.equal(reference,'challenge_claim:daily_v1_mission:'+id+':'+day);
 assert.equal((await one("SELECT public.award_diamonds_v2($1,'daily_login','old',NULL,'{}') a",[id])).a.reason,'passport_owns_attendance');
 assert.equal((await one('SELECT public.fn_ca_daily_bonus_eligibility($1) e',[id])).e,'daily_v1');
 // Exercise The Account's Actual Prior Days, Remaining Issuer Allowance, Trial Expiry, Archives And Shared Evidence.
 const currentChoices=await rpc(first,'hub');
 assert.equal(currentChoices.day,7);
 for (let i=1;i<=7;i++) assert.ok(currentChoices.owned.includes('stamp-'+i));
 assert.equal((await one("SELECT has_function_privilege('anon','public.sp_daily_public_profile_cosmetics_v1(uuid)','EXECUTE') allowed")).allowed,false);
 assert.equal((await one("SELECT has_function_privilege('authenticated','public.sp_daily_public_profile_cosmetics_v1(uuid)','EXECUTE') allowed")).allowed,false);
 assert.equal((await one("SELECT has_function_privilege('service_role','public.sp_daily_public_profile_cosmetics_v1(uuid)','EXECUTE') allowed")).allowed,true);
 await first.query("INSERT INTO public.ca_daily_bonus_claims VALUES($1,current_date-12,2,'{\"streak\":4,\"revealed\":{\"lucky\":2}}','{\"kind\":\"mystery\"}','{\"diamonds\":8}',now()-interval '12 days')",[id]);
 await first.query("INSERT INTO public.diamond_bonus_spin_tickets VALUES(gen_random_uuid(),$1,current_date-12,10,100,NULL)",[id]);
 const archive=await rpc(first,'arena','legacy');
 assert.equal(archive.legacyHistory[0].revealed.lucky,2);assert.equal(archive.legacyTickets[0].entryDiamonds,100);
 assert.equal((await rpc(first,'hub','legacy')).legacyHistory.length,6);
 const membership=await rpc(ordinaryUser,'arena','claim',{day,item:'arena-bank'});assert.equal(membership.error,'club_membership_required');
 // Insert Dated Evidence For A Different Ordinary Member Who Has Never Opened The New Program.
 await first.query("INSERT INTO public.diamond_transactions(user_id,transaction_type,amount,created_at) SELECT $1,'daily_login',5,(current_date-i-12)::timestamp FROM generate_series(1,729)i",[other]);
 await first.query("INSERT INTO public.ca_daily_bonus_days VALUES($1,current_date-15,now()-interval '15 days')",[other]);
 await first.query("INSERT INTO public.club_members VALUES($1,true,'active',NULL)",[other]);
 assert.equal((await rpc(ordinaryUser,'hub')).day,730);
 const annual=await rpc(ordinaryUser,'hub','visit');assert.ok(annual.receipt.items.includes('hub-record-730'));
 assert.equal(annual.receipt.day,730);assert.ok(annual.owned.includes('hub-record-365'));
 const granted=await rpc(ordinaryUser,'arena','claim',{day,item:'arena-cobalt'});assert.equal(granted.day,2);
 const trial=await rpc(ordinaryUser,'arena','equip',{item:'arena-cobalt'});
 assert.equal(trial.equipped[0].catalogSlot,'deck');assert.ok(Date.parse(trial.equipped[0].expiresAt)>Date.now()+23*3600000);
 const pre=(await first.query("SELECT n,owner FROM smarter_private.daily_v1_tasks WHERE slot=1 AND owner IS NOT NULL ORDER BY n LIMIT 1")).rows[0];
 assert.ok(pre);
 if(pre.owner==='trivia') await first.query("INSERT INTO public.trivia_session_results VALUES(gen_random_uuid(),$1,3,3,now())",[other]);
 else await first.query("INSERT INTO public.training_streak_activity_days VALUES($1,$2,gen_random_uuid(),now())",[other,day]);
 let synced=await rpc(ordinaryUser,'missions','sync');
 assert.equal(synced.tasks.filter(t=>t.completed).length,1);
 assert.equal((await rpc(ordinaryUser,'missions','sync')).tasks.filter(t=>t.completed).length,1);
 const free=[0,1,2].filter(n=>n!==pre.n);
 synced=await rpc(ordinaryUser,'missions','answer',answer(free[0]));
 assert.equal(synced.claimed,true);assert.equal(synced.diamonds,0);
 await first.query("INSERT INTO smarter_private.daily_v1_days(user_id,lane,reward_date,ordinal,items,diamonds) SELECT $1,'missions',$2::date-i,i+10,ARRAY['mission-seal','mission-diamonds'],4 FROM generate_series(1,3)i",[other,day]);
 let capped=await rpc(ordinaryUser,'missions','answer',answer(free[1]));assert.equal(capped.diamonds,0);assert.equal(capped.remaining7,0);
 await first.query("UPDATE smarter_private.daily_v1_days SET diamonds=0 WHERE user_id=$1 AND reward_date<$2 AND lane='missions'",[other,day]);
 await first.query("INSERT INTO smarter_private.daily_v1_days(user_id,lane,reward_date,ordinal,items,diamonds) SELECT $1,'missions',$2::date-i,i+100,ARRAY['mission-seal','mission-diamonds'],4 FROM generate_series(8,19)i",[other,day]);
 capped=await rpc(ordinaryUser,'missions','claim',{day});assert.equal(capped.remaining30,0);assert.equal(capped.diamonds,0);
 await first.query("UPDATE smarter_private.daily_v1_days SET diamonds=0 WHERE user_id=$1 AND reward_date<$2 AND lane='missions'",[other,day]);
 await first.query("INSERT INTO public.ca_payout_freeze VALUES('diamond_issuance',NULL)");
 const frozen=await rpc(ordinaryUser,'missions','claim',{day});assert.equal(frozen.diamonds,0);assert.equal(frozen.funded,false);
 await first.query("UPDATE public.ca_payout_freeze SET cleared_at=now() WHERE scope='diamond_issuance'");
 assert.equal((await rpc(ordinaryUser,'missions','claim',{day})).diamonds,4);
 assert.equal((await rpc(first,'missions','save_note',{item:'mission-worksheet',answer:'Private Tactical Note'})).ok,false);
 // Run the production Staff Desk settlement against isolated staff sessions and a disposable mint ledger.
 const recoverUser=randomUUID(), proposer=randomUUID(), approver=randomUUID();
 const historyDay=(await one("SELECT ($1::date-2)::text d",[day])).d;
 await first.query('INSERT INTO profiles(id) VALUES($1)',[recoverUser]);
 await first.query('INSERT INTO auth.users(id) VALUES($1)',[recoverUser]);
 const recoveryMember=await member(recoverUser);
 await rpc(recoveryMember,'missions','sync');
 await first.query("UPDATE smarter_private.daily_v1_members SET missions_baseline=6 WHERE user_id=$1",[recoverUser]);
 await first.query("INSERT INTO smarter_private.daily_v1_answers VALUES($1,$2::date,0,'daily_v1',$2::date::text||':0',NULL)",[recoverUser,historyDay]);
 const {case_id}=await one(`INSERT INTO smarter_private.daily_v1_recovery_cases
  (user_id,reward_date,first_request_at,first_failure_at,evidence_sha256,failed_attempts)
  VALUES($1,$2::date,$2::date::timestamp AT TIME ZONE 'America/Chicago',
    ($2::date::timestamp AT TIME ZONE 'America/Chicago')+interval '10 milliseconds',repeat('a',64),3) RETURNING case_id`,[recoverUser,historyDay]);
 const staff=await member(approver);
 await first.query('INSERT INTO public.test_live_staff VALUES ($1,true),($2,true)',[proposer,approver]);
 await first.query('INSERT INTO public.profiles(id) VALUES($1),($2)',[proposer,approver]);
 async function proposeFixture({uid=recoverUser,date=historyDay,caseId=case_id,amount=4,approvedBy=approver,reason}={}) {
  const adjustment=randomUUID();
  await first.query(`INSERT INTO public.ca_manual_adjustments(id,asset,target_kind,target_id,amount,status,reason,actor,approver,approved_at)
   VALUES($1,'diamonds','diamond_wallet',$2,$3,'approved',$4,$5,$6,now())`,
   [adjustment,uid,amount,reason ?? 'Daily Missions recovery '+date+' case '+caseId,proposer,approvedBy]);
  return adjustment;
 }
 const settle=async(c,adjustment)=>(await c.query('SELECT public.fn_ca_diamond_adjustment_settle($1) r',[adjustment])).rows[0].r;
 const valid=await proposeFixture();
 assert.equal((await settle(recoveryMember,valid)).refused_reason,'platform_staff_only');
 await first.query('UPDATE public.test_live_staff SET live=false WHERE user_id=$1',[approver]);
 assert.equal((await settle(staff,valid)).refused_reason,'diamond_staff_session_required');
 await first.query('UPDATE public.test_live_staff SET live=true WHERE user_id=$1',[approver]);
 assert.equal((await settle(staff,valid)).refused_reason,'diamond_correction_source_not_authorized');
 await first.query("INSERT INTO public.ca_diamond_correction_source VALUES(1,'new_issuance')");
 async function correction(options) {
  return settle(staff,await proposeFixture(options));
 }
 await assert.rejects(()=>correction({caseId:randomUUID()}),/verified|Missing/);
 await assert.rejects(()=>correction({uid:id}),/Missing/);
 await assert.rejects(()=>correction({amount:8}),/four-diamond/);
 await assert.rejects(()=>correction({approvedBy:proposer}),/independent approval/);
 const tomorrow=(await one("SELECT ($1::date+1)::text d",[day])).d;
 await assert.rejects(()=>correction({date:tomorrow}),/future Chicago date/);
 // A future funded endpoint can overlap the restored date's 7-day window.
 await first.query(`INSERT INTO smarter_private.daily_v1_days(user_id,lane,reward_date,ordinal,items,diamonds)
  SELECT $1,'missions',$2::date+i,i+15,ARRAY['mission-seal','mission-diamonds'],4 FROM generate_series(-1,2)i WHERE i<>0`,[recoverUser,historyDay]);
 await assert.rejects(()=>correction(),/Funding limits/);
 await first.query('DELETE FROM smarter_private.daily_v1_days WHERE user_id=$1',[recoverUser]);
 await first.query("INSERT INTO smarter_private.daily_v1_answers VALUES($1,$2::date,0,'daily_v1',$2::date::text||':0',NULL)",[recoverUser,day]);
 await assert.rejects(()=>correction(),/current board/);
 await first.query("DELETE FROM smarter_private.daily_v1_answers WHERE user_id=$1 AND reward_date=$2",[recoverUser,day]);
 assert.equal((await one('SELECT diamonds::int AS balance FROM public.profiles WHERE id=$1',[recoverUser])).balance,0);
 assert.equal((await one('SELECT count(*)::int n FROM public.ca_mint_ledger')).n,0);
 assert.equal((await one("SELECT count(*)::int n FROM public.diamond_transactions WHERE transaction_type='mint'")).n,0);
 const retryStaff=await member(approver);
 const outcomes=await Promise.all([settle(staff,valid),settle(retryStaff,valid)]);
 assert.equal(outcomes.filter(r=>r.replayed).length,1);
 assert.ok(outcomes.every(r=>r.ok && r.adjustment_id===valid));
 const correctedId=valid;
 await assert.rejects(()=>correction(),/already settled/);
 const recovered=(await rpc(recoveryMember,'missions','history')).history[0];
 assert.equal(recovered.date,historyDay);
 assert.equal(recovered.day,7);
 assert.equal(recovered.diamonds,4);
 assert.deepEqual(recovered.items,['mission-seal','mission-missionace','mission-diamonds']);
 assert.equal(recovered.fundingReason,'staff_correction');
 assert.equal((await rpc(recoveryMember,'missions')).day,8);
 assert.equal((await one('SELECT count(*)::int n FROM smarter_private.daily_v1_answers WHERE user_id=$1',[recoverUser])).n,1);
 assert.equal((await one('SELECT count(*)::int n FROM public.ca_mint_ledger')).n,1);
 assert.equal((await one('SELECT adjustment_id FROM smarter_private.daily_v1_recovery_cases WHERE case_id=$1',[case_id])).adjustment_id,correctedId);
 assert.equal((await one('SELECT diamonds::int AS balance FROM public.profiles WHERE id=$1',[recoverUser])).balance,4);
 assert.deepEqual(await one(`SELECT count(*)::int n,coalesce(sum(amount),0)::int amount
  FROM public.diamond_transactions WHERE user_id=$1 AND reference_id=$2`,
  [recoverUser,'diamond-adjustment:'+correctedId+':mint:player']),{n:1,amount:4});
 assert.equal((await one(`SELECT count(*)::int n FROM public.ca_mint_ledger m
  JOIN public.diamond_transactions t ON t.id=m.diamond_tx_id
  WHERE m.op_id=$1 AND m.holder_id=$2 AND m.asset='diamonds' AND m.action='mint'
   AND m.holder_type='player' AND m.amount=4 AND t.user_id=$2 AND t.reference_id=m.op_id
   AND t.transaction_type='mint' AND t.source='the_mint' AND t.amount=4`,
  ['diamond-adjustment:'+correctedId+':mint:player',recoverUser])).n,1);
 // Today's native and staff paths share the member lock.
 async function currentCase(offset) {
  const uid=randomUUID();
  await first.query('INSERT INTO profiles(id) VALUES($1)',[uid]);
  await first.query('INSERT INTO auth.users(id) VALUES($1)',[uid]);
  const client=await member(uid);
  await client.query('SET ROLE authenticated');
  await rpc(client,'missions','answer',answer(0));
  const evidence=await one(`INSERT INTO smarter_private.daily_v1_recovery_cases
   (user_id,reward_date,first_request_at,first_failure_at,evidence_sha256,failed_attempts)
   VALUES ($1,$2::date,$2::date::timestamp AT TIME ZONE 'America/Chicago',
     ($2::date::timestamp AT TIME ZONE 'America/Chicago')+$3::int*interval '1 second',repeat('b',64),1) RETURNING case_id`,
   [uid,day,offset]);
  return {uid,client,adjustment:await proposeFixture({uid,date:day,caseId:evidence.case_id})};
 }
 const nativeFirst=await currentCase(10);
 await nativeFirst.client.query('BEGIN');
 await rpc(nativeFirst.client,'missions','answer',answer(0));
 await assert.rejects(()=>settle(staff,nativeFirst.adjustment),error=>error.code==='55P03');
 assert.equal((await one('SELECT count(*)::int n FROM public.ca_mint_ledger')).n,1);
 const nativePaid=await rpc(nativeFirst.client,'missions','answer',answer(1));
 await nativeFirst.client.query('COMMIT');
 assert.equal(nativePaid.diamonds,4);
 await assert.rejects(()=>settle(staff,nativeFirst.adjustment),/already has funding/);
 assert.equal((await one('SELECT diamonds::int AS balance FROM public.profiles WHERE id=$1',[nativeFirst.uid])).balance,4);
 assert.deepEqual(await one(`SELECT count(*)::int n,coalesce(sum(amount),0)::int amount
  FROM public.diamond_transactions WHERE user_id=$1 AND amount>0`,[nativeFirst.uid]),{n:1,amount:4});
 assert.equal((await one('SELECT count(*)::int n FROM public.ca_diamond_adjustment_receipts WHERE target_id=$1',[nativeFirst.uid])).n,0);

 const staffFirst=await currentCase(20);
 assert.equal((await settle(staff,staffFirst.adjustment)).ok,true);
 const beforeSecond=await rpc(staffFirst.client,'missions');
 assert.equal(beforeSecond.tasks.filter(t=>t.completed).length,1);
 assert.equal(beforeSecond.receipt.day,1);
 assert.equal(beforeSecond.receipt.diamonds,4);
 const afterSecond=await rpc(staffFirst.client,'missions','answer',answer(1));
 assert.equal(afterSecond.tasks.filter(t=>t.completed).length,2);
 assert.deepEqual(afterSecond.receipt,beforeSecond.receipt);
 assert.equal((await one('SELECT diamonds::int AS balance FROM public.profiles WHERE id=$1',[staffFirst.uid])).balance,4);
 assert.equal((await one("SELECT count(*)::int n FROM public.diamond_transactions WHERE user_id=$1 AND transaction_type='daily_v1_mission'",[staffFirst.uid])).n,0);
 assert.equal((await one('SELECT count(*)::int n FROM public.ca_diamond_adjustment_receipts WHERE target_id=$1',[staffFirst.uid])).n,1);
 assert.deepEqual(await one(`SELECT count(*)::int n,coalesce(sum(amount),0)::int amount
  FROM public.diamond_transactions WHERE user_id=$1 AND amount>0`,[staffFirst.uid]),{n:1,amount:4});
 // Real native issuer cap accounting must see receipt-backed corrections on their earned dates.
 // This synthetic catalog action exercises the ordinary catalog branch without a family exception.
 await first.query(`INSERT INTO public.diamond_reward_catalog
  VALUES('fixture_cap_reward',4,NULL,true,false,'training',true)`);
 const caps=async uid=>(await one('SELECT public.fn_ca_daily_bonus_caps($1,false) c',[uid])).c;
 const usage=async(uid,date)=>one(`SELECT daily::int,monthly::int
  FROM smarter_private.daily_v1_cap_usage($1,$2::date)`,[uid,date]);
 async function earned(uid,amount,date=day) {
  await first.query(`INSERT INTO public.diamond_transactions(user_id,transaction_type,amount,created_at)
   VALUES($1,'fixture_cap_reward',$2,($3::date::timestamp+interval '12 hours') AT TIME ZONE 'America/Chicago');`,[uid,amount,date]);
  await first.query('UPDATE public.profiles SET diamonds=diamonds+$2,diamond_balance=diamond_balance+$2 WHERE id=$1',[uid,amount]);
 }
 async function capMember() {
  const uid=randomUUID();
  await first.query('INSERT INTO profiles(id) VALUES($1)',[uid]);
  await first.query('INSERT INTO auth.users(id) VALUES($1)',[uid]);
  const client=await member(uid);
  await client.query('SET ROLE authenticated');
  await rpc(client,'missions','sync');
  return {uid,client};
 }
 async function registerHistorical(uid,date,offset) {
  await first.query('UPDATE smarter_private.daily_v1_members SET starts_on=least(starts_on,$2::date) WHERE user_id=$1',[uid,date]);
  await first.query("INSERT INTO smarter_private.daily_v1_answers VALUES($1,$2::date,0,'daily_v1',$2::date::text||':0',NULL)",[uid,date]);
  const evidence=await one(`INSERT INTO smarter_private.daily_v1_recovery_cases
   (user_id,reward_date,first_request_at,first_failure_at,evidence_sha256,failed_attempts)
   VALUES ($1,$2::date,($2::date::timestamp+interval '12 hours') AT TIME ZONE 'America/Chicago',
    (($2::date::timestamp+interval '12 hours') AT TIME ZONE 'America/Chicago')+$3::int*interval '1 second',repeat('c',64),1)
   RETURNING case_id`,[uid,date,offset]);
  return proposeFixture({uid,date,caseId:evidence.case_id});
 }
 async function issuerConnection(uid) {
  const client=await member(uid);
  await client.query('SET ROLE service_role');
  return client;
 }
 const nativeAward=async(client,uid,reference)=>(await client.query(
  "SELECT public.award_diamonds_v2($1,'fixture_cap_reward',$2,NULL,'{}') a",[uid,reference])).rows[0].a;
 async function waitForRowLock(pid) {
  const deadline=Date.now()+3000;
  while(Date.now()<deadline) {
   if((await one("SELECT wait_event_type='Lock' blocked FROM pg_stat_activity WHERE pid=$1",[pid])).blocked) return;
   await new Promise(resolve=>setTimeout(resolve,10));
  }
  assert.fail('The competing native issuer did not wait for the Staff Desk wallet row lock');
 }
 const capRace=await currentCase(30);
 await earned(capRace.uid,106);
 assert.equal((await caps(capRace.uid)).daily_used,106,'Registration and approval consume no allowance');
 const nativeCompetitor=await issuerConnection(capRace.uid);
 const nativePid=(await nativeCompetitor.query('SELECT pg_backend_pid() pid')).rows[0].pid;
 let competingAward;
 try {
  await staff.query('BEGIN');
  assert.equal((await settle(staff,capRace.adjustment)).ok,true);
  competingAward=nativeAward(nativeCompetitor,capRace.uid,'cap-race-after-correction');
  await waitForRowLock(nativePid);
  await staff.query('COMMIT');
 } finally {
  await staff.query('ROLLBACK');
 }
 const raceResult=await competingAward;
 const raceCaps=await caps(capRace.uid);
 const raceWallet=await one('SELECT diamonds::int balance FROM profiles WHERE id=$1',[capRace.uid]);
 // A fully spent later part of the same month must also block a historical correction.
 const monthStart=(await one("SELECT (date_trunc('year',$1::date::timestamp)-interval '1 month')::date::text d",[day])).d;
 const laterMonth=await capMember();
 const monthAdjustment=await registerHistorical(laterMonth.uid,monthStart,40);
 await first.query(`INSERT INTO public.diamond_transactions(user_id,transaction_type,amount,created_at)
  SELECT $1,'fixture_cap_reward',110,(($2::date+i)::timestamp+interval '12 hours') AT TIME ZONE 'America/Chicago'
   FROM generate_series(1,30)i`,[laterMonth.uid,monthStart]);
 await first.query('UPDATE profiles SET diamonds=3300,diamond_balance=3300 WHERE id=$1',[laterMonth.uid]);
 let laterMonthRefused=false;
 try { await settle(staff,monthAdjustment); }
 catch(error) { if(!/Funding limits/.test(error.message)) throw error; laterMonthRefused=true; }
 // Both regressions run before these assertions so a pre-fix proof reports the independent failures.
 console.log('Cap boundary observations',JSON.stringify({
  concurrentNative:{success:raceResult.success,reason:raceResult.reason,dailyUsed:raceCaps.daily_used,balance:raceWallet.balance},
  fullHistoricalMonth:{refused:laterMonthRefused}
 }));
 assert.deepEqual({success:raceResult.success,reason:raceResult.reason,dailyUsed:raceCaps.daily_used,balance:raceWallet.balance},
  {success:false,reason:'daily_cap',dailyUsed:110,balance:110});
 assert.equal(laterMonthRefused,true,'The full original Chicago calendar month is already spent');
 assert.deepEqual(await one(`SELECT count(*)::int n,coalesce(sum(amount),0)::int amount
  FROM public.diamond_transactions WHERE user_id=$1 AND transaction_type='mint'`,[laterMonth.uid]),{n:0,amount:0});
 assert.equal((await one('SELECT adjustment_id FROM smarter_private.daily_v1_recovery_cases WHERE user_id=$1',[laterMonth.uid])).adjustment_id,null);
 assert.equal((await settle(staff,capRace.adjustment)).replayed,true);
 assert.deepEqual(await usage(capRace.uid,day),{daily:110,monthly:110});
 assert.deepEqual(await one(`SELECT count(*)::int n,coalesce(sum(amount),0)::int amount
  FROM public.diamond_transactions WHERE user_id=$1 AND amount>0`,[capRace.uid]),{n:2,amount:110});
 // Native payment plus a registered recovery case is counted once, and a replay changes nothing.
 assert.deepEqual(await usage(nativeFirst.uid,day),{daily:4,monthly:4});
 assert.deepEqual(await usage(staffFirst.uid,day),{daily:4,monthly:4});
 // Unrelated approved administrative mints retain their existing cap exemption.
 const adminUser=await capMember();
 const unpaidCase=await registerHistorical(adminUser.uid,day,50);
 assert.deepEqual(await usage(adminUser.uid,day),{daily:0,monthly:0});
 await earned(adminUser.uid,106);
 const ordinaryAdmin=await proposeFixture({uid:adminUser.uid,amount:2500,reason:'Isolated ordinary administrative correction'});
 assert.equal((await settle(staff,ordinaryAdmin)).ok,true);
 assert.deepEqual(await usage(adminUser.uid,day),{daily:106,monthly:106});
 const ordinaryIssuer=await issuerConnection(adminUser.uid);
 assert.equal((await nativeAward(ordinaryIssuer,adminUser.uid,'admin-exclusion-native')).awarded,4);
 assert.equal((await nativeAward(ordinaryIssuer,adminUser.uid,'admin-exclusion-native')).reason,'duplicate');
 assert.deepEqual(await usage(adminUser.uid,day),{daily:110,monthly:110});
 await assert.rejects(()=>settle(staff,unpaidCase),/Funding limits/);
 // Separate dated corrections share the original month's remaining allowance.
 const sharedMonth=await capMember();
 const secondDate=(await one('SELECT ($1::date+7)::text d',[monthStart])).d;
 const firstHistorical=await registerHistorical(sharedMonth.uid,monthStart,60);
 const secondHistorical=await registerHistorical(sharedMonth.uid,secondDate,61);
 await earned(sharedMonth.uid,106,monthStart);
 await first.query(`INSERT INTO public.diamond_transactions(user_id,transaction_type,amount,created_at)
  SELECT $1,'fixture_cap_reward',110,(($2::date+i)::timestamp+interval '12 hours') AT TIME ZONE 'America/Chicago'
  FROM generate_series(1,30)i WHERE i<>7`,[sharedMonth.uid,monthStart]);
 await first.query('UPDATE profiles SET diamonds=3296,diamond_balance=3296 WHERE id=$1',[sharedMonth.uid]);
 assert.deepEqual(await usage(sharedMonth.uid,monthStart),{daily:106,monthly:3296});
 assert.equal((await settle(staff,firstHistorical)).ok,true);
 assert.deepEqual(await usage(sharedMonth.uid,monthStart),{daily:110,monthly:3300});
 assert.deepEqual(await usage(sharedMonth.uid,secondDate),{daily:0,monthly:3300});
 await assert.rejects(()=>settle(staff,secondHistorical),/Funding limits/);
 assert.equal((await settle(staff,firstHistorical)).replayed,true);
 assert.deepEqual(await usage(sharedMonth.uid,secondDate),{daily:0,monthly:3300});
 const currentCaps=await caps(sharedMonth.uid);
 assert.equal(currentCaps.daily_used,0,'A historical correction consumes its earned date, not the settlement date');
 assert.equal(currentCaps.monthly_used,0);
 assert.equal((await one('SELECT diamonds::int balance FROM profiles WHERE id=$1',[sharedMonth.uid])).balance,3300);
 // ── REWARD TERMS (20261223045500): THE WEEKLY CHECK-IN LADDER, THE VIP DOUBLE AND THE PER-MEMBER LIMITS ──
 // Bring the issuer and the profile guard to the production sources the migration pins, attach the
 // guard to the wallet table as production does, and install the migration on top.
 await first.query(await slurp('../../scripts/ci/fixtures/member-daily-rewards/live-20261222.sql'));
 const termsName='20261223045500_daily_member_rewards_pay_a_weekly_check_in_ladder';
 const termsMigration=await slurp('../../supabase/migrations/'+termsName+'.sql');
 const replaced=[...termsMigration.matchAll(/^-- @replaces-md5: (\S+)=([0-9a-f]{32})$/gm)];
 assert.equal(replaced.length,8);
 for(const [,signature,hash] of replaced) {
  assert.equal((await one('SELECT md5(pg_get_functiondef($1::regprocedure)) h',[signature])).h,hash,signature);
 }
 await first.query(`CREATE TRIGGER trg_guard_profile_privileged_columns BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.fn_guard_profile_privileged_columns()`);
 await first.query(termsMigration);
 const termsProofs=[...termsMigration.matchAll(/^-- @live-proof: (.+)$/gm)].map(match=>match[1]);
 assert.equal(termsProofs.length,7);
 for(const expression of termsProofs) assert.equal((await one('SELECT ('+expression+') AS passed')).passed,true,expression);
 assert.deepEqual(await one('SELECT proname,ref FROM public.test_guard_declarations'),
  {proname:'fn_guard_profile_privileged_columns',ref:'migration '+termsName});
 for(const role of ['anon','authenticated','service_role']) {
  const {rows:relations}=await first.query("SELECT c.oid FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='smarter_private' AND c.relkind IN ('r','v') AND starts_with(c.relname,'daily_v1_')");
  const {rows:helpers}=await first.query("SELECT p.oid FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='smarter_private' AND starts_with(p.proname,'daily_v1_')");
  assert.equal(relations.length,13); assert.equal(helpers.length,25);
  for(const {oid} of relations) assert.equal((await one("SELECT has_table_privilege($1::name,$2::oid,'SELECT,INSERT,UPDATE,DELETE') AS allowed",[role,oid])).allowed,false);
  for(const {oid} of helpers) assert.equal((await one("SELECT has_function_privilege($1::name,$2::oid,'EXECUTE') AS allowed",[role,oid])).allowed,false);
 }
 // The amounts and limits are rows, and no function body spells one.
 const {rows:bodies}=await first.query(`SELECT p.oid::regprocedure::text name,p.prosrc FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
  WHERE (n.nspname='smarter_private' AND starts_with(p.proname,'daily_v1_')) OR p.proname='sp_daily_rewards_v1'`);
 for(const {name,prosrc} of bodies) {
  assert.doesNotMatch(prosrc,/diamonds\s*=\s*4\b|=\s*4\s+THEN|[+>]=?\s*(?:4|12|48)\b(?!\d)/,name+' still spells an opening-terms amount or limit');
 }
 assert.deepEqual((await first.query('SELECT days,reward_diamonds::int reward FROM public.daily_challenge_milestones ORDER BY days')).rows,
  [{days:7,reward:150},{days:14,reward:400},{days:30,reward:250},{days:60,reward:500},{days:100,reward:1000}]);
 await first.query("UPDATE smarter_private.daily_v1_rollout SET mode='active' WHERE mode<>'active'");
 const FREE=[5,5,10,10,15,15,40], VIP=[10,10,20,20,30,30,80];
 const balance=async uid=>(await one('SELECT diamonds::int AS balance FROM public.profiles WHERE id=$1',[uid])).balance;
 const checkinRows=async uid=>(await first.query(`SELECT amount::int,reference_id,metadata->>'multiplier' multiplier
  FROM public.diamond_transactions WHERE user_id=$1 AND transaction_type='daily_v1_checkin' ORDER BY created_at`,[uid])).rows;
 // A member session as PostgREST presents it: the profile guard sees an authenticated JWT, not a service context.
 async function ladderMember({vip=false,tier='monthly',prior=0,lane='hub',club=false,multiplier=1}={}) {
  const uid=randomUUID();
  await first.query(`INSERT INTO profiles(id,diamond_multiplier,is_vip,vip_tier,vip_expires_at)
   VALUES($1,$2,$3,$4,CASE WHEN $3 AND $4<>'lifetime' THEN now()+interval '1 day' END)`,[uid,multiplier,vip,vip?tier:null]);
  await first.query('INSERT INTO auth.users(id) VALUES($1)',[uid]);
  if(club) await first.query("INSERT INTO public.club_members VALUES($1,true,'active',NULL)",[uid]);
  const client=await member(uid);
  await client.query("SELECT set_config('request.jwt.claims',$1,false)",[JSON.stringify({role:'authenticated',sub:uid})]);
  await client.query('SET ROLE authenticated');
  await rpc(client,'missions','sync');
  if(prior) await first.query(`INSERT INTO smarter_private.daily_v1_days(user_id,lane,reward_date,ordinal,items)
   SELECT $1,$4,$2::date-i,$3::int-i+1,ARRAY['stamp-1'] FROM generate_series(1,$3::int)i`,[uid,day,prior,lane]);
  return {uid,client};
 }
 const travel=async(sql)=>first.query(`ALTER TABLE smarter_private.daily_v1_reward_terms DISABLE TRIGGER daily_reward_terms_are_versioned;
  ${sql}; ALTER TABLE smarter_private.daily_v1_reward_terms ENABLE TRIGGER daily_reward_terms_are_versioned;`);
 // Until the new terms take effect the programme pays exactly what it paid before: a visit earns a stamp and no diamonds.
 const early=await ladderMember({prior:6});
 const beforeTerms=await rpc(early.client,'hub','visit');
 assert.equal(beforeTerms.terms.version,1);
 assert.deepEqual(beforeTerms.terms.ladder,[0,0,0,0,0,0,0]);
 assert.equal(beforeTerms.receipt.diamonds,0);assert.equal(beforeTerms.receipt.fundingReason,null);
 assert.equal(beforeTerms.remaining7,12);assert.equal(beforeTerms.remaining30,48);
 assert.equal(await balance(early.uid),0);
 // ... and two board answers still earn the opening four, read from version 1 of the terms.
 await rpc(early.client,'missions','answer',answer(0));
 const openingMission=await rpc(early.client,'missions','answer',answer(1));
 assert.equal(openingMission.diamonds,4);assert.equal(openingMission.terms.mission,4);
 assert.equal(openingMission.remaining7,8);assert.equal(openingMission.remaining30,44);
 assert.equal(await balance(early.uid),4);
 // Terms in force are never rewritten, and a new version is dated after today.
 await assert.rejects(()=>first.query('UPDATE smarter_private.daily_v1_reward_terms SET mission=99 WHERE version=1'),/Never Rewritten/);
 await assert.rejects(()=>first.query('DELETE FROM smarter_private.daily_v1_reward_terms WHERE version=1'),/Never Rewritten/);
 await assert.rejects(()=>first.query(`INSERT INTO smarter_private.daily_v1_reward_terms
  SELECT 3,current_date-1,checkin,checkin_vip,mission,mission_vip,daily_limit,daily_limit_vip,window7_limit,window7_limit_vip,
   window30_limit,window30_limit_vip,'backdated' FROM smarter_private.daily_v1_reward_terms WHERE version=2`),/Future Chicago Date/);
 assert.equal((await one('SELECT effective_on::text d FROM smarter_private.daily_v1_reward_terms WHERE version=2')).d,
  (await one("SELECT ($1::date+1)::text d",[day])).d);
 // Travel to the first whole Chicago date of the new terms in this disposable database only.
 await travel(`UPDATE smarter_private.daily_v1_reward_terms SET effective_on='${day}' WHERE version=2`);
 // The earlier unpaid visit is asked again on the member's next visit: day seven of a full week.
 const seventh=await rpc(early.client,'hub','visit');
 assert.equal(seventh.newVisit,false);
 assert.equal(seventh.terms.version,2);assert.equal(seventh.terms.streakDay,7);
 assert.equal(seventh.receipt.diamonds,40);assert.equal(seventh.receipt.fundingReason,'funded');
 assert.equal(seventh.terms.remainingToday,16);assert.equal(await balance(early.uid),44);
 // Each day of the weekly streak, free and VIP, and day eight starts the next week.
 for(const [amounts,vip] of [[FREE,false],[VIP,true]]) {
  for(let prior=0;prior<=7;prior++) {
   const m=await ladderMember({vip,prior,multiplier:3});
   const state=await rpc(m.client,'hub','visit');
   const expected=amounts[prior%7];
   assert.equal(state.terms.vip,vip);assert.deepEqual(state.terms.ladder,amounts);
   assert.equal(state.terms.streakDay,prior%7+1,'streak day after '+prior+' prior dates');
   assert.equal(state.receipt.diamonds,expected,(vip?'VIP':'free')+' day '+(prior%7+1));
   assert.equal(state.receipt.fundingReason,'funded');
   assert.equal(state.terms.checkIn.diamonds,expected);assert.equal(state.terms.offer,0);
   assert.equal(state.terms.dailyLimit,vip?120:60);assert.equal(state.terms.window30Limit,vip?1200:600);
   assert.equal(state.terms.window7Limit,null);assert.equal(state.terms.remainingToday,(vip?120:60)-expected);
   assert.equal(state.remaining30,(vip?1200:600)-expected);
   assert.equal(await balance(m.uid),expected);
   // The share-streak multiplier (3x on this profile) never applies; the VIP double is the terms' own.
   assert.deepEqual(await checkinRows(m.uid),[{amount:expected,reference_id:'daily_v1_checkin:'+m.uid+':'+day,multiplier:'1.00'}]);
  }
 }
 assert.equal((await rpc((await ladderMember({vip:true,tier:'lifetime'})).client,'hub','visit')).receipt.diamonds,10);
 // A missed date starts the week again, and a Club Arena check-in keeps the streak as a World Hub visit does.
 const gap=await ladderMember({prior:5});
 await first.query("DELETE FROM smarter_private.daily_v1_days WHERE user_id=$1 AND reward_date=$2::date-2",[gap.uid,day]);
 const afterGap=await rpc(gap.client,'hub','visit');
 assert.equal(afterGap.terms.streakDay,2);assert.equal(afterGap.receipt.diamonds,5);
 const mixed=await ladderMember({prior:2,lane:'arena'});
 await first.query(`INSERT INTO smarter_private.daily_v1_days(user_id,lane,reward_date,ordinal,items)
  VALUES($1,'hub',$2::date-3,1,ARRAY['stamp-1']),($1,'hub',$2::date-1,2,ARRAY['stamp-2'])`,[mixed.uid,day]);
 const mixedVisit=await rpc(mixed.client,'hub','visit');
 assert.equal(mixedVisit.terms.streakDay,4);assert.equal(mixedVisit.receipt.diamonds,10);
 // One check-in payment per Chicago date: two devices race the World Hub visit and the Club Arena claim.
 const both=await ladderMember({club:true,prior:2});
 const otherDevice=await member(both.uid);
 await otherDevice.query("SELECT set_config('request.jwt.claims',$1,false)",[JSON.stringify({role:'authenticated',sub:both.uid})]);
 await otherDevice.query('SET ROLE authenticated');
 const arenaChoice=(await rpc(otherDevice,'arena')).choices[0];
 const raced=await Promise.all([rpc(both.client,'hub','visit'),rpc(otherDevice,'arena','claim',{day,item:arenaChoice})]);
 assert.deepEqual(raced.map(r=>r.receipt.diamonds).sort((a,b)=>a-b),[0,10]);
 assert.equal(raced.find(r=>r.receipt.diamonds===0).terms.checkIn.diamonds,10);
 assert.equal(await balance(both.uid),10);
 // Replays change nothing: a second visit, a second claim, and a forged or repeated issuer call.
 const again=await Promise.all([rpc(both.client,'hub','visit'),rpc(otherDevice,'arena','claim',{day,item:arenaChoice}),rpc(otherDevice,'hub','visit')]);
 assert.equal(again[0].receipt.diamonds+again[1].receipt.diamonds,10);
 assert.equal(await balance(both.uid),10);assert.equal((await checkinRows(both.uid)).length,1);
 const forged=async(uid,reference,metadata)=>(await one("SELECT public.award_diamonds_v2($1,'daily_v1_checkin',$2,NULL,$3::jsonb) a",[uid,reference,metadata])).a;
 const source=JSON.stringify({_source:'sp_daily_rewards_v1'});
 assert.equal((await forged(both.uid,'daily_v1_checkin:'+both.uid+':'+day,source)).reason,'checkin_receipt_required');
 const noVisit=await ladderMember();
 assert.equal((await forged(noVisit.uid,'daily_v1_checkin:'+noVisit.uid+':'+day,source)).reason,'checkin_receipt_required');
 const unpaidVisit=await ladderMember();
 await first.query("INSERT INTO smarter_private.daily_v1_days(user_id,lane,reward_date,ordinal,items) VALUES($1,'hub',$2,1,ARRAY['stamp-1'])",[unpaidVisit.uid,day]);
 assert.equal((await forged(unpaidVisit.uid,'daily_v1_checkin:'+unpaidVisit.uid+':'+day,'{}')).reason,'checkin_receipt_required');
 assert.equal((await forged(unpaidVisit.uid,'another-reference',source)).reason,'checkin_receipt_required');
 assert.equal(await balance(unpaidVisit.uid),0);
 // The wallet write really passes the production profile guard because the route is named in it:
 // the same authenticated context writing the wallet outside a named route is refused.
 await first.query('BEGIN');
 await first.query(`SELECT set_config('request.jwt.claims','{"role":"authenticated"}',true)`);
 await assert.rejects(()=>first.query('UPDATE public.profiles SET diamonds=diamonds+1 WHERE id=$1',[both.uid]),error=>error.code==='42501');
 await first.query('ROLLBACK');
 // Daily Missions pay the amount in force: five, or ten for VIP, with no seven-date limit.
 // Fixture ordinals end on a multiple of 28 so today's board is the slot the answers were read from.
 for(const [vip,expected] of [[false,5],[true,10]]) {
  const m=await ladderMember({vip,multiplier:3});
  await first.query(`INSERT INTO smarter_private.daily_v1_days(user_id,lane,reward_date,ordinal,items,diamonds,funding_reason)
   SELECT $1,'missions',$2::date-i,i+53,ARRAY['mission-seal','mission-diamonds'],4,'funded' FROM generate_series(1,3)i`,[m.uid,day]);
  assert.equal((await rpc(m.client,'missions')).terms.offer,expected);
  await rpc(m.client,'missions','answer',answer(0));
  const done=await rpc(m.client,'missions','answer',answer(1));
  assert.equal(done.diamonds,expected);assert.equal(done.receipt.fundingReason,'funded');
  assert.ok(done.receipt.items.includes('mission-diamonds'));
  assert.equal(done.terms.mission,expected);assert.equal(done.remaining7,null);
  assert.equal(done.remaining30,(vip?1200:600)-12-expected);
  assert.equal((await rpc(m.client,'missions','claim',{day})).diamonds,expected);
  assert.equal(await balance(m.uid),expected);
  const visit=await rpc(m.client,'hub','visit');
  assert.equal(visit.receipt.diamonds,vip?10:5);
  assert.equal(visit.terms.remainingToday,(vip?120:60)-expected-(vip?10:5));
  assert.equal(await balance(m.uid),expected+(vip?10:5));
 }
 // The daily limit: sixty for a free member, one hundred twenty for VIP. A payout larger than the room pays the room.
 for(const [vip,already,expected] of [[false,30,30],[true,50,70],[false,60,0]]) {
  const m=await ladderMember({vip,prior:6});
  await first.query(`INSERT INTO smarter_private.daily_v1_days(user_id,lane,reward_date,ordinal,items,diamonds,funding_reason)
   VALUES($1,'missions',$2,1,ARRAY['mission-seal'],$3,'funded')`,[m.uid,day,already]);
  assert.equal((await rpc(m.client,'hub')).terms.offer,expected);
  const state=await rpc(m.client,'hub','visit');
  assert.equal(state.receipt.diamonds,expected);
  assert.equal(state.receipt.fundingReason,expected?'funded':'rolling_cap');
  assert.equal(state.terms.remainingToday,0);assert.equal(await balance(m.uid),expected);
 }
 // The rolling thirty-date limit: six hundred free, one thousand two hundred VIP. The thirty-first date back is outside it.
 for(const [vip,limit] of [[false,600],[true,1200]]) {
  const m=await ladderMember({vip});
  await first.query(`INSERT INTO smarter_private.daily_v1_days(user_id,lane,reward_date,ordinal,items,diamonds,funding_reason)
   SELECT $1,'missions',$2::date-i,i+54,ARRAY['mission-seal'],CASE WHEN i=30 THEN 500 WHEN i=29 THEN $3::int-7-28*20 ELSE 20 END,'funded'
   FROM generate_series(1,30)i`,[m.uid,day,limit]);
  assert.equal((await rpc(m.client,'hub')).remaining30,7);
  const visit=await rpc(m.client,'hub','visit');
  assert.equal(visit.receipt.diamonds,vip?7:5);assert.equal(visit.remaining30,vip?0:2);
  await rpc(m.client,'missions','answer',answer(0));
  const capped=await rpc(m.client,'missions','answer',answer(1));
  assert.equal(capped.diamonds,vip?0:2);
  assert.equal(capped.receipt.fundingReason,vip?'rolling_cap':'funded');
  assert.equal(capped.remaining30,0);assert.equal(capped.funded,false);
  assert.equal(await balance(m.uid),7);
  assert.equal((await one(`SELECT sum(diamonds)::int total FROM smarter_private.daily_v1_days
   WHERE user_id=$1 AND reward_date BETWEEN $2::date-29 AND $2::date`,[m.uid,day])).total,limit);
 }
 // The platform allowance is still whole or nothing, and the stamp survives a refusal.
 const allowance=await ladderMember();
 await earned(allowance.uid,106);
 const refused=await rpc(allowance.client,'hub','visit');
 assert.equal(refused.claimed,true);assert.equal(refused.receipt.diamonds,0);
 assert.equal(refused.receipt.fundingReason,'insufficient_allowance');
 assert.equal(await balance(allowance.uid),106);
 // A wallet freeze refuses the check-in and keeps the stamp; the next visit after it clears is paid.
 const frozenMember=await ladderMember();
 await first.query("UPDATE public.ca_payout_freeze SET cleared_at=NULL WHERE scope='diamond_issuance'");
 const held=await rpc(frozenMember.client,'hub','visit');
 assert.equal(held.claimed,true);assert.equal(held.receipt.diamonds,0);assert.equal(held.funded,false);
 assert.equal(held.receipt.fundingReason,'diamond_issuance_frozen');
 await first.query("UPDATE public.ca_payout_freeze SET cleared_at=now() WHERE scope='diamond_issuance'");
 assert.equal((await rpc(frozenMember.client,'hub')).funded,true);
 assert.equal((await rpc(frozenMember.client,'hub','visit')).receipt.diamonds,5);
 // A VIP membership that lapses mid-week: day four pays the VIP amount, day five the free amount, and the streak continues.
 const lapsing=await ladderMember({vip:true,prior:3});
 assert.equal((await rpc(lapsing.client,'hub','visit')).receipt.diamonds,20);
 const dayBefore=(await one("SELECT ($1::date-1)::text d",[day])).d;
 await first.query('UPDATE smarter_private.daily_v1_days SET reward_date=reward_date-1001 WHERE user_id=$1',[lapsing.uid]);
 await first.query('UPDATE smarter_private.daily_v1_days SET reward_date=reward_date+1000 WHERE user_id=$1',[lapsing.uid]);
 await first.query(`UPDATE public.diamond_transactions SET created_at=created_at-interval '1 day',reference_id=replace(reference_id,$2,$3)
  WHERE user_id=$1 AND transaction_type='daily_v1_checkin'`,[lapsing.uid,day,dayBefore]);
 await first.query("UPDATE public.profiles SET vip_expires_at=now()-interval '1 hour' WHERE id=$1",[lapsing.uid]);
 const lapsed=await rpc(lapsing.client,'hub','visit');
 assert.equal(lapsed.terms.vip,false);assert.equal(lapsed.terms.streakDay,5);assert.deepEqual(lapsed.terms.ladder,FREE);
 assert.equal(lapsed.receipt.diamonds,15);assert.equal(lapsed.terms.dailyLimit,60);
 assert.equal(await balance(lapsing.uid),35);
 assert.deepEqual((await checkinRows(lapsing.uid)).map(r=>r.amount),[20,15]);
 assert.deepEqual(lapsed.history.map(r=>r.diamonds).slice(0,2),[15,20]);
 // A Staff Desk correction pays the mission amount in force on its earned date, and is counted at that amount.
 const correctedToday=await currentCase(70);
 await assert.rejects(()=>settle(staff,correctedToday.adjustment),/mission amount in force/);
 const caseToday=(await one('SELECT case_id FROM smarter_private.daily_v1_recovery_cases WHERE user_id=$1',[correctedToday.uid])).case_id;
 await assert.rejects(()=>correction({uid:correctedToday.uid,date:day,caseId:caseToday,amount:8}),/mission amount in force/);
 assert.equal((await correction({uid:correctedToday.uid,date:day,caseId:caseToday,amount:5})).ok,true);
 assert.equal((await rpc(correctedToday.client,'missions')).receipt.diamonds,5);
 assert.deepEqual(await usage(correctedToday.uid,day),{daily:5,monthly:5});
 const vipCase=await currentCase(71);
 const caseVip=(await one('SELECT case_id FROM smarter_private.daily_v1_recovery_cases WHERE user_id=$1',[vipCase.uid])).case_id;
 assert.equal((await correction({uid:vipCase.uid,date:day,caseId:caseVip,amount:10})).ok,true);
 assert.deepEqual(await usage(vipCase.uid,day),{daily:10,monthly:10});
 const openingCase=await capMember();
 const openingDay=(await one("SELECT ($1::date-3)::text d",[day])).d;
 await first.query('UPDATE smarter_private.daily_v1_members SET starts_on=least(starts_on,$2::date) WHERE user_id=$1',[openingCase.uid,openingDay]);
 await first.query("INSERT INTO smarter_private.daily_v1_answers VALUES($1,$2::date,0,'daily_v1',$2::date::text||':0',NULL)",[openingCase.uid,openingDay]);
 const openingEvidence=await one(`INSERT INTO smarter_private.daily_v1_recovery_cases
  (user_id,reward_date,first_request_at,first_failure_at,evidence_sha256,failed_attempts)
  VALUES ($1,$2::date,($2::date::timestamp+interval '12 hours') AT TIME ZONE 'America/Chicago',
   (($2::date::timestamp+interval '12 hours') AT TIME ZONE 'America/Chicago')+interval '72 seconds',repeat('d',64),1)
  RETURNING case_id`,[openingCase.uid,openingDay]);
 await assert.rejects(()=>correction({uid:openingCase.uid,date:openingDay,caseId:openingEvidence.case_id,amount:5}),/mission amount in force/);
 assert.equal((await correction({uid:openingCase.uid,date:openingDay,caseId:openingEvidence.case_id,amount:4})).ok,true);
 assert.deepEqual(await usage(openingCase.uid,openingDay),{daily:4,monthly:4});
 // What each client lane reads on day seven of a free member's week, kept for the client contract tests.
 const showcase=await ladderMember({club:true,prior:6});
 const termsArenaOffer=await rpc(showcase.client,'arena');
 assert.equal(termsArenaOffer.terms.offer,40);assert.equal(termsArenaOffer.funded,true);
 const termsArenaClaim=await rpc(showcase.client,'arena','claim',{day,item:termsArenaOffer.choices[0]});
 assert.equal(termsArenaClaim.receipt.diamonds,40);assert.equal(termsArenaClaim.terms.checkIn.lane,'arena');
 const termsHubVisit=await rpc(showcase.client,'hub','visit');
 assert.equal(termsHubVisit.receipt.diamonds,0);assert.equal(termsHubVisit.terms.checkIn.diamonds,40);
 const termsMissionOffer=await rpc(showcase.client,'missions');
 assert.equal(termsMissionOffer.terms.offer,5);assert.equal(termsMissionOffer.funded,true);
 await rpc(showcase.client,'missions','answer',answer(0));
 const termsMissionSettlement=await rpc(showcase.client,'missions','answer',answer(1));
 assert.equal(termsMissionSettlement.diamonds,5);assert.equal(termsMissionSettlement.terms.remainingToday,15);
 assert.equal(await balance(showcase.uid),45);
 // The accounts outside the programme keep the route they had.
 await first.query('UPDATE profiles SET is_horse=true WHERE id=$1',[noVisit.uid]);
 assert.equal((await rpc(noVisit.client,'hub','visit')).program,'legacy');
 await first.query('UPDATE profiles SET is_horse=false WHERE id=$1',[noVisit.uid]);
 console.log('Reward terms observations',JSON.stringify({free:FREE,vip:VIP,lapse:[20,15],dailyLimits:[60,120],window30:[600,1200]}));
 if(process.env.REWARD_CONTRACT_OUTPUT) {
  await writeFile(process.env.REWARD_CONTRACT_OUTPUT,JSON.stringify({
   provenance:'Isolated PostgreSQL Synthetic Members Only',hubVisit:visits[0],hubSelection:chosen[0],
   arenaClaim:granted,arenaEquip:trial,missionAnswer:synced,missionSettlement:paid[0],arenaArchive:archive,
   termsArenaOffer,termsArenaClaim,termsHubVisit,termsMissionOffer,termsMissionSettlement
  },null,2));
 }
 await first.query("UPDATE smarter_private.daily_v1_rollout SET mode='paused'");
 assert.equal((await rpc(first,'arena','claim',{day,item:'arena-bank'})).error,'program_paused');
 assert.equal((await rpc(first,'missions','collection')).receipt.diamonds,4);
 console.log('PASS PostgreSQL: Staged Defaults, Universal Human Eligibility, Legacy Baselines, Privileges, Two-Connection Races, Retained Answers During Wallet Refusal, Verified Historical Progress, Grant Replay, Actual Consumables, Exact VIP Payout, Native Issuer Caps, Original Calendar Month, Administrative Exemption, Serialized Correction Allowance, Legacy Issuer Guards, Weekly Check-In Ladder, VIP Double, Daily And Thirty-Date Limits, Replay, VIP Lapse, Dated Corrections, Paused Receipt Recovery');
} finally {
 for(const c of connections) await c.end();
 await admin.query('DROP DATABASE IF EXISTS '+db);await admin.end();
}
// The combined activity cap (20261223065439) installs on top of the terms, in its own scratch database.
await import('./test-diamond-activity-cap-postgres.mjs');
// The pack bonus (20261223112304) edits the card settlement the cap leaves behind.
await import('./test-diamond-pack-bonus-postgres.mjs');
// Streak protection (20261223120522) installs on top of both, in its own scratch database.
await import('./test-streak-protection-postgres.mjs');
// The report that judges these payments reads the same terms, in its own scratch database.
await import('./test-reward-report-reads-the-terms-postgres.mjs');
