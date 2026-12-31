#!/usr/bin/env python3
"""The January 4 payout, whole: the union booked first, and an event that runs over the cutoff.

Three rules went live in the same week and none was tested with the others:
  20261228155345  an event counts in the week it STARTS, while that week is not booked;
  20261230235044  the weekly runner books the union first, in a run of its own;
  20261230232840  the runner ticks every minute.
This loads the production bootstrap, every later migration, and drives the runner's
and the preparation shards' own commands minute by minute over Monday 2027-01-04,
with production's triggers on, for one union (two clubs), one standalone club and a
tournament that starts before the cutoff and ends after it. Proved, to the cent:
  - finished before the booking: its fee is paid January 4, once, with the union first;
    the round killed part-way leaves nothing and is paid once by the next tick;
  - finished after preparation: the plan is prepared again and still pays it once;
  - still running at the booking: nobody waits, and its fee is paid January 11, once;
  - the standalone club booked alone: the open union week is not touched by it;
  - the two Mondays together pay the same total whichever way it fell;
  - every balance equals its journal legs and a second pass moves nothing;
  - the union's books then close, and each club's square-up holds the event's whole result.
Stand-ins, each marked STAND-IN: the fixture clock, the event's net fee plan, and rows
the engine writes (people, hands, the event's entries). Never touches production.
"""
import argparse, datetime, json, os, re, shutil, socket, subprocess, tempfile
from pathlib import Path

R = Path(__file__).resolve().parents[2]
F = R / 'scripts/ci/fixtures/rakeback-cascade-real-runner'
MIGRATIONS = R / 'supabase/migrations'
SNAPSHOT = '20261203'                 # supabase/bootstrap/pokeriq-20261203.sql
KNOWN_TO = '20261231033000'           # newest migration when this was written; a later one that fails here and names a payout function fails the test
P = argparse.ArgumentParser(description=__doc__)
P.add_argument('--pg-bin', default=os.environ.get('PG_BIN', '/usr/lib/postgresql/17/bin'))
P.add_argument('--keep-world', type=Path, help='author aid: keep the migrated cluster here and reuse it')
A = P.parse_args()
BIN = Path(A.pg_bin)
UNION = 'fade0000-0000-0000-0000-000000000001'
OWNER = '47965354-0e56-43ef-931c-ddaab82af765'
MINTER = '2d1cd6c3-5700-4af9-a271-d4863fdab20d'
E = {**{k: v for k, v in os.environ.items() if not k.startswith('PG')}, 'LC_ALL': 'C', 'LANG': 'C', 'PGTZ': 'UTC'}
checks = []
DB = 'postgres'


def check(got, want, label):
    if got != want:
        raise AssertionError(f'{label}: got {got!r}, wanted {want!r}')
    checks.append(label)
    print('  ok', label, flush=True)


def psql(*args, source=None, db=None):
    return subprocess.run([str(BIN / 'psql'), '-XqAt', '-U', 'postgres', '-h', '127.0.0.1', '-p', PORT, '-d', db or DB, *args],
                          env=E, text=True, input=source, capture_output=True, timeout=900)


def q(sql, db=None):
    r = psql('-v', 'ON_ERROR_STOP=1', source=sql, db=db)
    if r.returncode:
        raise RuntimeError('\n'.join(x for x in r.stderr.split('\n') if not x.startswith(('WARNING', 'NOTICE')))[-4000:])
    return r.stdout.strip()


def one(sql):
    return q(sql).split('\n')[-1]


def week(text):
    """The board's own sources are written for the payout of 2026-11-16; move every date to 2027-01-04."""
    shift = datetime.date(2027, 1, 4) - datetime.date(2026, 11, 16)
    return re.sub(r'(?<![\d-])2026-\d\d-\d\d(?![\d-])', lambda m: (datetime.date.fromisoformat(m[0]) + shift).isoformat(), text)


def clock(at):
    q(f"DO $$BEGIN EXECUTE format('ALTER DATABASE {DB} SET rf.clock_offset=%L',(extract(epoch FROM "
      f"('{at}'::timestamptz-pg_catalog.rf_real_clock()))::numeric(20,3))::text||' seconds');END$$;")


def fresh(name, source):
    global DB
    q(f'DROP DATABASE IF EXISTS {name};', db='postgres')
    q(f'CREATE DATABASE {name} TEMPLATE {source};', db='postgres')
    q(f"ALTER DATABASE {name} SET search_path TO \"$user\", public, extensions; ALTER DATABASE {name} SET TimeZone='UTC';", db='postgres')
    DB = name


