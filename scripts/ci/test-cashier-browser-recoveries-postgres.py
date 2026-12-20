#!/usr/bin/env python3
"""Actual PG17 qualification of actor-scoped browser-independent recovery."""
import copy, hashlib, json, os, re, shutil, subprocess, tempfile, uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
ROOT=Path(__file__).resolve().parents[2]
PG=Path(os.environ.get('PG_BIN','/opt/homebrew/opt/postgresql@17/bin' if Path('/Volumes/SmarterWork').exists() else '/usr/lib/postgresql/17/bin'))
cluster=Path(tempfile.mkdtemp(prefix='cr-',dir=os.environ.get('TMPDIR',os.environ.get('RUNNER_TEMP')))); sock=cluster/'s';sock.mkdir()
A='00000000-0000-0000-0000-000000000001'; C='00000000-0000-0000-0000-000000000002'; B='00000000-0000-0000-0000-000000000003'
T=['00000000-0000-0000-0000-000000000004','00000000-0000-0000-0000-000000000005']
def run(cmd,text=None):
 p=subprocess.run([str(v) for v in cmd],input=text,text=True,capture_output=True,timeout=60)
 if p.returncode:raise RuntimeError(p.stderr[-6000:]+p.stdout[-1000:])
 return p.stdout.strip()
def q(sql):return run([PG/'psql','-X','-qAt','-v','ON_ERROR_STOP=1','-h',sock,'-U','postgres','-d','postgres'],sql)
def lit(v):return "'"+str(v).replace("'","''")+"'"
def js(v):return lit(json.dumps(v,separators=(',',':')))+'::jsonb'
def call(fn,args,actor=A):return q('SET request.jwt.claim.sub='+lit(actor)+';SET ROLE authenticated; SELECT fn_cashier_browser_recovery_'+fn+'('+','.join(args)+');').splitlines()[-1]
def key(e):return hashlib.sha256(json.dumps({k:v for k,v in e.items() if k not in ('submissionId','opIds','failures','createdAt')},sort_keys=True,separators=(',',':')).encode()).hexdigest()
def scope(kind,k):return [lit(A),lit(C),lit(kind),lit(k)]
def reserve(kind,k,e,actor=A):return json.loads(call('reserve',scope(kind,k)+[js(e)],actor))
def update(k,e,identity=None):return call('update',scope('transfer',k)+[lit(identity or e['submissionId']),js(e)])
def denied(fn):
 try:fn()
 except RuntimeError:return
 raise AssertionError('invalid request accepted')
