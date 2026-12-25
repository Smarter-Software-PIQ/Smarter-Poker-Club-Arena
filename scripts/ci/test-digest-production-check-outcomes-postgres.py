#!/usr/bin/env python3
"""Native proof that failed production checks reach the daily digest (20261217154650).

Loads the exact production preimage of fn_sp_digest_attention (captured read-only on
2026-12-17, md5(prosrc) ec58f4cd087f4f8eea5fe3b015dfd9df) into a private PostgreSQL
cluster, applies the migration verbatim and proves:
  * the ledger, its writer and its reader install; the attention function gains exactly
    one line, before its single RETURN, that puts the item first; its postimage md5 is
    the one the migration's live-proof names;
  * the writer is idempotent on the job id, refuses a bad revision and an empty job list,
    and nobody but the owner (postgres) may execute it or read the ledger;
  * the reader counts only failures that completed inside the America/Chicago day
    (23 and 25 hour days included), groups by check, names the latest revision and run,
    and returns nothing on a clean day;
  * a drifted preimage aborts the whole file and leaves nothing behind.

Usage: PG_BIN=/usr/lib/postgresql/17/bin python3 -B scripts/ci/test-digest-production-check-outcomes-postgres.py
(run it as a non-root user; any PostgreSQL 16 or 17 works).
"""
import hashlib
import json
import os
import re
import shlex
import socket
import subprocess
import tempfile
from pathlib import Path

ROOT = Path(os.environ.get('CA_ROOT') or Path(__file__).resolve().parents[2])
pg_bin = Path(os.environ.get('PG_BIN', '/usr/lib/postgresql/17/bin'))
if not (pg_bin / 'initdb').exists():
    pg_bin = Path('/usr/lib/postgresql/16/bin')

migration = list((ROOT / 'supabase/migrations').glob('*_production_check_outcomes_reach_the_daily_digest.sql'))
assert len(migration) == 1, migration
migration_sql = migration[0].read_text()
preimage = (ROOT / 'scripts/ci/fixtures/sp-digest-attention-preimage-20261217.sql').read_text()
PRE_MD5 = 'ec58f4cd087f4f8eea5fe3b015dfd9df'


def run(args, **kwargs):
    try:
        return subprocess.run([str(a) for a in args], check=True, text=True,
                              capture_output=True, timeout=120, **kwargs).stdout
    except subprocess.CalledProcessError as error:
        print(error.stderr, flush=True)
        raise


def prosrc_of(definition):
    return definition.split('AS $function$', 1)[1].rsplit('$function$', 1)[0]


assert hashlib.md5(prosrc_of(preimage).encode()).hexdigest() == PRE_MD5, 'fixture is not the pinned preimage'

