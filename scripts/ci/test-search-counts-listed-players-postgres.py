#!/usr/bin/env python3
"""Native proof of *_search_counts_listed_players_in_one_read.sql (alert 465970).

A private PostgreSQL cluster, never production. It installs the bodies production
ran on 2026-12-30 (md5 checked), then the migration exactly as written, and shows:

  * before: one search calls the listing rule once for every profile;
  * after: the same search calls it for none, and prints the same player count;
  * the one-read list and the rule agree on every kind of account the rule names;
  * a player who hid from search is still not counted;
  * nobody but the owner can read the list, and search keeps its grants;
  * the migration refuses a changed rule or a changed search, and refuses to
    commit when the two spellings disagree.

Counts calls (pg_stat_user_functions) rather than seconds, so a slow runner
cannot change the answer.

Usage: PG_BIN=/usr/lib/postgresql/17/bin python3 -B scripts/ci/test-search-counts-listed-players-postgres.py
"""
import json
import os
import shutil
import subprocess
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
PG = Path(os.environ.get('PG_BIN', '/usr/lib/postgresql/17/bin'))
MIG, = (ROOT / 'supabase/migrations').glob('*_search_counts_listed_players_in_one_read.sql')
MIGRATION = MIG.read_text()
LIVE = (ROOT / 'scripts/ci/probes/search-counts-listed-players/live-predecessor.sql').read_text()
SEARCH_MD5 = 'c230dba7af0b0fb736d271dba75bbd58'
RULE_MD5 = 'c4603c1e44f2de09c07bdc9430bf91e5'
PLAIN = 700  # ordinary players beside the special accounts

SCHEMA = """
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE SCHEMA auth; CREATE SCHEMA smarter_private; CREATE SCHEMA extensions;
GRANT USAGE ON SCHEMA public, smarter_private TO authenticated, service_role;
CREATE TABLE auth.users(id uuid PRIMARY KEY, email varchar, deleted_at timestamptz, banned_until timestamptz,
  raw_user_meta_data jsonb, raw_app_meta_data jsonb);
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT '00000000-0000-0000-0000-000000000001'::uuid $$;
CREATE TABLE public.profiles(id uuid PRIMARY KEY, username text, alias text, display_name text, email text,
  status text DEFAULT 'active', is_horse boolean, is_admin boolean);
CREATE TABLE public.player_search_preferences(user_id uuid PRIMARY KEY, discoverable boolean);
CREATE TABLE public.clubs(id uuid, status text);
CREATE TABLE public.tables(id uuid, is_deleted boolean, status text, tournament_id uuid);
CREATE TABLE public.tournaments(id uuid, status text);
"""

# name, listed?, {column: SQL literal} for profiles, the same for auth.users
CASES = [
    ('person', True, {}, {}),
    ('person_no_meta', True, {}, {'raw_app_meta_data': 'NULL', 'raw_user_meta_data': 'NULL'}),
    ('person_array_meta', True, {}, {'raw_app_meta_data': "'[1]'"}),
    ('person_ban_over', True, {}, {'banned_until': "now() - interval '1 day'"}),
    ('person_flag_false', True, {}, {'raw_app_meta_data': """'{"is_test":"false"}'"""}),
    ('deletedude', True, {}, {}),
    ('horse_system_email', True, {'is_horse': 'true'}, {'email': "'h@hydra.bot'"}),
    ('horse_flagged', False, {'is_horse': 'true'}, {'raw_app_meta_data': """'{"is_test":true}'"""}),
    ('status_null', True, {'status': 'NULL'}, {}),
    ('status_deleted', False, {'status': "'deleted'"}, {}),
    ('login_deleted', False, {}, {'deleted_at': 'now()'}),
    ('banned', False, {}, {'banned_until': "now() + interval '1 day'"}),
    ('name_deleted', False, {'display_name': "'Deleted Account'"}, {}),
    ('alias_deleted', False, {'alias': "' deleted_0a1b2c3d4e '"}, {}),
    ('demo', False, {}, {'email': "'Demo@ClubJaqk.com'"}),
    ('sandbox', False, {}, {'raw_user_meta_data': """'{"is_demo_sandbox":true}'"""}),
    ('qa', False, {}, {'raw_app_meta_data': """'{"qa_account":"True"}'"""}),
    ('fixture', False, {}, {'raw_app_meta_data': """'{"trivia_pvp_fixture":true}'"""}),
    ('probe', False, {}, {'email': "'x@probe.smarter.poker'"}),
    ('no_email', False, {}, {'email': 'NULL'}),
    ('reels_qa', False, {}, {'email': "'Reels-QA@smarter.poker'"}),
    ('certification', False, {'email': "'club-create-cert-1@smarter-poker.invalid'"}, {}),
]

