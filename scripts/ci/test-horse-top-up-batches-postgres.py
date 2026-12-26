#!/usr/bin/env python3
"""PG17: a horse top-up is paid in bounded batches, under the REAL production money guards.

On 2026-12-23 two calls to fn_seed_horses_to_floor paid 660 horses 2,355,159.70
chips in under two minutes. This proves the batched version pays the same horses
the same amounts, once each, while never moving more than 900,000 chips an hour.

REAL: production's own tables, triggers and functions from
fixtures/rakeback-cascade-real-guards (read 2026-11-09, md5 pinned by that
fixture's manifest): the journal stack on clubs and club_members, the deferred
commit-time guard that refuses a balance without its ledger row, the freeze
guard, the chip_transactions and chip_ledger triggers. The one-shot function,
the declaration save/restore pair and fn_entry_purchases_frozen come from the
migrations that installed them.
STAND-INS: cron.schedule and the operational alert inbox record what they are
given; fn_ca_horse_club_refusal (which club a Horse may join) admits them. Time is moved by ageing the rows the hourly limit reads.
No network, no production data: the two clubs' horse counts and totals are the
incident's, each horse's own amount is synthetic.
"""
import argparse, json, os, re, shutil, socket, subprocess, sys, tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
P=argparse.ArgumentParser()
P.add_argument('--pg-bin',type=Path,default=Path(os.environ.get('PG_BIN','/usr/lib/postgresql/17/bin')))
P.add_argument('--scratch',type=Path,default=Path(os.environ.get('RUNNER_TEMP',tempfile.gettempdir())))
P.add_argument('--migration',type=Path,default=None,help='author aid: a mutated copy, to prove a case fails')
A=P.parse_args()
R=Path(__file__).resolve().parents[2]; F=R/'scripts/ci/fixtures/rakeback-cascade-real-guards'; M=R/'supabase/migrations'
sys.path.insert(0,str(F)); import world
def mig(version): return next(M.glob(version+'_*.sql'))
OURS=A.migration or next(p for p in sorted(M.glob('*_a_horse_top_up_is_paid_in_bounded_batches.sql')))
FUNCS=json.loads((F/'production-functions.json').read_text()); REL=json.loads((F/'production-relations.json').read_text()); CFG=json.loads((F/'production-config.json').read_text())
E={k:v for k,v in os.environ.items() if not k.startswith('PG')};E.update(LC_ALL='C',LANG='C',PGTZ='UTC')
A.scratch.mkdir(parents=True,exist_ok=True)
W=Path(tempfile.mkdtemp(prefix='horse-topup-',dir=A.scratch));DATA=W/'data';started=False;passed=[]
with socket.socket() as sk: sk.bind(('127.0.0.1',0)); port=str(sk.getsockname()[1])
def cmd(a): return subprocess.run(list(map(str,a)),env=E,text=True,capture_output=True,check=True,timeout=180)
def psql(db,sql,check=True):
    with tempfile.TemporaryFile(mode='w+',dir=W) as f:
        f.write(sql); f.seek(0)
        r=subprocess.run([str(A.pg_bin/'psql'),'-X','-qAt','-v','ON_ERROR_STOP=1','-U','postgres','-h','127.0.0.1','-p',port,'-d',db],env=E,text=True,stdin=f,capture_output=True,timeout=600)
    if check and r.returncode: raise RuntimeError('\n'.join(l for l in r.stderr.split('\n') if not l.startswith('WARNING'))[-3000:])
    return r
def one(db,sql):
    """One committed transaction; the last line it printed."""
    return psql(db,'BEGIN;\n'+sql+'\nCOMMIT;\n').stdout.strip().split('\n')[-1]
def refused(db,sql,why):
    r=psql(db,'BEGIN;\n'+sql+'\nCOMMIT;\n',check=False)
    assert r.returncode and why in r.stderr,(why,r.stdout[-500:],r.stderr[-1500:])
