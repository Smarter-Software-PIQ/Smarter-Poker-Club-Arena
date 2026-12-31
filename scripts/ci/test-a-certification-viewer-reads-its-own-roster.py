"""Run production's five roster readers as every kind of viewer.

The agent certificates sign in as reserved accounts and read the roster, its
summary, the live seats, a member's record and the upline chain. On 2026-12-30
those readers started asking the shared listing rule, which hid the accounts
from themselves, and no release could be certified.

Production's own bodies of 2026-12-31 are loaded first, and every requirement
below is shown to fail on them. Migration 20261231061603 follows and must change
no person's answer. Then every later migration that rewrites a reader or the
listing rule is applied, and the requirements must still hold. A later migration
that needs a table this proof lacks adds it to
scripts/ci/fixtures/certification-viewer/schema.sql.
"""
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[2]
PG = Path(os.environ.get('PG_BIN', '/usr/lib/postgresql/17/bin'))
MIGRATIONS = ROOT / 'supabase/migrations'
FIXTURES = ROOT / 'scripts/ci/fixtures/certification-viewer'
FUNCTIONS = json.loads((FIXTURES / 'production-functions-20261231.json').read_text())
RESTORED = '20261231061603'
RULE = 'smarter_private.fn_ca_listed_player(uuid)'
READERS = ['ca_club_roster_rows', 'ca_club_members_summary', 'ca_club_live_seats',
           'ca_club_member_detail', 'ca_club_member_upline_chain']


def uid(n):
    return f'00000000-0000-4000-8000-{n:012}'


CLUB, TABLE = uid(99), uid(31)
PEOPLE = {'owner': uid(1), 'admin': uid(2), 'platform admin': uid(3), 'agent': uid(4),
          'player': uid(5), 'impostor': uid(6)}
STAFF, SOURCE, DESTINATION, PLAYER = CERTS = [uid(n) for n in (11, 12, 13, 14)]

ACCOUNTS = [(PEOPLE['owner'], 'owner@person.test'), (PEOPLE['admin'], 'admin@person.test'),
            (PEOPLE['platform admin'], 'platform@person.test'), (PEOPLE['agent'], 'agent@person.test'),
            (PEOPLE['player'], 'player@person.test'), (PEOPLE['impostor'], 'impostor@person.test'),
            *[(c, f'ca-customization-cert-postdeploy-{i}@example.invalid') for i, c in enumerate(CERTS)]]
MEMBERS = [(PEOPLE['owner'], 'owner', None), (PEOPLE['admin'], 'admin', None),
           (PEOPLE['agent'], 'agent', PEOPLE['owner']), (PEOPLE['player'], 'player', PEOPLE['agent']),
           (PEOPLE['impostor'], 'player', PEOPLE['owner']), (STAFF, 'admin', None),
           (SOURCE, 'agent', PEOPLE['owner']), (DESTINATION, 'agent', PEOPLE['owner']),
           (PLAYER, 'player', SOURCE)]
# The impostor's own profile takes it off every list, and shows it nothing.
LISTED = sorted(m[0] for m in MEMBERS if m[0] not in [*CERTS, PEOPLE['impostor']])


def rows(values):
    return ',\n '.join('(' + ', '.join('NULL' if v is None else f"'{v}'" for v in row) + ')'
                       for row in values)


DATA = f"""
INSERT INTO auth.users (id, email) VALUES {rows(ACCOUNTS)};
INSERT INTO public.profiles (id, email, username, alias, status, is_admin, player_number)
 SELECT id, email, 'user' || right(id::text, 2), 'Alias' || right(id::text, 2), 'active',
        id = '{PEOPLE['platform admin']}', right(id::text, 2) FROM auth.users;
-- A person who typed a certification address into their own profile.
UPDATE public.profiles SET email = 'ca-customization-cert-postdeploy-mine@example.invalid'
 WHERE id = '{PEOPLE['impostor']}';
INSERT INTO public.clubs VALUES ('{CLUB}', 'Kings Club', '{PEOPLE['owner']}');
INSERT INTO public.club_members (club_id, user_id, role, agent_id, status) VALUES
 {rows([(CLUB, *m, 'active') for m in MEMBERS])};
INSERT INTO public.agents (id, club_id, user_id, status) VALUES
 {rows([(uid(20 + n), CLUB, a, 'active') for n, a in enumerate([PEOPLE['agent'], SOURCE, DESTINATION])])};
INSERT INTO public.tables VALUES ('{TABLE}', '{CLUB}', 'Table', '1/2', 'running', NULL, false);
INSERT INTO public.table_seats VALUES
 {rows([(TABLE, CLUB, p, None, '2026-12-31') for p in (PEOPLE['player'], PLAYER)])};
"""