with tempfile.TemporaryDirectory(prefix='prod-checks-', dir=os.environ.get('TMPDIR')) as scratch:
    scratch = Path(scratch)
    data = scratch / 'pg'
    run([pg_bin / 'initdb', '-D', data, '-A', 'trust', '-U', 'postgres', '--no-locale'])
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        port = sock.getsockname()[1]
    options = shlex.join(['-F', '-h', '127.0.0.1', '-p', str(port), '-c', 'unix_socket_directories=',
                          '-c', 'timezone=UTC'])
    started = False

    def sql(statement, db='postgres', expect_error=None, user='postgres'):
        args = [pg_bin / 'psql', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', '127.0.0.1',
                '-p', str(port), '-U', user, '-d', db]
        if expect_error is None:
            return run(args, input=statement).strip()
        done = subprocess.run([str(a) for a in args], input=statement, text=True, capture_output=True, timeout=120)
        assert done.returncode != 0 and expect_error in done.stderr, (expect_error, done.stderr)
        return done.stderr

    try:
        run([pg_bin / 'pg_ctl', '-D', data, '-l', scratch / 'pg.log', '-o', options, '-w', 'start'])
        started = True
        sql('CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;')
        for db in ('installed', 'drifted'):
            sql(f'CREATE DATABASE {db};')
            sql(preimage, db=db)

        # 1. Install on the exact preimage.
        sql(migration_sql, db='installed')
        post = sql("SELECT md5(prosrc) FROM pg_proc WHERE oid='public.fn_sp_digest_attention(date,jsonb)'::regprocedure",
                   db='installed')
        src = sql("SELECT prosrc FROM pg_proc WHERE oid='public.fn_sp_digest_attention(date,jsonb)'::regprocedure",
                  db='installed')
        pre_src = prosrc_of(preimage)
        added = '  -- Failed production verification checks (2026-12-17): first in Needs Your Attention.\n' \
                '  a := public.fn_sp_digest_failed_production_checks(p_day) || a;\n\n'
        assert src.replace(added, '') == pre_src.strip('\n') or src.replace(added, '') + '\n' == pre_src or \
            src.replace(added, '').strip() == pre_src.strip(), 'the postimage differs from the preimage by more than one line'
        assert src.count('fn_sp_digest_failed_production_checks') == 1
        assert src.index('fn_sp_digest_failed_production_checks(p_day) || a') < src.rindex('RETURN a;')
        proof = re.search(r"md5\(prosrc\) = '([0-9a-f]{32}|POSTIMAGE_MD5)'", migration_sql).group(1)
        assert proof == post, f'live-proof names {proof}, the installed postimage is {post}'
        print('PASS 1 install: one line added before RETURN, postimage md5', post)

        # 2. Privileges.
        priv = sql("""SELECT has_function_privilege(r, 'public.fn_ca_record_production_check_outcomes(bigint,integer,text,text,text,jsonb)', 'EXECUTE')
                             OR has_table_privilege(r, 'public.ca_production_check_outcomes', 'SELECT')
                             OR has_function_privilege(r, 'public.fn_sp_digest_failed_production_checks(date)', 'EXECUTE')
                        FROM unnest(ARRAY['anon','authenticated','service_role']) r""", db='installed')
        assert priv.split() == ['f', 'f', 'f'], priv
        sql("SET ROLE service_role; SELECT public.fn_ca_record_production_check_outcomes(1,1,'post-deploy-e2e.yml',repeat('a',40),'client','[{}]'::jsonb);",
            db='installed', expect_error='permission denied')
        print('PASS 2 privileges: only the owner writes and reads')

        def record(run_id, attempt, revision, jobs, source='client'):
            return sql(f"SELECT public.fn_ca_record_production_check_outcomes({run_id}, {attempt}, 'post-deploy-e2e.yml', "
                       f"'{revision}', '{source}', $j${json.dumps(jobs)}$j$::jsonb)", db='installed')

        def job(job_id, name, conclusion, at):
            return {'id': job_id, 'name': name, 'conclusion': conclusion,
                    'html_url': f'https://github.com/o/r/actions/runs/1/job/{job_id}', 'completed_at': at}

        # 3. Writer: idempotent, refuses bad input.
        r1, r2 = 'a' * 40, 'b' * 40
        assert record(101, 1, r1, [job(1, 'Client browser verification', 'failure', '2026-12-16T15:00:00Z'),
                                   job(2, 'Live-table and engine verification', 'success', '2026-12-16T15:01:00Z'),
                                   job(3, 'Lobby proof', 'cancelled', '2026-12-16T15:02:00Z')]) == '3'
        assert record(101, 1, r1, [job(1, 'Client browser verification', 'failure', '2026-12-16T15:00:00Z')]) == '0'
        assert record(102, 2, r2, [job(4, 'Client browser verification', 'failure', '2026-12-16T20:00:00Z'),
                                   job(5, 'Exact engine club channel lifecycle', 'failure', '2026-12-17T05:59:59Z'),
                                   job(6, 'Too late', 'failure', '2026-12-17T06:00:00Z'),
                                   job(7, 'Too early', 'failure', '2026-12-16T05:59:59Z')], source='engine') == '4'
        sql("SELECT public.fn_ca_record_production_check_outcomes(1,1,'post-deploy-e2e.yml','ABC','client','[{}]')",
            db='installed', expect_error='full lowercase revision')
        sql(f"SELECT public.fn_ca_record_production_check_outcomes(1,1,'post-deploy-e2e.yml','{r1}','client','[]')",
            db='installed', expect_error='at least one job')
        print('PASS 3 writer: idempotent on the job id, refuses bad input')

        # 4. Reader: the Chicago day, failures only, grouped, latest revision and run.
        items = json.loads(sql("SELECT public.fn_sp_digest_failed_production_checks(date '2026-12-16')", db='installed'))
        assert len(items) == 1, items
        it = items[0]
        assert it['rule'] == 'production_check_failed' and it['dispatch'] is False and it['severity'] == 'warning'
        assert it['detail']['count'] == 3, it
        assert it['title'] == ('3 production verification checks failed on 2026-12-16: '
                               'Client browser verification x2 (latest revision bbbbbbbbbbbb, run 102); '
                               'Exact engine club channel lifecycle (latest revision bbbbbbbbbbbb, run 102)'), it['title']
        assert [c['check'] for c in it['detail']['checks']] == ['Client browser verification',
                                                                  'Exact engine club channel lifecycle']
        assert '\u2014' not in it['title'] and '$' not in it['title']
        assert sql("SELECT public.fn_sp_digest_failed_production_checks(date '2026-12-18')", db='installed') == '[]'
        # DST: 2026-03-08 is 23 hours (06:00Z to 05:00Z), 2026-11-01 is 25 hours (05:00Z to 06:00Z).
        record(103, 1, r1, [job(10, 'DST short', 'failure', '2026-03-09T04:59:59Z'),
                            job(11, 'DST short next', 'failure', '2026-03-09T05:00:00Z'),
                            job(12, 'DST long', 'failure', '2026-11-02T05:59:59Z')])
        mar = json.loads(sql("SELECT public.fn_sp_digest_failed_production_checks(date '2026-03-08')", db='installed'))
        assert mar[0]['detail']['count'] == 1 and 'DST short (' in mar[0]['title'], mar
        nov = json.loads(sql("SELECT public.fn_sp_digest_failed_production_checks(date '2026-11-01')", db='installed'))
        assert nov[0]['detail']['count'] == 1 and 'DST long' in nov[0]['title'], nov
        print('PASS 4 reader: Chicago day, failures only, grouped, DST-correct')

        # 5. A drifted preimage aborts the whole file.
        sql("""DO $d$ BEGIN EXECUTE replace(pg_get_functiondef('public.fn_sp_digest_attention(date,jsonb)'::regprocedure),
               'RETURN a;', 'RETURN a ;'); END $d$;""", db='drifted')
        sql(migration_sql, db='drifted', expect_error='DIGEST_ATTENTION_SOURCE_CHANGED')
        assert sql("SELECT to_regclass('public.ca_production_check_outcomes') IS NULL", db='drifted') == 't'
        print('PASS 5 drift: a changed preimage aborts the whole file')
    finally:
        if started:
            subprocess.run([str(pg_bin / 'pg_ctl'), '-D', str(data), '-m', 'immediate', 'stop'],
                           capture_output=True, timeout=60)