def body(path,name):
    """The CREATE FUNCTION statement as that migration wrote it."""
    text=path.read_text(); s=re.search(r'CREATE (?:OR REPLACE )?FUNCTION '+re.escape(name)+r'\b',text).start()
    tag=re.search(r'\bAS (\$\w*\$)',text[s:]); e=text.index(tag.group(1),s+tag.end())+len(tag.group(1))
    return text[s:text.index(';',e)+1]
PRE="""
SET check_function_bodies=off;
CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS; CREATE ROLE authenticator NOLOGIN; CREATE ROLE supabase_admin NOLOGIN; CREATE ROLE supabase_auth_admin NOLOGIN;
CREATE ROLE ca_ledger_refusal_recorder NOLOGIN; CREATE ROLE engine_lightning_fold NOLOGIN; CREATE ROLE dashboard_user NOLOGIN; CREATE ROLE supabase_read_only_user NOLOGIN;
CREATE SCHEMA auth; CREATE SCHEMA extensions; CREATE SCHEMA smarter_private;
CREATE EXTENSION pgcrypto SCHEMA extensions; CREATE EXTENSION "uuid-ossp" SCHEMA extensions; CREATE EXTENSION dblink SCHEMA extensions; CREATE EXTENSION pg_trgm SCHEMA extensions;
ALTER DATABASE postgres SET search_path TO "$user", public, extensions; ALTER DATABASE postgres SET TimeZone='UTC';
SET search_path TO "$user", public, extensions;
"""
STUBS="""
CREATE SCHEMA cron;
CREATE TABLE cron.job(jobid bigserial PRIMARY KEY,jobname text UNIQUE,schedule text,command text,active boolean DEFAULT true);
CREATE FUNCTION cron.schedule(a text,b text,c text) RETURNS bigint LANGUAGE sql AS $$INSERT INTO cron.job(jobname,schedule,command) VALUES(a,b,c) RETURNING jobid$$;
CREATE TABLE public.operational_alert_events(source text,event_key text,alertname text,status text,severity text,payload jsonb,last_received_at timestamptz DEFAULT now(),UNIQUE(source,event_key),
 CHECK (payload->>'target_task_id' IS NOT NULL));  -- production refuses an alert addressed to nobody
CREATE FUNCTION public.fn_record_operational_alert(p_source text,p_event_key text,p_alertname text,p_status text,p_severity text,p_payload jsonb) RETURNS void LANGUAGE sql AS $$INSERT INTO public.operational_alert_events VALUES($1,$2,$3,$4,$5,$6)$$;
CREATE FUNCTION public.fn_ca_horse_club_refusal(uuid,uuid,uuid,boolean) RETURNS text LANGUAGE sql AS $$SELECT NULL::text$$;
"""
# Horses 1..n-1 are short a spread of amounts; the last one makes the club's total exact.
BUILD="""
CREATE SCHEMA h;
CREATE FUNCTION h.u(text) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$SELECT CASE $1
 -- two house boards fn_ca_house_board_allows_automation names; Horses may join no other club
 WHEN 'A' THEN 'a0000000-0000-0000-0000-000000000001' WHEN 'B' THEN '2a1132b9-5ba2-42e6-9f01-30a7fcffebe3' ELSE md5('h:'||$1) END::uuid$$;
CREATE FUNCTION h.club(p text,p_n integer,p_total numeric,p_bank numeric) RETURNS void LANGUAGE plpgsql AS $$DECLARE d numeric;BEGIN
 INSERT INTO auth.users(id,email) SELECT h.u(p||g),p||g||'@fixture.invalid' FROM generate_series(0,p_n+1) g;
 INSERT INTO public.profiles(id,username,full_name,is_horse) SELECT h.u(p||g),'u_'||p||g,p||g,g BETWEEN 1 AND p_n FROM generate_series(0,p_n+1) g;
 INSERT INTO public.clubs(id,name,owner_id,chip_treasury) VALUES(h.u(p),'Club '||p,h.u(p||'0'),p_bank);
 INSERT INTO public.club_members(club_id,user_id,role,status,chip_balance)
  SELECT h.u(p),h.u(p||g),'player','active',10000-round(p_total/p_n+((g*37)%201-100)*15+(g%100)/100.0,2) FROM generate_series(1,p_n-1) g;
 SELECT p_total-sum(10000-chip_balance) INTO d FROM public.club_members WHERE club_id=h.u(p);
 IF d<=0 OR d>10000 THEN RAISE EXCEPTION 'fixture: last horse is short %',d; END IF;
 -- the last horse, and one person who holds as little as a horse and is not one
 INSERT INTO public.club_members(club_id,user_id,role,status,chip_balance) VALUES(h.u(p),h.u(p||p_n),'player','active',10000-d),(h.u(p),h.u(p||(p_n+1)),'player','active',5);
END$$;
CREATE TABLE h.opening(club_id uuid,user_id uuid,held numeric,PRIMARY KEY(club_id,user_id));
CREATE FUNCTION h.open() RETURNS void LANGUAGE sql AS $$INSERT INTO h.opening SELECT club_id,user_id,chip_balance FROM public.club_members$$;
CREATE FUNCTION h.legs(p text) RETURNS text LANGUAGE sql AS $$SELECT count(*)||'/'||count(DISTINCT to_entity_id)||'/'||coalesce(sum(amount),0) FROM public.chip_ledger
 WHERE category='horse_funding' AND from_type='club_treasury' AND from_entity_id=h.u(p) AND to_type='player_wallet' AND club_id=h.u(p)$$;
CREATE FUNCTION h.at_floor(p text) RETURNS bigint LANGUAGE sql AS $$SELECT count(*) FROM public.club_members m JOIN public.profiles f ON f.id=m.user_id WHERE m.club_id=h.u(p) AND f.is_horse AND m.chip_balance=10000$$;
CREATE FUNCTION h.bank(p text) RETURNS numeric LANGUAGE sql AS $$SELECT chip_treasury FROM public.clubs WHERE id=h.u(p)$$;
-- The bank pays another club's bank, or a horse pays its bank: ordinary moves, each with its leg.
CREATE FUNCTION h.send(p text,q text,p_amount numeric) RETURNS void LANGUAGE plpgsql AS $$BEGIN
 PERFORM public.fn_ca_declare_ledger('transfer','club_treasury',h.u(q),NULL,NULL,NULL);
 UPDATE public.clubs SET chip_treasury=chip_treasury-p_amount WHERE id=h.u(p);
 PERFORM set_config('app.ledger_autoskip_clubs','1',true);
 UPDATE public.clubs SET chip_treasury=chip_treasury+p_amount WHERE id=h.u(q);END$$;
CREATE FUNCTION h.spend(p text,p_user uuid,p_amount numeric) RETURNS void LANGUAGE plpgsql AS $$BEGIN
 PERFORM public.fn_ca_declare_ledger('transfer','club_treasury',h.u(p),NULL,NULL,ARRAY['clubs']);
 UPDATE public.club_members SET chip_balance=chip_balance-p_amount WHERE club_id=h.u(p) AND user_id=p_user;
 UPDATE public.clubs SET chip_treasury=chip_treasury+p_amount WHERE id=h.u(p);END$$;
CREATE FUNCTION h.chips() RETURNS numeric LANGUAGE sql AS $$SELECT (SELECT sum(chip_treasury) FROM public.clubs)+(SELECT sum(chip_balance) FROM public.club_members)$$;
"""
AGE="UPDATE smarter_private.horse_top_up_items SET settled_at=settled_at-interval '5 minutes' WHERE settled_at IS NOT NULL;"
TICK="SELECT public.fn_horse_top_up_tick();"
def seed(club,floor=10000): return f"SELECT horses_funded||'/'||chips_moved FROM public.fn_seed_horses_to_floor(h.u('{club}'),{floor});"
n=[0]
def case(name,fn,template='ready'):
    n[0]+=1; db=f'c{n[0]}'; psql('postgres',f'CREATE DATABASE {db} TEMPLATE {template};')
    fn(db); psql('postgres',f'DROP DATABASE {db} WITH (FORCE);'); passed.append(name); print('PASS',name,flush=True)