def later_migrations():
    """Every migration after the restoring one that rewrites a reader or the rule."""
    names = '|'.join(READERS)
    creates = re.compile(
        rf'CREATE\s+(?:OR\s+REPLACE\s+)?(?:FUNCTION\s+(?:public\.(?:{names})|(?:public|smarter_private)'
        rf'\.fn_ca_listed_player)\s*\(|VIEW\s+public\.ca_listed_profiles\b)', re.I)
    patches = re.compile(
        rf"'(?:public\.)?(?:{names})(?:\(|')|'(?:public|smarter_private)\.fn_ca_listed_player\(uuid\)'")
    found = []
    for path in sorted(MIGRATIONS.glob('*.sql')):
        if path.name[:14] <= RESTORED:
            continue
        code = re.sub(r'--[^\n]*', '', path.read_text())
        if creates.search(code) or (patches.search(code) and re.search(r'\bEXECUTE\s+(?!ON\b)', code)):
            found.append(path)
    return found


cluster = Path(tempfile.mkdtemp(prefix='cr-'))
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
                          capture_output=True, timeout=120, env=env)
    if check and done.returncode:
        raise RuntimeError(done.stdout + done.stderr)
    return done


def psql(sql, check=True):
    return run([PG / 'psql', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', socket,
                '-U', 'postgres', '-d', 'postgres'], sql, check)


PAGE = f"public.ca_club_members_page('{CLUB}')"
SUMMARY = f"public.ca_club_members_summary('{CLUB}')"
SEATS = f"(SELECT coalesce(jsonb_agg(to_jsonb(s)), '[]') FROM public.ca_club_live_seats('{CLUB}') s)"
# The names the Assign To Agent control offers.
NAMES = "(SELECT coalesce(jsonb_agg(id ORDER BY id), '[]') FROM public.ca_listed_profiles)"


def detail(user):
    return f"public.ca_club_member_detail('{CLUB}', '{user}', NULL, NULL)"


def chain(user):
    return f"public.ca_club_member_upline_chain('{CLUB}', '{user}')"


EVERY_READ = [PAGE, SUMMARY, SEATS, NAMES,
              *[read(u) for u in [*PEOPLE.values(), *CERTS] for read in (detail, chain)]]


def ask(viewer, reads, role='authenticated', check=True):
    """The answers one caller gets, through that caller's own database role."""
    body = ''.join(f'SELECT coalesce(({q})::jsonb, \'null\')::text;' for q in reads)
    done = psql(f"SET test.uid = '{viewer}'; SET test.role = '{role}'; SET ROLE {role}; {body}", check)
    return [json.loads(line) for line in done.stdout.splitlines()] if check else done


def ids(items):
    return sorted(item['user_id'] for item in items or [])


