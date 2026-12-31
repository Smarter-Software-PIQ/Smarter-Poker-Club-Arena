"""Execute migration 20261231073048 on disposable PostgreSQL.

The VPIP and PFR boards asked who is listed once per member per day. Production's
own body (checked by md5 in the migration) runs first and must do that here too,
so the proof cannot pass where the fault could not happen. Afterwards the rule is
asked once per player and every board, page and reader gets the same answer.
"""
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[2]
PG = Path(os.environ.get('PG_BIN', '/usr/lib/postgresql/17/bin'))
MIGRATION = next((ROOT / 'supabase/migrations').glob('20261231073048_*.sql')).read_text()
BEFORE = (ROOT / 'scripts/ci/fixtures/preflop-board-predecessor.sql').read_text()
SIGNATURE = 'public.fn_ca_club_preflop_board(uuid,text,text,integer,integer,integer,uuid)'
PLAYERS, DAYS = 60, 30

cluster = Path(tempfile.mkdtemp(prefix='pb-'))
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


def board(metric, period, limit, offset, player='NULL', club='club'):
    return (f"public.fn_ca_club_preflop_board(md5('{club}')::uuid,'{metric}','{period}',0,{limit},{offset},{player})")


BOARDS = [board(m, p, n, o) for m in ('vpip', 'pfr') for p in ('weekly', 'monthly', 'all_time')
          for n, o in ((200, 0), (10, 0), (10, 10))]
BOARDS += [board('vpip', 'monthly', 10, 0, f"md5('p{n}')::uuid") for n in (2, 7, 14, 999)]
BOARDS += [board('vpip', 'monthly', 10, 0, club='closed')]


def answers():
    return [psql(f'SELECT b::text FROM {b} b;').stdout for b in BOARDS]


def asked():
    return int(psql("SELECT setval('public.asked', 1, false) \\g /dev/null\n"
                    f"SELECT count(*) FROM {board('vpip', 'all_time', 200, 0)} \\g /dev/null\n"
                    'SELECT CASE WHEN is_called THEN last_value ELSE 0 END FROM public.asked;').stdout)


def check(name, got, want=True):
    assert got == want, f'{name}: got {got}, want {want}'
    print(f'ok - {name}')


try:
    run(owner + [PG / 'initdb', '-D', cluster / 'd', '-U', 'postgres',
                 '--auth-local=trust', '--auth-host=reject', '--no-locale', '-E', 'UTF8'])
    run(owner + [PG / 'pg_ctl', '-D', cluster / 'd', '-l', cluster / 'log', '-o',
                 f"-k {socket} -c listen_addresses=''", '-w', 'start'])
    started = True
    # Every seventh player is unlisted; player 14 is one of them. Player 59 has a
    # day whose counts cannot be right and player 60 has too few hands.
    psql(f"""CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE SEQUENCE public.asked;
CREATE TABLE public.unlisted(id uuid PRIMARY KEY);
CREATE FUNCTION public.fn_ca_listed_player(p_id uuid) RETURNS boolean LANGUAGE plpgsql STABLE AS $$
BEGIN PERFORM nextval('public.asked'); RETURN NOT EXISTS (SELECT 1 FROM public.unlisted u WHERE u.id = p_id); END $$;
CREATE FUNCTION public.fn_can_read_club_leaderboard(uuid) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT $1 <> md5('closed')::uuid $$;
CREATE FUNCTION public.fn_leaderboard_period_window(p text, o integer) RETURNS TABLE(start_date date, end_date date) LANGUAGE sql STABLE AS $$
 SELECT CASE p WHEN 'weekly' THEN date '2026-12-24' WHEN 'monthly' THEN date '2026-12-10' ELSE date '1970-01-01' END, date '2026-12-31' $$;
CREATE FUNCTION public.fn_ca_launch_accounting_cutoff(text, uuid) RETURNS timestamptz LANGUAGE sql STABLE AS $$ SELECT timestamptz '2026-10-01' $$;
CREATE TABLE public.ca_stats_member_record_daily_facts(club_id uuid, user_id uuid, played_on date, hands bigint,
  vpip_hands bigint, pfr_hands bigint, accounting_cutoff timestamptz);
INSERT INTO public.ca_stats_member_record_daily_facts
 SELECT md5(c)::uuid, md5('p'||p)::uuid, date '2026-12-01' + d, CASE WHEN p = 60 THEN 0 ELSE 20 + p % 4 END,
        5 + p % 9, CASE WHEN p = 59 AND d = 25 THEN 19 ELSE p % 5 END, k
   FROM unnest(ARRAY['club','closed','other']) c, generate_series(1,{PLAYERS}) p, generate_series(0,{DAYS - 1}) d,
        unnest(ARRAY['2026-10-01'::timestamptz, NULL]) k;
INSERT INTO public.unlisted SELECT md5('p'||p)::uuid FROM generate_series(7,{PLAYERS},7) p;
ANALYZE;""")
    psql(BEFORE + f'REVOKE ALL ON FUNCTION {SIGNATURE} FROM PUBLIC;'
                  f'GRANT EXECUTE ON FUNCTION {SIGNATURE} TO authenticated, service_role;')
    before = answers()
    check('the body it replaces asks once per member per day', asked() >= PLAYERS * DAYS)
    check('the boards have ranks to compare', len(before[0].splitlines()) == 50 and before[-1] == '')

    psql(MIGRATION)
    check('every metric, period, page, player and refusal answers as before', answers() == before)
    check('a board asks at most once per player', asked() <= PLAYERS)
    check('members and the service role may read it, signed-out callers may not',
          psql(f"SELECT string_agg(has_function_privilege(r,'{SIGNATURE}','EXECUTE')::text,',' ORDER BY r)"
               " FROM unnest(ARRAY['anon','authenticated','service_role']) r;").stdout.strip(), 'false,true,true')
    again = psql(MIGRATION, check=False)
    check('a second run refuses', 'PREFLOP_BOARD_PREIMAGE_MISMATCH' in again.stderr)
finally:
    if started:
        run(owner + [PG / 'pg_ctl', '-D', cluster / 'd', '-m', 'immediate', 'stop'], check=False)
    shutil.rmtree(cluster, ignore_errors=True)