def eq(got,want,why): assert str(got)==str(want),(why,'got',got,'want',want)
A_N,A_T,B_N,B_T=329,'1226616.12',331,'1128543.58'

def one_shot_before(db):
    """What production ran on 2026-12-23: both rosters whole, 2,355,159.70 inside one hour."""
    eq(one(db,seed('A')),f'{A_N}/{A_T}','the old call pays the whole roster'); eq(one(db,seed('B')),f'{B_N}/{B_T}','and so does the second')
    eq(one(db,"SELECT sum(amount) FROM public.chip_ledger WHERE category='horse_funding' AND created_at>now()-interval '1 hour';"),'2355159.70','the incident, reproduced')

def burst_in_batches(db):
    chips=one(db,'SELECT h.chips();'); first=json.loads('['+','.join(one(db,seed(c)).split('/')[1] for c in 'AB')+']')
    paid=[sum(first)]; assert max(first)<=75000,first
    for _ in range(60):
        r=json.loads(one(db,AGE+TICK)); 
        if r['state']=='nothing_owed': break
        assert r['horses']<=50 and r['chips']<=75000,r; paid.append(r['chips'])
    else: raise AssertionError('the top-up never finished')
    rolling=max(sum(paid[i:i+12]) for i in range(len(paid)))
    assert rolling<=900000,('more than 900,000 chips in an hour',rolling)
    eq(one(db,"SELECT h.legs('A')||' '||h.legs('B');"),f'{A_N}/{A_N}/{A_T} {B_N}/{B_N}/{B_T}','one ledger leg per horse, the same totals as the one-shot')
    eq(one(db,"SELECT h.at_floor('A')||'/'||h.at_floor('B');"),f'{A_N}/{B_N}','every horse is at the floor')
    eq(one(db,"SELECT count(*) FROM public.club_members m JOIN h.opening o USING(club_id,user_id) JOIN public.profiles p ON p.id=m.user_id LEFT JOIN public.chip_ledger l ON l.category='horse_funding' AND l.to_entity_id=m.user_id AND l.club_id=m.club_id WHERE m.chip_balance-o.held<>coalesce(l.amount,0) OR (NOT p.is_horse AND l.id IS NOT NULL);"),'0','each wallet moved by its own leg and no person was paid')
    eq(one(db,"SELECT count(*)||'/'||sum(amount) FROM public.chip_transactions WHERE transaction_type='horse_treasury_funding';"),'660/2355159.70','one receipt each')
    eq(one(db,"SELECT (3000000-h.bank('A'))||'/'||(3000000-h.bank('B'));"),f'{A_T}/{B_T}','each bank paid exactly its own horses')
    eq(one(db,'SELECT h.chips();'),chips,'no chip was made or lost')
    eq(one(db,"SELECT string_agg(status||':'||horses_planned||':'||chips_planned,' ' ORDER BY chips_planned DESC) FROM smarter_private.horse_top_up_runs;"),f'done:{A_N}:{A_T} done:{B_N}:{B_T}','both runs closed')
    print(f'     {len(paid)} readings, largest hour {rolling:.2f}',flush=True)