# ------------------------------------------------------------------ production's bodies
CRON = """
CREATE SCHEMA cron;
CREATE TABLE cron.job(jobid bigserial PRIMARY KEY,schedule text,command text,nodename text DEFAULT 'localhost',nodeport int DEFAULT 5432,
 database text DEFAULT 'postgres',username text DEFAULT 'postgres',active boolean DEFAULT true,jobname text UNIQUE);
CREATE TABLE cron.job_run_details(jobid bigint,runid bigserial,job_pid int,database text,username text,command text,status text,return_message text,start_time timestamptz,end_time timestamptz);
CREATE FUNCTION cron.schedule(n text,s text,c text) RETURNS bigint LANGUAGE sql AS $$INSERT INTO cron.job(jobname,schedule,command) VALUES(n,s,c)
 ON CONFLICT(jobname) DO UPDATE SET schedule=excluded.schedule,command=excluded.command RETURNING jobid$$;
CREATE FUNCTION cron.unschedule(n text) RETURNS boolean LANGUAGE sql AS $$DELETE FROM cron.job WHERE jobname=n; SELECT true$$;
CREATE FUNCTION cron.unschedule(n bigint) RETURNS boolean LANGUAGE sql AS $$DELETE FROM cron.job WHERE jobid=n; SELECT true$$;
CREATE FUNCTION cron.alter_job(job_id bigint,schedule text DEFAULT NULL,command text DEFAULT NULL,database text DEFAULT NULL,username text DEFAULT NULL,active boolean DEFAULT NULL)
 RETURNS void LANGUAGE sql AS $$UPDATE cron.job j SET schedule=coalesce($2,j.schedule),command=coalesce($3,j.command),active=coalesce($6,j.active) WHERE jobid=$1$$;
"""
# The functions whose bodies decide or move this payout.
PAYOUT = ('smarter_private.weekly_payout_next_round', 'smarter_private.weekly_payout_finalize', 'smarter_private.weekly_payout_scope_plan',
          'smarter_private.weekly_prep_shard', 'smarter_private.weekly_closed_week_cash_settled', 'public.fn_settle_tournament_rake',
          'public.fn_union_weekly_rakeback_close', 'public.fn_bank_standalone_week_rake', 'public.fn_settle_accounting_commission_stage',
          'public.fn_settle_accounting_rakeback_stage', 'public.fn_accounting_union_earned_plan_window',
          'smarter_private.tournament_fee_earned_instant', 'smarter_private.tournament_start_week_is_booked', 'smarter_private.weekly_lock_prepared_payout')


def world():
    """The bootstrap, then every later migration. A few hundred name objects of other products, extensions this
    machine lacks, or rows only production has, and refuse; none of those may be one that changes the payout."""
    global DB
    q(''.join(f'CREATE ROLE {r};' for r in ('anon', 'authenticated', 'service_role', 'authenticator', 'supabase_auth_admin', 'supabase_storage_admin',
      'dashboard_user', 'pgbouncer', 'supabase_realtime_admin', 'supabase_read_only_user')) + 'CREATE ROLE supabase_admin SUPERUSER; CREATE DATABASE world;')
    DB = 'world'
    psql('-f', str(R / 'supabase/bootstrap/pokeriq-20261203.sql'))
    q(one("SELECT string_agg(format('ALTER EVENT TRIGGER %I DISABLE;',evtname),'') FROM pg_event_trigger"))
    q(CRON)
    refused = {}
    for f in sorted(MIGRATIONS.glob('*.sql')):
        if f.name.split('_')[0] > SNAPSHOT + '000000':
            r = psql('-v', 'ON_ERROR_STOP=1', '-f', str(f))
            if r.returncode:
                refused[f.name] = r.stderr
    # Two that refuse here for reasons outside the payout, and hold a payout body: that part of each, as written.
    kings = next(MIGRATIONS.glob('20261229134710_*.sql')).read_text()
    a, b = kings.index('CREATE TABLE smarter_private.kings_weekly_program'), kings.index('CREATE FUNCTION public.fn_kings_weekly_rakeback(')
    split = kings.index("FOR f IN SELECT * FROM (VALUES ('public.fn_calculate_cash_rakeback_periods(")
    c, d = kings.rindex('DO $edit$', 0, split), kings.index('CREATE TABLE smarter_private.kings_agent_meetings')
    q('BEGIN;' + kings[a:b] + kings[c:d] + 'COMMIT;')
    shard = next(MIGRATIONS.glob('20261229141500_*.sql')).read_text()
    q(re.search(r'CREATE OR REPLACE PROCEDURE smarter_private\.weekly_prep_shard\(.*?AS (\$\w*\$).*?\1;', shard, re.S)[0])
    print(f'  {len(refused)} migrations outside this payout refused', flush=True)
    for name, why in refused.items():
        text = (MIGRATIONS / name).read_text()
        if name.split('_')[0] > KNOWN_TO and any(re.search(re.escape(p) + r'\s*\(', text) for p in PAYOUT):
            raise AssertionError(f'{name} changes the weekly payout and did not install here: {why[-600:]}')


