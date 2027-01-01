"""Execute migration 20261231061603 on disposable PostgreSQL.

A certification account reads club rosters as itself and must find itself there.
The listing rule this replaces (production's, checked by md5) hides it from
itself; that is asserted first, so the proof cannot pass where the fault could
not happen. Afterwards only a certification account gains anything: a person,
the service role and a signed-out caller get exactly the answers they had.
"""
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[2]
PG = Path(os.environ.get('PG_BIN', '/usr/lib/postgresql/17/bin'))
MIGRATIONS = ROOT / 'supabase/migrations'


def read(version):
    return next(MIGRATIONS.glob(version + '_*.sql')).read_text()


def cut(text, start, end):
    at = text.index(start)
    return text[at:text.index(end, at) + len(end)]


MIGRATION = read('20261231061603')
BASE = cut(read('20261230182030'),
           'CREATE OR REPLACE FUNCTION smarter_private.fn_ca_listed_player', '\n$$;\n')

cluster = Path(tempfile.mkdtemp(prefix='cv-'))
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


NAMES = ['person', 'other', 'horse', 'cert', 'cert2', 'club_cert', 'cert_deleted', 'probe', 'flagged']
IDS = {name: f'00000000-0000-0000-0000-{n:012}' for n, name in enumerate(NAMES, 1)}
EMAILS = {
    'person': 'person@gmail.com', 'other': 'other@gmail.com', 'horse': 'horse_1@hydra.bot',
    'cert': 'ca-customization-cert-postdeploy-1@example.invalid',
    'cert2': 'ca-customization-cert-postdeploy-2@example.invalid',
    'club_cert': 'club-create-cert-3@smarter-poker.invalid',
    'cert_deleted': 'ca-customization-cert-postdeploy-4@example.invalid',
    'probe': 'vip-menu@probe.smarter.poker', 'flagged': 'flagged@gmail.com',
}


def listed(viewer, role='authenticated'):
    """The names the listing rule shows this caller."""
    sub = IDS[viewer] if viewer else ''
    rows = psql(f"SET request.jwt.claim.sub = '{sub}'; SET ROLE {role};"
                'SELECT name FROM public.names '
                'WHERE smarter_private.fn_ca_listed_player(id);').stdout.split()
    return set(rows)


def check(name, got, want):
    assert got == want, f'{name}: got {got}, want {want}'
    print(f'ok - {name}')


try:
    run(owner + [PG / 'initdb', '-D', cluster / 'd', '-U', 'postgres',
                 '--auth-local=trust', '--auth-host=reject', '--no-locale', '-E', 'UTF8'])
    run(owner + [PG / 'pg_ctl', '-D', cluster / 'd', '-l', cluster / 'log', '-o',
                 f"-k {socket} -c listen_addresses=''", '-w', 'start'])
    started = True
    # The four helpers are production's bodies of 2026-12-31.
    psql(r"""CREATE SCHEMA auth; CREATE SCHEMA smarter_private;
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
 SELECT nullif(current_setting('request.jwt.claim.sub', true),'')::uuid $$;
CREATE TABLE auth.users(id uuid PRIMARY KEY, email text, deleted_at timestamptz,
  banned_until timestamptz, raw_user_meta_data jsonb, raw_app_meta_data jsonb);
CREATE TABLE public.profiles(id uuid PRIMARY KEY, email text, username text, alias text,
  display_name text, status text, is_horse boolean, is_admin boolean);
CREATE TABLE public.names(id uuid, name text);
CREATE FUNCTION public.is_system_user(email text) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT email IS NULL OR email LIKE '%@hydra.bot' OR email LIKE '%@probe.smarter.poker'
      OR email LIKE '%.invalid' OR email LIKE 'horse_%@%' $$;
CREATE FUNCTION public.fn_ca_reserved_certification_identity(p_user_id uuid) RETURNS boolean
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = p_user_id
     AND (p.email LIKE 'ca-customization-cert-postdeploy-%@example.invalid'
       OR p.email LIKE 'club-create-cert-%@smarter-poker.invalid')
     AND NOT COALESCE(p.is_horse, false) AND NOT COALESCE(p.is_admin, false)) $$;
CREATE FUNCTION public.ca_is_reserved_certification_identity(p_user_id uuid) RETURNS boolean
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT EXISTS (SELECT 1 FROM auth.users au WHERE au.id = p_user_id
     AND au.email ~* '^(ca-customization-cert-postdeploy-|club-create-cert-).*\.invalid$') $$;
REVOKE ALL ON FUNCTION public.fn_ca_reserved_certification_identity(uuid),
  public.ca_is_reserved_certification_identity(uuid) FROM PUBLIC;
GRANT USAGE ON SCHEMA public, auth, smarter_private TO anon, authenticated, service_role;
GRANT SELECT ON public.names TO anon, authenticated, service_role;""")
    for name in NAMES:
        status = 'deleted' if name == 'cert_deleted' else 'active'
        meta = '{"qa_account": true}' if name == 'flagged' else '{"provider": "email"}'
        psql(f"""INSERT INTO auth.users VALUES ('{IDS[name]}','{EMAILS[name]}',NULL,NULL,'{{}}','{meta}');
INSERT INTO public.profiles VALUES ('{IDS[name]}','{EMAILS[name]}','{name}','{name}','{name}',
 '{status}',{str(name == 'horse').lower()},false);
INSERT INTO public.names VALUES ('{IDS[name]}','{name}');""")
    psql(BASE + """REVOKE ALL ON FUNCTION smarter_private.fn_ca_listed_player(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION smarter_private.fn_ca_listed_player(uuid) TO authenticated, service_role;""")

    players = {'person', 'other', 'horse'}
    check('the rule it replaces hides a certification account from itself', listed('cert'), players)
    before = [listed('person'), listed('horse'), listed('probe'), listed(None, 'service_role')]

    psql(MIGRATION)
    check('a certification account sees itself and its peers', listed('cert'),
          players | {'cert', 'cert2', 'club_cert'})
    check('a deleted certification account stays hidden from them', 'cert_deleted' in listed('cert'), False)
    check('a person, a horse, a probe and the service role see what they saw',
          [listed('person'), listed('horse'), listed('probe'), listed(None, 'service_role')], before)
    check('and that is players only', before, [players] * 4)
    refused = psql('SET ROLE anon; SELECT smarter_private.fn_ca_listed_player(NULL);', check=False)
    check('a signed-out caller is refused', 'permission denied' in refused.stderr, True)
    again = psql(MIGRATION, check=False)
    check('a second run refuses', 'LISTED_PLAYER_PREIMAGE_MISMATCH' in again.stderr, True)
finally:
    if started:
        run(owner + [PG / 'pg_ctl', '-D', cluster / 'd', '-m', 'immediate', 'stop'], check=False)
    shutil.rmtree(cluster, ignore_errors=True)
