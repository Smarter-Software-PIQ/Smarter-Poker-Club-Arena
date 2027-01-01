#!/usr/bin/env python3
"""The Monday payout keeps its minute, and a weekly job never freezes the scheduler. Real pg_cron, disposable PostgreSQL.

  1. Loads the weekly jobs as production had them on 2026-12-30, installs the migration whole, and reads every
     schedule and command back; a second install changes nothing; a command that is no longer the expected one is refused.
  2. Runs a two-statement command whose function raises a NOTICE and then works for eight seconds, beside a job due every
     second: with the old front the scheduler starts nothing until it ends, with the new front it keeps its second.
Prints "skipped" when this machine has no pg_cron, unless --require-pg-cron is given, as CI does. Never touches production.
"""
import argparse, os, shutil, socket, subprocess, sys, tempfile, time
from pathlib import Path
ROOT = Path(__file__).resolve().parents[2]
MIGRATION = next((ROOT / 'supabase/migrations').glob('*_the_monday_payout_runs_every_minute*.sql'))
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--pg-bin', type=Path, default=Path(os.environ.get('PG_BIN', '/usr/lib/postgresql/17/bin')))
parser.add_argument('--require-pg-cron', action='store_true', help='fail, never skip, when pg_cron is missing (CI)')
args = parser.parse_args()
pg = args.pg_bin
libdir = subprocess.run([str(pg / 'pg_config'), '--pkglibdir'], capture_output=True, text=True, check=True).stdout.strip()
if not list(Path(libdir).glob('pg_cron.*')):
    if args.require_pg_cron:
        sys.exit('pg_cron is missing, and this proof may not be skipped here')
    print('skipped: this machine has no pg_cron'); sys.exit(0)
OLD = "SELECT set_config('statement_timeout',"
NEW = "SELECT set_config('client_min_messages','error',false),set_config('statement_timeout',"
QUIET = {'union-weekly-rakeback-close': '*/5 * * * *', 'weekly-union-books': '0-56/4 * * * *', 'weekly-payout-rounds': '2-58/4 * * * 1,2',
         'weekly-payout-owner-updates': '0-56/4 * * * 1,2', 'agent-weekly-statements': '15 11-18 * * 1', 'weekly-close-blocker-watch': '0 3,4 * * *', 'weekly-close-check': '7,37 * * * *'}
work = Path(tempfile.mkdtemp(prefix='wkcron-', dir='/tmp'))
env = {k: v for k, v in os.environ.items() if not k.startswith('PG')} | {'LC_ALL': 'C', 'LANG': 'C'}
with socket.socket() as s:
    s.bind(('127.0.0.1', 0)); port = str(s.getsockname()[1])


def tool(name, *args, **kw):
    return subprocess.run([str(pg / name), *map(str, args)], env=env, text=True, capture_output=True, **kw)


def sql(text, check=True):
    r = tool('psql', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-h', '127.0.0.1', '-p', port, '-d', 'postgres', input=text)
    if check and r.returncode:
        raise RuntimeError(r.stderr)
    return r.stdout.strip() if check else r


def check(ok, label):
    if not ok:
        raise AssertionError(label)
    print('ok - ' + label)


try:
    tool('initdb', '-D', work / 'data', '-U', 'postgres', '-A', 'trust', '--no-locale', '-E', 'UTF8', check=True)
    tool('pg_ctl', '-D', work / 'data', '-l', work / 'log', '-w', '-o', f"-k '' -p {port} -h 127.0.0.1 -c shared_preload_libraries=pg_cron -c cron.database_name=postgres -c cron.host=127.0.0.1", 'start', check=True)
    migration = MIGRATION.read_text()
    proofs = [l.split(': ', 1)[1] for l in migration.splitlines() if l.startswith('-- @live-proof: ')]
    sql('CREATE EXTENSION pg_cron;')
    sql(migration)
    check(sql('SELECT count(*) FROM cron.job') == '0', 'on a schema-only copy, which has no jobs, it installs and does nothing')
    # Scheduled inactive, so none of the weekly jobs runs here.
    sql(''.join(f"SELECT cron.schedule('{n}','{s}',$c${OLD}'240s',false); SELECT '{n}';$c$);" for n, s in QUIET.items())
        + ''.join(f"SELECT cron.schedule('weekly-prep-shard-{i}','{i}-{56 + i}/4 6-23 * * 1','CALL smarter_private.weekly_prep_shard({i},4)');" for i in range(4)))
    before = sql('SELECT string_agg(jobid||command,chr(10) ORDER BY jobid) FROM cron.job')
    check(all(sql('SELECT ' + p) == 'f' for p in proofs), 'both live proofs are false before it')
    sql(migration)
    check(all(sql('SELECT ' + p) == 't' for p in proofs), 'both live proofs are true after it')
    check(sql('SELECT string_agg(jobid||command,chr(10) ORDER BY jobid) FROM cron.job') == before.replace(OLD, NEW), 'the seven commands change at the front only, the shards not at all, and no job is added or removed')
    after = sql('SELECT md5(string_agg(j::text,chr(10) ORDER BY jobid)) FROM cron.job j')
    sql(migration)
    check(sql('SELECT md5(string_agg(j::text,chr(10) ORDER BY jobid)) FROM cron.job j') == after, 'a second install changes nothing')
    sql("SELECT cron.alter_job((SELECT jobid FROM cron.job WHERE jobname='weekly-union-books'),command:='SELECT 1')")
    check('WEEKLY_CRON_COMMAND_CHANGED' in sql(migration, check=False).stderr, 'a command that moved is refused, not rewritten')
    sql('SELECT cron.unschedule(jobid) FROM cron.job')
    sql("CREATE FUNCTION public.works_for_eight_seconds() RETURNS int LANGUAGE plpgsql AS $$BEGIN PERFORM pg_sleep(0.5); RAISE NOTICE 'relation already exists, skipping'; PERFORM pg_sleep(7.5); RETURN 1; END$$;"
        "SELECT cron.schedule('beat','1 seconds','SELECT 1');")
    time.sleep(3)

    def longest_gap(front):
        sql('DELETE FROM cron.job_run_details')
        sql(f"SELECT cron.schedule('long','1 seconds',$c${front}'60s',false); SELECT public.works_for_eight_seconds();$c$)")
        time.sleep(2.5)
        sql("SELECT cron.unschedule('long')")
        time.sleep(10)
        return float(sql("SELECT max(extract(epoch FROM g)) FROM (SELECT start_time-lag(start_time) OVER(ORDER BY start_time) g FROM cron.job_run_details WHERE command='SELECT 1') x"))
    old, new = longest_gap(OLD), longest_gap(NEW)
    check(old > 6, f'with the old front the scheduler starts nothing while the job works ({old:.1f} s)')
    check(new < 4, f'with the new front the scheduler keeps going ({new:.1f} s)')
    print('PASSED')
finally:
    tool('pg_ctl', '-D', work / 'data', '-m', 'immediate', 'stop')
    shutil.rmtree(work, ignore_errors=True)