env = {k: v for k, v in os.environ.items() if not k.startswith('PG')}
env['LC_ALL'] = 'C'
work = Path(tempfile.mkdtemp(prefix='ca-search-count-', dir='/tmp'))
as_server = []
if os.geteuid() == 0:
    as_server = ['runuser', '-u', 'postgres', '--']
    shutil.chown(work, 'postgres')
passed = 0


def server(*cmd):
    subprocess.run([*as_server, *map(str, cmd)], check=True, stdout=subprocess.DEVNULL, env=env, cwd=work, timeout=90)


def psql(sql, db='live'):
    return subprocess.run([PG / 'psql', '-XqAt', '-v', 'ON_ERROR_STOP=1', '-h', work, '-p', '55871', '-U', 'postgres',
                           '-d', db], input=sql, text=True, capture_output=True, env=env, timeout=90)


def sql(statement, db='live'):
    r = psql(statement, db)
    if r.returncode:
        raise RuntimeError(r.stderr[-1500:])
    return r.stdout.strip()


def check(name, ok, detail=''):
    global passed
    if not ok:
        raise AssertionError(f'{name}\n  got: {detail}')
    passed += 1
    print('ok   ', name)


def rows(prefix, person, login, number):
    uid = f"'{prefix}-0000-0000-0000-{number:012d}'"
    p = {'id': uid, **person}
    a = {'id': uid, 'raw_user_meta_data': "'{}'", 'raw_app_meta_data': "'{}'", **login}
    return ''.join(f"INSERT INTO {t}({','.join(v)}) VALUES ({','.join(v.values())});\n"
                   for t, v in (('auth.users', a), ('public.profiles', p)))


def search():
    """The players figure one search prints, and how often it asked the per-row rule."""
    count = "SELECT coalesce(sum(calls),0) FROM pg_stat_user_functions WHERE funcname='fn_ca_listed_player';"
    before = int(sql(f"SELECT pg_stat_force_next_flush(); {count}").splitlines()[-1])
    players = int(sql("SELECT public.fn_community_search('')->'index_health'->>'players';"))
    after = int(sql(f"SELECT pg_stat_force_next_flush(); {count}").splitlines()[-1])
    return players, after - before


def md5(signature):
    return sql(f"SELECT md5(pg_get_functiondef('{signature}'::regprocedure));")


