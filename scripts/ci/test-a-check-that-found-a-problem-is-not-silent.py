"""Isolated PostgreSQL regression: a check that found a problem is not silent.

Migration 20261224060803. An hourly check that runs on time and reports what it
found is logged as 'error'; v_openclaw_job_staleness called it silent, and the
fleet alerts it held up could not announce a second job that really stopped.

Loads the production view as of 2026-12-24, proves the false silence and the
masking, applies the migration, and proves that only a completed check with
findings stops being silent: failing, killed, truncated and empty checks stay
stale. Empty throwaway cluster on a Unix socket; no production connection.
"""
import json
import os
import pathlib
import re
import shutil
import subprocess
import tempfile

ROOT = pathlib.Path(__file__).resolve().parents[2]
FIXTURE = ROOT / 'scripts/ci/fixtures/a-check-that-found-a-problem-is-not-silent/v_openclaw_job_staleness.live-20261224.sql'
MIGRATION = ROOT / 'supabase/migrations/20261224060803_a_check_that_found_a_problem_is_not_a_silent_job.sql'
LIVE_VIEW_MD5 = '4d54670add83d48e690321edfa3396f9'
pg = pathlib.Path(os.environ.get('PG_BIN', '/usr/lib/postgresql/17/bin'))
env = {k: v for k, v in os.environ.items() if not k.startswith('PG')}
env['LC_ALL'] = 'C'
as_owner = ['runuser', '-u', 'postgres', '--'] if os.geteuid() == 0 else []
cluster = pathlib.Path(tempfile.mkdtemp(prefix='finding-job-'))
sock = cluster / 'socket'
sock.mkdir(mode=0o700)
if as_owner:
    shutil.chown(cluster, 'postgres')
    shutil.chown(sock, 'postgres')
