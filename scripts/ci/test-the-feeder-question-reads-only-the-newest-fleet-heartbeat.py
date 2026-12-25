"""Isolated PostgreSQL regression: the feeder question reads one fleet heartbeat.

Migration 20261225011619. fn_cash_hourly_feeder_admissible filtered the fleet
heartbeats on clock_timestamp() under its LIMIT, so with no recent beat (every
engine break) it read the whole table once per game and the first cash pass
after the break was cancelled at 8 seconds.

Loads the exact live function, proves the full read, applies the migration,
proves the read is constant and that every answer is unchanged. Empty throwaway
cluster on a Unix socket; no production connection.
"""
import json
import os
import pathlib
import re
import shutil
import subprocess
import tempfile

ROOT = pathlib.Path(__file__).resolve().parents[2]
NAME = 'fn_cash_hourly_feeder_admissible'
# The live function is this definition plus the one edit the later file makes to it.
DEFINED = ROOT / 'supabase/migrations/20261207060332_the_ruled_half_games_always_run.sql'
EDITED = ROOT / 'supabase/migrations/20261218142726_lightning_prime_time_reaches_its_crowd.sql'
MIGRATION = ROOT / 'supabase/migrations/20261225011619_the_feeder_question_reads_only_the_newest_fleet_heartbeat.sql'
LIVE_MD5 = '858fff160e1a82dc1a95b1d3998dbff1'
BEATS = 40000
pg = pathlib.Path(os.environ.get('PG_BIN', '/usr/lib/postgresql/17/bin'))
env = {k: v for k, v in os.environ.items() if not k.startswith('PG')}
env['LC_ALL'] = 'C'
as_owner = ['runuser', '-u', 'postgres', '--'] if os.geteuid() == 0 else []
cluster = pathlib.Path(tempfile.mkdtemp(prefix='feeder-beat-'))
sock = cluster / 'socket'
sock.mkdir(mode=0o700)
if as_owner:
    shutil.chown(cluster, 'postgres')
    shutil.chown(sock, 'postgres')
PORT = '55847'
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


def one(pattern, source, what):
    found = [m.group(0) for m in re.finditer(pattern, source, re.S | re.M)]
    if len(found) != 1:
        raise AssertionError(f'expected one {what}, found {len(found)}')
    return found[0]


def live_function():
    define = one(r'^CREATE OR REPLACE FUNCTION public\.%s\(.*?^AS (\$\w*\$).*?\1;' % NAME, DEFINED.read_text(), 'definition')
    blocks = re.findall(r'^DO \$(\w+)\$(.*?)\$\1\$;', EDITED.read_text(), re.S | re.M)
    edits = [f'DO ${tag}${body}${tag}$;' for tag, body in blocks if NAME in body and 'EXECUTE replace(' in body]
    if len(edits) != 1:
        raise AssertionError(f'expected one edit, found {len(edits)}')
    grants = (f'REVOKE ALL ON FUNCTION public.{NAME}(uuid) FROM PUBLIC, anon, authenticated;'
              f'GRANT EXECUTE ON FUNCTION public.{NAME}(uuid) TO service_role;')
    return '\n'.join([define, grants, edits[0]])


