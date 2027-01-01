#!/usr/bin/env python3
"""A UNION PAIR IS TWO PEOPLE (20261223021229), proved on a disposable PostgreSQL.

Installs fn_union_integrity_sweep exactly as production held it on 2026-12-23, shows a person paired
with a Horse, runs the candidate migration itself, and proves that only a pair of two people is
raised or keeps a warning open. No production connection is made.
"""
import json, os, pathlib, shutil, subprocess, tempfile

P = pathlib.Path
ROOT = P(__file__).resolve().parents[2]
CANDIDATE = ROOT / 'supabase/migrations/20261223021229_a_union_pair_is_two_people.sql'
OWN_CLUBS = next((ROOT / 'supabase/migrations').glob('*_the_union_sweep_reads_its_own_clubs.sql'))
LIVE = ROOT / 'scripts/ci/fixtures/union-pair/fn_union_integrity_sweep.live-20261223.sql'
if os.environ.get('PG_BIN'):
    PG = P(os.environ['PG_BIN'])
else:
    homes = [P('/usr/lib/postgresql/17/bin'), P('/opt/homebrew/opt/postgresql@17/bin'),
             *sorted(P('/usr/lib/postgresql').glob('*/bin'), reverse=True)]
    PG = next((p for p in homes if (p / 'initdb').is_file()), None)
    if PG is None:
        raise SystemExit('PostgreSQL server binaries unavailable; provide PG_BIN')
w = P(tempfile.mkdtemp(prefix='up-', dir='/tmp'))
env = {'PATH': f'{PG}:/usr/bin:/bin', 'LC_ALL': 'C', 'LANG': 'C'}
uid = lambda n: f'00000000-0000-4000-8000-{n:012d}'
UNION, OTHER, ANN, BOB, CAL, HORSE, HORSE2 = (uid(n) for n in range(1, 8))
passed = 0


def psql(*args, text=None):
    return subprocess.run([str(PG / 'psql'), '-h', str(w), '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-t', '-A',
                           '-v', 'ON_ERROR_STOP=1', *args], input=text, capture_output=True, text=True, env=env)


def run(sql):
    r = psql('-f', '-', text=sql)
    assert r.returncode == 0, r.stderr
    return r.stdout.strip()


def check(name, got, want):
    global passed
    assert got == want, f'{name}: got {got!r}, wanted {want!r}'
    passed += 1
    print(f'ok - {name}')


def pairs():
    out = json.loads(run(f"BEGIN; SELECT fn_union_integrity_sweep('{UNION}', 24)->'co_seating'; ROLLBACK;"))
    return {(p['player_a'], p['player_b'], p['shared_tables']) for p in out}


def seats(first, count, users, union=UNION, age='1 hour'):
    """The same players at `count` tables of one union."""
    return ''.join(
        f"INSERT INTO tables VALUES ('{uid(t)}', '{union}', NULL);"
        + ''.join(f"INSERT INTO table_seats VALUES ('{uid(t)}', '{u}', now() - interval '{age}');" for u in users)
        for t in range(first, first + count))


