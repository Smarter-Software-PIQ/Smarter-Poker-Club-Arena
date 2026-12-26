#!/usr/bin/env python3
"""Native proof of *_a_bulk_history_read_gives_way_when_the_disk_is_starved.sql
and of *_a_manual_read_gives_way_sooner_in_the_evening.sql, which extends it.

Starts a private PostgreSQL cluster, installs the migration exactly as written
(over a stand-in for pg_cron's schedule table) and runs real sessions against it:

  * before the migration nothing ends a long analysis read (the incident);
  * with a healthy disk a long read is left alone;
  * with a breaching disk reading a direct read past the limit is cancelled and
    recorded, and a young one is not;
  * a stale breaching reading does not count;
  * live requests, cron jobs, a session that has written, a session holding a
    stronger lock, COPY and a read of another table are left alone;
  * five other backends waiting on a table read is enough on its own, four is
    not, and the readers' own waits do not count;
  * only the owner can run it.

Then the second migration, over the first:

  * the first one leaves a 6 second read of a starved disk alone; the second ends it;
  * in the evening, with a healthy disk, every statement that names one of the
    seven relations is cancelled after 5 seconds, and the reader can read why and
    when to try again;
  * nothing is cancelled by day with a healthy disk;
  * the engine's roles, PostgREST, Supabase's roles, pg_cron, both migration
    installers, a session that has written, an UPDATE that has not reached its
    first row, a DO block, COPY, a schema dump, a function that reads the history inside (the
    shape of CI's own calls) and another table are left alone.

pg_stat_activity cannot be made to show an IO wait on demand, so that one case
runs the same body with its two reads of the view pointed at a table.

Usage: PG_BIN=/usr/lib/postgresql/17/bin python3 -B scripts/ci/test-bulk-read-gives-way-postgres.py
"""
import os
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
PG = Path(os.environ.get('PG_BIN') or next(
    (p for p in ('/usr/lib/postgresql/17/bin', '/usr/lib/postgresql/16/bin', '/usr/lib/postgresql/18/bin',
                 '/opt/homebrew/opt/postgresql@17/bin') if Path(p, 'initdb').exists()), ''))
FOUND = sorted((ROOT / 'supabase/migrations').glob('*_a_bulk_history_read_gives_way_when_the_disk_is_starved.sql'))
EVENING = sorted((ROOT / 'supabase/migrations').glob('*_a_manual_read_gives_way_sooner_in_the_evening.sql'))
LARGE = ('ca_hand_facts', 'lightning_hand', 'lightning_hand_player', 'horse_hand_reviews',
         'tournament_participant_funding_receipts')
with socket.socket() as probe:  # a free port: two agents' push gates run this at once
    probe.bind(('127.0.0.1', 0))
    PORT = str(probe.getsockname()[1])
FN = 'smarter_private.fn_ca_bulk_read_gives_way'

FIXTURE = """
CREATE ROLE postgres LOGIN SUPERUSER; CREATE ROLE authenticator LOGIN; CREATE ROLE supabase_read_only_user LOGIN;
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE SCHEMA smarter_private; CREATE SCHEMA cron;
CREATE TABLE public.hand_history (id bigint PRIMARY KEY); INSERT INTO public.hand_history VALUES (1);
CREATE TABLE public.ca_horse_decision_records (id bigint PRIMARY KEY); INSERT INTO public.ca_horse_decision_records VALUES (1);
""" + ''.join(f"CREATE TABLE public.{t} (id bigint PRIMARY KEY); INSERT INTO public.{t} VALUES (1);\n" for t in LARGE) + """
DO $$ BEGIN FOR i IN 1..220 LOOP EXECUTE format('CREATE TABLE public.dumped_%s (id int)', i); END LOOP; END $$;
CREATE ROLE engine_lightning_lane LOGIN; CREATE ROLE supabase_admin LOGIN;
CREATE FUNCTION public.reads_inside() RETURNS bigint LANGUAGE plpgsql AS
  'DECLARE n bigint; BEGIN SELECT count(*) INTO n FROM public.hand_history; PERFORM pg_sleep(90); RETURN n; END';
CREATE TABLE public.other_table (id bigint PRIMARY KEY); INSERT INTO public.other_table VALUES (1);
GRANT SELECT ON ALL TABLES IN SCHEMA public TO authenticator, supabase_read_only_user, engine_lightning_lane, supabase_admin;
CREATE TABLE smarter_private.db_disk_wait_ticks (sampled_at timestamptz PRIMARY KEY, breaching boolean NOT NULL);
CREATE TABLE cron.job (jobid bigint GENERATED ALWAYS AS IDENTITY, jobname text, schedule text, command text, active boolean DEFAULT true);
CREATE FUNCTION cron.schedule(n text, s text, c text) RETURNS bigint LANGUAGE sql AS
  'INSERT INTO cron.job (jobname, schedule, command) VALUES (n, s, c) RETURNING jobid';
CREATE FUNCTION cron.unschedule(j bigint) RETURNS boolean LANGUAGE sql AS 'DELETE FROM cron.job WHERE jobid = j RETURNING true';
"""