GAME = 'aaaaaaaa-0000-4000-8000-000000000001'
OTHER = 'aaaaaaaa-0000-4000-8000-000000000002'
# The function under test is real; what it calls answers from small tables here.
SCHEMA = """
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE TABLE public.ca_horse_fleet_heartbeat(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  beat_at timestamptz NOT NULL DEFAULT now(), detail jsonb);
CREATE INDEX ca_horse_fleet_heartbeat_beat_at_idx ON public.ca_horse_fleet_heartbeat (beat_at DESC);
CREATE TABLE public.cash_games(id uuid PRIMARY KEY, enabled boolean, club_id uuid, union_id uuid);
CREATE TABLE public.tables(id uuid PRIMARY KEY, cluster_id uuid, role text, lifecycle text, status text,
  is_deleted boolean, tournament_id uuid, is_spins boolean);
CREATE TABLE public.table_seats(table_id uuid, left_at timestamptz);
CREATE TABLE public.cash_hourly_table_pacing(scope text, next_open_at timestamptz);
CREATE TABLE public.cash_game_waitlist(game_id uuid, user_id uuid, status text);
CREATE TABLE public.profiles(id uuid PRIMARY KEY, is_horse boolean);
CREATE TABLE public.room_stub(used integer, cap integer);
CREATE TABLE public.plan_stub(table_id uuid, game_id uuid, occupied boolean, n bigint, budget bigint, yields boolean,
  deep boolean, played bigint, last_played numeric, ordinal bigint, settled boolean);
CREATE FUNCTION public.fn_cash_hourly_table_enabled() RETURNS boolean LANGUAGE sql STABLE AS 'SELECT true';
CREATE FUNCTION public.fn_ca_lightning_pool_needs_ring(uuid, uuid DEFAULT NULL) RETURNS boolean LANGUAGE sql STABLE AS 'SELECT false';
CREATE FUNCTION public.fn_cash_hourly_table_capacity_census() RETURNS TABLE(table_id uuid) LANGUAGE sql STABLE
  AS 'SELECT gen_random_uuid() FROM public.room_stub r, generate_series(1, r.used)';
CREATE FUNCTION public.fn_cash_hourly_table_census() RETURNS TABLE(table_id uuid) LANGUAGE sql STABLE
  AS 'SELECT p.table_id FROM public.plan_stub p WHERE p.occupied';
CREATE FUNCTION public.fn_cash_hourly_table_range() RETURNS TABLE(table_cap integer) LANGUAGE sql STABLE
  AS 'SELECT cap FROM public.room_stub';
CREATE FUNCTION public.fn_cash_hourly_slot_plan() RETURNS SETOF public.plan_stub LANGUAGE sql STABLE
  AS 'SELECT * FROM public.plan_stub';
CREATE FUNCTION public.fn_cash_game_popularity_ranked() RETURNS TABLE(game_id uuid, human_tables_7d bigint,
  human_tables_30d bigint, last_human_at timestamptz) LANGUAGE sql STABLE
  AS $$SELECT id, 5::bigint, 5::bigint, now() FROM public.cash_games$$;
CREATE FUNCTION public.fn_cash_hourly_ruled_games() RETURNS TABLE(game_id uuid) LANGUAGE sql STABLE
  AS 'SELECT NULL::uuid WHERE false';
"""


def pages():
    """Shared pages one question touches, everything it calls included."""
    plan = json.loads(run(f"EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) SELECT public.{NAME}('{GAME}')"))
    node = plan[0]['Plan']
    return node['Shared Hit Blocks'] + node['Shared Read Blocks']


OWED = {'variety_owed_games': [OTHER], 'owed_starts_admitted_only': 'true'}
NOTHING_OWED = {'variety_owed_games': [], 'owed_starts_admitted_only': 'true'}
OLD_ENGINE = {'variety_owed_games': []}
# Its owed game takes the last slot, and it has no ranked way in: fresh says no, stale says yes.
OWED_OLD_ENGINE = {'variety_owed_games': [OTHER]}
# (name, seconds since the newest beat or None for no beat at all, its detail, used, cap)
CASES = [
    ('fresh, nothing owed, room', 5, NOTHING_OWED, 3, 4),
    ('fresh, one owed takes the room', 5, OWED_OLD_ENGINE, 3, 4),
    ('stale, one owed is not read', 600, OWED_OLD_ENGINE, 3, 4),
    ('no beat at all, room', None, None, 3, 4),
    ('fresh ranked engine, full, outranks the worst table', 5, NOTHING_OWED, 4, 4),
    ('stale ranked engine, full', 600, NOTHING_OWED, 4, 4),
    ('fresh ranked engine, one owed, full', 5, OWED, 4, 4),
    ('fresh older engine, full', 5, OLD_ENGINE, 4, 4),
    ('80 seconds is fresh', 80, OWED_OLD_ENGINE, 3, 4),
    ('95 seconds is stale', 95, OWED_OLD_ENGINE, 3, 4),
]