started=False
try:
 run([PG/'initdb','-D',cluster/'data','-U','postgres','-A','trust','--no-locale','-E','UTF8'])
 run([PG/'pg_ctl','-D',cluster/'data','-l',cluster/'log','-o',f"-h '' -k {sock}",'-w','start']);started=True
 assert q("SELECT inet_server_addr() IS NULL AND current_setting('listen_addresses')='';")=='t'
 q("CREATE ROLE anon;CREATE ROLE authenticated;CREATE ROLE service_role;CREATE SCHEMA auth;CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;CREATE TABLE club_members(club_id uuid,user_id uuid,status text,role text);CREATE FUNCTION fn_club_cashier_scope(uuid,uuid) RETURNS text LANGUAGE sql AS $$ SELECT CASE WHEN EXISTS(SELECT 1 FROM club_members WHERE club_id=$1 AND user_id=$2 AND role IN ('owner','agent') AND status IN ('active','approved')) THEN 'downline' ELSE 'none' END $$;")
 q(f"INSERT INTO club_members VALUES('{C}','{A}','active','agent');")
 assert q("SELECT to_regprocedure('fn_cashier_browser_recovery_reserve(uuid,uuid,text,text,jsonb)') IS NULL;")=='t'
 q((ROOT/'supabase/migrations/20261021182432_cashier_recovery_survives_unavailable_browser_storage.sql').read_text())
 w=dict(version=1,userId=A,clubId=C,action='fn_agent_wallet_send',digest='a'*64,operationId='10000000-0000-0000-0000-000000000001',createdAt=1)
 wk=w['action']+':'+w['digest'];assert reserve('wallet',wk,w)==w
 draft={**w,'operationId':str(uuid.uuid4()),'createdAt':2}
 with ThreadPoolExecutor(max_workers=4) as pool:r=list(pool.map(lambda _:reserve('wallet',wk,draft),range(4)))
 assert all(e==w for e in r),'legacy identity must survive duplicate/concurrent reservations'
 alias={**w,'digest':'b'*64};denied(lambda:reserve('wallet',alias['action']+':'+alias['digest'],alias))
 e=dict(version=1,userId=A,clubId=C,kind='send',amount=10,targetIds=T,targetAmounts={t:10 for t in T},failures=[dict(userId=t,name='Player',message='Unresolved') for t in T],submissionId=str(uuid.uuid4()),opIds={t:str(uuid.uuid4()) for t in T},destinations={t:'player_wallet' for t in T},source='agent_wallet',createdAt=1)
 k=key(e)
 e={**e,'submissionId':'10000000-0000-0000-0000-000000000002','opIds':{t:'10000000-0000-0000-0000-'+str(i+3).zfill(12) for i,t in enumerate(T)}}
 assert reserve('transfer',k,e)==e,'non-versioned legacy submission and operation UUIDs remain valid'
 zero='00000000-0000-0000-0000-000000000000'
 denied(lambda:reserve('wallet',wk,{**w,'operationId':zero}))
 denied(lambda:reserve('transfer',k,{**e,'submissionId':zero}))
 denied(lambda:reserve('transfer',k,{**e,'opIds':{**e['opIds'],T[0]:zero}}))
 ticket={**e,'kind':'ticket','opIds':{T[0]:zero}}
 denied(lambda:reserve('transfer',key(ticket),ticket))
 def race(_):return reserve('transfer',k,{**e,'submissionId':str(uuid.uuid4()),'opIds':{t:str(uuid.uuid4()) for t in T}})
 with ThreadPoolExecutor(max_workers=4) as pool:r=list(pool.map(race,range(4)))
 assert all(v==r[0] for v in r);e=r[0]
 left={**e,'failures':e['failures'][:1]};right={**e,'failures':e['failures'][1:]}
 with ThreadPoolExecutor(max_workers=2) as pool:raced=list(pool.map(lambda candidate:update(k,candidate),[left,right]))
 assert sorted(raced)==['f','t'],'concurrent failures cannot re-expand each other'
 narrowed=json.loads(call('read',[lit(A),lit(C),lit('transfer')]))[0]
 assert update(k,narrowed)=='t';assert update(k,e)=='f'
 assert reserve('transfer',k,e)==narrowed,'reservation must not reset progress'
 assert update(k,narrowed,str(uuid.uuid4()))=='f'
 for field,value in [('amount',11),('source','club_bank'),('targetIds',T[:1]),('version',2),('clubId',B),('userId',B),('submissionId',str(uuid.uuid4())),('createdAt',2),('opIds',{t:str(uuid.uuid4()) for t in T})]:
  changed={**narrowed,field:value}
  try:result=update(k,changed)
  except RuntimeError:continue
  assert result=='f',field
 assert update(k,{**narrowed,'failures':[dict(userId=next(t for t in T if t != narrowed['failures'][0]['userId']),name='Player',message='Unresolved')]})=='f'
 denied(lambda:update(k,{**narrowed,'failures':[]}))
 for changed in [{**e,'amount':0},{**e,'amount':1.001},{**e,'amount':1000000001},{**e,'targetIds':[T[0],T[0]]},{**e,'extra':True},{**e,'createdAt':-1},{**e,'opIds':{}},{**e,'failures':[dict(userId=B,name='Player',message='Unknown')]},{**e,'failures':[dict(userId=T[0],name='x'*201,message='Unknown')]}]:
  denied(lambda changed=changed:reserve('transfer',key(changed),changed))
 for malformed in [None,[],42,'invalid',True,{**e,'targetIds':{}},{**e,'failures':{}},{**e,'opIds':[]},{**e,'amount':'invalid'},{**e,'createdAt':'invalid'},{**e,'destinations':[]},{**e,'targetAmounts':[]}]:
  denied(lambda malformed=malformed:reserve('transfer',k,malformed))
 denied(lambda:reserve('wallet',wk,{**w,'digest':'invalid'}))
 denied(lambda:reserve('wallet',wk,w,actor=B));denied(lambda:reserve('wallet',wk,w,actor=''))
 denied(lambda:call('read',[lit(A),lit(C),lit('wallet')],actor=B))
 denied(lambda:call('ack',scope('wallet',wk)+[lit(w['operationId'])],actor=B))
 assert call('read',[lit(A),lit(B),lit('wallet')])=='[]'
 assert call('ack',scope('transfer',k)+[lit(str(uuid.uuid4()))])=='f'
 q(f"UPDATE club_members SET role='player' WHERE user_id='{A}';")
 assert json.loads(call('read',[lit(A),lit(C),lit('transfer')]))==[narrowed]
 assert update(k,narrowed)=='t'
 denied(lambda:reserve('wallet',wk,w))
 assert call('ack',scope('transfer',k)+[lit(e['submissionId'])])=='t'
 q(f"UPDATE club_members SET role='agent',status='inactive' WHERE user_id='{A}';")
 denied(lambda:reserve('wallet',wk,w))
 assert call('ack',scope('wallet',wk)+[lit(w['operationId'])])=='t'
 q(f"UPDATE club_members SET status='approved' WHERE user_id='{A}';")
 assert reserve('wallet',wk,draft)==draft
 assert call('ack',scope('wallet',wk)+[lit(w['operationId'])])=='f'
 assert json.loads(call('read',[lit(A),lit(C),lit('wallet')]))==[draft]
 denied(lambda:q('SET ROLE authenticated;SELECT * FROM cashier_browser_recoveries;'))
 denied(lambda:q('SET ROLE authenticated;INSERT INTO cashier_browser_recoveries DEFAULT VALUES;'))
 assert q("SELECT relrowsecurity FROM pg_class WHERE oid='cashier_browser_recoveries'::regclass;")=='t'
 assert q("SELECT count(*)=0 FROM pg_constraint WHERE conrelid='cashier_browser_recoveries'::regclass AND contype='f';")=='t'
 assert q("SELECT bool_and(p.prosecdef AND p.proconfig=ARRAY['search_path=public, pg_temp'] AND has_function_privilege('authenticated',p.oid,'EXECUTE') AND NOT has_function_privilege('anon',p.oid,'EXECUTE') AND NOT has_function_privilege('service_role',p.oid,'EXECUTE')) FROM pg_proc p WHERE proname IN ('fn_cashier_browser_recovery_reserve','fn_cashier_browser_recovery_read','fn_cashier_browser_recovery_update','fn_cashier_browser_recovery_ack');")=='t'
 assert q("SELECT bool_and(NOT has_function_privilege('authenticated',oid,'EXECUTE')) FROM pg_proc WHERE proname IN ('fn_cashier_browser_recovery_valid','fn_cashier_browser_recovery_canonical');")=='t'
 assert q("SELECT NOT fn_cashier_browser_recovery_valid('"+A+"','"+C+"','wallet','x',jsonb_build_object('payload',repeat('x',16777217)));")=='t'
 print('PASS: PG17 recovery legacy identity, concurrent reservation, immutable intent/operation IDs, failure narrowing, stale compare-delete, auth/role loss, malformed boundaries, size, RLS and authenticated-only ACLs; no funds or expiry')
 # Load the real idempotency gate and transaction guard in isolation.
 original=next((ROOT/'supabase/migrations').glob('20261004124327_*.sql')).read_text()
 q(original[original.index('CREATE TABLE public.cashier_rpc_operation_intents'):original.index('CREATE FUNCTION public.fn_cashier_member_is_active')])
 q("""CREATE TABLE chip_transactions(metadata jsonb,transaction_type text);
 CREATE TABLE chip_requests(op_id uuid);
 CREATE FUNCTION fn_caller_session_is_live() RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;""")
 q(original[original.index('CREATE FUNCTION public.fn_cashier_exact_intent_begin'):original.index('CREATE FUNCTION public.fn_cashier_exact_intent_finish')])
 q(original[original.index('CREATE FUNCTION public.fn_cashier_operation_intent_guard'):original.index('REVOKE ALL ON FUNCTION public.fn_cashier_operation_intent_guard')])
 migration=(ROOT/'supabase/migrations/20261220202948_close_unposted_cashier_sends_under_the_retry_lock.sql').read_text()
 # Prove the parent allows the same old browser to re-create an acknowledged key.
 assert call('ack',scope('wallet',wk)+[lit(draft['operationId'])])=='t'
 assert reserve('wallet',wk,draft)==draft
 # Rehearse the scoped legacy adoption with synthetic reservations in this private cluster only.
 pairs=re.findall(r"\('([a-f0-9-]+)'::uuid,'([a-f0-9-]+)'::uuid\)",migration)
 assert len(pairs)==5 and len(set(pairs))==5
 club=re.search(r"r.club_id='([a-f0-9-]+)'::uuid",migration)[1]
 for identity,operation in pairs:
  wallet=identity==operation
  envelope=dict(operationId=operation,action='fn_promo_wallet_send') if wallet else dict(kind='send',targetIds=T[:1],opIds={T[0]:operation})
  q(f"INSERT INTO cashier_browser_recoveries VALUES ('{A}','{club}','{'wallet' if wallet else 'transfer'}','{identity}','{identity}',{js(envelope)},now()-interval '1 day');")
 q(migration)
 assert q(f"SELECT count(*) FROM cashier_browser_recoveries WHERE club_id='{club}';")=='0'
 assert q(f"SELECT count(*) FROM cashier_rpc_operation_intents WHERE club_id='{club}' AND action='cashier_send_closed' AND receipt->>'success'='false';")=='5'
 def close(kind,identity,op,reason='aged',actor=A):
  return call('close_send',[lit(A),lit(C),lit(kind),lit(identity),lit(op),lit(reason)],actor)
 op=draft['operationId']
 denied(lambda:close('wallet',op,op,actor=B))
 denied(lambda:q(f"SET ROLE authenticated;SELECT fn_cashier_close_unposted_send('{A}','{C}','wallet','{op}','{op}','aged');"))
 assert close('wallet',op,op)=='f','client timestamp alone must not authorize closure'
 assert close('wallet',op,B,'57014')=='f'
 assert close('wallet',op,op,'unknown')=='f'
 q("UPDATE cashier_browser_recoveries SET created_at=now()-interval '1 hour';")
 # A different live transaction holds the same lock as the money RPC.
 with subprocess.Popen([PG/'psql','-X','-qAt','-v','ON_ERROR_STOP=1','-h',sock,'-U','postgres','-d','postgres'],text=True,stdin=subprocess.PIPE,stdout=subprocess.PIPE) as owner:
  owner.stdin.write(f"BEGIN; SELECT pg_advisory_xact_lock(hashtextextended('cashier-exact-intent:{op}',0)); SELECT 'locked';\n")
  owner.stdin.flush()
  try:
   assert owner.stdout.readline().strip()=='' and owner.stdout.readline().strip()=='locked'
   assert close('wallet',op,op)=='f'
  finally:owner.communicate('ROLLBACK;\n',timeout=5)
 assert close('wallet',op,op)=='t' and close('wallet',op,op)=='f'
 assert call('read',[lit(A),lit(C),lit('wallet')])=='[]'
 denied(lambda:reserve('wallet',wk,draft))
 assert reserve('wallet',wk,w)==w
 denied(lambda:reserve('wallet',wk,draft))
 assert json.loads(call('read',[lit(A),lit(C),lit('wallet')]))==[w]
 def late_retry(op):
  response=json.loads(q(f"SET request.jwt.claim.sub='{A}';SELECT fn_cashier_exact_intent_begin('agent_wallet_send','{C}','{op}','{{}}');"))
  assert response['state']=='return' and response['response']['success']==False
  denied(lambda:q(f"""SET request.jwt.claim.sub='{A}';INSERT INTO chip_transactions VALUES(jsonb_build_object('op_id','{op}'),'agent_wallet_send');"""))
 late_retry(op)
 single={**e,'targetIds':T[:1],'failures':e['failures'][:1]}
 for field in ['opIds','destinations','targetAmounts']:single[field]={T[0]:e[field][T[0]]}
 sk=key(single);sid=single['submissionId'];sop=single['opIds'][T[0]]
 assert reserve('transfer',k,e)==e
 assert close('transfer',sid,sop,'P0001')=='f','never discard a partial batch'
 assert call('ack',scope('transfer',k)+[lit(sid)])=='t'
 assert reserve('transfer',sk,single)==single
 q(f"INSERT INTO chip_requests VALUES ('{sop}');")
 assert close('transfer',sid,sop,'P0001')=='f'
 q(f"DELETE FROM chip_requests; INSERT INTO chip_transactions VALUES(jsonb_build_object('op_id','{sop}'),'agent_wallet_send');")
 assert close('transfer',sid,sop,'57014')=='f'
 q("DELETE FROM chip_transactions;")
 with ThreadPoolExecutor(max_workers=2) as pool:
  assert sorted(pool.map(lambda code:close('transfer',sid,sop,code),['57014','P0001']))==['f','t']
 late_retry(sop)
 denied(lambda:reserve('transfer',sk,single))
 assert q("SELECT count(*) FROM chip_transactions;")=='0'
 assert q(f"SELECT count(*) FROM cashier_rpc_operation_intents WHERE club_id='{C}' AND action='cashier_send_closed' AND receipt @> '{{\"success\":false,\"closed_without_send\":true}}' AND completed_at IS NOT NULL;")=='2'
 paid=w['operationId']
 q(f"""INSERT INTO cashier_rpc_operation_intents(operation_id,actor_user_id,club_id,action,operation_intent,intent_fingerprint,receipt)
 VALUES('{paid}','{A}','{C}','agent_wallet_send','{{}}',md5('{{}}'),'{{"success":true}}');""")
 assert close('wallet',paid,paid,'57014')=='f'
 assert q(f"SELECT receipt->>'success' FROM cashier_rpc_operation_intents WHERE operation_id='{paid}';")=='true'
 assert json.loads(call('read',[lit(A),lit(C),lit('wallet')]))==[w]
 print('PASS: no-send closure, actual send gate and trigger, lock contention, late replay, paid and legacy protection, exact owner and stale tabs')
finally:
 if started:run([PG/'pg_ctl','-D',cluster/'data','-m','fast','-w','stop'])
 shutil.rmtree(cluster)