failed = []


def check(name, ok, detail=''):
    print(('ok    ' if ok else 'FAIL  ') + name + ('' if ok else f'\n      got: {detail}'))
    if not ok:
        failed.append(name)


def main():
    if not (PG / 'initdb').exists():
        sys.exit('FAIL  no PostgreSQL 16, 17 or 18 found; set PG_BIN')
    if len(FOUND) != 1 or len(EVENING) != 1:
        sys.exit(f'FAIL  expected one of each migration, found {len(FOUND)} and {len(EVENING)}')
    migration, evening = FOUND[0].read_text(), EVENING[0].read_text()
    as_server = ['runuser', '-u', 'postgres', '--'] if os.geteuid() == 0 else []
    work = Path(tempfile.mkdtemp(prefix='bulk-read-'))
    if as_server:
        shutil.chown(work, 'postgres')
    env = dict(os.environ, PGHOST='127.0.0.1', PGPORT=PORT, PGDATABASE='postgres', LC_ALL='C')
    env.pop('PGOPTIONS', None)
    sessions = {}

    def run(*cmd):
        subprocess.run([*as_server, *map(str, cmd)], check=True, stdout=subprocess.DEVNULL, cwd=work)

    def su(sql):
        p = subprocess.run([PG / 'psql', '-XAtq', '-v', 'ON_ERROR_STOP=1', '-U', 'boss', '-f', '-'],
                           input=sql, text=True, capture_output=True, env=env)
        if p.returncode:
            raise RuntimeError(p.stderr[-1500:])
        return p.stdout.strip()

    def session(app, sql, user='postgres'):
        each = [x for one in ([sql] if isinstance(sql, str) else sql) for x in ('-c', one)]
        p = subprocess.Popen([PG / 'psql', '-XAtq', '-U', user, *each], text=True, env=dict(env, PGAPPNAME=app),
                             stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        sessions[app] = p
        for _ in range(100):
            if su(f"SELECT count(*) FROM pg_stat_activity WHERE application_name='{app}' AND state='active' "
                  "AND wait_event='PgSleep'") == '1':
                return
            time.sleep(0.1)
        raise RuntimeError(f'{app} never started: {p.poll()}')

    def alive():
        time.sleep(0.5)
        return sorted(a for a, p in sessions.items() if p.poll() is None)

    def clear():
        su("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE backend_type='client backend' AND pid<>pg_backend_pid()")
        for p in sessions.values():
            p.wait(10)
        sessions.clear()

    def disk(age, breaching):
        su(f"TRUNCATE smarter_private.db_disk_wait_ticks; INSERT INTO smarter_private.db_disk_wait_ticks "
           f"VALUES (now() - interval '{age}', {breaching})")

    def guard(limit=5):
        return su(f"SELECT {FN}({limit})->>'cancelled'")

    def live_signal():
        # The live signal: other backends waiting on a table read right now.
        disk('1 minute', 'false')
        su("DROP TABLE IF EXISTS public.activity; CREATE TABLE public.activity AS SELECT pid, usename, application_name, backend_type, state, backend_xid, "
           "query, query_start, wait_event_type, wait_event, leader_pid FROM pg_stat_activity WHERE application_name='young'")
        su("UPDATE public.activity SET wait_event_type='IO', wait_event='DataFileRead', query_start=now()-interval '1 minute'")
        su("INSERT INTO public.activity (pid, state, backend_type, wait_event_type, wait_event, leader_pid) "
           "SELECT 900000+g, 'active', 'parallel worker', 'IO', 'DataFileRead', (SELECT pid FROM public.activity) FROM generate_series(1,8) g")
        su("INSERT INTO public.activity (pid, state, backend_type, usename, wait_event_type, wait_event) "
           "SELECT 910000+g, 'active', 'client backend', 'authenticator', 'IO', 'DataFileRead' FROM generate_series(1,4) g")
        body = su(f"SELECT pg_get_functiondef('{FN}(integer)'::regprocedure)")
        su(body.replace('pg_stat_activity', 'public.activity'))
        check("four waiting backends are not enough, and the reader's own nine waits do not count",
              guard() == '0' and 'young' in alive(), alive())
        su("INSERT INTO public.activity (pid, state, backend_type, usename, wait_event_type, wait_event) "
           "VALUES (910005, 'active', 'client backend', 'authenticator', 'IO', 'DataFileRead')")
        check('five are enough, before any disk reading says so', guard() == '1' and 'young' not in alive(), alive())
        su(body)

    read = 'SELECT count(*), pg_sleep(90) FROM public.hand_history'
    try:
        run(PG / 'initdb', '-D', work / 'data', '-U', 'boss', '-A', 'trust', '--no-sync')
        run(PG / 'pg_ctl', '-D', work / 'data', '-w', '-l', work / 'log', '-o',
            f'-p {PORT} -c listen_addresses=127.0.0.1 -c unix_socket_directories='' -c fsync=off', 'start')
        su(FIXTURE)

        session('analysis', f"SET statement_timeout='300s'; {read}")
        disk('1 minute', 'true')
        time.sleep(6)
        check('before the migration nothing ends the read (the incident)',
              su(f"SELECT to_regprocedure('{FN}(integer)') IS NULL") == 't' and alive() == ['analysis'], alive())

        su(migration)
        check('the migration schedules one job, and its own probe leaves no record',
              su("SELECT string_agg(jobname||'|'||schedule||'|'||command, ';') FROM cron.job")
              == f'ca-bulk-read-gives-way-10s|10 seconds|SELECT {FN}(20)'
              and su('SELECT count(*) FROM smarter_private.bulk_read_cancels') == '0')
        su(migration)
        check('installing it again still leaves one job', su('SELECT count(*) FROM cron.job') == '1')

        disk('1 minute', 'false')
        check('with a healthy disk a long read is left alone', guard() == '0' and alive() == ['analysis'], alive())
        disk('12 minutes', 'true')
        check('a breaching reading older than 11 minutes does not count', guard() == '0' and alive() == ['analysis'], alive())

        session('live-request', read, user='authenticator')
        session('pg_cron', read)
        session('writer', f"BEGIN; INSERT INTO public.other_table VALUES (2); {read}")
        session('index-build', f"BEGIN; LOCK TABLE public.hand_history IN SHARE UPDATE EXCLUSIVE MODE; {read}")
        session('dump', "COPY (SELECT count(*), pg_sleep(90)::text FROM public.hand_history) TO STDOUT")
        session('other-table', 'SELECT count(*), pg_sleep(90) FROM public.other_table')
        session('decisions', 'SELECT count(*), pg_sleep(90) FROM public.ca_horse_decision_records', user='supabase_read_only_user')
        time.sleep(6)
        session('young', read)
        disk('1 minute', 'true')
        check('inside the limit nothing is cancelled', guard(60) == '0')
        got = guard()
        left = alive()
        check('past the limit both direct history reads are cancelled', got == '2', got)
        check('live, cron, writing, stronger-lock, COPY, other-table and young sessions are left alone',
              left == ['dump', 'index-build', 'live-request', 'other-table', 'pg_cron', 'writer', 'young'], left)
        rec = su("SELECT string_agg(concat_ws('|', application_name, relation, disk_breaching, cancelled, ran_for > '5 s'), ';' "
                 "ORDER BY application_name) FROM smarter_private.bulk_read_cancels")
        check('each cancel is recorded', rec == 'analysis|public.hand_history|t|t|t;'
              'decisions|public.ca_horse_decision_records|t|t|t', rec)
        err = sessions['analysis'].stderr.read()
        check('the reader is told its statement was cancelled', 'canceling statement' in err, err)

        live_signal()

        check('only the owner can run it, and only service_role can read the record',
              su(f"SELECT string_agg(r||has_function_privilege(r,'{FN}(integer)','EXECUTE')||has_table_privilege(r,"
                 "'smarter_private.bulk_read_cancels','SELECT'), ' ' ORDER BY r) FROM unnest(ARRAY['anon','authenticated','service_role']) r")
              == 'anonfalsefalse authenticatedfalsefalse service_rolefalsetrue')

        # ---- 20261225: sooner in the evening, and sooner on a starved disk ----
        clear()
        su('TRUNCATE smarter_private.bulk_read_cancels')
        pin = re.search(r'@replaces-md5: \S+\(integer\)=([0-9a-f]{32})', evening)[1]
        md5 = f"SELECT md5(prosrc) FROM pg_proc WHERE oid = '{FN}(integer)'::regprocedure"
        check('the second migration replaces exactly the first one', su(md5) == pin, su(md5))
        # pg_dump: every table locked for reading, then catalog queries, each its own statement.
        dump = ['BEGIN', 'LOCK TABLE public.hand_history, ' + ', '.join(f'public.dumped_{i}' for i in range(1, 221))
                + ' IN ACCESS SHARE MODE', 'SELECT count(*), pg_sleep(90) FROM pg_catalog.pg_class']
        session('schema-dump', dump)
        disk('1 minute', 'true')
        time.sleep(6)
        check('before it, a schema dump past the limit is cancelled on a starved disk (a second gap)', guard(5) == '1')
        clear()
        su('TRUNCATE smarter_private.bulk_read_cancels')
        session('short', read)
        disk('1 minute', 'true')
        time.sleep(6)
        check('before it, a 6 second read of a starved disk is left alone (the gap)',
              guard(20) == '0' and alive() == ['short'], alive())
        clear()
        su(evening)
        su(evening)
        check('it keeps the one job',
              su("SELECT string_agg(schedule||'|'||command, ';') FROM cron.job") == f'10 seconds|SELECT {FN}(20)')
        clock = su("SELECT string_agg(smarter_private.fn_ca_evening_play(t::timestamptz)::text, ' ' ORDER BY t) FROM unnest(ARRAY["
                   "'2026-07-01 19:44:59 America/Chicago','2026-07-01 19:45 America/Chicago','2026-12-25 19:44:59 America/Chicago',"
                   "'2026-12-25 19:45 America/Chicago','2026-12-25 22:29:59 America/Chicago','2026-12-25 22:30 America/Chicago']) t")
        check('the evening is 7:45 to 10:30 PM Chicago, summer and winter', clock == 'false true false true true false', clock)

        def evening_is(yes):
            su("CREATE OR REPLACE FUNCTION smarter_private.fn_ca_evening_play(p_at timestamptz) RETURNS boolean "
               f"LANGUAGE sql STABLE AS 'SELECT {yes}'")

        evening_is('false')
        session('short', read)
        time.sleep(6)
        got = guard(20)
        rec = su("SELECT count(*)||'|'||bool_and(cancelled AND message IS NOT NULL) FROM smarter_private.bulk_read_cancels")
        check('after it, the same read is cancelled once, with a record', got == '1' and alive() == [] and rec == '1|true', rec)

        clear()
        su('TRUNCATE smarter_private.bulk_read_cancels')
        evening_is('false')
        disk('1 minute', 'false')
        spared = {
            'live-request': (read.replace('hand_history', 'ca_hand_facts'), 'authenticator'),
            'engine': (read, 'engine_lightning_lane'),
            'supabase-own': (read, 'supabase_admin'),
            'pg_cron': (read, 'postgres'),
            'apply-recorded-migration': (read, 'postgres'),
            'install-window-migrations': (read, 'postgres'),
            'writer': (f"BEGIN; INSERT INTO public.other_table VALUES (3); {read}", 'postgres'),
            'waiting-update': ("WITH h AS MATERIALIZED (SELECT count(*) c, pg_sleep(90) FROM public.hand_history) "
                               "UPDATE public.other_table o SET id = o.id FROM h WHERE o.id = -h.c", 'postgres'),
            'do-block': ("DO $$ BEGIN PERFORM count(*) FROM public.hand_history; PERFORM pg_sleep(90); END $$", 'postgres'),
            'backup-copy': ("COPY (SELECT count(*), pg_sleep(90)::text FROM public.hand_history) TO STDOUT", 'postgres'),
            'schema-dump': (dump, 'postgres'),
            'reads-inside': ('SELECT public.reads_inside()', 'postgres'),
            'other-table': ('SELECT count(*), pg_sleep(90) FROM public.other_table', 'postgres'),
        }
        for app, (sql, user) in spared.items():
            session(app, sql, user=user)
        check('the waiting update has no transaction id yet, so only its lock shows it writes',
              su("SELECT backend_xid IS NULL FROM pg_stat_activity WHERE application_name='waiting-update'") == 't')
        named = {'hand_history': f"-- update nothing; a note\nSET statement_timeout='240s'; {read}",
                 'ca_horse_decision_records': 'WITH r AS MATERIALIZED (SELECT id FROM ca_horse_decision_records) SELECT count(*), pg_sleep(90) FROM r'}
        named.update({t: f'SELECT count(*), pg_sleep(90) FROM public.{t}' for t in LARGE})
        for i, (t, sql) in enumerate(named.items()):
            session(f'manual-{t}', sql, user='postgres' if i % 2 == 0 else 'supabase_read_only_user')
        time.sleep(6)
        session('young', read)
        check('by day with a healthy disk nothing is cancelled', guard(20) == '0' and len(alive()) == 21, alive())
        evening_is('true')
        got = guard(20)
        left = alive()
        check('in the evening all seven manual reads are cancelled on a healthy disk', got == '7', got)
        check('every never-cancel class and a young read are left alone', left == sorted([*spared, 'young']), left)
        rec = su("SELECT count(*)||'|'||count(DISTINCT relation)||'|'||bool_and(reason='evening' AND cancelled AND ran_for > '5 s' "
                 "AND to_char(retry_after AT TIME ZONE 'America/Chicago','HH24:MI')='22:30') FROM smarter_private.bulk_read_cancels")
        check('each cancel is recorded with its reason and retry time', rec == '7|7|true', rec)
        said = su("SELECT message FROM smarter_private.bulk_read_cancels WHERE relation LIKE '%ca_hand_facts'")
        check('the reader can read why, and when to try again',
              said.startswith('Your read of public.ca_hand_facts was cancelled after ') and 'live play from 7:45 to 10:30 PM' in said
              and 'Try again after 10:30 PM Chicago time' in said and 'within 5 seconds' in said, said)

        evening_is('false')
        time.sleep(5)
        disk('1 minute', 'true')
        got = guard(20)
        left = alive()
        check('on a starved disk by day the manual read ends after 5 seconds', got == '1' and left == sorted(spared), (got, left))
        said = su("SELECT reason||'|'||message FROM smarter_private.bulk_read_cancels ORDER BY id DESC LIMIT 1")
        check('and its record says so', said.startswith('disk_starved|') and 'the database disk is short' in said, said)
        got = guard(5)
        left = alive()
        check('a read inside a function still has the first rule, and only on a starved disk',
              got == '1' and left == sorted(set(spared) - {'reads-inside'}), (got, left))

        session('young', read)
        time.sleep(6)
        live_signal()
        check('the second migration keeps the owner-only rule',
              su(f"SELECT bool_or(has_function_privilege(r,'{FN}(integer)','EXECUTE')) FROM unnest(ARRAY['anon','authenticated','service_role']) r") == 'f')
    finally:
        for p in sessions.values():
            p.kill()
        subprocess.run([*as_server, str(PG / 'pg_ctl'), '-D', str(work / 'data'), '-m', 'immediate', 'stop'],
                       stdout=subprocess.DEVNULL, cwd='/')
        shutil.rmtree(work, ignore_errors=True)
    if failed:
        sys.exit(f'{len(failed)} failed')
    print('all passed')


if __name__ == '__main__':
    main()
