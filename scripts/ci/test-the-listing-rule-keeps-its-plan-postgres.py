#!/usr/bin/env python3
"""The listing rule of 20261231085938 answers like the one it replaces, and keeps its plan.

Every account shape the rule tells apart, asked by a signed-out caller, a person
and a certification account, gets the same answer from both bodies. Then both are
asked from inside another function, as sixty readers do: the old one plans itself
again on every ask, the new one does not.
"""
import itertools, os, shutil, subprocess, tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
PG = Path(os.environ.get('PG_BIN', '/usr/lib/postgresql/17/bin'))
read = lambda version: next((ROOT / 'supabase/migrations').glob(version + '_*.sql')).read_text()


def cut(text, start, end):
    at = text.index(start)
    return text[at:text.index(end, at) + len(end)]


HEAD, TAIL = 'CREATE OR REPLACE FUNCTION smarter_private.fn_ca_listed_player', '\n$$;\n'
RULE = 'smarter_private.fn_ca_listed_player'
cluster = Path(tempfile.mkdtemp(prefix='lr-'))
socket = cluster / 's'
socket.mkdir()
owner = ['runuser', '-u', 'postgres', '--'] if os.geteuid() == 0 else []
if owner:
    shutil.chown(cluster, 'postgres')
    shutil.chown(socket, 'postgres')
env = {k: v for k, v in os.environ.items() if not k.startswith('PG')}
env['LC_ALL'] = 'C'
started = False


def run(args, sql=None):
    r = subprocess.run([str(x) for x in args], input=sql, text=True, capture_output=True, timeout=90, env=env)
    assert r.returncode == 0, (r.stdout + r.stderr)[-3000:]
    return r.stdout.strip()


def psql(sql):
    return run([PG / 'psql', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', socket, '-U', 'postgres', '-d', 'postgres'], sql)


try:
    run(owner + [PG / 'initdb', '-D', cluster / 'd', '-U', 'postgres', '--auth-local=trust', '--auth-host=reject', '--no-locale', '-E', 'UTF8'])
    run(owner + [PG / 'pg_ctl', '-D', cluster / 'd', '-l', cluster / 'log', '-o', f"-k {socket} -c listen_addresses=''", '-w', 'start'])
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
    emails = ["'person@gmail.com'", "'Horse_1@hydra.bot'", "'demo@clubjaqk.com'", "'reels-qa@smarter.poker'",
              "'ca-customization-cert-postdeploy-1@example.invalid'", "'club-create-cert-3@smarter-poker.invalid'", 'NULL']
    names = ["'Ann'", "'deleted'", "' Deleted_account 9'", "'deleted-0a1b2c3d'", "'deleted-ace'", 'NULL']
    flags = ["'{}'", "'{\"qa_account\":true}'", "'{\"ui_fixture\":\"TRUE\"}'", "'{\"is_test\":false}'", "'{\"note\":\"true\"}'", "'[true]'", 'NULL']
    owns = ["'{}'", "'{\"is_demo_sandbox\":true}'", 'NULL']
    dates = [('NULL', 'NULL'), ("'2020-01-01'", 'NULL'), ('NULL', "'2020-01-01'"), ('NULL', "'2999-01-01'")]
    rows = [f"('00000000-0000-0000-0000-{n:012}'::uuid,{e},{nm},{f}::jsonb,{o}::jsonb,{gone}::timestamptz,{ban}::timestamptz,{horse}::boolean,{st}::text)"
            for n, (e, nm, f, o, (gone, ban), horse, st) in enumerate(itertools.product(
                emails, names, flags, owns, dates, ('true', 'false', 'NULL'), ("'active'", "'deleted'", 'NULL')), 1)]
    psql('CREATE TABLE shape(id uuid,e text,nm text,f jsonb,o jsonb,gone timestamptz,ban timestamptz,horse boolean,st text);'
         'INSERT INTO shape VALUES ' + ',\n'.join(rows) + ';'
         'INSERT INTO auth.users(id,email,deleted_at,banned_until,raw_user_meta_data,raw_app_meta_data) SELECT id,e,gone,ban,o,f FROM shape;'
         # The marker is in the username, the alias or the display name, in turn.
         "INSERT INTO public.profiles(id,email,username,alias,display_name,status,is_horse,is_admin) SELECT id,e,CASE k WHEN 0 THEN nm END,CASE k WHEN 1 THEN nm END,CASE k WHEN 2 THEN nm END,st,horse,false"
         ' FROM (SELECT s.*,(row_number() OVER (PARTITION BY nm ORDER BY id))%3 AS k FROM shape s) q;ANALYZE;')
    psql(cut(read('20261231061603'), HEAD, TAIL).replace(RULE, 'smarter_private.old_rule'))
    psql(cut(read('20261231085938'), HEAD, TAIL))
    cert = psql("SELECT id FROM auth.users WHERE email LIKE 'ca-customization%' LIMIT 1")
    person = psql("SELECT id FROM auth.users WHERE email = 'person@gmail.com' LIMIT 1")
    seen = {}
    for who, sub in (('signed out', ''), ('a person', person), ('a certification account', cert)):
        total, off, listed = psql(
            f"SET request.jwt.claim.sub='{sub}';SELECT count(*),count(*) FILTER (WHERE a IS DISTINCT FROM b),count(*) FILTER (WHERE a)"
            f' FROM (SELECT smarter_private.old_rule(id) a,{RULE}(id) b FROM shape) q').split('|')
        assert off == '0', f'{who}: {off} of {total} answers changed'
        seen[who] = int(listed)
        print(f'ok - {who}: {total} account shapes, {listed} listed, 0 differences')
    assert seen['a certification account'] > seen['a person'] == seen['signed out'] > 0, seen
    assert psql(f'SELECT {RULE}(NULL), {RULE}(gen_random_uuid())') == 'f|f'

    # Asked from inside a function, the way every reader asks.
    psql("CREATE FUNCTION ask_old(uuid) RETURNS boolean LANGUAGE sql STABLE SET search_path TO 'public' AS 'SELECT smarter_private.old_rule($1)';"
         f"CREATE FUNCTION ask_new(uuid) RETURNS boolean LANGUAGE sql STABLE SET search_path TO 'public' AS 'SELECT {RULE}($1)';")
    cost = {}
    for ask in ('ask_old', 'ask_new'):
        cost[ask] = float(psql(
            f'SELECT count({ask}(id)) FROM (SELECT id FROM shape LIMIT 50) w;'
            'SELECT clock_timestamp() AS t \\gset\n'
            f'SELECT count({ask}(id)) FROM (SELECT id FROM shape LIMIT 3000) q;'
            "SELECT extract(epoch FROM clock_timestamp()-:'t'::timestamptz)*1000").split()[-1])
    assert cost['ask_new'] * 3 < cost['ask_old'], cost
    print(f"ok - 3,000 asks from inside a function: {cost['ask_old']:.0f} ms before, {cost['ask_new']:.0f} ms now")
finally:
    if started:
        run(owner + [PG / 'pg_ctl', '-D', cluster / 'd', '-m', 'immediate', '-w', 'stop'])
    shutil.rmtree(cluster)