def problems():
    """Each requirement the installed readers break, by name."""
    broken = []

    def need(name, got, want):
        if got != want:
            broken.append(f'{name}: got {got}, want {want}')

    page, summary, seats, record, own, other = ask(
        SOURCE, [PAGE, SUMMARY, SEATS, detail(PLAYER), detail(SOURCE), chain(PLAYER)])
    need('roster: a certification agent reads itself and its player', ids(page['items']), [SOURCE, PLAYER])
    need('summary: it counts them', summary['counts']['total'], 2)
    need('live seats: it sees its player seated', ids(seats), [PLAYER])
    identity = record['identity']
    need('member detail: it opens its player, with the upline',
         [identity.get(k) for k in ('user_id', 'upline_user_id', 'upline_name')],
         [PLAYER, SOURCE, 'Alias12'])
    need('member detail: its own downline counts its player',
         (own.get('downline') or {}).get('downline_total'), 1)
    need('upline chain: its player sits under it', ids(other), [SOURCE])

    page, record = ask(DESTINATION, [PAGE, detail(PLAYER)])
    need('roster: another certification agent reads only itself', ids(page['items']), [DESTINATION])
    if record is not None:
        broken.append('member detail: another certification agent opened a player it does not manage')

    page, names = ask(STAFF, [PAGE, NAMES])
    need('roster: a certification admin reads the whole club',
         ids(page['items']), sorted([*LISTED, *CERTS]))
    need('names: it may choose either certification agent', set(CERTS) <= set(names), True)

    for who, viewer in [*PEOPLE.items(), ('service role', '')]:
        role = 'authenticated' if viewer else 'service_role'
        page, summary, seats, names, *_ = ask(viewer, EVERY_READ, role)
        seen = json.dumps([page, seats, names])
        need(f'{who} is shown a certification account', [c for c in CERTS if c in seen], [])
        if summary:
            need(f'{who}: the summary counts the people on the roster',
                 summary['counts']['total'], len(page['items']))
        for cert in CERTS:
            opened, above = ask(viewer, [detail(cert), chain(PEOPLE['player'])], role)
            need(f'{who} opens a certification record',
                 ((opened or {}).get('identity') or {}).get('user_id'), None)
            need(f'{who} is shown one above a player', set(ids(above)) & set(CERTS), set())
    need('owner: the roster still lists every listed person', ids(ask(PEOPLE['owner'], [PAGE])[0]['items']),
         LISTED)

    for read in [PAGE, SUMMARY, SEATS, NAMES, detail(PLAYER), chain(PLAYER)]:
        refused = ask('', [read], 'anon', check=False)
        need(f'anon is refused {read[:45]}', 'permission denied' in refused.stderr, True)
    return broken


def everybody_else():
    return {who: ask(viewer, EVERY_READ, 'authenticated' if viewer else 'service_role')
            for who, viewer in [*PEOPLE.items(), ('service role', '')]}


try:
    run(owner + [PG / 'initdb', '-D', cluster / 'd', '-U', 'postgres',
                 '--auth-local=trust', '--auth-host=reject', '--no-locale', '-E', 'UTF8'])
    run(owner + [PG / 'pg_ctl', '-D', cluster / 'd', '-l', cluster / 'log', '-o',
                 f"-k {socket} -c listen_addresses=''", '-w', 'start'])
    started = True
    psql((FIXTURES / 'schema.sql').read_text())
    psql('SET check_function_bodies = off;\n' + ';\n'.join(
        [FUNCTIONS[RULE], *[body for name, body in FUNCTIONS.items() if name != RULE]]) + ';\n')
    psql((FIXTURES / 'grants.sql').read_text() + DATA)

    # The proof must fail where the fault was, in each of the five readers.
    fault = problems()
    for part in ('roster', 'summary', 'live seats', 'member detail', 'upline chain', 'names'):
        assert any(line.startswith(part + ':') for line in fault), f'{part} passed on the broken state: {fault}'
    assert not [line for line in fault if line.startswith(tuple(PEOPLE)) or 'anon' in line], fault
    print(f'ok - {len(fault)} requirements fail on the readers and rule of 2026-12-30, in all five readers')

    before = everybody_else()
    psql(next(MIGRATIONS.glob(RESTORED + '_*.sql')).read_text())
    left = problems()
    assert not left, '\n'.join(left)
    print('ok - a certification viewer reads itself and its own players, and nobody else sees one')
    after = everybody_else()
    for who in before:
        assert before[who] == after[who], f'{RESTORED} changed what {who} reads'
    print('ok - every person and the service role read exactly what they read before')

    for path in later_migrations():
        done = psql(path.read_text(), check=False)
        assert not done.returncode, f'{path.name} does not install here:\n{done.stderr}'
        left = problems()
        assert not left, f'{path.name} breaks:\n' + '\n'.join(left)
        print(f'ok - still true after {path.name}')
finally:
    if started:
        run(owner + [PG / 'pg_ctl', '-D', cluster / 'd', '-m', 'immediate', 'stop'], check=False)
    shutil.rmtree(cluster, ignore_errors=True)