PORT = '55831'
psql = [pg / 'psql', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', sock, '-p', PORT, '-U', 'postgres', '-d', 'postgres']
passed = []


def command(argv, sql=None):
    r = subprocess.run(list(map(str, argv)), input=sql, text=True, capture_output=True, env=env, timeout=120)
    if r.returncode:
        raise RuntimeError(r.stderr)
    return r.stdout.strip()


def run(sql):
    return command(psql, sql)


def check(name, ok, detail=None):
    if not ok:
        raise AssertionError(f'{name}: {detail}')
    passed.append(name)


SCHEMA = """
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE TABLE public.cron_execution_log(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), job_name text, status text,
  started_at timestamptz, completed_at timestamptz, duration_ms integer, error text, result jsonb);
CREATE INDEX idx_cron_execution_log_job_started ON public.cron_execution_log (job_name, started_at DESC);
CREATE TABLE public.ca_retired_cron_jobs(job_name text PRIMARY KEY, reason text);
"""
GRANTS = """
GRANT ALL ON public.v_openclaw_job_staleness TO service_role;
GRANT SELECT ON public.v_openclaw_job_staleness, public.cron_execution_log, public.ca_retired_cron_jobs TO anon, authenticated;
"""
FINDING = {'ok': False, 'mode': 'live', 'checked': 1, 'truncated': False,
           'problems': [{'code': 'CHIPS_OVER_ISSUED', 'severity': 'error'}]}
DAY = 1440
LOG = []


def hourly_then(job, status, result, resume=30):
    """Hourly successes until 25 hours ago, then hourly runs of the given kind."""
    for m in range(20 * DAY, 25 * 60 - 1, -60):
        LOG.append((job, 'success', m, {'ok': True, 'checked': 1, 'problems': []}))
    if status:
        for m in range(24 * 60 + resume, resume - 1, -60):
            LOG.append((job, status, m, result))


hourly_then('/finding', 'error', FINDING)
hourly_then('/stopped', None, None)
hourly_then('/http-500', 'error', {'success': False, 'error': 'HTTP 500'})
hourly_then('/killed', 'killed', FINDING)
hourly_then('/truncated', 'error', {**FINDING, 'truncated': True})
hourly_then('/examined-nothing', 'error', {**FINDING, 'checked': 0})
hourly_then('/no-findings', 'error', {**FINDING, 'problems': []})
hourly_then('/malformed', 'error', {'checked': 'one', 'problems': 'many'})
hourly_then('/no-result', 'error', None)
# Found something, then stopped being dispatched 26 hours ago.
hourly_then('/found-then-stopped', None, None)
LOG.append(('/found-then-stopped', 'error', 25 * 60 - 30, FINDING))
for m in range(20 * DAY, 29, -60):
    LOG.append(('/healthy', 'success', m, {'ok': True}))


def seed(only=None):
    rows = ["('%s','%s',now() - interval '%d minutes',%s)" % (
        j, s, m, 'NULL' if r is None else "'" + json.dumps(r) + "'::jsonb")
        for j, s, m, r in LOG if only is None or j in only]
    run('TRUNCATE public.cron_execution_log; INSERT INTO public.cron_execution_log(job_name,status,started_at,result) VALUES '
        + ','.join(rows) + '; ANALYZE public.cron_execution_log;')


def stale():
    return set(filter(None, run('SELECT job_name FROM public.v_openclaw_job_staleness WHERE is_stale').splitlines()))


def fleet():
    """What the two fleet alerts read: is anything stale, is the worst past a day."""
    return run('SELECT count(*) FILTER (WHERE is_stale) > 0, coalesce(max(silent_minutes) FILTER (WHERE is_stale), 0) > 1440 '
               'FROM public.v_openclaw_job_staleness')


ACL = "SELECT reloptions::text || (has_table_privilege('authenticated', oid, 'SELECT') AND has_table_privilege('service_role', oid, 'SELECT')) FROM pg_class WHERE oid = 'public.v_openclaw_job_staleness'::regclass"
# A later migration that redefines the view from an older text would bring the
# false silence back, and this file would still pass on the migration it pins.
for later in sorted((ROOT / 'supabase/migrations').glob('*.sql')):
    text = later.read_text()
    if later.name > MIGRATION.name and re.search(r'CREATE\s+(OR\s+REPLACE\s+)?VIEW\s+(public\.)?v_openclaw_job_staleness\b', text, re.I):
        check(f'{later.name} keeps the rule', 'fn_ca_cron_result_is_a_finding' in text)
REAL = {'/stopped', '/http-500', '/killed', '/truncated', '/examined-nothing', '/no-findings', '/malformed', '/no-result',
        '/found-then-stopped'}
try:
    command(as_owner + [pg / 'initdb', '-D', cluster / 'data', '-U', 'postgres', '--auth-local=trust',
                        '--auth-host=reject', '--no-locale', '--encoding=UTF8'])
    command(as_owner + [pg / 'pg_ctl', '-D', cluster / 'data', '-l', cluster / 'server.log', '-o',
                        f"-k {sock} -p {PORT} -c listen_addresses='' -c shared_buffers=16MB", '-w', 'start'])
    run(SCHEMA)
    run(FIXTURE.read_text() + GRANTS)
    md5 = run("SELECT md5(pg_get_viewdef('public.v_openclaw_job_staleness'::regclass, true))")
    check('the fixture is the production view', md5 == LIVE_VIEW_MD5, md5)
    seed()
    check('before: the finding check is called silent', stale() == REAL | {'/finding'}, stale())
    seed({'/finding', '/healthy'})
    alone = fleet()
    seed({'/finding', '/healthy', '/stopped'})
    check('before: a second job stopping changes neither alert', alone == fleet() == 't|t', alone)

    acl = run(ACL)
    migration = MIGRATION.read_text()
    run(migration)
    check('security_invoker and the signed-in readers are unchanged', run(ACL) == acl)
    check('a signed-out visitor can no longer read the view', run("SELECT has_table_privilege('anon', 'public.v_openclaw_job_staleness', 'SELECT')") == 'f')
    check('the live proof holds', run('SELECT ' + re.search(r'-- @live-proof: (.*)', migration).group(1)) == 't')
    seed()
    check('after: only the finding check stops being silent', stale() == REAL, stale() ^ REAL)
    row = run("SELECT silent_minutes < 60, last_success_at < now() - interval '1 day' FROM public.v_openclaw_job_staleness WHERE job_name = '/finding'")
    check('last_success_at still means the last success', row == 't|t', row)
    seed({'/finding', '/healthy'})
    alone = fleet()
    seed({'/finding', '/healthy', '/stopped'})
    check('after: a second job stopping raises both alerts', (alone, fleet()) == ('f|f', 't|t'), (alone, fleet()))
    check('a signed-in reader can still read the view',
          run('SET ROLE authenticated; SELECT count(*) FROM public.v_openclaw_job_staleness') == '3')
    replay = subprocess.run(list(map(str, psql)), input=migration, text=True, capture_output=True, env=env, timeout=60)
    check('a second run is refused', replay.returncode != 0 and 'not the pinned preimage' in replay.stderr, replay.stderr[-300:])
finally:
    if (cluster / 'data/postmaster.pid').exists():
        command(as_owner + [pg / 'pg_ctl', '-D', cluster / 'data', '-m', 'fast', '-w', 'stop'])
    shutil.rmtree(cluster, ignore_errors=True)
print(json.dumps({'passed': passed}, indent=1))