# ------------------------------------------------------------------ the board
SEED = """
CREATE FUNCTION rr.house() RETURNS void LANGUAGE sql AS $$INSERT INTO public.clubs(id,name,owner_id,union_id,is_union,chip_treasury)
 VALUES(rr.u('U'),'House U',rr.u('U.boss'),rr.u('U'),true,0)$$;
CREATE FUNCTION rr.sclub(p text) RETURNS void LANGUAGE plpgsql AS $$DECLARE o uuid:=rr.person(p||'.owner');BEGIN
 INSERT INTO public.clubs(id,name,owner_id,chip_treasury) VALUES(rr.u(p),'Club '||p,o,0);
 INSERT INTO public.club_members(club_id,user_id,role,status) VALUES(rr.u(p),o,'owner','active'); PERFORM rr.baseline(p,p||'.owner');END$$;
-- One raked hand of a standalone club: its rake is retired at the table and banked to the club by the payout.
CREATE FUNCTION rr.shand(p_club text,p_player text,p_rake numeric,p_at timestamptz) RETURNS void LANGUAGE plpgsql AS $$
DECLARE rid uuid:=gen_random_uuid();hid uuid:=gen_random_uuid();l uuid;res jsonb;BEGIN
 INSERT INTO public.rake_records(id,hand_id,club_id,rake_amount,created_at,is_tournament,metadata)
  VALUES(rid,hid,rr.u(p_club),p_rake,p_at,false,jsonb_build_object('accounting_source_version','2','union_id',NULL));
 INSERT INTO public.rake_attributions(hand_id,player_id,rake_amount,created_at,rake_record_id,club_id,weighted_rake_credit)
  VALUES(hid,rr.u(p_player),p_rake,p_at,rid,rr.u(p_club),p_rake);
 INSERT INTO public.chip_ledger(performed_by,from_type,from_entity_id,to_type,to_entity_id,club_id,amount,category,description,idempotency_key,created_at)
  VALUES('2d1cd6c3-5700-4af9-a271-d4863fdab20d','table_stack',rr.u(p_club||'.table'),'chip_retirement',NULL,rr.u(p_club),p_rake,'burn','Fixture standalone rake retired','fixture-rake:'||rid,p_at) RETURNING id INTO l;
 INSERT INTO public.accounting_cash_bank_receipts(rake_record_id,club_id,club_ledger_id,banked_at,amount) VALUES(rid,rr.u(p_club),l,p_at,p_rake);
 res:=public.fn_process_cash_accounting_source(rid);
 IF res->>'status' IS DISTINCT FROM 'accrued' THEN RAISE EXCEPTION 'fixture: refused %',left(res::text,1500); END IF;END$$;
-- STAND-IN: the engine writes an event's entries and their captured fee terms. The terms are the real earning contract.
CREATE FUNCTION rr.event(p_id uuid,p_host text,p_union uuid,p_start timestamptz) RETURNS void LANGUAGE sql AS $$
 INSERT INTO public.tournaments(id,name,club_id,union_id,status,buy_in_amount,buy_in_fee,start_time,started_at,created_at,ban_chat,max_players)
  VALUES(p_id,'E',rr.u(p_host),p_union,'RUNNING',10,1,p_start,p_start,p_start-interval '1 hour',false,9);
 INSERT INTO public.tournament_escrow(tournament_id,opened_from,gross_in,fee_entries_in,fee_balance) VALUES(p_id,'test',0,0,0)$$;
CREATE FUNCTION rr.entry(p_id uuid,p_host text,p_union uuid,p_club text,p_player text,p_at timestamptz,p_fee numeric) RETURNS void LANGUAGE plpgsql AS $$
DECLARE k uuid:=gen_random_uuid();BEGIN
 INSERT INTO public.tournament_players(id,tournament_id,user_id,registered_at) VALUES(k,p_id,rr.u(p_player),p_at);
 UPDATE public.tournament_escrow SET gross_in=gross_in+p_fee,fee_entries_in=fee_entries_in+p_fee,fee_balance=fee_balance+p_fee WHERE tournament_id=p_id;
 INSERT INTO public.rake_records(id,tournament_id,is_tournament,rake_amount,club_id,created_at,source) VALUES(k,p_id,true,p_fee,rr.u(p_host),p_at,'test');
 INSERT INTO public.accounting_tournament_fee_batches(rake_record_id,tournament_id,source_fingerprint,rake_amount,status,source_manifest) VALUES(k,p_id,'x',p_fee,'captured','{}');
 INSERT INTO public.accounting_tournament_fee_sources(id,rake_record_id,tournament_id,player_id,club_id,union_id,coordinator_union_id,game_type,registration_id,source_charge_ledger_id,source_entitlement_id,charged_at,rake_credit,contract)
  VALUES(k,k,p_id,rr.u(p_player),rr.u(p_club),p_union,p_union,'mtt',k,k,k,p_at,p_fee,public.fn_accounting_earning_contract(rr.u(p_club),rr.u(p_player),p_fee,p_union,p_at));END$$;
"""
NET_PLAN = """
CREATE OR REPLACE FUNCTION public.fn_accounting_tournament_fee_net_plan(p_tournament_id uuid) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object('status','proven','union_id',min(s.union_id::text),'net_fee',sum(s.rake_credit),'payable',true,
    'active_source_ids',jsonb_agg(s.id ORDER BY s.id),'refunded_source_ids','[]'::jsonb,
    'source_fingerprint',(SELECT md5(COALESCE(string_agg(public.fn_accounting_tournament_fee_fingerprint(q),':' ORDER BY q.id),''))
      FROM public.rake_records q WHERE q.tournament_id=p_tournament_id AND q.is_tournament))
   FROM public.accounting_tournament_fee_sources s WHERE s.tournament_id=p_tournament_id $$;
"""
ENGINE = 'SET session_replication_role=replica;'   # a row the engine or another service writes
EVENT, SOLO = 'cccc0000-0000-4000-8000-000000010000', 'cccc0000-0000-4000-8000-000000020000'
SETTLER = ENGINE + ("INSERT INTO public.daemon_state(daemon,high_water_mark) VALUES('rakeback_settler',now()) "
                    "ON CONFLICT (daemon) DO UPDATE SET high_water_mark=now();")


