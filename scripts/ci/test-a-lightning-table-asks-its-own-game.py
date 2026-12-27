#!/usr/bin/env python3
"""Native PostgreSQL proof: fn_lightning_pool_prefers_another_table gives the
same answers as its December 1 body and counts chairs only at its own game's
tables.

Both bodies run over the same 300 random tables of 40 games (every mode,
status, lifecycle, ties in seats and age). The stand-in for
fn_cash_game_open_seats writes down each table it is asked about, which is what
made the old form slow.

Usage: PG_BIN=/usr/lib/postgresql/17/bin python3 scripts/ci/test-a-lightning-table-asks-its-own-game.py
"""
import os
import re
import shutil
import subprocess
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
PG = Path(os.environ.get('PG_BIN') or next(p for p in ('/usr/lib/postgresql/17/bin', '/usr/lib/postgresql/16/bin') if Path(p).exists()))
NAME = 'fn_lightning_pool_prefers_another_table'
NEW = next((ROOT / 'supabase/migrations').glob('*_a_lightning_table_asks_its_own_game_which_table_is_fuller.sql'))
OLD = next((ROOT / 'supabase/migrations').glob('20261201153659_*.sql'))
FIXTURE = """
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE TABLE cash_games(id uuid PRIMARY KEY, cluster_mode text);
CREATE TABLE tables(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), cluster_id uuid, created_at timestamptz, status text, lifecycle text,
  is_deleted boolean, tournament_id uuid, max_players integer);
CREATE INDEX ON tables(cluster_id) WHERE lifecycle <> 'closed';
CREATE TABLE table_seats(table_id uuid, left_at timestamptz); CREATE INDEX ON table_seats(table_id) WHERE left_at IS NULL;
CREATE SEQUENCE asked;
CREATE FUNCTION fn_cash_game_open_seats(p uuid) RETURNS integer LANGUAGE plpgsql STABLE AS $$ BEGIN PERFORM nextval('public.asked');
 RETURN greatest(0,(SELECT max_players FROM public.tables WHERE id=p)-(SELECT count(*) FROM public.table_seats WHERE table_id=p AND left_at IS NULL)); END $$;
SELECT setseed(0.26);
INSERT INTO cash_games SELECT gen_random_uuid(), (ARRAY['lightning','lightning','must_move','pending_on'])[1+n%4] FROM generate_series(1,40) n;
INSERT INTO tables(cluster_id,created_at,status,lifecycle,is_deleted,tournament_id,max_players)
SELECT CASE WHEN random()<0.95 THEN (SELECT id FROM cash_games ORDER BY md5(id::text||n) LIMIT 1) END,
  timestamptz '2026-12-26'+make_interval(mins=>(random()*5)::int), (ARRAY['waiting','running','active','closed'])[1+(random()*3)::int],
  (ARRAY['live','live','opening','breaking','closed',NULL])[1+(random()*5)::int], (ARRAY[false,false,NULL,true])[1+(random()*3)::int],
  CASE WHEN random()<0.05 THEN gen_random_uuid() END, 3+(random()*2)::int FROM generate_series(1,300) n;
INSERT INTO table_seats SELECT t.id, CASE WHEN random()<0.2 THEN now() END FROM tables t, generate_series(1,5) k WHERE random()<0.5;
ANALYZE;
"""
passed = 0


def check(ok, what):
    global passed
    print(('PASS ' if ok else 'FAIL ') + what)
    if not ok:
        raise SystemExit(1)
    passed += 1


work = Path(tempfile.mkdtemp(prefix='own-game-'))
root = os.geteuid() == 0
if root:
    shutil.chown(work, 'postgres')
owner = ['runuser', '-u', 'postgres', '--'] if root else []


def run(*cmd):
    subprocess.run([*owner, *map(str, cmd)], check=True, capture_output=True, text=True, cwd='/')


def q(sql):
    p = subprocess.run([*owner, str(PG / 'psql'), '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', str(work), '-U', 'postgres', '-d', 'postgres'],
                       input=sql, capture_output=True, text=True, cwd='/')
    if p.returncode:
        raise SystemExit(p.stderr)
    return p.stdout.strip()


try:
    run(PG / 'initdb', '-D', work / 'data', '-U', 'postgres', '-A', 'trust', '--no-sync')
    run(PG / 'pg_ctl', '-D', work / 'data', '-w', '-l', work / 'log', '-o', f"-c listen_addresses='' -k {work} -c fsync=off", 'start')
    q(FIXTURE)
    text = OLD.read_text()
    start = text.index(f'CREATE FUNCTION public.{NAME}(')
    body = text[start:text.index('$function$;', start) + len('$function$;')]
    q(body)
    q(body.replace(f'public.{NAME}(', 'public.old_form(', 1))
    q(NEW.read_text())
    q(NEW.read_text())
    check(True, 'the migration installs over the December 1 function, and again')
    same = q(f'SELECT count(*)||\'|\'||count(*) FILTER (WHERE public.old_form(id) IS DISTINCT FROM public.{NAME}(id))||\'|\'||count(*) FILTER (WHERE public.{NAME}(id)) FROM tables')
    total, differ, true = map(int, same.split('|'))
    check(total == 300 and differ == 0 and 20 < true < 280, f'300 tables: no answer differs, {true} prefer another table')
    check(q(f"SELECT public.{NAME}(gen_random_uuid())") == 'f', 'a table nobody knows prefers nothing')
    siblings = int(q("SELECT max(n) FROM (SELECT count(*) n FROM tables WHERE lifecycle IN ('live','opening') GROUP BY cluster_id) x"))
    most = int(q(f"""CREATE TABLE asks(n bigint); DO $$ DECLARE x uuid; a bigint; BEGIN FOR x IN SELECT id FROM tables LOOP
 a:=nextval('asked'); PERFORM public.{NAME}(x); INSERT INTO asks VALUES(nextval('asked')-a-1); END LOOP; END $$; SELECT max(n) FROM asks"""))
    check(most <= siblings, f'free chairs are counted at {most} tables at most, never more than the game has open ({siblings})')
    check(q(f"SELECT has_function_privilege('anon','public.{NAME}(uuid)','EXECUTE') OR has_function_privilege('authenticated','public.{NAME}(uuid)','EXECUTE')") == 'f'
          and q(f"SELECT has_function_privilege('service_role','public.{NAME}(uuid)','EXECUTE')") == 't', 'private to the engine')
    print(f'{passed} passed')
finally:
    subprocess.run([*owner, str(PG / 'pg_ctl'), '-D', str(work / 'data'), '-m', 'immediate', 'stop'], capture_output=True, cwd='/')
    shutil.rmtree(work, ignore_errors=True)
