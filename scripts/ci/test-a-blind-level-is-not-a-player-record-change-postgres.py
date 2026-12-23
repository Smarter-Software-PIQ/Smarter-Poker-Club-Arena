#!/usr/bin/env python3
"""A BLIND LEVEL IS NOT A PLAYER RECORD CHANGE (20261223025218), proved on a disposable PostgreSQL.

Installs fn_publish_member_record_context exactly as production held it on 2026-12-23, shows a level
change publishing every seated player, runs the candidate migration itself, and proves which table
changes still publish. No production connection is made.
"""
import os, pathlib, shutil, subprocess, tempfile

P = pathlib.Path
ROOT = P(__file__).resolve().parents[2]
CANDIDATE = ROOT / 'supabase/migrations/20261223025218_a_blind_level_is_not_a_player_record_change.sql'
LIVE = ROOT / 'scripts/ci/fixtures/blind-level-record/fn_publish_member_record_context.live-20261223.sql'
if os.environ.get('PG_BIN'):
    PG = P(os.environ['PG_BIN'])
else:
    homes = [P('/usr/lib/postgresql/17/bin'), P('/opt/homebrew/opt/postgresql@17/bin'),
             *sorted(P('/usr/lib/postgresql').glob('*/bin'), reverse=True)]
    PG = next((p for p in homes if (p / 'initdb').is_file()), None)
    if PG is None:
        raise SystemExit('PostgreSQL server binaries unavailable; provide PG_BIN')
w = P(tempfile.mkdtemp(prefix='bl-', dir='/tmp'))
env = {'PATH': f'{PG}:/usr/bin:/bin', 'LC_ALL': 'C', 'LANG': 'C'}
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


def published(change):
    """How many players a table or club change publishes; the change is rolled back."""
    return int(run(f'BEGIN; {change}; SELECT count(*) FROM sent; ROLLBACK;'))


LEVEL = "UPDATE tables SET small_blind=200, big_blind=400, ante=400, stakes='200/400' WHERE tournament_id IS NOT NULL"
CASH = "UPDATE tables SET stakes='2/5' WHERE tournament_id IS NULL"
try:
    subprocess.run([str(PG / 'initdb'), '-D', str(w / 'd'), '-U', 'postgres', '-A', 'trust', '--no-locale', '-E', 'UTF8'],
                   check=True, capture_output=True, env=env)
    subprocess.run([str(PG / 'pg_ctl'), '-D', str(w / 'd'), '-o', f"-k {w} -c listen_addresses=''", '-l', str(w / 'log'), '-w', 'start'],
                   check=True, capture_output=True, env=env)
    run("""
      CREATE TABLE clubs (id uuid PRIMARY KEY, name text);
      CREATE TABLE club_members (club_id uuid, user_id uuid);
      CREATE TABLE tables (id uuid PRIMARY KEY, club_id uuid, name text, status text, stakes text, small_blind numeric,
        big_blind numeric, ante numeric, tournament_id uuid, is_deleted boolean DEFAULT false);
      CREATE TABLE table_seats (table_id uuid, user_id uuid, left_at timestamptz);
      CREATE TABLE sent (user_id uuid);
      CREATE FUNCTION fn_publish_member_record_user(uuid) RETURNS void LANGUAGE sql AS 'INSERT INTO sent VALUES ($1)';
    """)
    run(LIVE.read_text())
    run("""
      REVOKE ALL ON FUNCTION fn_publish_member_record_context() FROM PUBLIC;
      CREATE TRIGGER member_record_club AFTER UPDATE OF name ON clubs FOR EACH ROW EXECUTE FUNCTION fn_publish_member_record_context();
      CREATE TRIGGER member_record_table AFTER UPDATE OF status, club_id, name, stakes, tournament_id, is_deleted ON tables
        FOR EACH ROW EXECUTE FUNCTION fn_publish_member_record_context();
      INSERT INTO clubs VALUES (gen_random_uuid(), 'One');
      INSERT INTO tables SELECT gen_random_uuid(), (SELECT id FROM clubs), 'Event ' || g, 'running', '100/200', 100, 200, 200,
        '00000000-0000-4000-8000-000000000001' FROM generate_series(1, 5) g;
      INSERT INTO tables SELECT gen_random_uuid(), (SELECT id FROM clubs), 'Cash', 'running', '1/2', 1, 2, 0, NULL;
      INSERT INTO table_seats SELECT t.id, gen_random_uuid(), NULL FROM tables t, generate_series(1, 6);
      INSERT INTO club_members SELECT (SELECT id FROM clubs), user_id FROM table_seats;
    """)
    check('before: a level change publishes every seated player', published(LEVEL), 30)
    grants = "SELECT concat_ws('|', proowner, proacl, prosecdef, provolatile, proconfig) FROM pg_proc WHERE proname='fn_publish_member_record_context'"
    before = run(grants)
    run(CANDIDATE.read_text())
    check('owner, grants and settings are unchanged', run(grants), before)
    check('a level change publishes nobody', published(LEVEL), 0)
    for column, value in (('status', "'closed'"), ('name', "'Renamed'"), ('club_id', 'gen_random_uuid()'),
                          ('is_deleted', 'true'), ('tournament_id', 'NULL')):
        check(f'an event table still publishes its {column}',
              published(f'UPDATE tables SET {column}={value} WHERE tournament_id IS NOT NULL'), 30)
    check('a closing table that also changed level publishes once per player',
          published("UPDATE tables SET stakes='200/400', status='closed' WHERE tournament_id IS NOT NULL"), 30)
    check('a cash table still publishes its stakes', published(CASH), 6)
    check('a club rename still publishes its members', published("UPDATE clubs SET name='Two'"), 36)
    run(CANDIDATE.read_text())
    check('installing twice changes nothing', published(LEVEL), 0)
    run("CREATE OR REPLACE FUNCTION fn_publish_member_record_context() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN RETURN NULL; END'")
    check('another version of the function is refused', 'not the version' in run(CANDIDATE.read_text(), ok=False), True)
    print(f'blind level record: {passed} named checks passed')
finally:
    subprocess.run([str(PG / 'pg_ctl'), '-D', str(w / 'd'), '-m', 'immediate', 'stop'], capture_output=True, env=env)
    shutil.rmtree(w, ignore_errors=True)