def board(name='board', hands=True):
    cfg = json.loads((F / 'production-config.json').read_text())
    rows = lambda table, r: f"INSERT INTO {table} SELECT * FROM jsonb_populate_recordset(NULL::{table},$cfg${json.dumps(r)}$cfg$::jsonb) ON CONFLICT DO NOTHING;"
    fresh(name, 'world')
    # STAND-IN: the clock, and pg_stat_activity read on it (test-rakeback-cascade-real-runner-postgres.py says why).
    q((F / 'clock.sql').read_text() + r"""DO $v$BEGIN EXECUTE 'CREATE OR REPLACE VIEW pg_catalog.pg_stat_activity AS '||regexp_replace(pg_get_viewdef('pg_catalog.pg_stat_activity'::regclass),'\ms\.xact_start\M','(s.xact_start+pg_catalog.rf_offset()) AS xact_start');END$v$;""")
    q(''.join(rows(t, cfg[k]) for t, k in (('public.ca_chip_store_coverage', 'coverage'), ('public.ca_ledger_invariant_store_mode', 'store_mode'),
      ('public.ca_ledger_invariant_mode', 'mode'), ('smarter_private.weekly_payout_phase_configuration', 'phase_cfg'),
      ('smarter_private.weekly_payout_rounds_config', 'rounds_cfg'), ('smarter_private.daily_window_policy', 'window_policy'))))
    scenario = week((F / 'scenario.sql').read_text())
    plain = "$$SELECT md5('rr:'||$1)::uuid$$"
    assert plain in scenario
    q('SET check_function_bodies=off;' + scenario.replace(plain, f"$$SELECT CASE WHEN $1='U' THEN '{UNION}'::uuid ELSE md5('rr:'||$1)::uuid END$$") + SEED + NET_PLAN)
    # People, clubs and agreements are written with only the triggers the cascade fixture wires (its manifest), then every trigger is back on.
    wired = ','.join(f"('{t[0]}','{t[1]}')" for t in json.loads((F / 'manifest.json').read_text())['wired_triggers'])
    q(f"""CREATE TABLE rr.off AS SELECT c.oid::regclass::text t,g.tgname::text n,g.tgenabled e FROM pg_trigger g JOIN pg_class c ON c.oid=g.tgrelid JOIN pg_namespace s ON s.oid=c.relnamespace
 WHERE NOT g.tgisinternal AND g.tgenabled<>'D' AND g.tgname<>'accounting_union_eco_history' AND c.relkind IN('r','p') AND s.nspname IN('public','smarter_private','auth') AND (s.nspname||'.'||c.relname,g.tgname::text) NOT IN({wired});
CREATE FUNCTION rr.seeding(p boolean) RETURNS void LANGUAGE plpgsql AS $$DECLARE x record;BEGIN FOR x IN SELECT * FROM rr.off LOOP
 EXECUTE format('ALTER TABLE %s %s TRIGGER %I',x.t,CASE WHEN p THEN 'DISABLE' WHEN x.e='A' THEN 'ENABLE ALWAYS' ELSE 'ENABLE' END,x.n);END LOOP;END$$;SELECT rr.seeding(true);""")
    q(SETTLER)
    q(rows('public.accounting_cash_accrual_cutover', [{'singleton': True, 'starts_at': '2026-09-21T07:00:00+00:00'}])
      + rows('public.union_pnl_inventory_capture', [cfg['pnl_capture']])
      + "INSERT INTO public.union_pnl_weekly_capture(singleton,captured_at,contract_version) SELECT true,captured_at,1 FROM public.union_pnl_inventory_capture ON CONFLICT DO NOTHING;"
      + "INSERT INTO public.accounting_tournament_fee_cutover(singleton,starts_at) VALUES(true,'2026-01-01') ON CONFLICT DO NOTHING;")
    clock('2026-12-20 12:00:00+00')
    q("""SELECT rr.onion('U',0),rr.house(),rr.club('O'),rr.club('T'); SELECT rr.sclub('X'); SELECT rr.member('X','XP',NULL,0.05);
SELECT rr.owner_agent('O',0.20); SELECT rr.member('O','OP1','O.owner',0.30);
SELECT rr.agent('T','SA',NULL,0.30,'super_agent'); SELECT rr.agent('T','AG','SA',0.20,'agent');
SELECT rr.member('T','TR','AG',0.20); SELECT rr.member('T','TQ','SA',0.10);""")
    q(f"""INSERT INTO auth.users(id,email) VALUES('{MINTER}','mint@fixture.invalid'),('{OWNER}','owner@fixture.invalid') ON CONFLICT DO NOTHING;
INSERT INTO public.profiles(id,username,full_name) SELECT id,'fixture_'||left(id::text,8),'Fixture' FROM auth.users ON CONFLICT DO NOTHING;
INSERT INTO public.club_wallets(club_id) SELECT id FROM public.clubs ON CONFLICT DO NOTHING;""")
    clock('2026-12-21 12:00:00+00')
    q("""UPDATE public.unions SET settings=settings||'{"eco_enabled":false,"eco_base_mode":"net_invoice_position","eco_rate":0,"eco_include_horses":true}'""")
    if not hands:
        return
    clock('2027-01-04 07:40:00+00')
    q("SELECT rr.hand('T','TQ',60,'2026-12-30 01:40+00'),rr.hand('T','TR',50,'2026-12-31 01:40+00'),rr.hand('O','OP1',100,'2026-12-29 01:40+00'); SELECT rr.shand('X','XP',40,'2026-12-30 05:00+00');")
    q(ENGINE + f"""SELECT rr.event('{EVENT}','U','{UNION}','2027-01-04 07:15+00'),rr.event('{SOLO}','X',NULL,'2027-01-04 07:00+00');
SELECT rr.entry('{EVENT}','U','{UNION}','T','TQ','2027-01-04 07:15+00',1),rr.entry('{EVENT}','U','{UNION}','T','TR','2027-01-04 07:20+00',2),
 rr.entry('{EVENT}','U','{UNION}','O','OP1','2027-01-04 07:30+00',1),rr.entry('{SOLO}','X',NULL,'X','XP','2027-01-04 07:00+00',2);""")
    q('SELECT rr.seeding(false)')
    finish('2027-01-04 07:50:00+00', SOLO)


# ------------------------------------------------------------------ Monday, by the jobs' own commands
SHARDS = [f'CALL smarter_private.weekly_prep_shard({n},4)' for n in range(4)]
RUNNER = ("SELECT set_config('client_min_messages','error',false),set_config('statement_timeout','1500s',false),set_config('lock_timeout','30s',false); "
          'SELECT smarter_private.weekly_payout_next_round();')


def cron(command):
    r = psql('-c', command)
    errors = '\n'.join(x for x in r.stderr.split('\n') if x.startswith(('ERROR', 'DETAIL', 'CONTEXT')))
    last = r.stdout.strip().split('\n')[-1]
    return (json.loads(last) if last.startswith('{') else None), errors