def asked_twice(db):
    one(db,seed('A')); 
    for _ in range(3): one(db,seed('A'))
    eq(one(db,"SELECT count(*) FROM smarter_private.horse_top_up_runs;"),1,'asking again plans nothing new')
    for _ in range(40): one(db,AGE+TICK)
    eq(one(db,"SELECT h.legs('A');"),f'{A_N}/{A_N}/{A_T}','and pays nobody twice')
    eq(one(db,seed('A')),'0/0','a funded roster owes nothing')

def killed_mid_batch(db):
    one(db,seed('A')); before=one(db,"SELECT h.legs('A')||' '||h.bank('A')||' '||(SELECT count(*) FROM smarter_private.horse_top_up_items WHERE status='paid');")
    refused(db,TICK+'SELECT pg_terminate_backend(pg_backend_pid());','terminat')
    look="SELECT h.legs('A')||' '||h.bank('A')||' '||(SELECT count(*) FROM smarter_private.horse_top_up_items WHERE status='paid');"
    eq(one(db,look),before,'a killed batch leaves no chip, leg or mark behind')
    one(db,"CREATE FUNCTION h.boom() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN RAISE EXCEPTION 'fixture crash';END$$;CREATE TRIGGER boom BEFORE UPDATE OF status ON smarter_private.horse_top_up_items FOR EACH ROW WHEN (NEW.status='paid') EXECUTE FUNCTION h.boom();")
    eq(json.loads(one(db,TICK))['state'],'error','a batch that cannot be paid says so'); eq(one(db,look),before,'nor does one that fails after the chips moved')
    one(db,'DROP TRIGGER boom ON smarter_private.horse_top_up_items;')
    for _ in range(40): one(db,AGE+TICK)
    eq(one(db,"SELECT h.legs('A');"),f'{A_N}/{A_N}/{A_T}','the next runs pay the rest, once')