def answers():
    out = {}
    for name, age, detail, used, cap in CASES:
        run('TRUNCATE public.ca_horse_fleet_heartbeat, public.room_stub;'
            f'INSERT INTO public.room_stub VALUES ({used},{cap});'
            + ('' if age is None else
               "INSERT INTO public.ca_horse_fleet_heartbeat(beat_at,detail) VALUES "
               f"(now() - interval '{age} seconds', '{json.dumps(detail)}'),"
               # An older beat that says the opposite must never be the one read.
               f"(now() - interval '{age + 30} seconds', '{json.dumps(OLD_ENGINE if detail != OLD_ENGINE else NOTHING_OWED)}');"))
        out[name] = run(f"SELECT public.{NAME}('{GAME}')")
    return out


def history(newest_age):
    run('TRUNCATE public.ca_horse_fleet_heartbeat;'
        "INSERT INTO public.ca_horse_fleet_heartbeat(beat_at,detail) "
        f"SELECT now() - interval '{newest_age} seconds' - g * interval '30 seconds', "
        # A production beat is about 1.3 kB, six to a page.
        "jsonb_build_object('variety_owed_games', '[]'::jsonb, 'pad', repeat('x', 1200)) "
        f"FROM generate_series(0,{BEATS - 1}) g;"
        'ANALYZE public.ca_horse_fleet_heartbeat;')


try:
    command(as_owner + [pg / 'initdb', '-D', cluster / 'data', '-U', 'postgres', '--auth=trust', '--no-sync'])
    command(as_owner + [pg / 'pg_ctl', '-D', cluster / 'data', '-l', cluster / 'log', '-w', '-o',
                        f"-c listen_addresses='' -c unix_socket_directories={sock} -p {PORT} -c fsync=off", 'start'])
    run(SCHEMA)
    run(f"INSERT INTO public.cash_games VALUES ('{GAME}',true,'{GAME}',NULL),('{OTHER}',true,'{GAME}',NULL);"
        # The worst settled table is its game's third: this game's first outranks it.
        f"INSERT INTO public.plan_stub VALUES (gen_random_uuid(),'{OTHER}',true,9,4,false,true,5,0,3,true);")
    run(live_function())
    check('the fixture is the exact live function',
          run(f"SELECT md5(prosrc) FROM pg_proc WHERE oid='public.{NAME}(uuid)'::regprocedure") == LIVE_MD5)

    before = answers()
    check('the cases tell a fresh beat from a stale one',
          before['80 seconds is fresh'] == 'f' and before['95 seconds is stale'] == 't'
          and before['fresh ranked engine, full, outranks the worst table'] == 't'
          and before['stale ranked engine, full'] == 'f', before)
    history(5)
    fresh_before = pages()
    history(600)
    stale_before = pages()
    check('before: with no recent beat the whole history is read', stale_before - fresh_before > BEATS / 10,
          (fresh_before, stale_before))

    run(MIGRATION.read_text())
    history(5)
    fresh_after = pages()
    history(600)
    stale_after = pages()
    check('after: no recent beat costs what a recent one does', stale_after <= fresh_after + 20,
          (fresh_after, stale_after))
    after = answers()
    check('every answer is unchanged', after == before, (before, after))
    check('only the server role may ask', run(
        f"SELECT has_function_privilege('anon','public.{NAME}(uuid)','EXECUTE'),"
        f"has_function_privilege('authenticated','public.{NAME}(uuid)','EXECUTE'),"
        f"has_function_privilege('service_role','public.{NAME}(uuid)','EXECUTE')") == 'f|f|t')
    try:
        run(MIGRATION.read_text())
        refused = ''
    except RuntimeError as error:
        refused = str(error)
    check('a second install changes nothing', 'FEEDER_HEARTBEAT_PREDECESSOR_CHANGED' in refused, refused)

    print(json.dumps({'passed': len(passed), 'checks': passed, 'answers': after,
                      'pages': {'before': {'recent beat': fresh_before, 'no recent beat': stale_before},
                                'after': {'recent beat': fresh_after, 'no recent beat': stale_after}},
                      'beats': BEATS, 'server': run('SHOW server_version')}, indent=2))
finally:
    if (cluster / 'data').exists():
        subprocess.run(list(map(str, as_owner + [pg / 'pg_ctl', '-D', cluster / 'data', '-m', 'immediate', 'stop'])),
                       capture_output=True, env=env)
    shutil.rmtree(cluster, ignore_errors=True)