try:
    subprocess.run([str(PG / 'initdb'), '-D', str(w / 'd'), '-U', 'postgres', '-A', 'trust', '--no-locale', '-E', 'UTF8'],
                   check=True, capture_output=True, env=env)
    subprocess.run([str(PG / 'pg_ctl'), '-D', str(w / 'd'), '-o', f"-k {w} -c listen_addresses=''", '-l', str(w / 'log'), '-w', 'start'],
                   check=True, capture_output=True, env=env)
    run("""
      CREATE SCHEMA auth;
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS 'SELECT NULL::uuid';
      CREATE FUNCTION fn_caller_is_engine() RETURNS boolean LANGUAGE sql AS 'SELECT true';
      CREATE FUNCTION fn_is_union_overseer(uuid, uuid) RETURNS boolean LANGUAGE sql AS 'SELECT false';
      CREATE FUNCTION fn_union_agent_roster_sustained_edge(uuid, uuid, integer) RETURNS boolean LANGUAGE sql AS 'SELECT false';
      CREATE TABLE unions (id uuid);
      CREATE TABLE union_clubs (union_id uuid, club_id uuid);
      CREATE TABLE clubs (id uuid, is_union boolean);
      CREATE TABLE club_members (club_id uuid, user_id uuid, agent_id uuid);
      CREATE TABLE profiles (id uuid PRIMARY KEY, is_horse boolean);
      CREATE TABLE tables (id uuid PRIMARY KEY, union_id uuid, club_id uuid);
      CREATE TABLE tournaments (id uuid PRIMARY KEY, union_id uuid, club_id uuid);
      CREATE TABLE table_seats (table_id uuid, user_id uuid, joined_at timestamptz);
      CREATE INDEX idx_table_seats_user ON table_seats (user_id);
      CREATE INDEX idx_table_seats_table ON table_seats (table_id);
      CREATE TABLE wallet_transactions (user_id uuid, type text, category text, amount numeric, created_at timestamptz,
        table_id uuid, related_entity_id uuid);
      CREATE TABLE rake_records (rake_amount numeric, player_contributions jsonb, created_at timestamptz, table_id uuid,
        tournament_id uuid, club_id uuid);
      CREATE TABLE chip_transactions (club_id uuid, from_user_id uuid, to_user_id uuid, amount numeric, created_at timestamptz);
      CREATE FUNCTION fn_union_transfer_counts_as_dump(chip_transactions) RETURNS boolean LANGUAGE sql AS 'SELECT true';
      CREATE TABLE financial_alerts (id serial, severity text, source text, message text, context jsonb,
        resolved boolean NOT NULL DEFAULT false, resolved_at timestamptz, resolution text, created_at timestamptz DEFAULT now());
      """ + LIVE.read_text() + ';' + f"""
      INSERT INTO unions VALUES ('{UNION}');
      INSERT INTO profiles VALUES ('{ANN}', false), ('{BOB}', NULL), ('{CAL}', false), ('{HORSE}', true), ('{HORSE2}', true);"""
        # Ann and Bob, with one Horse, at 8 tables; Ann and Cal at 7; two Horses at 9;
        # Bob and Cal at 9 tables of another union and at 9 tables two days ago.
        + seats(100, 8, [ANN, BOB, HORSE]) + seats(200, 7, [ANN, CAL]) + seats(300, 9, [HORSE, HORSE2])
        + seats(400, 9, [BOB, CAL], union=OTHER) + seats(500, 9, [BOB, CAL], age='2 days'))
    people = {(ANN, BOB, 8)}
    check('before: a person was paired with a Horse', pairs(), people | {(ANN, HORSE, 8), (BOB, HORSE, 8)})
    r = psql('-f', str(CANDIDATE))
    assert r.returncode == 0, r.stderr
    check('the candidate installs what it pins',
          run('SELECT ' + CANDIDATE.read_text().split('\n')[0].removeprefix('-- @live-proof: ')), 't')
    check('its own probe left no row behind', run('SELECT count(*) FROM financial_alerts'), '0')
    assert psql('-f', str(CANDIDATE)).returncode != 0, 'a replay must fail closed'
    check('only the pair of two people is raised, at the same count', pairs(), people)

    def closes(a, b):
        ctx = json.dumps({'union_id': UNION, 'window_hours': 24, 'co_seating': [
            {'player_a': a, 'player_b': b, 'shared_tables': 11}], 'agent_roster_winning': [], 'direct_chip_transfer': []})
        return run(f"""BEGIN; INSERT INTO financial_alerts (severity, source, message, context, created_at)
          VALUES ('warning', 'fn_union_integrity_sweep', 'x', '{ctx}', now() - interval '3 days');
          SELECT count(fn_union_integrity_sweep('{UNION}', 24)) - 1;
          SELECT resolved FROM financial_alerts WHERE message = 'x'; ROLLBACK;""").split('\n')[-1]
    check('an open warning naming a Horse closes', closes(ANN, HORSE), 't')
    check('an open warning naming two people stays open', closes(ANN, BOB), 'f')

    # THE UNION SWEEP READS ITS OWN CLUBS (2026-12-30): the transfers are found through each club's
    # own last day, never by walking the index of every club since launch.
    CLUB, UNION_CLUB, ELSEWHERE = uid(20), UNION, uid(21)
    run(f"""
      INSERT INTO clubs VALUES ('{CLUB}', false), ('{UNION_CLUB}', true), ('{ELSEWHERE}', false);
      INSERT INTO union_clubs VALUES ('{UNION}', '{CLUB}'), ('{OTHER}', '{ELSEWHERE}');
      CREATE INDEX idx_chip_tx_club_created ON chip_transactions (club_id, created_at);
      INSERT INTO chip_transactions SELECT md5('c' || n % 400)::uuid, '{ANN}', '{BOB}', 1, now() - n * interval '1 minute'
        FROM generate_series(2000, 301999) n;
      INSERT INTO chip_transactions VALUES
        ('{CLUB}', '{ANN}', '{BOB}', 10.01, now() - interval '1 hour'),
        ('{CLUB}', '{ANN}', '{BOB}', 5, now() - interval '23 hours'),
        ('{UNION_CLUB}', '{CAL}', '{ANN}', 7, now() - interval '2 hours'),
        ('{CLUB}', '{BOB}', '{CAL}', 99, now() - interval '25 hours'),
        ('{ELSEWHERE}', '{BOB}', '{CAL}', 99, now() - interval '1 hour'),
        (NULL, '{BOB}', '{CAL}', 99, now() - interval '1 hour');
      VACUUM ANALYZE chip_transactions;""")

    def transfers():
        out = json.loads(run(f"BEGIN; SELECT fn_union_integrity_sweep('{UNION}', 24)->'direct_chip_transfer'; ROLLBACK;"))
        return {(t['from_user'], t['to_user'], t['transfers'], t['total']) for t in out}

    def index_pages():
        """Index pages the transfer reads touch in one sweep, counted by the server itself."""
        read = "SELECT idx_blks_hit + idx_blks_read FROM pg_statio_user_indexes WHERE indexrelname = 'idx_chip_tx_club_created'"
        before = int(run('SELECT pg_stat_force_next_flush(); ' + read).split()[-1])
        run(f"SET enable_seqscan = off; BEGIN; SELECT count(fn_union_integrity_sweep('{UNION}', 24)); ROLLBACK; SELECT pg_stat_force_next_flush();")
        return int(run(read)) - before

    def transfer_alert_closes(named_at):
        """An open warning that names only transfers closes when its own window holds none."""
        ctx = json.dumps({'union_id': UNION, 'window_hours': 1, 'co_seating': [], 'agent_roster_winning': [],
                          'direct_chip_transfer': [{'from_user': ANN}]})
        return run(f"""BEGIN; INSERT INTO financial_alerts (severity, source, message, context, created_at)
          VALUES ('warning', 'fn_union_integrity_sweep', 'y', '{ctx}', now() - interval '{named_at}');
          SELECT count(fn_union_integrity_sweep('{UNION}', 24)) - 1;
          SELECT resolved FROM financial_alerts WHERE message = 'y'; ROLLBACK;""").split('\n')[-1]

    found = {(ANN, BOB, 2, 15.01), (CAL, ANN, 1, 7)}
    before = (transfers(), transfer_alert_closes('30 minutes'), transfer_alert_closes('5 hours'))
    check('before: the transfers of the union and its club, and no one else', before[0], found)
    check('before: a warning closes only when its own window holds no transfer', before[1:], ('f', 't'))
    walked = index_pages()
    r = psql('-f', str(OWN_CLUBS))
    assert r.returncode == 0, r.stderr
    after = (transfers(), transfer_alert_closes('30 minutes'), transfer_alert_closes('5 hours'))
    check('the same transfers and the same closings', after, before)
    entered = index_pages()
    print(f'index pages: {walked} before, {entered} after')
    assert walked > 500 and entered < 60, f'the sweep still walks every club: {walked} before, {entered} after'
    passed += 1
    assert psql('-f', str(OWN_CLUBS)).returncode != 0, 'a replay must fail closed'
    print(f'union pair: {passed} named checks passed')
finally:
    subprocess.run([str(PG / 'pg_ctl'), '-D', str(w / 'd'), '-m', 'immediate', 'stop'], capture_output=True, env=env)
    shutil.rmtree(w, ignore_errors=True)
