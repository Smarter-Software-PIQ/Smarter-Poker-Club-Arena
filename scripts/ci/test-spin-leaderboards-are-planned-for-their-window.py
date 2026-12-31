"""Execute migration 20261231082213 on disposable PostgreSQL.

The Spin leaderboards cover seven days, but were planned as if they covered a
third of all history, so every tournament entry ever made was read and the
listing rule was asked about each one. The body it replaces (production's,
checked by md5) is run first and must do exactly that, so the proof cannot pass
where the fault could not happen. Afterwards the rule is asked once per player
inside the window, and every board is the same as before.
"""
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[2]
PG = Path(os.environ.get('PG_BIN', '/usr/lib/postgresql/17/bin'))
MIGRATION = next((ROOT / 'supabase/migrations').glob('20261231082213_*.sql')).read_text()
BEFORE = (ROOT / 'scripts/ci/fixtures/spin-leaderboards-predecessor.sql').read_text()
SIGNATURE = 'public.fn_spin_leaderboards(integer)'
OLD_SPINS, RECENT_SPINS, PLAYERS = 6000, 60, 90

cluster = Path(tempfile.mkdtemp(prefix='sl-'))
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


def boards():
    return [json.loads(psql(f'SELECT public.fn_spin_leaderboards({days});').stdout)
            for days in ('7', '1', '0', 'NULL', '30')]


def asked():
    """How often one seven-day read asks the listing rule."""
    return int(psql("SELECT setval('public.asked', 1, false) \\g /dev/null\n"
                    "SELECT public.fn_spin_leaderboards(7) \\g /dev/null\n"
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
    # Every tenth player is unlisted. Winners, spins played and net results all
    # differ between players, so no board has a tie to settle by chance. The
    # entries are wide and scattered, as production's are: that is what makes
    # reading them all look cheaper than looking up a third of history.
    psql(f"""CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE SEQUENCE public.asked;
CREATE TABLE public.unlisted(id uuid PRIMARY KEY);
CREATE FUNCTION public.fn_ca_listed_player(p_id uuid) RETURNS boolean LANGUAGE plpgsql STABLE AS $$
BEGIN PERFORM nextval('public.asked'); RETURN NOT EXISTS (SELECT 1 FROM public.unlisted u WHERE u.id = p_id); END $$;
CREATE TABLE public.tournaments(id uuid PRIMARY KEY, variant text, status text, ended_at timestamptz,
  spin_multiplier numeric, buy_in_amount numeric);
CREATE TABLE public.tournament_players(tournament_id uuid, user_id uuid, username text, prize numeric,
  filler text DEFAULT repeat('x', 300));
INSERT INTO public.tournaments
 SELECT md5('t'||n)::uuid, CASE WHEN n % 20 = 7 THEN 'mtt' ELSE 'spin' END,
        CASE WHEN n % 20 = 9 THEN 'RUNNING' ELSE 'COMPLETED' END,
        CASE WHEN n <= {RECENT_SPINS} THEN now() - make_interval(mins => 60 + n * 200)
             ELSE now() - make_interval(days => 60, mins => n) END, 2 + n * 0.01, 1
   FROM generate_series(1,{RECENT_SPINS + OLD_SPINS}) n;
INSERT INTO public.tournament_players(tournament_id, user_id, username, prize)
 SELECT md5('t'||n)::uuid, md5('p'||p)::uuid, CASE WHEN p = 5 THEN '' ELSE 'Player '||p END,
        CASE WHEN s = 0 THEN 3 + p * 0.37 + n * 0.0013 ELSE 0 END
   FROM generate_series(1,{RECENT_SPINS + OLD_SPINS}) n CROSS JOIN generate_series(0,2) s
  CROSS JOIN LATERAL (SELECT 1 + (floor(sqrt((n * 7919 + s * 104729) % ({PLAYERS} * {PLAYERS})))::int) AS p) pick
  ORDER BY md5(n || '-' || s);
CREATE INDEX ON public.tournaments(ended_at) WHERE status = 'COMPLETED';
CREATE INDEX ON public.tournament_players(tournament_id);
CREATE VIEW public.tournament_players_public AS SELECT * FROM public.tournament_players;
INSERT INTO public.unlisted SELECT md5('p'||p)::uuid FROM generate_series(1,{PLAYERS},10) p;
ALTER DATABASE postgres SET effective_cache_size = '1MB';
ANALYZE;""")
    psql(BEFORE + f'REVOKE ALL ON FUNCTION {SIGNATURE} FROM PUBLIC;'
                  f'GRANT EXECUTE ON FUNCTION {SIGNATURE} TO authenticated, service_role;')
    entries = int(psql('SELECT count(*) FROM public.tournament_players;').stdout)
    seats, players = map(int, psql(
        "SELECT count(*), count(DISTINCT p.user_id) FROM public.tournaments t"
        " JOIN public.tournament_players p ON p.tournament_id = t.id WHERE t.variant='spin'"
        " AND t.status='COMPLETED' AND t.ended_at >= now() - interval '7 days';").stdout.strip().split('|'))
    # Counts of spins played can tie; which tied names make the ten is chance.
    # Compare that board by its counts and the other two in full.
    plain = lambda b: {**b, 'most_spins': [m['spins'] for m in b['most_spins']]}
    before = [plain(b) for b in boards()]
    check('the body it replaces asks about every entry ever made', asked(), entries)
    check('the week has spins, a hidden player and full boards',
          0 < players < seats < entries and len(before[0]['biggest_hits']) == 10
          and len(before[0]['best_net']) > 0)

    psql(MIGRATION)
    check('every window answers as before', [plain(b) for b in boards()] == before)
    check('the rule is asked once per player in the window', asked(), players)
    check('a signed-out visitor still may not read it',
          psql(f"SELECT string_agg(has_function_privilege(r,'{SIGNATURE}','EXECUTE')::text,',' ORDER BY r)"
               " FROM unnest(ARRAY['anon','authenticated','service_role']) r;").stdout.strip(), 'false,true,true')
    again = psql(MIGRATION, check=False)
    check('a second run refuses', 'SPIN_LEADERBOARDS_PREIMAGE_MISMATCH' in again.stderr)
finally:
    if started:
        run(owner + [PG / 'pg_ctl', '-D', cluster / 'd', '-m', 'immediate', 'stop'], check=False)
    shutil.rmtree(cluster, ignore_errors=True)
