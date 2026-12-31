"""Execute migration 20261231071907 on disposable PostgreSQL.

The monthly standings asked who is listed once per tournament result; on
production that never finished. The body it replaces (production's, checked by
md5) is run first and must ask once per result, so the proof cannot pass where
the fault could not happen. Afterwards the rule is asked from the top of the
table only until the page is full, and every answer is the same as before.
"""
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[2]
PG = Path(os.environ.get('PG_BIN', '/usr/lib/postgresql/17/bin'))
MIGRATION = next((ROOT / 'supabase/migrations').glob('20261231071907_*.sql')).read_text()
BEFORE = (ROOT / 'scripts/ci/fixtures/trivia-standings-predecessor.sql').read_text()
SIGNATURE = 'public.trivia_monthly_championship_standings_v1(text,boolean,integer)'
PLAYERS, NIGHTS, HIDDEN = 120, 20, 12

cluster = Path(tempfile.mkdtemp(prefix='ts-'))
socket = cluster / 's'
socket.mkdir()
owner = ['runuser', '-u', 'postgres', '--'] if os.geteuid() == 0 else []
if owner:
    shutil.chown(cluster, 'postgres')
    shutil.chown(socket, 'postgres')
env = {k: v for k, v in os.environ.items() if not k.startswith('PG')}
env['LC_ALL'] = 'C'
started = False


def run(args, sql=None, check=True):
    done = subprocess.run([str(x) for x in args], input=sql, text=True,
                          capture_output=True, timeout=60, env=env)
    if check and done.returncode:
        raise AssertionError(done.stderr)
    return done


def psql(sql, check=True):
    return run([PG / 'psql', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', socket,
                '-U', 'postgres', '-d', 'postgres'], sql, check)


CALLS = [(month, horses, limit) for month in ("'2026-12'", "'2026-11'", "'2026-10'", "'bad'")
         for horses in ('true', 'false') for limit in (1, 20, 50, 100)]


def answers():
    return [json.loads(psql('SELECT public.trivia_monthly_championship_standings_v1'
                            f'({m},{h},{n});').stdout) for m, h, n in CALLS]


def asked(limit):
    """How often one page of December asks the listing rule."""
    return int(psql("SELECT setval('public.asked', 1, false) \\g /dev/null\n"
                    f"SELECT public.trivia_monthly_championship_standings_v1('2026-12',true,{limit}) \\g /dev/null\n"
                    "SELECT CASE WHEN is_called THEN last_value ELSE 0 END FROM public.asked;").stdout)


def check(name, got, want=True):
    assert got == want, f'{name}: got {got}, want {want}'
    print(f'ok - {name}')


try:
    run(owner + [PG / 'initdb', '-D', cluster / 'd', '-U', 'postgres',
                 '--auth-local=trust', '--auth-host=reject', '--no-locale', '-E', 'UTF8'])
    run(owner + [PG / 'pg_ctl', '-D', cluster / 'd', '-l', cluster / 'log', '-o',
                 f"-k {socket} -c listen_addresses=''", '-w', 'start'])
    started = True
    # Players 1, 11, 21 ... are unlisted, so hidden people stand at the top of the
    # table as well as below it. Many players tie on points.
    psql(f"""CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE SEQUENCE public.asked;
CREATE TABLE public.unlisted(id uuid PRIMARY KEY);
CREATE FUNCTION public.fn_ca_listed_player(p_id uuid) RETURNS boolean LANGUAGE plpgsql STABLE AS $$
BEGIN PERFORM nextval('public.asked'); RETURN NOT EXISTS (SELECT 1 FROM public.unlisted u WHERE u.id = p_id); END $$;
CREATE TABLE public.trivia_tournaments(id uuid PRIMARY KEY, schedule_kind text, lifecycle_state text, scheduled_local_date date);
CREATE TABLE public.trivia_tournament_entrants(id uuid PRIMARY KEY, participant_id uuid);
CREATE TABLE public.trivia_tournament_results(tournament_id uuid, entrant_id uuid, participant_kind text,
  display_name text, final_rank integer, payout integer, correct_total integer);
INSERT INTO public.trivia_tournaments
 SELECT md5('t'||n)::uuid, CASE WHEN n % 9 = 0 THEN 'private' ELSE 'public_nightly' END,
        CASE WHEN n % 7 = 0 THEN 'running' ELSE 'settled' END, date '2026-11-25' + n FROM generate_series(1,{NIGHTS}) n;
INSERT INTO public.trivia_tournament_entrants
 SELECT md5('e'||n||'-'||p)::uuid, md5('p'||p)::uuid FROM generate_series(1,{NIGHTS}) n, generate_series(1,{PLAYERS}) p;
INSERT INTO public.trivia_tournament_results
 SELECT md5('t'||n)::uuid, md5('e'||n||'-'||p)::uuid, CASE WHEN p % 3 = 0 THEN 'horse' ELSE 'human' END,
        'Player '||p||' night '||n, p, CASE WHEN p <= 18 THEN 100 - p ELSE 0 END, p % 5
   FROM generate_series(1,{NIGHTS}) n, generate_series(1,{PLAYERS}) p;
INSERT INTO public.unlisted SELECT md5('p'||p)::uuid FROM generate_series(1,{PLAYERS},10) p;""")
    psql(BEFORE + f'REVOKE ALL ON FUNCTION {SIGNATURE} FROM PUBLIC; GRANT EXECUTE ON FUNCTION {SIGNATURE} TO service_role;')
    results = int(psql("SELECT count(*) FROM public.trivia_tournament_results r JOIN public.trivia_tournaments t"
                       " ON t.id = r.tournament_id WHERE t.schedule_kind='public_nightly' AND t.lifecycle_state='settled'"
                       " AND to_char(t.scheduled_local_date,'YYYY-MM')='2026-12';").stdout)
    before = answers()
    check('the body it replaces asks once per result', asked(20) >= results > PLAYERS)
    check('the page has listed players to rank', len(before[1]['items']), 20)

    psql(MIGRATION)
    check('every month, filter and page size answers as before', answers() == before)
    check('a page of 20 asks only down to its last place', 20 < asked(20) <= 20 + HIDDEN)
    check('a page longer than the table asks once per player', asked(100) <= PLAYERS)
    check('only the service role may read it',
          psql(f"SELECT string_agg(has_function_privilege(r,'{SIGNATURE}','EXECUTE')::text,',' ORDER BY r)"
               " FROM unnest(ARRAY['anon','authenticated','service_role']) r;").stdout.strip(), 'false,false,true')
    again = psql(MIGRATION, check=False)
    check('a second run refuses', 'TRIVIA_STANDINGS_PREIMAGE_MISMATCH' in again.stderr)
finally:
    if started:
        run(owner + [PG / 'pg_ctl', '-D', cluster / 'd', '-m', 'immediate', 'stop'], check=False)
    shutil.rmtree(cluster, ignore_errors=True)