def at_the_same_time(db):
    with ThreadPoolExecutor(8) as pool:
        r=list(pool.map(lambda i: psql(db,seed('AB'[i%2]) if i<4 else TICK,check=False),range(8)))
    assert not any(x.returncode for x in r),[x.stderr[-300:] for x in r if x.returncode]
    eq(one(db,"SELECT count(*)=count(DISTINCT (club_id,to_entity_id)) FROM public.chip_ledger WHERE category='horse_funding';"),'t','no horse has two legs')
    eq(one(db,"SELECT (SELECT sum(amount) FROM public.chip_ledger WHERE category='horse_funding')=(SELECT sum(amount) FROM smarter_private.horse_top_up_items WHERE status='paid');"),'t','the marks and the ledger agree')
    assert float(one(db,"SELECT sum(amount) FROM smarter_private.horse_top_up_items WHERE status='paid';"))<=900000
    for _ in range(60): one(db,AGE+TICK)
    eq(one(db,"SELECT h.legs('A')||' '||h.legs('B');"),f'{A_N}/{A_N}/{A_T} {B_N}/{B_N}/{B_T}','both clubs end exact')

def hourly_limit(db):
    one(db,seed('A')); one(db,seed('B'))
    for _ in range(20): r=json.loads(one(db,TICK))   # no time passes
    eq(r.get('waiting_for'),'the hourly limit','it waits'); total=float(one(db,"SELECT sum(amount) FROM public.chip_ledger WHERE category='horse_funding';"))
    assert 800000<total<=900000,total

def wallets_that_move(db):
    one(db,seed('A'))
    # A horse still owed spends 100 chips before its batch: it is paid what it was found short, not a new sum.
    one(db,"SELECT h.spend('A',(SELECT user_id FROM smarter_private.horse_top_up_items WHERE status='owed' ORDER BY user_id LIMIT 1),100);")
    # Another leaves the club before its batch.
    gone=one(db,"SELECT user_id FROM smarter_private.horse_top_up_items WHERE status='owed' ORDER BY user_id DESC LIMIT 1;")
    one(db,f"ALTER TABLE public.club_members DISABLE TRIGGER USER;UPDATE public.club_members SET membership_lifecycle_status='departed' WHERE club_id=h.u('A') AND user_id='{gone}';ALTER TABLE public.club_members ENABLE TRIGGER USER;")
    owed=one(db,f"SELECT {A_T}-amount FROM smarter_private.horse_top_up_items WHERE user_id='{gone}';")
    for _ in range(40): one(db,AGE+TICK)
    eq(one(db,"SELECT h.legs('A');"),f'{A_N-1}/{A_N-1}/{owed}','the planned amounts, less the horse that left')
    eq(one(db,"SELECT status||'/'||(SELECT string_agg(DISTINCT status,',' ORDER BY status) FROM smarter_private.horse_top_up_items) FROM smarter_private.horse_top_up_runs;"),'done/left_club,paid','and the run closes')
    eq(one(db,"SELECT count(*) FROM public.club_members WHERE chip_balance=9900;"),1,'the horse that played ends 100 under the floor')