def finish(at, event=EVENT):
    clock(at)
    q(ENGINE + f"UPDATE public.tournaments SET status='COMPLETING',ended_at=now() WHERE id='{event}';")
    got = one(f"SELECT public.fn_settle_tournament_rake('{event}','test')->>'ok'")
    assert got == 'true', got
    q(ENGINE + f"UPDATE public.tournaments SET status='COMPLETED' WHERE id='{event}';")


def prepare(*times, day='2027-01-04'):
    for at in times:
        clock(f'{day} {at}+00')
        q(SETTLER)
        for shard in SHARDS:
            _, err = cron(shard)
            assert not err, err


def tick(at, day='2027-01-04', refused=False):
    clock(f'{day} {at}+00')
    q(SETTLER)
    j, err = cron(RUNNER)
    if refused:
        return err
    assert not err, (at, err)
    return j


def brief(j):
    """One tick in words: what it did, and for whom."""
    if j is None:
        return None
    kinds = [s['kind'] for s in j.get('scopes', [])] or [s['kind'] for s in ([j['scope']] if 'scope' in j else [])]
    return ' '.join([j['stage']] + kinds + ([str(j['round'])] if 'round' in j else []))


def monday(first, n, day='2027-01-04'):
    """n minutes from `first` (minutes past 10:00Z): the shards, then the runner."""
    out = []
    for m in range(first, first + n):
        at = f'{10 + m // 60:02d}:{m % 60:02d}'
        prepare(at + ':05', day=day)
        j = tick(at + ':10', day=day)
        out.append(j)
    return out


UNION_RUN = ['rounds_booked union', 'round_paid union 1', 'round_paid union 2', 'round_paid union 3', 'weekly_payout_finalized']
CLUB_RUN = [x.replace('union', 'club') for x in UNION_RUN]
WEEKS = ('2026-12-28', '2027-01-04')
IN_WEEK = "earned_at>=public.fn_union_week_start('%s 20:00+00') AND earned_at<public.fn_union_week_start('%s 20:00+00')+interval '7 days'"


def fee_week():
    """The event's fee as each weekly reader sees it: (week of December 28, week of January 4)."""
    return [one(f"SELECT COALESCE(sum(rake_credit),0)::numeric(9,2) FROM public.accounting_payable_earning_sources WHERE club_id<>rr.u('X') AND source_type='tournament_fee_accrual' AND {IN_WEEK % (w, w)}") for w in WEEKS]


def paid(period):
    """Player rakeback paid for one week, by player."""
    return one(f"""SELECT COALESCE(string_agg(n||' '||a,', ' ORDER BY n),'') FROM (SELECT v.n,sum(p.payout_amount)::numeric(9,2) a FROM public.rakeback_period_payouts p
 JOIN public.rakeback_periods r ON r.id=p.rakeback_period_id JOIN (VALUES('OP1'),('TQ'),('TR'),('XP')) v(n) ON rr.u(v.n)=r.user_id WHERE r.period_start=DATE '{period}' GROUP BY v.n) x""")


SETTLED = "SELECT rr.digest()||(SELECT md5(string_agg(tournament_id::text||amount||COALESCE(settled_at::text,''),',' ORDER BY tournament_id)) FROM public.tournament_rake_settlements)"
# (Autoledger legs name the union wallet's own row, the payout's name the union; both are read.)
# Every store of the board against the net of its journal legs, and what may be created: rake banked by the union, rake returned to the standalone club, and the event's own fee from its escrow.
BOOKS = """WITH legs AS (SELECT l.*,COALESCE(f.union_id,l.from_entity_id) payer,COALESCE(w.union_id,l.to_entity_id) payee FROM public.chip_ledger l
  LEFT JOIN public.union_wallets f ON f.id=l.from_entity_id LEFT JOIN public.union_wallets w ON w.id=l.to_entity_id)
SELECT (SELECT count(*) FROM (
  SELECT 'agent_wallet' t,a.user_id e,a.club_id c,a.agent_wallet_balance b FROM public.agents a UNION ALL
  SELECT 'club_treasury',c.id,c.id,c.chip_treasury FROM public.clubs c UNION ALL
  SELECT 'player_wallet',m.user_id,m.club_id,m.chip_balance FROM public.club_members m UNION ALL
  SELECT 'union_wallet',w.union_id,NULL,w.rake_wallet FROM public.union_wallets w UNION ALL
  SELECT 'union_bank',w.union_id,NULL,w.chip_balance FROM public.union_wallets w) s
 WHERE s.b IS DISTINCT FROM COALESCE((SELECT sum(CASE WHEN l.to_type=s.t AND l.payee=s.e THEN l.amount ELSE 0 END)-sum(CASE WHEN l.from_type=s.t AND l.payer=s.e THEN l.amount ELSE 0 END)
   FROM legs l WHERE (l.to_type=s.t AND l.payee=s.e OR l.from_type=s.t AND l.payer=s.e) AND (s.t IN('club_treasury','union_wallet','union_bank') OR l.club_id=s.c)),0))
 ||' off, '||(rr.money()-(SELECT sum(amount) FROM public.chip_ledger WHERE from_type='system_mint' OR (from_type='prize_liability' AND to_type='union_wallet')))::numeric(9,2)
 ||' created, '||(SELECT count(*)-count(DISTINCT idempotency_key) FROM public.chip_ledger WHERE idempotency_key IS NOT NULL)||' keys twice, '
 ||(SELECT count(*)-count(DISTINCT rakeback_period_id) FROM public.rakeback_period_payouts)||' periods twice, '
 ||(SELECT count(*) FROM public.chip_ledger l WHERE l.from_type NOT IN('system_mint','table_stack','prize_liability') AND (SELECT count(*) FROM public.settlement_invoices i WHERE i.source_ledger_id=l.id AND i.status='paid' AND i.net_amount=l.amount)<>1)||' legs without one paid receipt'"""
