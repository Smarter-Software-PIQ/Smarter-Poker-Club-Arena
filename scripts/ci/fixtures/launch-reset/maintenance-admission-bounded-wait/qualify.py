"""Finite real-PG17 qualification: maintenance admission waits briefly instead of starving; no production DSN.

Builds the production admission from the existing preimages plus the October 29
migration, then installs the candidate and proves on real locks that:
  - the candidate refuses a drifted preimage atomically;
  - overlapping shared entries that starved the pure try (2026-12-13 22:00
    Chicago) now drain behind one bounded queued request and admit;
  - a shared entry held past the wait refuses with the unchanged message in
    well under a second and leaves no queued exclusive request;
  - a hand continuation arriving behind the queued request waits and succeeds;
  - reentrancy, lock_timeout restoration and permissions are unchanged.
"""
from pathlib import Path
import argparse,hashlib,json,os,re,subprocess,tempfile,time
p=argparse.ArgumentParser(description=__doc__)
for name in ('repository','scratch','pg-bin','migration','output'):p.add_argument('--'+name,type=Path,required=True)
a=p.parse_args();r=a.repository.resolve();pg=a.pg_bin.resolve();a.scratch.mkdir(parents=True,exist_ok=True)
base=r/'scripts/ci/fixtures/launch-reset/maintenance-write-admission'
october=r/'supabase/migrations/20261029172107_maintenance_writers_reserve_retention_before_their_existing_.sql'
rows=json.loads((base/'preimages.json').read_text());candidate=a.migration.read_text()
inputs=[a.migration,october,base/'preimages.json',Path(__file__),r/'scripts/ci/fixtures/hand-prune-one-page.sql']
source={str(x.resolve().relative_to(r)):hashlib.sha256(x.read_bytes()).hexdigest() for x in inputs}
assert ' 17.' in subprocess.check_output([str(pg/'postgres'),'--version'],text=True)
proof=re.search(r"^-- @live-proof: (.+)$",candidate,re.M).group(1)
report={'production_actions':False,'source_sha256':source,'passed':False,'cases':[]}
with tempfile.TemporaryDirectory(prefix='mb-',dir=a.scratch) as temp:
 root=Path(temp);sock=root/'s';sock.mkdir();data=root/'d';started=False;children=[]
 env=dict(os.environ,PGHOST=str(sock),PGPORT='5432',PGUSER='journal_test',PGDATABASE='postgres',PGSSLMODE='disable')
 q=[str(pg/'psql'),'-X','-qAt','-v','ON_ERROR_STOP=1']
 def command(argv,text=None,check=True,timeout=45):
  x=subprocess.run([str(z) for z in argv],input=text,text=True,capture_output=True,env=env,timeout=timeout)
  if check and x.returncode:raise AssertionError(x.stderr[-3500:])
  return x
 def sql(s,check=True):return command(q+['-c',s],None,check)
 def script(s,check=True):return command(q,s,check)
 def scalar(s):return sql(s).stdout.strip().splitlines()[-1]
 def launch(s,keep=False):
  x=subprocess.Popen(q,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,env=env);x.stdin.write(s+'\n');x.stdin.flush()
  if not keep:x.stdin.close()
  children.append(x);return x
 def finish(x,check=True,timeout=10):
  x.wait(timeout=timeout);out=x.stdout.read();err=x.stderr.read()
  if check and x.returncode:raise AssertionError(err[-3500:])
  return x.returncode,out,err
 def wait_for(predicate,label,seconds=4):
  deadline=time.monotonic()+seconds
  while scalar('SELECT ('+predicate+')::text;')!='true':
   if time.monotonic()>deadline:raise AssertionError('Missing real barrier: '+label)
   time.sleep(.005)
 def lane(app,granted,mode):
  return ("EXISTS(SELECT 1 FROM pg_locks l JOIN pg_stat_activity s ON s.pid=l.pid WHERE s.application_name='"+app+
          "' AND l.locktype='advisory' AND l.classid=530090 AND l.objid=1 AND l.objsubid=2 AND l.granted="+str(granted).lower()+" AND l.mode='"+mode+"')")
 def entry(app):
  x=launch("SET application_name='"+app+"';BEGIN;SELECT pg_advisory_xact_lock_shared(530090,1);",True)
  wait_for(lane(app,True,'ShareLock'),'shared entry '+app);return x
 def entry_queued(app):
  return launch("SET application_name='"+app+"';BEGIN;SELECT smarter_private.lock_hand_continuation_maintenance_lane();SELECT 'entered';",True)
 def end(x):x.stdin.write('ROLLBACK;\n');x.stdin.close();return finish(x)
 def admission(app):
  return launch("SET application_name='"+app+"';BEGIN;SELECT smarter_private.maintenance_write_admission();SELECT 'admitted';SELECT pg_sleep(0.2);COMMIT;")
 def queued_exclusive():return scalar("SELECT EXISTS(SELECT 1 FROM pg_locks WHERE locktype='advisory' AND classid=530090 AND objid=1 AND objsubid=2 AND mode='ExclusiveLock' AND NOT granted)::text;")
 def case(name):report['cases'].append(name)
 try:
  command([pg/'initdb','-D',data,'-U','journal_test','-A','trust','--no-locale','-E','UTF8'])
  with (data/'postgresql.conf').open('a') as f:f.write("\nlisten_addresses=''\nunix_socket_directories='"+str(sock)+"'\n")
  command([pg/'pg_ctl','-D',data,'-l',root/'server.log','-w','start']);started=True
  existing=(r/'scripts/ci/fixtures/hand-prune-one-page.sql').read_text()
  script(existing[:existing.index('CREATE OR REPLACE FUNCTION public.sp_prune_hand_history')])
  script("CREATE ROLE anon;CREATE ROLE authenticated;CREATE ROLE service_role;CREATE SCHEMA auth;CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql AS $$SELECT current_setting('request.jwt.claim.role',true)$$; CREATE TABLE engine_maintenance_break(id boolean PRIMARY KEY,phase text,announced_at timestamptz,break_started_at timestamptz,break_ends_at timestamptz,reason text,ownership_token uuid,declared_by text,updated_at timestamptz,enforce_freeze boolean); CREATE TABLE engine_maintenance_thaws(contract_version integer,release_target_at timestamptz,shifted jsonb); GRANT SELECT,INSERT,UPDATE,DELETE ON engine_maintenance_break TO service_role; GRANT USAGE ON SCHEMA public TO service_role,anon,authenticated;")
  for x in rows:
   script(x['definition'].rstrip()+';ALTER FUNCTION '+x['signature']+' OWNER TO postgres;REVOKE ALL ON FUNCTION '+x['signature']+' FROM PUBLIC;')
   for grant in x['acl'].strip('{}').split(','):
    role=grant.split('=')[0]
    if role!='postgres':script('GRANT EXECUTE ON FUNCTION '+x['signature']+' TO '+role+';')
  script('SET ROLE postgres;'+october.read_text())
  assert scalar("SELECT md5(pg_get_functiondef('smarter_private.maintenance_write_admission()'::regprocedure));")=='ba625775863dfd24847449c2bdeddf1b'
  # Production's helper, read 2026-12-14: shared global lane, 1 s lock_timeout.
  script("CREATE OR REPLACE FUNCTION smarter_private.lock_hand_continuation_maintenance_lane() RETURNS void LANGUAGE plpgsql SET search_path TO 'pg_catalog' SET lock_timeout TO '1s' AS $f$BEGIN PERFORM pg_advisory_xact_lock_shared(530090,1);END $f$;")
  # The October preimage starves: overlapping entries never leave the lane free.
  first=entry('mb_a');x=launch("SET application_name='mb_old';BEGIN;SELECT smarter_private.maintenance_write_admission();",True)
  code,out,err=(x.stdin.close(),finish(x,False))[1]
  assert code and 'maintenance writer lane lock_not_available' in err,err
  end(first);case('october_pure_try_refuses_an_occupied_lane')
  # Drift is refused atomically.
  script("ALTER FUNCTION smarter_private.maintenance_write_admission() SET lock_timeout='31s';")
  bad=script('SET ROLE postgres;'+candidate,False);assert bad.returncode and 'MAINTENANCE_WRITE_ADMISSION_PREIMAGE_CHANGED' in bad.stderr
  script("ALTER FUNCTION smarter_private.maintenance_write_admission() SET lock_timeout='32s';")
  assert scalar("SELECT md5(pg_get_functiondef('smarter_private.maintenance_write_admission()'::regprocedure));")=='ba625775863dfd24847449c2bdeddf1b'
  case('drifted_preimage_refused_atomically')
  script('SET ROLE postgres;'+candidate)
  post=scalar("SELECT md5(pg_get_functiondef('smarter_private.maintenance_write_admission()'::regprocedure));");report['post_md5']=post
  assert scalar('SELECT ('+proof.replace('__POST_MD5__',post)+')::text;')=='true'
  assert '__POST_MD5__' not in proof,'live-proof md5 placeholder must be filled with '+post
  case('live_proof_holds_after_install')
  # Relay: entry A holds; admission queues; entry B arrives and must wait behind it.
  a1=entry('mb_relay_a');adm=admission('mb_adm')
  wait_for(lane('mb_adm',False,'ExclusiveLock'),'admission queued')
  b=entry_queued('mb_relay_b')
  wait_for(lane('mb_relay_b',False,'ShareLock'),'new entry waits behind admission')
  end(a1);code,out,err=finish(adm);assert 'admitted' in out,err
  b.stdin.write('ROLLBACK;\n');b.stdin.close();code,out,err=finish(b);assert 'entered' in out,err
  case('overlapping_entries_drain_and_admission_succeeds_then_entry_proceeds')
  # An entry held past the wait: refusal in well under a second, no queue left behind.
  long=entry('mb_long');began=time.monotonic()
  x=launch("SET application_name='mb_refused';SELECT smarter_private.maintenance_write_admission();")
  late=entry_queued('mb_late')
  code,out,err=finish(x,False);elapsed=time.monotonic()-began;report['refusal_seconds']=elapsed
  assert code and 'maintenance writer lane lock_not_available' in err and elapsed<0.9,(elapsed,err)
  assert queued_exclusive()=='false'
  late.stdin.write('ROLLBACK;\n');late.stdin.close();code,out,err=finish(late);assert 'entered' in out,err
  end(long);case('held_entry_refuses_within_bound_and_waiting_continuation_still_enters')
  # The admitted writer keeps the lane until commit; reentry is a no-op.
  assert scalar("BEGIN;SELECT smarter_private.maintenance_write_admission();SELECT smarter_private.maintenance_write_admission();SELECT count(*) FROM pg_locks WHERE pid=pg_backend_pid() AND locktype='advisory' AND classid=530090 AND objid=1 AND mode='ExclusiveLock' AND granted;COMMIT;")=='1'
  case('reentrant_admission_unchanged')
  assert scalar("BEGIN;SET LOCAL lock_timeout='87ms';SELECT smarter_private.maintenance_write_admission();SELECT current_setting('lock_timeout');ROLLBACK;")=='87ms'
  hold=entry('mb_restore')
  bad=sql("BEGIN;SET LOCAL lock_timeout='87ms';SELECT smarter_private.maintenance_write_admission();",False);assert bad.returncode
  out=scalar("BEGIN;SET LOCAL lock_timeout='87ms';DO $$BEGIN PERFORM smarter_private.maintenance_write_admission();EXCEPTION WHEN lock_not_available THEN NULL;END$$;SELECT current_setting('lock_timeout');ROLLBACK;")
  assert out=='87ms',out;end(hold)
  case('caller_lock_timeout_restored_after_success_and_refusal')
  for role in ('anon','authenticated','service_role'):
   bad=sql('SET ROLE '+role+';SELECT smarter_private.maintenance_write_admission();',False);assert bad.returncode and 'permission denied' in bad.stderr,bad.stderr
  case('private_helper_permissions_unchanged')
  assert all(hashlib.sha256((r/name).read_bytes()).hexdigest()==digest for name,digest in source.items())
  report['passed']=True
 finally:
  for child in children:
   if child.poll() is None:child.terminate();child.wait(timeout=4)
  if started:command([pg/'pg_ctl','-D',data,'-m','immediate','-w','stop'],check=False)
  a.output.parent.mkdir(parents=True,exist_ok=True);a.output.write_text(json.dumps(report,indent=2)+'\n')
print(json.dumps(report))