def no_longer_a_horse(db):
    one(db,seed('A'))
    who=one(db,"SELECT user_id FROM smarter_private.horse_top_up_items WHERE status='owed' ORDER BY user_id DESC LIMIT 1;")
    held=one(db,f"SELECT chip_balance FROM public.club_members WHERE club_id=h.u('A') AND user_id='{who}';")
    one(db,f"UPDATE public.profiles SET is_horse=false WHERE id='{who}';")
    for _ in range(40): one(db,AGE+TICK)
    eq(one(db,f"SELECT chip_balance FROM public.club_members WHERE club_id=h.u('A') AND user_id='{who}';"),held,'house chips never reach a wallet that is not a Horse')
    eq(one(db,"SELECT status FROM smarter_private.horse_top_up_runs;"),'done','and the run closes')

def waits(db):
    one(db,seed('A'))
    one(db,"SELECT h.send('A','B',h.bank('A')-1);")
    r=json.loads(one(db,AGE+TICK)); assert r['state']=='waiting' and r['waiting_for'].startswith('the club bank: it holds 1'),r
    one(db,"SELECT h.send('B','A',2000000);")
    one(db,"INSERT INTO public.engine_maintenance_break(phase,announced_at,enforce_freeze,ownership_token) VALUES('last_hand',now(),true,gen_random_uuid());")
    legs=one(db,"SELECT h.legs('A');"); r=json.loads(one(db,AGE+TICK)); eq(r.get('waiting_for'),'the platform break or freeze to end','frozen'); eq(one(db,"SELECT h.legs('A');"),legs,'nothing moves in a break')
    one(db,'DELETE FROM public.engine_maintenance_break;'); assert json.loads(one(db,TICK))['horses']>0
    one(db,"UPDATE smarter_private.horse_top_up_runs SET requested_at=requested_at-interval '25 hours';"); eq(json.loads(one(db,TICK))['state'],'expired','a day old')
    eq(one(db,"SELECT alertname||'/'||severity||'/'||status FROM public.operational_alert_events;"),'HorseTopUpExpired/warning/firing','and it says so')
    one(db,seed('A'))
    for _ in range(40): one(db,AGE+TICK)
    eq(one(db,"SELECT h.legs('A')||' '||(SELECT status FROM public.operational_alert_events);"),f'{A_N}/{A_N}/{A_T} resolved','asking again pays only who is still owed, and the alert resolves')

def one_club_fails(db):
    one(db,seed('A')); one(db,seed('B'))
    legs=one(db,"SELECT h.legs('A');")
    one(db,"CREATE FUNCTION h.boom() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN IF NEW.run_id=(SELECT id FROM smarter_private.horse_top_up_runs WHERE club_id=h.u('A')) THEN RAISE EXCEPTION 'CLUB_RETIRED fixture';END IF;RETURN NEW;END$$;CREATE TRIGGER boom BEFORE UPDATE OF status ON smarter_private.horse_top_up_items FOR EACH ROW WHEN (NEW.status='paid') EXECUTE FUNCTION h.boom();")
    for _ in range(40): one(db,AGE+TICK)
    eq(one(db,"SELECT h.legs('B');"),f'{B_N}/{B_N}/{B_T}','the other club is paid in full')
    eq(one(db,"SELECT h.legs('A')||' '||(SELECT status||' '||waiting_for FROM smarter_private.horse_top_up_runs WHERE club_id=h.u('A'));"),legs+' open an error: CLUB_RETIRED fixture','the failing club keeps its debt and its reason')
    one(db,'DROP TRIGGER boom ON smarter_private.horse_top_up_items;')
    for _ in range(40): one(db,AGE+TICK)
    eq(one(db,"SELECT h.legs('A');"),f'{A_N}/{A_N}/{A_T}','and is paid once it can be')