CLEAN = '0 off, 0.00 created, 0 keys twice, 0 periods twice, 0 legs without one paid receipt'


def totals():
    """What everyone holds in the end, whichever Monday paid it."""
    return one("SELECT string_agg(k||'='||v,' ' ORDER BY k) FROM (SELECT v.n k,(SELECT sum(chip_balance) FROM public.club_members WHERE user_id=rr.u(v.n))::numeric(9,2) v FROM (VALUES('OP1'),('TQ'),('TR'),('XP')) v(n) "
               "UNION ALL SELECT 'agents',sum(agent_wallet_balance)::numeric(9,2) FROM public.agents UNION ALL SELECT 'clubs',sum(chip_treasury)::numeric(9,2) FROM public.clubs UNION ALL SELECT 'union',sum(chip_balance+rake_wallet)::numeric(9,2) FROM public.union_wallets) z")


def second_monday(label, first):
    """January 11: whatever the first Monday did not pay, once, and then nothing."""
    clock('2027-01-10 18:00:00+00')
    prepare('08:05:20', '08:09:20', '09:00:20', '09:30:20', day='2027-01-11')
    got = [b for b in map(brief, monday(0, 14, day='2027-01-11')) if b]
    assert [b for b in got if 'union' in b] == [b for b in UNION_RUN if 'union' in b], (label, got)
    before = one(SETTLED)
    assert not [j for j in monday(20, 3, day='2027-01-11') if j], label
    check(one(SETTLED), before, f'{label}: a second pass on January 11 moves nothing')
    check(one(BOOKS), CLEAN, f'{label}: after both Mondays every balance equals its journal')


def kill(when):
    return (f"CREATE FUNCTION rr.stop() RETURNS trigger LANGUAGE plpgsql AS $i$BEGIN RAISE EXCEPTION 'killed part-way';END$i$;"
            f"CREATE TRIGGER zz_stop AFTER INSERT ON public.chip_ledger FOR EACH ROW WHEN ({when}) EXECUTE FUNCTION rr.stop();")


REVIVE = 'DROP TRIGGER zz_stop ON public.chip_ledger;DROP FUNCTION rr.stop();'


# STAND-IN, for the statements: an event's buy-ins and prize as the engine records them (receipt and journal leg), and
# production's seven proved receivables of October, all settled by now.
PNL_ROWS = """
CREATE FUNCTION rr.bought(p_id uuid,p_club text,p_player text,p_amt numeric) RETURNS void LANGUAGE sql AS $$
 INSERT INTO public.tournament_participant_funding_receipts(id,transaction_id,observed_at,registration_id,tournament_id,user_id,operation,purchase_key,asset,amount,entitlement_id,ledger_id,wallet_transaction_id,funding_club_id,registration_snapshot,tournament_snapshot)
  SELECT gen_random_uuid(),pg_current_xact_id(),now(),p.id,p_id,rr.u(p_player),'entry',p_id||p_player,'chips',p_amt,gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),rr.u(p_club),to_jsonb(p),to_jsonb(t)
   FROM public.tournament_players p JOIN public.tournaments t ON t.id=p.tournament_id WHERE p.tournament_id=p_id AND p.user_id=rr.u(p_player);
 INSERT INTO public.chip_ledger(id,performed_by,from_type,from_entity_id,to_type,to_entity_id,club_id,tournament_id,category,amount,description,created_at)
  SELECT f.ledger_id,rr.u(p_player),'player_wallet',rr.u(p_player),'prize_liability',p_id,rr.u(p_club),p_id,'tournament_buyin',p_amt,'entry',now() FROM public.tournament_participant_funding_receipts f WHERE f.tournament_id=p_id AND f.user_id=rr.u(p_player)$$;
CREATE FUNCTION rr.won(p_id uuid,p_club text,p_player text,p_amt numeric) RETURNS void LANGUAGE sql AS $$
 INSERT INTO public.tournament_accounting_credit_receipts(id,transaction_id,observed_at,idempotency_key,tournament_id,user_id,asset,amount,ledger_id,wallet_transaction_id,credited_club_id,ledger_snapshot,wallet_snapshot,tournament_snapshot,entry_receipt_ids)
  SELECT gen_random_uuid(),pg_current_xact_id(),now(),'won'||p_id,p_id,rr.u(p_player),'chips',p_amt,gen_random_uuid(),gen_random_uuid(),rr.u(p_club),'{}','{}',to_jsonb(t),
   (SELECT array_agg(f.id) FROM public.tournament_participant_funding_receipts f WHERE f.tournament_id=p_id AND f.user_id=rr.u(p_player)) FROM public.tournaments t WHERE t.id=p_id;
 INSERT INTO public.chip_ledger(id,performed_by,from_type,from_entity_id,to_type,to_entity_id,club_id,tournament_id,category,amount,description,created_at)
  SELECT c.ledger_id,rr.u(p_player),'prize_liability',p_id,'player_wallet',rr.u(p_player),rr.u(p_club),p_id,'tournament_prize',p_amt,'prize',now() FROM public.tournament_accounting_credit_receipts c WHERE c.tournament_id=p_id$$;
CREATE OR REPLACE FUNCTION smarter_private.original_erased_cash_receivables(p_union_id uuid,p_at timestamptz) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog','public' AS $$SELECT jsonb_build_object('status','ready','holdings','[]'::jsonb,'original_total',1845.87,'held_total',0,'financial_payment',false)$$;
"""
# The P&L's own capture triggers see the engine's rows too.
CAPTURE = """DO $$DECLARE x record;BEGIN FOR x IN SELECT c.oid::regclass t,g.tgname n FROM pg_trigger g JOIN pg_class c ON c.oid=g.tgrelid
 WHERE NOT g.tgisinternal AND (g.tgname LIKE 'union_pnl%' OR g.tgname IN('original_union_pnl_frame','original_union_pnl_flow')) LOOP EXECUTE format('ALTER TABLE %s ENABLE ALWAYS TRIGGER %I',x.t,x.n);END LOOP;END$$;"""