SEARCH = 'public.fn_community_search(text,text,integer)'
RULE = 'smarter_private.fn_ca_listed_player(uuid)'
try:
    server(PG / 'initdb', '-D', work / 'data', '-U', 'postgres', '--auth=trust', '-E', 'UTF8')
    server(PG / 'pg_ctl', '-D', work / 'data', '-w', '-l', work / 'log', '-o',
           f"-k {work} -p 55871 -c listen_addresses='' -c track_functions=all -c fsync=off", 'start')
    sql('CREATE DATABASE live;', 'postgres')
    seed = ''
    for i, (name, _, person, login) in enumerate(CASES):
        person = {'username': f"'{name}'", 'email': f"'{name}@mail.test'", **person}
        seed += rows('aaaaaaaa', person, {'email': f"'{name}@mail.test'", **login}, i)
    for i in range(PLAIN):
        seed += rows('bbbbbbbb', {'username': f"'plain{i}'", 'email': f"'plain{i}@mail.test'"},
                     {'email': f"'plain{i}@mail.test'"}, i)
    sql(SCHEMA + LIVE + f"""
REVOKE ALL ON FUNCTION {SEARCH} FROM PUBLIC; GRANT EXECUTE ON FUNCTION {SEARCH} TO authenticated, service_role;
{seed}
INSERT INTO public.player_search_preferences VALUES ('bbbbbbbb-0000-0000-0000-000000000000', false),
  ('bbbbbbbb-0000-0000-0000-000000000001', true);
INSERT INTO public.profiles(id, username) VALUES ('cccccccc-0000-0000-0000-000000000000', 'no_login');""")
    check('the fixture runs the search production ran', md5(SEARCH) == SEARCH_MD5, md5(SEARCH))
    check('the fixture runs the listing rule production ran', md5(RULE) == RULE_MD5, md5(RULE))

    listed = sum(c[1] for c in CASES) + PLAIN
    profiles = len(CASES) + PLAIN + 1
    for number, (name, expected, _, _) in enumerate(CASES):
        got = sql(f"SELECT {RULE.split('(')[0]}('aaaaaaaa-0000-0000-0000-{number:012d}');") == 't'
        check(f'the rule answers {expected} for {name}', got is expected, got)
    players, calls = search()
    check('before: one search counts the listed, discoverable players', players == listed - 1, players)
    check('before: it asks the rule once or more for every profile', calls >= profiles, (calls, profiles))

    # Refusals, each on its own copy of the database.
    for name, change, message in (
            ('a changed listing rule', f"DO $x$ BEGIN EXECUTE replace(pg_get_functiondef('{RULE}'::regprocedure), "
             "'demo@clubjaqk.com', 'other@clubjaqk.com'); END $x$;", 'The listing rule changed'),
            ('a changed search', f"DO $x$ BEGIN EXECUTE replace(pg_get_functiondef('{SEARCH}'::regprocedure), "
             "'Invalid search scope', 'Bad scope'); END $x$;", 'Reader definition changed')):
        sql('CREATE DATABASE drift TEMPLATE live;', 'postgres')
        sql(change, 'drift')
        r = psql(MIGRATION, 'drift')
        check(f'{name} is refused', r.returncode != 0 and message in r.stderr, r.stderr[-300:])
        check(f'{name}: nothing was installed',
              sql("SELECT to_regprocedure('smarter_private.fn_ca_listed_player_ids()') IS NULL;", 'drift') == 't')
        sql('DROP DATABASE drift;', 'postgres')
    sql('CREATE DATABASE wrong TEMPLATE live;', 'postgres')
    slip = MIGRATION.replace("a.deleted_at IS NULL AND (a.banned_until", "(a.banned_until", 1)
    check('the slip under test changes the file', slip != MIGRATION)
    r = psql(slip, 'wrong')
    check('a list that disagrees with the rule cannot commit',
          r.returncode != 0 and 'disagrees with the listing rule' in r.stderr, r.stderr[-300:])
    sql('DROP DATABASE wrong;', 'postgres')

    acl = f"SELECT proacl::text || prosecdef || proowner FROM pg_proc WHERE oid='{SEARCH}'::regprocedure;"
    grants = sql(acl)
    sql(MIGRATION)
    after, calls = search()
    check('after: the same player count', after == players, (after, players))
    check('after: the per-row rule is not asked at all', calls == 0, calls)
    check('the one-read list is exactly the players the rule lists', sql(f"""
      SELECT count(*) FROM (SELECT id FROM smarter_private.fn_ca_listed_player_ids() l(id)) l
        FULL JOIN (SELECT id FROM public.profiles WHERE {RULE.split('(')[0]}(id)) r USING (id)
       WHERE l.id IS NULL OR r.id IS NULL;""") == '0')
    check('search keeps its owner, grants and security', sql(acl) == grants)
    for role in ('anon', 'authenticated', 'service_role'):
        check(f'{role} cannot read the list', sql(
            f"SELECT has_function_privilege('{role}','smarter_private.fn_ca_listed_player_ids()','EXECUTE');") == 'f')
    print(json.dumps({'passed': True, 'checks': passed}))
finally:
    subprocess.run([*as_server, str(PG / 'pg_ctl'), '-D', str(work / 'data'), '-m', 'immediate', 'stop'],
                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, env=env, cwd='/')
    shutil.rmtree(work, ignore_errors=True)
