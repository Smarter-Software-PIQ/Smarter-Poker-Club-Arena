#!/usr/bin/env python3
"""Atomic staged creation against current creator and stage authorities on PG17.
Captured creator, permission, validator, format and satellite-target authorities
and table checks execute. Session, commerce and maintenance-release inputs are
synthetic; unrelated production triggers and live gameplay are not claimed.
"""
import argparse, hashlib, json, os, select, shutil, subprocess, tempfile, time
from pathlib import Path
ROOT=Path(__file__).resolve().parents[2]
CREATE_MIGRATION=ROOT/'supabase/migrations/20261101031811_tournament_creates_retain_their_original_request.sql'
MIGRATION=ROOT/'supabase/migrations/20261101034459_staged_tournament_creation_seals_its_plan_atomically.sql'
STAGES=ROOT/'scripts/ci/fixtures/tournament-create-request/current-stage-authority.json'
CAPTURE=ROOT/'scripts/ci/fixtures/tournament-create-request/current-authority.json'
DEPS=ROOT/'scripts/ci/fixtures/tournament-create-request/current-dependencies.json'
# R6 (20261217060744) as it runs in production: the badge guard, the seal that
# writes the badge, the acceptance recorder the seal requires, and their two
# tournaments triggers. Captured from production with md5 of each definition.
BADGE=ROOT/'scripts/ci/fixtures/tournament-create-request/current-badge-authority.json'
p=argparse.ArgumentParser();p.add_argument('--work-root',type=Path,required=True);p.add_argument('--output',type=Path,required=True);p.add_argument('--pg-bin',type=Path,default=Path(os.environ.get('PG_BIN','/usr/lib/postgresql/17/bin')));a=p.parse_args()
a.output.mkdir(parents=True,exist_ok=False)
cluster=Path(tempfile.mkdtemp(prefix='stcreate-',dir=a.work_root));socket=cluster/'s';socket.mkdir()
env={k:v for k,v in os.environ.items() if not k.startswith('PG')};env['LC_ALL']='C'
cmd=[str(a.pg_bin/'psql'),'-XqAt','-v','ON_ERROR_STOP=1','-h',str(socket),'-p','55472','-U','postgres','postgres']
report={'passed':False,'cleanup':False,'cases':[],'source_sha256':{str(f.relative_to(ROOT)):hashlib.sha256(f.read_bytes()).hexdigest() for f in [CAPTURE,DEPS,CREATE_MIGRATION,STAGES,MIGRATION,BADGE]}}
OWNER='00000000-0000-4000-8000-0000000000a1';OTHER='00000000-0000-4000-8000-0000000000b2';CLUB='00000000-0000-4000-8000-00000000c1ab';CLUB2='00000000-0000-4000-8000-00000000c2ab'
REQUEST='11111111-1111-4111-8111-111111111111'
payload={'name':'Native Original','type':'mtt','gameVariant':'NLH','buyIn':100,'startingStack':10000,'minPlayers':3,'maxPlayers':100,'tableSize':9,'blindStructure':[{'level':1,'smallBlind':25,'bigBlind':50,'ante':0,'durationMinutes':10}],'payoutStructure':[{'place':1,'percentage':100}],'payoutPercent':15}
def command(argv,query=None):return subprocess.run([str(x) for x in argv],input=query,text=True,capture_output=True,env=env,timeout=30)
def require(ok,message):
 if not ok:raise AssertionError(message)
def sql(name,query,expected=None,error=None):
 r=command(cmd,query);(a.output/(name+'.log')).write_text(r.stdout+r.stderr)
 ok=(r.returncode!=0 and error in r.stderr) if error else r.returncode==0
 if expected is not None:ok=ok and r.stdout.strip()==expected
 report['cases'].append({'name':name,'passed':ok});require(ok,name+': '+r.stdout[-1000:]+r.stderr[-1800:]);return r.stdout.strip()
def quoted(value):return "'"+json.dumps(value).replace("'","''")+"'::jsonb"
def call(data=payload,key=REQUEST,actor=OWNER,club=CLUB):
 return ('public.fn_create_tournament_request(\''+club+"',"+quoted(data)+",'"+key+"','"+actor+"')") if key else 'public.fn_create_tournament(\''+club+"',"+quoted(data)+')'
