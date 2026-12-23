#!/usr/bin/env python3
"""THE BLIND GUARD COVERS THE WHOLE ADD-ON BREAK (20261223050020), proved on a disposable PostgreSQL.

Installs fn_publish_tournament_blind_level exactly as production held it on 2026-12-23, shows a level
published in the first seconds of a 90 second break, runs the candidate migration itself, and proves when a
level is refused and when it is published. No production connection is made.
"""
import json, os, pathlib, shutil, subprocess, tempfile

P = pathlib.Path
ROOT = P(__file__).resolve().parents[2]
CANDIDATE = ROOT / 'supabase/migrations/20261223050020_the_blind_guard_covers_the_whole_add_on_break.sql'
LIVE = ROOT / 'scripts/ci/fixtures/add-on-break/fn_publish_tournament_blind_level.live-20261223.sql'
if os.environ.get('PG_BIN'):
    PG = P(os.environ['PG_BIN'])
else:
    homes = [P('/usr/lib/postgresql/17/bin'), P('/opt/homebrew/opt/postgresql@17/bin'),
             *sorted(P('/usr/lib/postgresql').glob('*/bin'), reverse=True)]
    PG = next((p for p in homes if (p / 'initdb').is_file()), None)
    if PG is None:
        raise SystemExit('PostgreSQL server binaries unavailable; provide PG_BIN')
w = P(tempfile.mkdtemp(prefix='ag-', dir='/tmp'))
env = {'PATH': f'{PG}:/usr/bin:/bin', 'LC_ALL': 'C', 'LANG': 'C'}
T, G = '00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002'
passed = 0


def run(sql, ok=True):
    r = subprocess.run([str(PG / 'psql'), '-h', str(w), '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-t', '-A',
                        '-v', 'ON_ERROR_STOP=1', '-f', '-'], input=sql, capture_output=True, text=True, env=env)
    assert (r.returncode == 0) is ok, r.stderr
    return r.stdout.strip() if ok else r.stderr


def check(name, got, want):
    global passed
    assert got == want, f'{name}: got {got!r}, wanted {want!r}'
    passed += 1
    print(f'ok - {name}')


def level(started, ends, early=False):
    """Publishes level 2 with a window from `started` to `ends` seconds from now; rolled back."""
    at = lambda s: 'NULL' if s is None else f"clock_timestamp() + interval '{s} seconds'"
    out = run(f"""BEGIN;
      UPDATE tournaments SET addon_period_triggered={'true' if ends is not None else 'false'}, addon_from_start={str(early).lower()},
        addon_period_started_at={at(started)}, addon_period_ends_at={at(ends)};
      SET LOCAL app.smarter_data_actor='tournament-manager';
      SET LOCAL app.smarter_tournament_id='{T}';
      SET LOCAL app.smarter_tournament_lease_generation='{G}';
      SELECT fn_publish_tournament_blind_level('{T}','{G}',1,2,100,200,0);
      ROLLBACK;""")
    r = json.loads(out)
    return 'published' if r['ok'] else r['reason']


try:
    subprocess.run([str(PG / 'initdb'), '-D', str(w / 'd'), '-U', 'postgres', '-A', 'trust', '--no-locale', '-E', 'UTF8'],
                   check=True, capture_output=True, env=env)
    subprocess.run([str(PG / 'pg_ctl'), '-D', str(w / 'd'), '-o', f"-k {w} -c listen_addresses=''", '-l', str(w / 'log'), '-w', 'start'],
                   check=True, capture_output=True, env=env)
    run(f"""
      CREATE TABLE tournaments (id uuid PRIMARY KEY, status text, on_break boolean, add_on_available boolean,
        addon_period_triggered boolean, prize_pool_finalized boolean, addon_from_start boolean,
        addon_period_started_at timestamptz, addon_period_ends_at timestamptz, addon_break_minutes integer,
        current_level integer, level_started_at timestamptz, blind_level_state jsonb);
      CREATE TABLE tables (id uuid, tournament_id uuid, is_deleted boolean, status text, small_blind numeric, big_blind numeric,
        ante numeric, stakes text);
      CREATE TABLE engine_tournament_leases (tournament_id uuid, protocol_version integer, lease_generation uuid, heartbeat_at timestamptz);
      CREATE FUNCTION fn_ca_lock_settlement_lane_for_tournament(uuid, uuid) RETURNS void LANGUAGE sql AS 'SELECT';
      CREATE FUNCTION fn_platform_frozen() RETURNS boolean LANGUAGE sql AS 'SELECT false';
      INSERT INTO tournaments VALUES ('{T}','RUNNING',false,true,false,false,false,NULL,NULL,1,1,now(),NULL);
      INSERT INTO tables VALUES (gen_random_uuid(),'{T}',false,'running',50,100,0,'50/100');
      INSERT INTO engine_tournament_leases VALUES ('{T}',2,'{G}',now() + interval '1 hour');
    """)
    run(LIVE.read_text())
    run('REVOKE ALL ON FUNCTION fn_publish_tournament_blind_level(uuid,uuid,integer,integer,numeric,numeric,numeric) FROM PUBLIC')
    check('before: a level is published 10 seconds into a 90 second break', level(-10, 80), 'published')
    grants = "SELECT concat_ws('|', proowner, proacl, prosecdef, provolatile, proconfig) FROM pg_proc WHERE proname='fn_publish_tournament_blind_level'"
    before = run(grants)
    run(CANDIDATE.read_text())
    check('owner, grants and settings are unchanged', run(grants), before)
    check('10 seconds into a 90 second break is refused', level(-10, 80), 'paused')
    check('the end of a 90 second break is refused', level(-85, 5), 'paused')
    check('a 60 second break is refused', level(-10, 50), 'paused')
    check('after the break a level is published', level(-91, -1), 'published')
    check('with no add-on window a level is published', level(None, None), 'published')
    check('an early offer still lets levels run before its last minute', level(-600, 600, early=True), 'published')
    check('the last minute of an early offer is refused', level(-600, 30, early=True), 'paused')
    run(CANDIDATE.read_text())
    check('installing twice changes nothing', level(-10, 80), 'paused')
    print(f'add-on break guard: {passed} named checks passed')
finally:
    subprocess.run([str(PG / 'pg_ctl'), '-D', str(w / 'd'), '-m', 'immediate', 'stop'], capture_output=True, env=env)
    shutil.rmtree(w, ignore_errors=True)