def one_large_horse(db):
    # Every Horse of B is short by more than a whole batch while A is being paid.
    one(db,seed('A')); one(db,seed('B')); one(db,"UPDATE smarter_private.horse_top_up_items SET amount=80000 WHERE status='owed' AND run_id=(SELECT id FROM smarter_private.horse_top_up_runs WHERE club_id=h.u('B'));"); one(db,TICK)
    big=json.loads(one(db,"SELECT public.fn_horse_top_up_batch((SELECT id FROM smarter_private.horse_top_up_runs WHERE club_id=h.u('B')));"))
    assert big['horses']==1 and big['chips']==80000,('a large Horse waits for a silent hour',big)
    for _ in range(20): one(db,"SELECT public.fn_horse_top_up_batch((SELECT id FROM smarter_private.horse_top_up_runs WHERE club_id=h.u('B')));")
    assert float(one(db,"SELECT sum(amount) FROM smarter_private.horse_top_up_items WHERE status='paid';"))<=900000,'and the hour still holds'

def refuses(db):
    refused(db,seed('A',0),'floor must be positive'); refused(db,"SELECT * FROM public.fn_seed_horses_to_floor(h.u('nowhere'),1);",'not found')
    one(db,"SELECT h.send('A','B',h.bank('A')-1000);")
    refused(db,seed('A'),'mint first'); eq(one(db,"SELECT count(*) FROM smarter_private.horse_top_up_runs;"),0,'a request the bank cannot cover plans nothing')
    eq(one(db,"SELECT bool_or(has_function_privilege(r,f,'EXECUTE')) FROM unnest(ARRAY['anon','authenticated']) r,unnest(ARRAY['public.fn_horse_top_up_tick()','public.fn_seed_horses_to_floor(uuid,numeric)','public.fn_horse_top_up_batch(uuid)']) f;"),'f','no browser role can ask')