def user(query,actor=OWNER):return "SET ROLE authenticated;SET request.jwt.claim.sub='"+actor+"';"+query
def counts():return "SELECT (SELECT count(*) FROM public.tournaments)||':'||(SELECT count(*) FROM smarter_private.tournament_create_receipts)||':'||(SELECT count(*) FROM public.fixture_commerce_basis);"
started=False
try:
 report['postgres']=command([a.pg_bin/'postgres','--version']).stdout.strip();require('17.' in report['postgres'],'PG17 required')
 r=command([a.pg_bin/'initdb','-D',cluster/'data','-U','postgres','--auth-local=trust','--auth-host=reject','--no-locale','--encoding=UTF8']);require(r.returncode==0,r.stderr)
 with (cluster/'data/postgresql.conf').open('a') as f:f.write("\nlisten_addresses=''\nunix_socket_directories='"+str(socket)+"'\nport=55472\nshared_buffers='16MB'\nmax_connections=10\n")
 r=command([a.pg_bin/'pg_ctl','-D',cluster/'data','-l',cluster/'server.log','-w','start']);require(r.returncode==0,r.stderr);started=True
 captured=json.loads(CAPTURE.read_text());deps=json.loads(DEPS.read_text());functions=captured['functions']+deps
 for f in functions:require(hashlib.md5(f['definition'].encode()).hexdigest()==f['definition_md5'],'Source drift '+f['signature'])
 fixture='''
CREATE ROLE anon;CREATE ROLE authenticated;CREATE ROLE service_role;
CREATE SCHEMA auth;CREATE SCHEMA extensions;CREATE SCHEMA smarter_private;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
GRANT USAGE ON SCHEMA auth,public TO anon,authenticated,service_role;
CREATE TABLE public.clubs(id uuid PRIMARY KEY,owner_id uuid,lifecycle_status text DEFAULT 'active',asset text DEFAULT 'chips',is_platform boolean DEFAULT false,is_union boolean DEFAULT false,union_id uuid);
CREATE TABLE public.unions(id uuid PRIMARY KEY,owner_id uuid);
CREATE TABLE public.union_admins(union_id uuid,user_id uuid);
CREATE TABLE public.club_members(club_id uuid,user_id uuid,role text,status text);
CREATE TABLE public.union_clubs(club_id uuid,union_id uuid);
CREATE TABLE public.fixture_policy(session_live boolean,commerce_allowed boolean,release_until timestamptz);
INSERT INTO public.fixture_policy VALUES(true,true,null);
CREATE FUNCTION public.fn_caller_session_is_live() RETURNS boolean LANGUAGE sql STABLE AS $$SELECT session_live FROM public.fixture_policy$$;
CREATE FUNCTION public.fn_ca_commerce_admit(text,uuid,text,text,text) RETURNS jsonb LANGUAGE sql AS $$SELECT jsonb_build_object('allowed',commerce_allowed) FROM public.fixture_policy$$;
CREATE TABLE public.fixture_commerce_basis(event_id uuid PRIMARY KEY);
CREATE FUNCTION public.fn_ca_commerce_record_event_basis(text,uuid,text,uuid,text) RETURNS void LANGUAGE sql AS $$INSERT INTO public.fixture_commerce_basis VALUES($2)$$;
CREATE FUNCTION public.is_club_admin(uuid,uuid) RETURNS boolean LANGUAGE sql AS $$SELECT EXISTS(SELECT 1 FROM public.clubs WHERE id=$1 AND owner_id=$2)$$;
CREATE TABLE public.ca_mtt_admission_contract(singleton boolean PRIMARY KEY,abi text);INSERT INTO public.ca_mtt_admission_contract VALUES(true,'unlimited-mtt-v2');
CREATE TABLE public.engine_maintenance_break(enforce_freeze boolean,announced_at timestamptz,phase text,break_started_at timestamptz,break_ends_at timestamptz);
CREATE FUNCTION public.fn_active_maintenance_release_boundary() RETURNS timestamptz LANGUAGE sql AS $$SELECT release_until FROM public.fixture_policy$$;
'''
 fixture+="INSERT INTO public.clubs(id,owner_id) VALUES('"+CLUB+"','"+OWNER+"'),('"+CLUB2+"','"+OTHER+"');"
 rel=captured['relations'][0]
 cols=['"'+c['name']+'" '+c['type']+(' DEFAULT '+c['default'] if c['default'] else '')+(' NOT NULL' if c['notnull'] else '') for c in rel['columns']]
 fixture+='CREATE TABLE public.tournaments('+','.join(cols+['PRIMARY KEY(id)']+rel['checks'])+');'
 # SQL-language dependencies resolve immediately; PL/pgSQL resolves statements on execution.
 fixture+='SET check_function_bodies=off;'
 for f in functions:fixture+=f['definition']+';'
 fixture+='SET check_function_bodies=on;'
 selected={'a0_tournaments_dual_entry_capacity','a2_tournaments_new_satellite_target','tournaments_creation_guard','zzzzzzz_tournaments_record_format'}
 for t in rel['insert_triggers']:
  if t['name'] in selected:fixture+=t['definition']+';'
 report['executed_original_triggers']=sorted(selected);report['other_original_triggers_not_executed']=[t['name'] for t in rel['insert_triggers'] if t['name'] not in selected]
 fixture+='REVOKE ALL ON FUNCTION public.fn_create_tournament(uuid,jsonb) FROM PUBLIC,anon;GRANT EXECUTE ON FUNCTION public.fn_create_tournament(uuid,jsonb) TO authenticated,service_role;'
 sql('fixture',fixture)
 stage=json.loads(STAGES.read_text())
 stage_fixture="CREATE TABLE public.tournament_players(tournament_id uuid,user_id uuid);CREATE FUNCTION public.fn_capability_available(text) RETURNS boolean LANGUAGE sql AS $$SELECT true$$;"
 for rel in stage['relations']:
  cols=['"'+c['name']+'" '+c['type']+(' DEFAULT '+c['default'] if c['default'] else '')+(' NOT NULL' if c['notnull'] else '') for c in rel['columns']]
  stage_fixture+='CREATE TABLE public.'+rel['relname']+'('+','.join(cols+rel['checks'])+');'
  for trigger in rel['triggers']:stage_fixture+=trigger['function']+';'+trigger['definition']+';'
 for f in stage['functions']:
  require(hashlib.md5(f['definition'].encode()).hexdigest()==f['md5'],'Stage source drift')
  stage_fixture+=f['definition']+';'
 sql('stage-fixture',stage_fixture)
 sql('request-adapter-install',CREATE_MIGRATION.read_text())
 plan={'time_zone':'America/Chicago','stages':[{'stage_no':1,'end_after_level':20,'scheduled_start_utc':None},{'stage_no':2,'end_after_level':None,'scheduled_start_utc':'2099-11-03T18:00:00Z'}]}
 def staged(key=REQUEST,config=payload,chosen=plan,actor=OWNER,club=CLUB):
  return "public.fn_create_staged_tournament_request('"+club+"',"+quoted(config)+",'"+key+"','"+actor+"',"+quoted(chosen)+')'
 def seal(event,chosen=plan):return "public.fn_operator_seal_stage_plan('"+event+"',"+quoted(chosen)+')'
 def state():return "SELECT (SELECT count(*) FROM public.tournaments)||':'||(SELECT count(*) FROM smarter_private.tournament_create_receipts)||':'||(SELECT count(*) FROM public.fixture_commerce_basis)||':'||(SELECT count(*) FROM public.tournament_stage_plans);"
 old=json.loads(sql('before-create',user('SELECT '+call(key=None)+';')))['tournament_id']
 # This is an explicit row interleaving, not a production registration/money probe.
 sql('before-registration-interleaving',"INSERT INTO public.tournament_players VALUES('"+old+"','"+OWNER+"');")
 sql('before-seal-refused',user('SELECT '+seal(old)+"->>'reason';"),'players_registered')
 sql('missing-new-contract-no-write',user('SELECT '+staged()+';'),error='does not exist')
 sql('before-counts',state(),'1:0:1:0')
 sql('install',MIGRATION.read_text())
 first=json.loads(sql('atomic-create',user('SELECT '+staged()+';')))
 require(first['success'] and first['stage_plan']['ok'],'Positive stage receipt')
 event=first['tournament_id']
 sql('atomic-counts',state(),'2:1:2:1')
 sql('plan-bound-to-request',"SELECT (payload->'stagePlan'="+quoted(plan)+")::text FROM smarter_private.tournament_create_receipts WHERE request_id='"+REQUEST+"';",'true')
 sql('register-after-commit',"INSERT INTO public.tournament_players VALUES('"+event+"','"+OWNER+"');UPDATE public.tournaments SET status='RUNNING' WHERE id='"+event+"';")
 replay=json.loads(sql('registered-running-original-replay',user('SELECT '+staged()+';')))
 require(replay['tournament_id']==event and replay['stage_plan']['plan_hash']==first['stage_plan']['plan_hash'] and replay['stage_plan']['replay'],'Original sealed replay')
 changed={**plan,'time_zone':'UTC'}
 sql('changed-plan-refused',user('SELECT '+staged(chosen=changed)+"->>'error';"),'tournament_request_payload_changed')
 sql('changed-config-refused',user('SELECT '+staged(config={**payload,'name':'changed'})+"->>'error';"),'tournament_request_payload_changed')
 sql('wrong-actor',user('SELECT '+staged(actor=OTHER)+"->>'error';"),'not_authenticated')
 sql('foreign-club',user('SELECT '+staged(club=CLUB2)+"->>'error';"),'not_authorised')
 sql('anon-refused','SET ROLE anon;SELECT '+staged()+';',error='permission denied')
 invalid={**plan,'time_zone':'Unknown/Zone'};refused='22222222-2222-4222-8222-222222222222'
 answer=json.loads(sql('invalid-plan-rollback',user('SELECT '+staged(key=refused,chosen=invalid)+';')))
 require(answer=={'success':False,'error':'staged_tournament_plan_refused','reason':'time_zone_unknown','request_state':'not_created','request_id':refused,'user_id':OWNER,'club_id':CLUB},'Exact rollback receipt')
 sql('invalid-plan-no-partial-event',state(),'2:1:2:1')
 sql('corrected-same-id-rollback',user('BEGIN;SELECT '+staged(key=refused)+"->>'success';ROLLBACK;"),'true')
 sql('explicit-rollback-counts',state(),'2:1:2:1')
 sql('late-seal-fault-trigger',"CREATE FUNCTION public.fixture_stage_fault() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN RAISE EXCEPTION 'native_stage_fault';END$$;CREATE TRIGGER z_stage_fault AFTER INSERT ON public.tournament_stage_transitions FOR EACH ROW EXECUTE FUNCTION public.fixture_stage_fault();")
 sql('late-seal-fault',user('SELECT '+staged(key=refused)+';'),error='native_stage_fault')
 sql('late-seal-fault-counts',state(),'2:1:2:1')
 sql('remove-late-fault','DROP TRIGGER z_stage_fault ON public.tournament_stage_transitions;')
 # A request accepted through the earlier adapter cannot be called not_created.
 orphan_key='33333333-3333-4333-8333-333333333333'
 orphan=json.loads(sql('preexisting-unsealed-request',user('SELECT '+call({**payload,'stagePlan':plan},orphan_key)+';')))['tournament_id']
 sql('preexisting-registration',"INSERT INTO public.tournament_players VALUES('"+orphan+"','"+OWNER+"');")
 sql('preexisting-never-not-created',user('SELECT '+staged(key=orphan_key)+';'),error='staged_tournament_existing_request_unsealed')
 sql('preexisting-preserved',state(),'3:2:3:1')
 race='44444444-4444-4444-8444-444444444444'
 proc=subprocess.Popen(cmd,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,env=env);waiting=None
 try:
  proc.stdin.write(user('BEGIN;SELECT '+staged(key=race)+';')+'\n');proc.stdin.flush()
  require(bool(select.select([proc.stdout],[],[],10)[0]),'Atomic create did not answer')
  held=json.loads(proc.stdout.readline());held_id=held['tournament_id']
  sql('second-backend-no-unsealed-visibility',"SELECT (SELECT count(*) FROM public.tournaments WHERE id='"+held_id+"')||':'||(SELECT count(*) FROM public.tournament_stage_plans WHERE tournament_id='"+held_id+"');",'0:0')
  waiting=subprocess.Popen(cmd,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,env=env)
  waiting.stdin.write("SET application_name='native_staged_request_waiter';"+user('SELECT '+staged(key=race)+';')+'\n');waiting.stdin.close()
  deadline=time.monotonic()+10;blocked=False
  while time.monotonic()<deadline:
   r=command(cmd,"SELECT count(*) FROM pg_stat_activity WHERE application_name='native_staged_request_waiter' AND wait_event_type='Lock' AND wait_event='advisory';")
   require(r.returncode==0,r.stderr)
   if r.stdout.strip()=='1':blocked=True;break
   if waiting.poll() is not None:break
   time.sleep(0.02)
  require(blocked,'Concurrent original request lock not observed')
  proc.stdin.write('COMMIT;\n');proc.stdin.close();proc.wait(timeout=10);require(proc.returncode==0,proc.stderr.read())
  require(bool(select.select([waiting.stdout],[],[],10)[0]),'Concurrent replay did not answer')
  concurrent=json.loads(waiting.stdout.readline());waiting.wait(timeout=10);require(waiting.returncode==0,waiting.stderr.read())
  require(concurrent['tournament_id']==held_id and concurrent['stage_plan']['plan_hash']==held['stage_plan']['plan_hash'],'Concurrent original identity changed')
  report['cases'].append({'name':'observed-lock-original-sealed-replay','passed':True})
 finally:
  for child in [proc,waiting]:
   if child is not None and child.poll() is None:child.terminate();child.wait(timeout=5)
 sql('committed-event-and-plan-visible',"SELECT (SELECT count(*) FROM public.tournaments WHERE id='"+held_id+"')||':'||(SELECT count(*) FROM public.tournament_stage_plans WHERE tournament_id='"+held_id+"');",'1:1')
 sql('final-counts',state(),'4:3:4:2')
 sql('unchanged-authorities',"SELECT md5(pg_get_functiondef('public.fn_create_tournament(uuid,jsonb)'::regprocedure))||':'||md5(pg_get_functiondef('public.fn_operator_seal_stage_plan(uuid,jsonb)'::regprocedure))||':'||md5(pg_get_functiondef('public.fn_seal_tournament_stage_plan(uuid,jsonb)'::regprocedure));",'d3585069bf906c99bdb3ae795ac4304d:8ec06ec0a3cce9fcf2d15b2e78aaeaf4:c2b49a7ab4fd7f796edec122bfccd7d2')
 # ---- R6: the sealed plan is the only door to the multi-day badge ----------
 badge=json.loads(BADGE.read_text())
 for f in badge['functions']:require(hashlib.md5(f['definition'].encode()).hexdigest()==f['md5'],'Badge source drift '+f['signature'])
 # fn_capability_available is stood in by the readiness it really reads.
 badge_fixture=("CREATE TABLE public.platform_capabilities(capability_id text PRIMARY KEY,rule_version text NOT NULL,readiness text NOT NULL);"
  "INSERT INTO public.platform_capabilities VALUES('"+badge['capability']['capability_id']+"','"+badge['capability']['rule_version']+"','deployed');"
  "CREATE OR REPLACE FUNCTION public.fn_capability_available(p text) RETURNS boolean LANGUAGE sql STABLE AS "
  "$$SELECT EXISTS(SELECT 1 FROM public.platform_capabilities WHERE capability_id=p AND readiness IN ('deployed','production_verified'))$$;")
 for rel in badge['relations']:badge_fixture+=rel['ddl']+';'
 for f in badge['functions']:badge_fixture+=f['definition']+';'
 for t in badge['triggers']:badge_fixture+=t['definition']+';'
 badge_fixture+="REVOKE ALL ON FUNCTION public.fn_seal_tournament_stage_plan(uuid,jsonb) FROM PUBLIC,anon,authenticated;GRANT EXECUTE ON FUNCTION public.fn_seal_tournament_stage_plan(uuid,jsonb) TO service_role;"
 sql('badge-authority-install',badge_fixture)
 sql('badge-authority-is-production',"SELECT md5(prosrc) FROM pg_proc WHERE oid IN ('public.fn_seal_tournament_stage_plan(uuid,jsonb)'::regprocedure,'public.fn_tournaments_refuse_unbuilt_multi_day()'::regprocedure) ORDER BY proname;",
  '104bb67a9b5443bb41d2c77ad89301ab\necd1f31f6276d2a974886465245f9f72')
 def badge_of(event):return "SELECT is_multi_day::text||':'||total_days FROM public.tournaments WHERE id='"+event+"';"
 def badged():return "SELECT count(*) FROM public.tournaments WHERE is_multi_day OR total_days>1;"
 before_badge=sql('badge-before-counts',state())
 # The atomic create-plus-seal writes the badge in the same transaction as the plan.
 badge_key='55555555-5555-4555-8555-555555555555'
 made=json.loads(sql('badge-atomic-create',user('SELECT '+staged(key=badge_key)+';')))
 require(made['success'] and made['stage_plan']['ok'] and made['stage_plan']['stage_count']==2,'Badged atomic create')
 badge_event=made['tournament_id']
 sql('badge-written-with-the-plan',badge_of(badge_event),'true:2')
 sql('badge-plan-seal-and-acceptance-together',"SELECT (SELECT count(*) FROM public.tournament_stage_plans WHERE tournament_id='"+badge_event+"')||':'||(SELECT count(*) FROM public.tournament_stage_transitions WHERE tournament_id='"+badge_event+"' AND kind='seal')||':'||(SELECT count(*) FROM public.accepted_event_operations WHERE event_id='"+badge_event+"');",'1:1:1')
 replay=json.loads(sql('badge-replay',user('SELECT '+staged(key=badge_key)+';')))
 require(replay['tournament_id']==badge_event and replay['stage_plan']['replay'],'Badged replay')
 sql('badge-replay-one-badge',badged(),'1')
 # A creator payload that asks for the badge is refused at INSERT; nothing is created.
 sql('badge-creator-payload-refused',user('SELECT '+call({**payload,'isMultiDay':True,'totalDays':2},'66666666-6666-4666-8666-666666666666')+';'),error='written only by a sealed stage plan')
 sql('badge-direct-insert-refused',"INSERT INTO public.tournaments(id,name,club_id,status,is_multi_day,total_days) VALUES(gen_random_uuid(),'x','"+CLUB+"','REGISTERING',true,2);",error='written only by a sealed stage plan')
 sql('badge-is-permanent',"UPDATE public.tournaments SET is_multi_day=false,total_days=1 WHERE id='"+badge_event+"';",error='badge of a sealed event is permanent')
 for column,value in [('day_number','2'),('flight_number','1'),('parent_tournament_id',"'"+badge_event+"'")]:
  sql('badge-structure-refused-'+column,"UPDATE public.tournaments SET "+column+"="+value+" WHERE id='"+badge_event+"';",error='Multi flight tournament structure is not built')
 # A recurring event is refused by the seal inside the atomic request: nothing is created.
 rkey='77777777-7777-4777-8777-777777777777'
 answer=json.loads(sql('badge-restart-series-refused',user('SELECT '+staged(key=rkey,config={**payload,'restartEveryMinutes':60})+';')))
 require(answer.get('error')=='staged_tournament_plan_refused' and answer.get('reason')=='restart_series_not_multi_day' and answer.get('request_state')=='not_created','Restart series refusal: '+json.dumps(answer))
 # Day 1 must end after the entry cutoff plus the add-on levels (6 + 1 = 7 here).
 akey='88888888-8888-4888-8888-888888888888'
 addon_cfg={**payload,'lateRegistrationLevels':6,'isRebuy':True,'rebuyCost':100,'rebuyChips':10000,'addOnAvailable':True,'addOnCost':100,'addOnChips':10000,'addOnLevels':1}
 inside={**plan,'stages':[{'stage_no':1,'end_after_level':7,'scheduled_start_utc':None},plan['stages'][1]]}
 answer=json.loads(sql('badge-add-on-window-refused',user('SELECT '+staged(key=akey,config=addon_cfg,chosen=inside)+';')))
 require(answer.get('reason')=='entry_window_crosses_day_end' and answer.get('request_state')=='not_created','Add-on window refusal: '+json.dumps(answer))
 after={**plan,'stages':[{'stage_no':1,'end_after_level':8,'scheduled_start_utc':None},plan['stages'][1]]}
 ok_addon=json.loads(sql('badge-after-add-on-window-admitted',user('SELECT '+staged(key=akey,config=addon_cfg,chosen=after)+';')))
 require(ok_addon['success'] and ok_addon['stage_plan']['ok'],'Day 1 after the add-on window')
 sql('badge-after-add-on-window-badged',badge_of(ok_addon['tournament_id']),'true:2')
 # Capability withdrawn: the atomic request refuses and nothing is badged or created.
 sql('badge-capability-withdrawn',"UPDATE public.platform_capabilities SET readiness='tested';")
 wkey='99999999-9999-4999-8999-999999999999'
 answer=json.loads(sql('badge-withdrawn-refused',user('SELECT '+staged(key=wkey)+';')))
 require(answer.get('reason')=='capability_unavailable' and answer.get('request_state')=='not_created','Withdrawn refusal: '+json.dumps(answer))
 sql('badge-final-count',badged(),'2')
 b=before_badge.split(':');sql('badge-final-counts',state(),str(int(b[0])+2)+':'+str(int(b[1])+2)+':'+str(int(b[2])+2)+':'+str(int(b[3])+2))
 report['passed']=True
finally:
 if started:
  r=command([a.pg_bin/'pg_ctl','-D',cluster/'data','-m','immediate','-w','stop']);require(r.returncode==0,r.stderr)
 shutil.rmtree(cluster);report['cleanup']=not cluster.exists();(a.output/'report.json').write_text(json.dumps(report,indent=2)+'\n')
