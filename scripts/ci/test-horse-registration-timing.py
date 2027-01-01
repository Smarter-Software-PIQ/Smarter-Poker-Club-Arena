#!/usr/bin/env python3
"""Actual purchase wrapper in disposable PG17; unchanged economic delegates are sinks."""
import json,os,re,subprocess,tempfile
from pathlib import Path
ROOT=Path(__file__).resolve().parents[2]
PG=Path(os.environ.get('PG_BIN','/usr/lib/postgresql/17/bin'))
BASE=Path(os.environ.get('TMPDIR') or os.environ.get('RUNNER_TEMP') or tempfile.gettempdir())
if __import__('sys').platform=='darwin' and not str(BASE).startswith('/Volumes/SmarterWork/agent-work/'):
    raise RuntimeError('Use task-owned external SSD scratch')
ENV={k:v for k,v in os.environ.items() if not k.startswith('PG')}
MIGRATION='20261028195328_horse_scheduled_mtt_purchases_begin_ten_minutes_before_start.sql'
FOLLOWUP_MIGRATION='20261101060819_horse_mtt_free_six_hours_paid_one_hour.sql'
def main():
    passed=[]
    def check(label,ok):
        if not ok: raise AssertionError(label)
        passed.append(label)
    with tempfile.TemporaryDirectory(prefix='horse-registration-',dir=BASE) as folder:
        d=Path(folder);sock=d/'s';sock.mkdir()
        def cmd(args): return subprocess.run([str(v) for v in args],env=ENV,text=True,capture_output=True,check=True).stdout
        cmd([PG/'initdb','-D',d/'db','-U','postgres','-A','trust','--no-locale','--encoding=UTF8'])
        cmd([PG/'pg_ctl','-D',d/'db','-l',d/'log','-o',f"-k {sock} -p 55481 -c listen_addresses='' -c shared_buffers=16MB",'-w','start'])
        def run(sql,fail=False):
            p=subprocess.run([str(PG/'psql'),'-X','-At','-v','ON_ERROR_STOP=1','-h',str(sock),'-p','55481','-U','postgres','-d','postgres','-c',sql],env=ENV,text=True,capture_output=True)
            if p.returncode and not fail: raise AssertionError(p.stderr)
            return p.stderr if fail else p.stdout.strip()
        T='00000000-0000-4000-8000-000000000001';H='00000000-0000-4000-8000-000000000002'
        call=f"SELECT fn_register_horse_for_tournament('{T}','{H}',true);"
        try:
            run('''CREATE ROLE anon;CREATE ROLE authenticated;CREATE ROLE service_role;CREATE SCHEMA extensions;
CREATE TABLE profiles(id uuid PRIMARY KEY,is_horse boolean);
CREATE TABLE tournaments(id uuid PRIMARY KEY,status text,start_time timestamptz,format_contract text,buy_in_amount numeric,buy_in_fee numeric,free_buy boolean);
CREATE TABLE tournament_players(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),tournament_id uuid,user_id uuid,status text);
CREATE TABLE purchases(tournament_id uuid,user_id uuid);
CREATE FUNCTION fn_lightning_pilot_assignment_blocks(uuid,uuid) RETURNS boolean LANGUAGE sql AS $$SELECT false$$;
CREATE FUNCTION fn_poker_diamond_tournament(uuid) RETURNS boolean LANGUAGE sql AS $$SELECT false$$;
CREATE FUNCTION fn_ca_entry_paying_club(uuid,uuid) RETURNS uuid LANGUAGE sql AS $$SELECT NULL::uuid$$;
CREATE FUNCTION fn_ca_lock_tournament_seat_acquisition(uuid,uuid,uuid) RETURNS jsonb LANGUAGE sql AS $$SELECT CASE WHEN current_setting('test.frozen',true)='true' THEN '{"ok":false,"reason":"platform_frozen"}'::jsonb ELSE '{"ok":true}'::jsonb END$$;
CREATE FUNCTION fn_register_horse_for_tournament_before_terminal_gate(uuid,uuid,boolean) RETURNS jsonb LANGUAGE plpgsql AS $$BEGIN
IF EXISTS(SELECT 1 FROM tournament_players WHERE tournament_id=$1 AND user_id=$2 AND status IN ('registered','playing')) THEN RETURN '{"ok":true,"already_registered":true}'::jsonb; END IF;
IF current_setting('test.late_closed',true)='true' THEN RETURN '{"ok":false,"reason":"registration_closed"}'::jsonb; END IF;
INSERT INTO purchases VALUES($1,$2);INSERT INTO tournament_players(tournament_id,user_id,status)VALUES($1,$2,'registered');RETURN '{"ok":true}'::jsonb;END$$;''')
            before=(ROOT/'supabase/migrations/20261027062132_horse_future_tournament_purchase_budget.sql').read_text()
            fn=re.search(r'CREATE OR REPLACE FUNCTION public.fn_register_horse_for_tournament\(.*?\$function\$;',before,re.S).group()
            run(fn)
            run('REVOKE ALL ON FUNCTION fn_register_horse_for_tournament(uuid,uuid,boolean) FROM PUBLIC,anon,authenticated;GRANT EXECUTE ON FUNCTION fn_register_horse_for_tournament(uuid,uuid,boolean) TO service_role;')
            run(f"INSERT INTO profiles VALUES('{H}',true);INSERT INTO tournaments VALUES('{T}','REGISTERING',now()+interval '3 hours','mtt-v2',10,1,false);")
            check('preimage actually purchases three hours early',json.loads(run(call))['ok'])
            run('TRUNCATE tournament_players,purchases;')
            migration=(ROOT/'supabase/migrations'/MIGRATION).read_text();run(migration)
            check('same early purchase now refuses',json.loads(run(call)).get('reason')=='horse_registration_not_open')
            check('refusal creates no funded entry',run('SELECT (SELECT count(*) FROM purchases)+(SELECT count(*) FROM tournament_players)')=='0')
            run(f"UPDATE tournaments SET status='ANNOUNCED' WHERE id='{T}';")
            check('announced purchase also refuses early',json.loads(run(call)).get('reason')=='horse_registration_not_open')
            check('announced refusal creates no funded entry',run('SELECT (SELECT count(*) FROM purchases)+(SELECT count(*) FROM tournament_players)')=='0')
            run(f"UPDATE tournaments SET status='REGISTERING' WHERE id='{T}';")
            for fmt in ['mtt-v1','mtt-v2']:
                for status in ['ANNOUNCED','REGISTERING']:
                    for delta,want in [('10 minutes 0.001 seconds',False),('10 minutes',True),('9 minutes 59.999 seconds',True)]:
                        check(fmt+' '+status+' exact boundary '+delta,run(f"SELECT fn_ca_horse_mtt_purchase_window_open('{fmt}','{status}','2026-10-28 20:00Z'::timestamptz+interval '{delta}','2026-10-28 20:00Z')") == ('t' if want else 'f'))
            check('null scheduled start refuses',run("SELECT fn_ca_horse_mtt_purchase_window_open('mtt-v2','REGISTERING',NULL,now())")=='f')
            for fmt in ['sng-v1','spin-v1','seat-first-satellite-v1']:
                check(fmt+' bought-seat timing unchanged',run(f"SELECT fn_ca_horse_mtt_purchase_window_open('{fmt}','REGISTERING',now()+interval '3 days',now())")=='t')
            run(f"UPDATE tournaments SET start_time=now()+interval '9 minutes' WHERE id='{T}';")
            check('inside window reaches funded delegate',json.loads(run(call))['ok'])
            check('one funded entry',run('SELECT count(*) FROM purchases')=='1')
            run(f"UPDATE tournaments SET start_time=now()+interval '3 hours' WHERE id='{T}';")
            check('paid retry survives schedule moving out',json.loads(run(call)).get('already_registered') is True)
            check('paid retry does not charge twice',run('SELECT count(*) FROM purchases')=='1')
            run('TRUNCATE tournament_players,purchases;')
            run(f"UPDATE tournaments SET status='RUNNING',start_time=now()-interval '30 minutes' WHERE id='{T}';")
            check('running late registration reaches existing door',json.loads(run(call))['ok'])
            run('TRUNCATE tournament_players,purchases;')
            check('late closed decision remains authoritative',json.loads(run("SET test.late_closed='true';"+call).splitlines()[-1]).get('reason')=='registration_closed')
            check('freeze still wins',json.loads(run("SET test.frozen='true';"+call).splitlines()[-1]).get('reason')=='platform_frozen')
            check('service ACL retained',run("SELECT proacl::text FROM pg_proc WHERE oid='fn_register_horse_for_tournament(uuid,uuid,boolean)'::regprocedure")=='{postgres=X/postgres,service_role=X/postgres}')
            check('public cannot invoke horse purchases','permission denied' in run('SET ROLE anon;'+call,True))
            check('replay refuses changed preimage','horse_registration_timing_preimage_changed' in run(migration,True))
            # Owner November 1: paid events open one hour ahead; free events
            # build over six hours. Install this exact follow-up, not a fixture
            # implementation, and preserve the existing economic delegates.
            run('TRUNCATE tournament_players,purchases;')
            run(f"UPDATE tournaments SET status='REGISTERING',start_time=now()+interval '3 hours' WHERE id='{T}';")
            # Match the live owner after the October 31 pilot retirement. Only
            # remove that historical opening block; retain all later guards.
            definition=run("SELECT pg_get_functiondef('fn_register_horse_for_tournament(uuid,uuid,boolean)'::regprocedure)")
            begin=definition.index('  IF public.fn_lightning_pilot_assignment_blocks(')
            end=definition.index('\n  END IF;\n',begin)+len('\n  END IF;\n')
            run(definition[:begin]+definition[end:])
            metadata_sql="SELECT jsonb_build_object('owner',proowner,'acl',proacl,'secdef',prosecdef,'config',proconfig) FROM pg_proc WHERE oid='fn_register_horse_for_tournament(uuid,uuid,boolean)'::regprocedure"
            metadata_before=run(metadata_sql)
            run('CREATE FUNCTION fn_register_horse_for_tournament(uuid,uuid) RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path TO public,pg_temp AS $$SELECT fn_register_horse_for_tournament($1,$2,true)$$;')
            followup=(ROOT/'supabase/migrations'/FOLLOWUP_MIGRATION).read_text()
            run(followup)
            check('followup preserves live wrapper owner ACL and settings',run(metadata_sql)==metadata_before)
            check('followup never restores retired pilot call','lightning_pilot' not in run("SELECT prosrc FROM pg_proc WHERE oid='fn_register_horse_for_tournament(uuid,uuid,boolean)'::regprocedure"))
            for fmt in ['mtt-v1','mtt-v2']:
                for status in ['ANNOUNCED','REGISTERING']:
                    for delta,want in [('1 hour 0.001 seconds',False),('1 hour',True),('59 minutes 59.999 seconds',True)]:
                        at=f"'2026-11-01 20:00Z'::timestamptz+interval '{delta}'"
                        check(fmt+' '+status+' compatibility hour '+delta,run(f"SELECT fn_ca_horse_mtt_purchase_window_open('{fmt}','{status}',{at},'2026-11-01 20:00Z')")==('t' if want else 'f'))
                        check(fmt+' '+status+' paid hour '+delta,run(f"SELECT fn_ca_horse_mtt_entry_purchase_window_open('{fmt}','{status}',{at},'2026-11-01 20:00Z',10,1,false)")==('t' if want else 'f'))
                    for amount,fee,free,label in [('0','0','false','zero charge'),('0','NULL','false','legacy zero charge'),('10','1','true','free buy flag')]:
                        for delta,want in [('6 hours 0.001 seconds',False),('6 hours',True),('5 hours 59 minutes 59.999 seconds',True)]:
                            check(fmt+' '+status+' '+label+' '+delta,run(f"SELECT fn_ca_horse_mtt_entry_purchase_window_open('{fmt}','{status}','2026-11-01 20:00Z'::timestamptz+interval '{delta}','2026-11-01 20:00Z',{amount},{fee},{free})")==('t' if want else 'f'))
            for amount,fee,label in [('0','1','fee-only paid'),('5','0','all-bounty paid'),('NULL','0','unknown amount')]:
                check(label+' cannot use free window',run(f"SELECT fn_ca_horse_mtt_entry_purchase_window_open('mtt-v2','REGISTERING',now()+interval '3 hours',now(),{amount},{fee},false)")=='f')
            check('free null start still refuses',run("SELECT fn_ca_horse_mtt_entry_purchase_window_open('mtt-v2','REGISTERING',NULL,now(),0,0,true)")=='f')
            check('paid wrapper refuses three hours before',json.loads(run(call)).get('reason')=='horse_registration_not_open')
            run(f"UPDATE tournaments SET buy_in_amount=0,buy_in_fee=0 WHERE id='{T}';")
            check('actual zero charge wrapper registers three hours ahead',json.loads(run(call))['ok'])
            check('two argument horse door shares the early window and replay',json.loads(run(f"SELECT fn_register_horse_for_tournament('{T}','{H}')")).get('already_registered') is True)
            check('free entry still uses one ordinary delegate call',run('SELECT count(*) FROM purchases')=='1')
            run(f"UPDATE tournaments SET start_time=now()+interval '8 hours' WHERE id='{T}';")
            check('free paid receipt retry survives a moved start',json.loads(run(call)).get('already_registered') is True)
            check('free replay never purchases twice',run('SELECT count(*) FROM purchases')=='1')
            run('TRUNCATE tournament_players,purchases;')
            run(f"UPDATE tournaments SET buy_in_amount=10,buy_in_fee=1,start_time=now()+interval '59 minutes' WHERE id='{T}';")
            check('actual paid wrapper registers inside one hour',json.loads(run(call))['ok'])
            run('TRUNCATE tournament_players,purchases;')
            run(f"UPDATE tournaments SET buy_in_amount=0,buy_in_fee=0,start_time=now()+interval '3 hours' WHERE id='{T}';")
            check('new free window never bypasses freeze',json.loads(run("SET test.frozen='true';"+call).splitlines()[-1]).get('reason')=='platform_frozen')
            # Every unresolved promise still consumes its normal slot, even
            # when admission opens earlier for a freeroll.
            run(f"INSERT INTO tournaments SELECT gen_random_uuid(),'REGISTERING',now(),'mtt-v2',10,1,false FROM generate_series(1,4); INSERT INTO tournament_players(tournament_id,user_id,status) SELECT id,'{H}','registered' FROM tournaments WHERE id<>'{T}';")
            check('early free entries retain four-promise budget',json.loads(run(call)).get('reason')=='horse_tournament_reservation_budget')
            check('budget refusal does not purchase',run('SELECT count(*) FROM purchases')=='0')
            helper="fn_ca_horse_mtt_entry_purchase_window_open(text,text,timestamptz,timestamptz,numeric,numeric,boolean)"
            check('price-aware helper is service-only',run(f"SELECT has_function_privilege('service_role','{helper}','EXECUTE') AND NOT has_function_privilege('authenticated','{helper}','EXECUTE') AND NOT has_function_privilege('anon','{helper}','EXECUTE')")=='t')
            check('followup replay fails closed','horse_mtt_arrival_window_preimage_changed' in run(followup,True))
            # Later owner direction requires the DATABASE door, not only the
            # engine planner, to accept full-day free preregistration.
            run('TRUNCATE tournament_players,purchases;')
            run(f"DELETE FROM tournaments WHERE id<>'{T}'; UPDATE tournaments SET status='REGISTERING',buy_in_amount=0,buy_in_fee=0,free_buy=false,start_time=now()+interval '12 hours' WHERE id='{T}';")
            check('six-hour live door actually refuses next-day free preregistration',json.loads(run(call)).get('reason')=='horse_registration_not_open')
            check('early day refusal creates no purchase',run('SELECT count(*) FROM purchases')=='0')
            wrapper_before_day=run("SELECT pg_get_functiondef('fn_register_horse_for_tournament(uuid,uuid,boolean)'::regprocedure)")
            day_migration=(ROOT/'supabase/migrations/20261101200640_horse_tournament_bankroll_uses_paying_wallet.sql').read_text()
            day_patch=re.search(r'DO \$daywindow\$.*?\$daywindow\$;',day_migration,re.S).group()
            run(day_patch)
            check('day correction leaves the whole paid wrapper byte-for-byte intact',run("SELECT pg_get_functiondef('fn_register_horse_for_tournament(uuid,uuid,boolean)'::regprocedure)")==wrapper_before_day)
            for fmt in ['mtt-v1','mtt-v2']:
                for status in ['ANNOUNCED','REGISTERING']:
                    for amount,fee,free,label in [('0','0','false','zero charge'),('0','NULL','false','legacy zero charge'),('10','1','true','free buy flag')]:
                        for delta,want in [('24 hours 0.001 seconds',False),('24 hours',True),('23 hours 59 minutes 59.999 seconds',True)]:
                            check(fmt+' '+status+' full day '+label+' '+delta,run(f"SELECT fn_ca_horse_mtt_entry_purchase_window_open('{fmt}','{status}','2026-11-01 20:00Z'::timestamptz+interval '{delta}','2026-11-01 20:00Z',{amount},{fee},{free})")==('t' if want else 'f'))
                    for delta,want in [('1 hour 0.001 seconds',False),('1 hour',True),('59 minutes 59.999 seconds',True)]:
                        for fn,args in [('fn_ca_horse_mtt_entry_purchase_window_open',',10,1,false'),('fn_ca_horse_mtt_purchase_window_open','')]:
                            check(fmt+' '+status+' day correction keeps paid/legacy hour '+fn+' '+delta,run(f"SELECT {fn}('{fmt}','{status}','2026-11-01 20:00Z'::timestamptz+interval '{delta}','2026-11-01 20:00Z'{args})")==('t' if want else 'f'))
            run(f"UPDATE tournaments SET start_time=now()+interval '24 hours' WHERE id='{T}';")
            check('actual wrapper purchases a free entry a full day ahead',json.loads(run(call))['ok'])
            check('two-argument wrapper shares the full-day entry and idempotence',json.loads(run(f"SELECT fn_register_horse_for_tournament('{T}','{H}')")).get('already_registered') is True)
            run(f"UPDATE tournaments SET start_time=now()+interval '25 hours' WHERE id='{T}';")
            check('day-old paid receipt survives a moved start',json.loads(run(call)).get('already_registered') is True)
            check('full-day retry buys once',run('SELECT count(*) FROM purchases')=='1')
            run('TRUNCATE tournament_players,purchases;')
            check('new free entry outside a full day still refuses',json.loads(run(call)).get('reason')=='horse_registration_not_open')
            run(f"UPDATE tournaments SET start_time=now()+interval '23 hours' WHERE id='{T}';")
            check('full-day free entry never bypasses freeze',json.loads(run("SET test.frozen='true';"+call).splitlines()[-1]).get('reason')=='platform_frozen')
            run(f"INSERT INTO tournaments SELECT gen_random_uuid(),'REGISTERING',now(),'mtt-v2',10,1,false FROM generate_series(1,4); INSERT INTO tournament_players(tournament_id,user_id,status) SELECT id,'{H}','registered' FROM tournaments WHERE id<>'{T}';")
            check('full-day free entry retains four-promise budget',json.loads(run(call)).get('reason')=='horse_tournament_reservation_budget')
            check('day-window refusals never purchase',run('SELECT count(*) FROM purchases')=='0')
            check('day-window helper remains service-only',run(f"SELECT has_function_privilege('service_role','{helper}','EXECUTE') AND NOT has_function_privilege('authenticated','{helper}','EXECUTE') AND NOT has_function_privilege('anon','{helper}','EXECUTE')")=='t')
            check('day-window replay refuses changed preimage','horse_free_day_window_preimage_changed' in run(day_patch,True))
            # Owner December 27, 2026: paid scheduled MTTs open eight hours ahead;
            # free entries retain their 24-hour window.
            run('TRUNCATE tournament_players,purchases;')
            run(f"DELETE FROM tournaments WHERE id<>'{T}'; UPDATE tournaments SET status='REGISTERING',buy_in_amount=180,buy_in_fee=20,free_buy=false,start_time=now()+interval '7 hours' WHERE id='{T}';")
            check('one-hour paid door refuses seven hours ahead',json.loads(run(call)).get('reason')=='horse_registration_not_open')
            wrapper_before_8h=run("SELECT pg_get_functiondef('fn_register_horse_for_tournament(uuid,uuid,boolean)'::regprocedure)")
            eight_hour_migration=(ROOT/'supabase/migrations/20261227174902_horse_scheduled_mtt_prestart_eight_hours.sql').read_text()
            run(eight_hour_migration)
            check('eight-hour migration leaves paid wrapper byte-for-byte intact',run("SELECT pg_get_functiondef('fn_register_horse_for_tournament(uuid,uuid,boolean)'::regprocedure)")==wrapper_before_8h)
            for fmt in ['mtt-v1','mtt-v2']:
                for status in ['ANNOUNCED','REGISTERING']:
                    for delta,want in [('8 hours 0.001 seconds',False),('8 hours',True),('7 hours 59 minutes 59.999 seconds',True)]:
                        for fn,args in [('fn_ca_horse_mtt_entry_purchase_window_open',',180,20,false'),('fn_ca_horse_mtt_purchase_window_open','')]:
                            check(fmt+' '+status+' eight-hour paid '+fn+' '+delta,run(f"SELECT {fn}('{fmt}','{status}','2026-12-27 20:00Z'::timestamptz+interval '{delta}','2026-12-27 20:00Z'{args})")==('t' if want else 'f'))
                    for amount,fee,free,label in [('0','0','false','zero charge'),('10','1','true','free buy flag')]:
                        for delta,want in [('24 hours 0.001 seconds',False),('24 hours',True)]:
                            check(fmt+' '+status+' eight-hour keeps 24h free '+label+' '+delta,run(f"SELECT fn_ca_horse_mtt_entry_purchase_window_open('{fmt}','{status}','2026-12-27 20:00Z'::timestamptz+interval '{delta}','2026-12-27 20:00Z',{amount},{fee},{free})")==('t' if want else 'f'))
            check('actual wrapper purchases a paid entry seven hours ahead',json.loads(run(call))['ok'])
            check('paid seven-hour entry charges once',run('SELECT count(*) FROM purchases')=='1')
            run('TRUNCATE tournament_players,purchases;')
            run(f"UPDATE tournaments SET start_time=now()+interval '9 hours' WHERE id='{T}';")
            check('paid entry nine hours ahead still refuses',json.loads(run(call)).get('reason')=='horse_registration_not_open')
            run(f"UPDATE tournaments SET start_time=now()+interval '7 hours' WHERE id='{T}';")
            check('eight-hour paid entry never bypasses freeze',json.loads(run("SET test.frozen='true';"+call).splitlines()[-1]).get('reason')=='platform_frozen')
            check('eight-hour helper remains service-only',run(f"SELECT has_function_privilege('service_role','{helper}','EXECUTE') AND NOT has_function_privilege('authenticated','{helper}','EXECUTE') AND NOT has_function_privilege('anon','{helper}','EXECUTE')")=='t')
            check('eight-hour replay refuses changed preimage','horse_paid_eight_hour_window_preimage_changed' in run(eight_hour_migration,True))
            print(json.dumps({'passed':len(passed),'checks':passed,'scope':'actual registration wrapper, eight-hour paid and full-day free predicates, including historical one-hour and six-hour refusals; unchanged economic delegates are sinks'}))
        finally: cmd([PG/'pg_ctl','-D',d/'db','-m','immediate','-w','stop'])
if __name__=='__main__':
    main()
    subprocess.run([__import__('sys').executable, '-B', str(ROOT/'scripts/ci/test-horse-tournament-paying-wallet.py')], cwd=ROOT, env={**ENV, 'PG_BIN':str(PG), 'TMPDIR':str(BASE)}, check=True, timeout=60)
