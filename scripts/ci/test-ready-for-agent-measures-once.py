#!/usr/bin/env python3
"""READY FOR AGENT MEASURES EACH REFERRER ONCE (2026-12-24).

The first body measured a referrer once per player they invited: 59 seconds on
KINGS CLUB, a timeout for the owner, and invisible in a small fixture. Speed is
a poor test on a shared runner, so this counts the measurements instead, with a
club shaped like the real one. It also runs the OLD body and requires the count
to catch it, so the check cannot quietly stop meaning anything.
"""
import json, os, pathlib, re, shutil, subprocess, tempfile

ROOT = pathlib.Path(__file__).resolve().parents[2]
MIG = ROOT / 'supabase/migrations'
NAME = 'smarter_private.referral_four_plus_players'
PG = pathlib.Path(os.environ.get('PG_BIN', '/usr/lib/postgresql/17/bin'))
work = pathlib.Path(tempfile.mkdtemp(prefix='rfa-', dir='/tmp'))
owner = []
if hasattr(os, 'geteuid') and os.geteuid() == 0:
    shutil.chown(work, 'postgres')
    owner = ['runuser', '-u', 'postgres', '--']
os.environ['LC_ALL'] = 'C'  # macOS refuses to start a server without a valid locale
PSQL = [str(PG / 'psql'), '-X', '-v', 'ON_ERROR_STOP=1', '-h', str(work), '-p', '54341', '-U', 'postgres', '-tA', '-q']
U = lambda n: f'00000000-0000-4000-8000-{n:012d}'
CLUB = U(1)


def run(args, sql=None):
    return subprocess.run([str(a) for a in args], input=sql, text=True, capture_output=True)


def q(sql):
    r = run(PSQL, sql)
    if r.returncode:
        raise RuntimeError(r.stderr)
    return r.stdout.strip()


def check(name, ok, detail=''):
    if not ok:
        raise SystemExit(f'FAILED: {name} {detail}')
    print('ok', name)


bodies = [m.group(0) for p in sorted(MIG.glob('20*.sql')) if 'referral_four_plus_players' in p.read_text()
          for m in re.finditer(r'CREATE OR REPLACE FUNCTION ' + re.escape(NAME) + r'\([\s\S]*?AS (\$\w*\$)[\s\S]*?\1;', p.read_text())]
assert len(bodies) >= 2, len(bodies)

# Player 10 owns the club and invited 170. 11 to 20 invited 4 to 13 each; 19 is
# already an agent, 20 is an admin. Measured as verified: 12, 13, 19 and 20.
SCHEMA = f"""
CREATE SCHEMA smarter_private;
CREATE TABLE clubs(id uuid PRIMARY KEY, owner_id uuid);
CREATE TABLE club_members(club_id uuid, user_id uuid, status text, role text, invited_by uuid);
CREATE TABLE agents(club_id uuid, user_id uuid, status text);
CREATE TABLE profiles(id uuid PRIMARY KEY, username text);
CREATE TABLE club_referral_agent_requests(club_id uuid, user_id uuid, status text);
CREATE SEQUENCE measured;
CREATE FUNCTION u(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$SELECT ('00000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid$$;
CREATE FUNCTION smarter_private.referral_quality(c uuid, r uuid) RETURNS jsonb LANGUAGE plpgsql STABLE AS $$BEGIN
  PERFORM nextval('public.measured');
  RETURN jsonb_build_object('verified', CASE WHEN r IN (public.u(12),public.u(13),public.u(19),public.u(20)) THEN 5 ELSE 1 END, 'total', 9); END$$;
INSERT INTO clubs VALUES('{CLUB}', u(10));
INSERT INTO club_members SELECT '{CLUB}', u(n), 'active', CASE n WHEN 10 THEN 'owner' WHEN 20 THEN 'admin' ELSE 'player' END, NULL FROM generate_series(10,20) n;
INSERT INTO club_members SELECT '{CLUB}', u(1000+n), 'active', 'player', u(10) FROM generate_series(1,170) n;
INSERT INTO club_members SELECT '{CLUB}', u(2000+r*100+n), 'active', 'player', u(r) FROM generate_series(11,20) r, generate_series(1,r-7) n;
INSERT INTO agents VALUES('{CLUB}', u(19), 'active');
INSERT INTO profiles SELECT user_id, 'p'||right(user_id::text,4) FROM club_members;
INSERT INTO club_referral_agent_requests VALUES('{CLUB}', u(13), 'pending');
ANALYZE;
"""


def measure(body):
    q('SET check_function_bodies=off;' + body)
    q("SELECT setval('measured', 1, false)")
    rows = json.loads(q(f"SELECT {NAME}('{CLUB}')"))
    return rows, int(q("SELECT CASE WHEN is_called THEN last_value ELSE 0 END FROM measured"))


try:
    for cmd in ([PG / 'initdb', '-D', work / 'd', '-U', 'postgres', '-A', 'trust', '--locale=C', '-E', 'UTF8'],
                [PG / 'pg_ctl', '-D', work / 'd', '-l', work / 'log', '-w', 'start', '-o', f"-k {work} -p 54341 -c listen_addresses=''"]):
        r = run(owner + cmd)
        if r.returncode:
            raise RuntimeError(r.stdout + r.stderr)
    q(SCHEMA)
    old_rows, old = measure(bodies[0])
    rows, now = measure(bodies[-1])
    check('the count catches the body that timed out', old > 100, old)
    check('each eligible referrer is measured once', now == 8, now)
    check('the owner, an agent and an admin are never measured or listed', {r['user_id'] for r in rows} == {U(12), U(13)}, rows)
    check('the answer did not change', rows == old_rows and [r['has_pending_request'] for r in rows] == [False, True], rows)
    print(f'ready for agent measures once: {now} measurements, was {old}')
finally:
    run(owner + [PG / 'pg_ctl', '-D', work / 'd', '-m', 'immediate', 'stop'])
    shutil.rmtree(work, ignore_errors=True)