BOOKS_JOB = ("SELECT set_config('client_min_messages','error',false),set_config('statement_timeout','900s',false),set_config('app.weekly_accounting_attempt_budget','1',false),"
             "set_config('app.weekly_accounting_scope_budget','8 minutes',false),set_config('app.weekly_accounting_chunked','on',false); SELECT smarter_private.weekly_union_books_due();")


def scenarios():
    everyone = {}
    with_fee, without = 'OP1 10.10, TQ 6.10, TR 5.20', 'OP1 10.00, TQ 6.00, TR 5.00'

    print('1. It ends at 2:20 AM, before the week is prepared. Rounds 1, 2 and 3 are each killed part-way.')
    fresh('early', 'board')
    prepare('08:05:20')
    check(one('SELECT count(*) FROM public.accounting_rakeback_period_calculations'), '0', 'preparation waits for the event that started in the closed week')
    finish('2027-01-04 08:20:00+00')
    check(fee_week(), ['4.00', '0.00'], 'its fee is in the week it started, once')
    check(one(f"SELECT count(*)||' '||sum(amount)::numeric(9,2) FROM public.union_wallet_transactions WHERE notes LIKE '%[tournament {EVENT}]%'"), '1 4.00', 'the union banked it once')
    prepare('08:25:20', '08:29:20', '08:33:20', '09:30:20')
    check(tick('09:59:50'), None, 'nothing is booked before 4:00 AM')
    check(brief(tick('10:00:10')), UNION_RUN[0], 'the first minute books the union, alone')
    for rnd, when in ((1, "NEW.to_type='club_treasury' AND NEW.to_entity_id=rr.u('T')"), (2, "NEW.to_type='agent_wallet' AND NEW.from_type='agent_wallet'"),
                      (3, "NEW.to_type='player_wallet' AND NEW.to_entity_id=rr.u('TR')")):
        before = one(SETTLED)
        q(kill(when))
        assert 'killed part-way' in tick(f'10:{rnd * 2:02d}:10', refused=True), rnd
        q(REVIVE)
        check(one(SETTLED), before, f'round {rnd} killed part-way leaves nothing')
        check(brief(tick(f'10:{rnd * 2 + 1:02d}:10')), UNION_RUN[rnd], f'and round {rnd} is paid by the next tick')
    check([b for b in map(brief, monday(8, 9)) if b], [UNION_RUN[4]] + CLUB_RUN, 'the union is released, then the standalone club is booked and paid')
    check(paid('2026-12-28'), with_fee + ', XP 2.10', 'every player is paid for the hands and the event')
    check(one("SELECT count(*)||' '||sum(amount)::numeric(9,2) FROM public.chip_ledger WHERE from_type='system_mint' AND to_type='club_treasury'"), '1 42.00', 'the standalone club is paid its 40.00 of rake and its 2.00 event fee, once')
    before = one(SETTLED)
    assert not [j for j in monday(20, 3) + monday(50, 2) if j]
    check(one(SETTLED), before, 'a second pass moves nothing')
    check(one(BOOKS), CLEAN, 'every balance equals its journal')
    everyone['early'] = totals()

    print('2. It ends at 3:58 AM, after the week was prepared.')
    fresh('late', 'board')
    prepare('09:01:20', '09:05:20', '09:09:20', '09:30:20')
    check(one("SELECT smarter_private.weekly_prepared_payout_plans('union',rr.u('U'),rr.ws(),rr.we())::text"), 'true', 'an hour before the payout the week is prepared without it')
    finish('2027-01-04 09:58:00+00')
    check(fee_week(), ['4.00', '0.00'], 'the week is not booked yet: the fee still counts in the week it started')
    got = [b for b in map(brief, monday(0, 16)) if b]
    waited = got.index(UNION_RUN[0])
    check([b for b in got if not b.startswith('rounds_waiting')], UNION_RUN + CLUB_RUN, 'the plan is prepared again and paid, the union first')
    check(waited <= 2, True, f'the payout starts at most two minutes later for it ({waited})')
    check(paid('2026-12-28'), with_fee + ', XP 2.10', 'the event is in the pay')
    check(one(BOOKS), CLEAN, 'every balance equals its journal')
    check(totals(), everyone['early'], 'everyone holds exactly what they hold in case 1')

    print('3. It is still running when the payout is booked, and ends between round 1 and round 2.')
    fresh('over', 'board')
    prepare('09:01:20', '09:05:20', '09:09:20', '09:30:20')
    check([brief(j) for j in monday(0, 2)], UNION_RUN[:2], 'nobody waits for it')
    finish('2027-01-04 10:01:40+00')
    check(fee_week(), ['0.00', '4.00'], 'the week is booked: the fee counts in the week it ends, once')
    check([b for b in map(brief, monday(2, 9)) if b], UNION_RUN[2:] + CLUB_RUN, 'the payout under way is not disturbed')
    check(paid('2026-12-28'), without + ', XP 2.10', 'the closed week pays the hands alone')
    check(one(BOOKS), CLEAN, 'every balance equals its journal')
    second_monday('case 3', 0)
    check(paid('2027-01-04'), 'OP1 0.10, TQ 0.10, TR 0.20', 'January 11 pays the event, once')
    check(totals(), everyone['early'], 'the two Mondays together pay exactly what case 1 paid')

    print('4. The union cannot be booked for 45 minutes, so the standalone club is booked alone; then the event ends.')
    fresh('alone', 'board')
    prepare('09:01:20', '09:05:20', '09:09:20', '09:30:20')
    clock('2027-01-04 10:45:30+00')
    holder = subprocess.Popen([str(BIN / 'psql'), '-XqAt', '-U', 'postgres', '-h', '127.0.0.1', '-p', PORT, '-d', DB], env=E, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
    holder.stdin.write("BEGIN;SELECT pg_advisory_xact_lock_shared(hashtextextended('union-accounting:'||rr.u('U')::text||':'||extract(epoch FROM rr.ws())::text||':'||extract(epoch FROM rr.we())::text,0));SELECT 'held';\n")
    holder.stdin.flush()
    while 'held' not in holder.stdout.readline():
        pass
    j = tick('10:46:10')
    holder.communicate('ROLLBACK;\n')
    check(brief(j), CLUB_RUN[0], 'from 4:45 AM what is ready is booked')
    check([w['reason'] for w in j['waiting']], ['scope_lock_busy'], 'and the union is named as waiting')
    finish('2027-01-04 10:46:40+00')
    check(fee_week(), ['0.00', '4.00'], 'the week has a booking: fee and result count together in the week it ends')
    check([b for b in map(brief, monday(47, 11)) if b], CLUB_RUN[1:] + UNION_RUN, 'the union is booked as soon as the club is released')
    check(paid('2026-12-28'), without + ', XP 2.10', 'the union week pays the hands alone')
    second_monday('case 4', 0)
    check(paid('2027-01-04'), 'OP1 0.10, TQ 0.10, TR 0.20', 'January 11 pays the event, once')
    check(totals(), everyone['early'], 'and everyone ends with exactly what case 1 paid')

    print('5. The statements: one event, 10.00, 20.00 and 10.00 plus fees in before the cutoff, 40.00 won after it.')
    board('statements', hands=False)
    q(PNL_ROWS + CAPTURE)
    clock('2027-01-04 07:15:00+00')
    q(ENGINE + f"SELECT rr.event('{EVENT}','U','{UNION}',now());")
    for at, club, player, buy_in, fee in (('07:15', 'T', 'TQ', 10, 1), ('07:20', 'T', 'TR', 20, 2), ('07:30', 'O', 'OP1', 10, 1)):
        clock(f'2027-01-04 {at}:30+00')
        q(ENGINE + f"SELECT rr.entry('{EVENT}','U','{UNION}','{club}','{player}',now(),{fee}); SELECT rr.bought('{EVENT}','{club}','{player}',{buy_in + fee});")
    q('SELECT rr.seeding(false);' + CAPTURE)
    clock('2027-01-04 08:19:00+00')
    q(ENGINE + f"SELECT rr.won('{EVENT}','O','OP1',40);")
    finish('2027-01-04 08:20:00+00')
    prepare('08:25:20', '08:29:20', '08:33:20', '09:30:20')
    check([b for b in map(brief, monday(0, 8)) if b], UNION_RUN, 'the week of one event is paid')
    for m in range(20, 230, 3):
        clock(f'2027-01-04 {10 + m // 60}:{m % 60:02d}:00+00')
        q(SETTLER)
        _, err = cron(BOOKS_JOB)
        assert not err, err
        if one("SELECT count(*) FROM public.union_accounting_runs WHERE scope_kind='union' AND status='complete'") == '1':
            break
    check(one("SELECT status FROM public.union_accounting_runs WHERE scope_kind='union'"), 'complete', "the union's books close by themselves")
    check(q("""SELECT c.name||' '||(regexp_match(i.notes,'win/loss including fees paid: (-?[0-9.]+)'))[1]||' '||(regexp_match(i.notes,'credited to the club: (-?[0-9.]+)'))[1]||' '||(regexp_match(i.notes,'union pays club\\): (-?[0-9.]+)'))[1]
 FROM public.settlement_invoices i JOIN public.clubs c ON c.id=i.club_id WHERE i.invoice_type='union_weekly_squareup' ORDER BY 1"""), 'Club O 29.00 0.90 29.90\nClub T -33.00 2.70 -30.30',
          "each club's square-up holds the event's whole result with its fee, in the week it started")


keep = A.keep_world
scratch = keep or Path(tempfile.mkdtemp(prefix='monday-event-', dir=os.environ.get('RUNNER_TEMP') or os.environ.get('TMPDIR')))
data = scratch / 'data'
with socket.socket() as s:
    s.bind(('127.0.0.1', 0))
    PORT = str(s.getsockname()[1])
reuse = data.exists()
if not reuse:
    scratch.mkdir(parents=True, exist_ok=True)
    subprocess.run([str(BIN / 'initdb'), '-D', str(data), '-U', 'postgres', '-A', 'trust', '--no-locale', '-E', 'UTF8'], env=E, check=True, capture_output=True)
subprocess.run([str(BIN / 'pg_ctl'), '-D', str(data), '-l', str(scratch / 'log'), '-w', 'start', '-o',
                f"-h 127.0.0.1 -p {PORT} -c unix_socket_directories='' -c fsync=off -c synchronous_commit=off -c full_page_writes=off "
                '-c max_locks_per_transaction=512 -c allow_system_table_mods=on -c track_functions=all'], env=E, check=True, stdout=subprocess.DEVNULL)
try:
    if not reuse:
        world()
    board()
    scenarios()
finally:
    subprocess.run([str(BIN / 'pg_ctl'), '-D', str(data), '-m', 'immediate' if not keep else 'fast', '-w', 'stop'], env=E, capture_output=True)
    if not keep:
        shutil.rmtree(scratch, ignore_errors=True)
print(json.dumps({'status': 'passed', 'checks': len(checks)}))
