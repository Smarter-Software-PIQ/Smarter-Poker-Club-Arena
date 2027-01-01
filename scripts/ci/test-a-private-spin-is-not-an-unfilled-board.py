"""Execute migration 20261231060810 on disposable PostgreSQL.

A private Spin waits for its invited friends and no horse may join it, so it is
not a public board left unfilled. The body it replaces (production's, checked by
md5) counts it, and that is asserted first: the proof cannot pass on a schema
where the fault could not happen. After the migration the private board is
silent until its 160 minute refund is 20 minutes overdue, then counts again, and
public boards count exactly as they did.
"""
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[2]
PG = Path(os.environ.get('PG_BIN', '/usr/lib/postgresql/17/bin'))
MIGRATIONS = ROOT / 'supabase/migrations'
MIGRATION = next(MIGRATIONS.glob('20261231060810_*.sql')).read_text()
BASE = next(MIGRATIONS.glob('20261110233909_*.sql')).read_text()
START = BASE.index('CREATE OR REPLACE FUNCTION public.fn_spin_fill_waits()')
BODY = BASE[START:BASE.index('$function$', BASE.index('$function$', START) + 5)] + '$function$;'

cluster = Path(tempfile.mkdtemp(prefix='ps-'))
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
    return subprocess.run([str(x) for x in args], input=sql, text=True,
                          capture_output=True, check=check, timeout=60, env=env)


def psql(sql, check=True):
    return run([PG / 'psql', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', socket,
                '-U', 'postgres', '-d', 'postgres'], sql, check)


def waits():
    """(human boards, oldest human min, past window, oldest seat min)."""
    row = psql('SELECT human_unfilled_waits, round(human_oldest_wait_seconds/60), '
               'unfilled_past_window, round(unfilled_oldest_wait_seconds/60) '
               'FROM public.fn_spin_fill_waits();').stdout.strip()
    return tuple(int(x) for x in row.split('|'))


def u(n):
    return f'00000000-0000-0000-0000-{n:012}'


PERSON, HORSE = u(1), u(2)


def board(n, player, minutes, private=None):
    """One Spin with one seat taken `minutes` ago."""
    psql(f"""INSERT INTO public.tournaments VALUES
 ('{u(n)}', NULL, NULL, 'spin', 'REGISTERING', NULL, 3, now() - interval '{minutes} minutes' + interval '10 minutes');
INSERT INTO public.tables VALUES ('{u(n + 100)}', '{u(n)}');
INSERT INTO public.table_seats VALUES
 ('{u(n + 100)}', '{player}', NULL, now() - interval '{minutes} minutes', NULL);""")
    if private:
        psql(f"INSERT INTO public.private_seat_first_matches VALUES ('{u(n)}', '{private}');")


def clear():
    psql('TRUNCATE public.tournaments, public.tables, public.table_seats, '
         'public.private_seat_first_matches;')


def check(name, got, want):
    assert got == want, f'{name}: got {got}, want {want}'
    print(f'ok - {name}')


try:
    run(owner + [PG / 'initdb', '-D', cluster / 'd', '-U', 'postgres',
                 '--auth-local=trust', '--auth-host=reject', '--no-locale', '-E', 'UTF8'])
    run(owner + [PG / 'pg_ctl', '-D', cluster / 'd', '-l', cluster / 'log', '-o',
                 f"-k {socket} -c listen_addresses=''", '-w', 'start'])
    started = True
    psql("""CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE TABLE public.tournaments(id uuid PRIMARY KEY, club_id uuid, union_id uuid, variant text,
  status text, started_at timestamptz, max_players int, start_time timestamptz);
CREATE TABLE public.tables(id uuid PRIMARY KEY, tournament_id uuid);
CREATE TABLE public.table_seats(table_id uuid, user_id uuid, horse_id uuid,
  joined_at timestamptz, left_at timestamptz);
CREATE TABLE public.profiles(id uuid PRIMARY KEY, is_horse boolean);
CREATE TABLE public.private_seat_first_matches(tournament_id uuid PRIMARY KEY, status text NOT NULL);
CREATE TABLE public.spin_fill_policy(id boolean PRIMARY KEY, unfilled_timeout_minutes int);
CREATE FUNCTION public.fn_ca_operator_floor_park_holds(uuid, uuid) RETURNS boolean
  LANGUAGE sql STABLE AS 'SELECT false';""")
    psql(f"""INSERT INTO public.spin_fill_policy VALUES (true, 160);
INSERT INTO public.profiles VALUES ('{PERSON}', false), ('{HORSE}', true);""")
    psql(BODY)

    board(11, PERSON, 145, 'open')
    check('the body it replaces pages on a private Spin', waits(), (1, 145, 1, 145))

    psql(MIGRATION)
    # tests/a-fix-is-proved-on-the-body-the-migrations-leave.law.test.ts gives a body to play instead: the newest, or the one before the fix.
    if os.environ.get('PLAY_BODY'):
        psql(Path(os.environ['PLAY_BODY']).read_text())
    check('a private Spin waiting for friends is silent', waits(), (0, 0, 0, 0))
    board(12, PERSON, 9)
    check('a person at a public board counts beside it', waits(), (1, 9, 0, 9))
    board(13, HORSE, 70)
    check('a horse board counts as before', waits(), (1, 9, 1, 70))

    clear()
    board(14, PERSON, 175, 'open')
    check('the refund sweep has its turn', waits(), (0, 0, 0, 0))
    clear()
    board(15, PERSON, 185, 'open')
    check('a private Spin whose refund is overdue counts', waits(), (1, 185, 1, 185))
    clear()
    board(16, PERSON, 30, 'closed')
    check('a closed match still holding a seat counts', waits(), (1, 30, 1, 30))

    grants = psql("""SELECT has_function_privilege('service_role', 'public.fn_spin_fill_waits()', 'execute'),
 has_function_privilege('authenticated', 'public.fn_spin_fill_waits()', 'execute'),
 has_function_privilege('anon', 'public.fn_spin_fill_waits()', 'execute');""").stdout.strip()
    check('only the engine may read it', grants, 't|f|f')

    again = psql(MIGRATION, check=False)
    assert again.returncode and 'SPIN_FILL_WAITS_PREIMAGE_MISMATCH' in again.stderr, again.stderr
    print('ok - a second run refuses')
finally:
    if started:
        run(owner + [PG / 'pg_ctl', '-D', cluster / 'd', '-m', 'immediate', 'stop'], check=False)
    shutil.rmtree(cluster, ignore_errors=True)