try:
    cmd([A.pg_bin/'initdb','-D',DATA,'-U','postgres','-A','trust','--no-locale','-E','UTF8'])
    cmd([A.pg_bin/'pg_ctl','-D',DATA,'-l',W/'server.log','-w','start','-o',f"-k '' -p {port} -h 127.0.0.1 -c fsync=off -c synchronous_commit=off -c full_page_writes=off -c max_locks_per_transaction=512"]);started=True
    seqs,tabs,defaults,cons,idx,views,_=world.tables_sql(REL); off='SET check_function_bodies=off;\n'
    psql('postgres',PRE+(F/'platform.sql').read_text()+'\n'.join(seqs)+'\n'+'\n'.join(tabs))
    psql('postgres',off+'\n'.join(v['def'].rstrip()+';' for _,v in sorted(FUNCS.items())))
    psql('postgres','\n'.join(defaults+cons+idx)); psql('postgres','\n'.join(v for _,v in views))
    psql('postgres','\n'.join(t['sql'] for t in world.triggers(REL)[0]))
    for table,rows in (('public.ca_chip_store_coverage',CFG['coverage']),('public.ca_ledger_invariant_store_mode',CFG['store_mode']),('public.ca_ledger_invariant_mode',CFG['mode']),('smarter_private.daily_window_policy',CFG['window_policy'])):
        psql('postgres',f"INSERT INTO {table} SELECT * FROM jsonb_populate_recordset(NULL::{table},$cfg${json.dumps(rows)}$cfg$::jsonb);")
    declares=mig('20261002140203'); psql('postgres',off+STUBS+'\n'.join([body(declares,'public.fn_ca_ledger_declaration_save'),body(declares,'public.fn_ca_ledger_declaration_restore'),
        body(mig('20260908042800'),'public.fn_entry_purchases_frozen'),body(mig('20261015093554'),'public.fn_seed_horses_to_floor')]))
    psql('postgres',BUILD)
    # Opening balances are the fixture's own, written before any guard is on; everything after moves through the real ones.
    guards=lambda way: ''.join(f'ALTER TABLE public.{t} {way} TRIGGER USER;' for t in('clubs','club_members'))
    always="SELECT format('ALTER TABLE %s ENABLE ALWAYS TRIGGER %I;',tgrelid::regclass,tgname) FROM pg_trigger WHERE tgenabled='A' AND tgrelid IN('public.clubs'::regclass,'public.club_members'::regclass) AND NOT tgisinternal;"
    kept=psql('postgres',always).stdout
    psql('postgres',f"BEGIN;{guards('DISABLE')}SELECT h.club('A',{A_N},{A_T},3000000);SELECT h.club('B',{B_N},{B_T},3000000);SELECT h.open();{guards('ENABLE')}{kept}COMMIT;")
    psql('postgres','CREATE DATABASE oneshot TEMPLATE postgres;')
    psql('postgres','''CREATE SCHEMA IF NOT EXISTS smarter_private;
      CREATE TABLE IF NOT EXISTS smarter_private.reliability_alert_classes (priority int, source_pattern text,
        alertname_pattern text, severity_pattern text, incident_class text, default_severity text,
        escalate_immediately boolean, is_incident boolean, note text);
      CREATE TABLE IF NOT EXISTS public.ca_money_rpc_registry (proname text PRIMARY KEY, status text NOT NULL,
        notes text, added_at timestamptz NOT NULL DEFAULT now());''')
    psql('postgres',OURS.read_text())
    psql('postgres','''DO $$ BEGIN IF (SELECT count(*) FROM smarter_private.reliability_alert_classes
        WHERE source_pattern='horse-top-up' AND incident_class='horse_fleet_throughput')<>1
      THEN RAISE EXCEPTION 'the top-up alert has no class'; END IF; END $$;''')
    # Production's DDL guard refuses a function that moves chips and is not registered before it is created.
    ours=OURS.read_text()
    assert ours.index("('fn_horse_top_up_batch', 'approved'")<ours.index('CREATE OR REPLACE FUNCTION public.fn_horse_top_up_batch'),'the batch is registered after it is created'
    psql('postgres','CREATE DATABASE ready TEMPLATE postgres;')
    case('BEFORE: the one-shot moved 2,355,159.70 chips inside one hour',one_shot_before,'oneshot')
    case('the 2026-12-23 top-up in batches: same horses, same amounts, once, never over 900,000 an hour',burst_in_batches)
    case('asking again while a top-up is open pays nobody twice',asked_twice)
    case('a batch that dies half way loses nothing and is paid by the next run',killed_mid_batch)
    case('eight callers at once: one leg per horse, still under the hourly limit',at_the_same_time)
    case('with no time passing the hourly limit stops the batches',hourly_limit)
    case('a horse that played or left before its batch',wallets_that_move)
    case('an account that stopped being a Horse is not paid as one',no_longer_a_horse)
    case('a short bank and a platform break wait; a day-old request closes, alerts, and resolves when it is asked again',waits)
    case('a club whose batch fails never holds up another club',one_club_fails)
    case('a Horse owed more than a batch is paid inside the hourly limit, not after a silent hour',one_large_horse)
    case('bad requests plan nothing and no browser role can ask',refuses)
    print(json.dumps({'status':'passed','cases':len(passed)}))
finally:
    if started: subprocess.run([str(A.pg_bin/'pg_ctl'),'-D',str(DATA),'-m','immediate','-w','stop'],env=E,capture_output=True)
    shutil.rmtree(W,ignore_errors=True)
