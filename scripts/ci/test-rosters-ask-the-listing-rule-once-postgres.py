"""Execute migration 20261231072250 on disposable PostgreSQL.

Player Management asked who may be listed at every place it needed the answer.
Production's own two bodies (checked by md5 in the migration) run first and must
ask more than once per member, so the proof cannot pass where the fault could not
happen. Afterwards the roster asks once per member, and every viewer gets exactly
the rows and counts they had, unlisted members, agents and links included.
"""
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[2]
PG = Path(os.environ.get('PG_BIN', '/usr/lib/postgresql/17/bin'))
MIGRATION = next((ROOT / 'supabase/migrations').glob('20261231072250_*.sql')).read_text()
BEFORE = (ROOT / 'scripts/ci/fixtures/roster-listing-rule-predecessors.sql').read_text()
MEMBERS = 90
CLUB = "md5('club')::uuid"

cluster = Path(tempfile.mkdtemp(prefix='rl-'))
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


# Owner 1; agents 2-9 (4 and 5 unlisted); players below them; 80 is deleted, 81 pending.
VIEWERS = {'service': None, 'owner': 1, 'listed agent': 2, 'unlisted agent': 4,
           'player': 30, 'unlisted player': 20, 'pending': 81, 'stranger': 500}


def seen(viewer):
    n = VIEWERS[viewer]
    who = ("SET app.role='service_role'; SET app.uid='';" if n is None else
           f"SET app.role='authenticated'; SELECT set_config('app.uid', md5('u{n}')::uuid::text, false) \\g /dev/null\n")
    return psql(who + f"SELECT r::text FROM public.ca_club_roster_rows({CLUB}) r ORDER BY r.user_id;"
                f"SELECT public.ca_club_members_summary({CLUB});").stdout


def asked(call):
    return int(psql("SET app.role='service_role'; SELECT setval('public.asked',1,false) \\g /dev/null\n"
                    f"SELECT count(*) FROM {call} \\g /dev/null\n"
                    'SELECT CASE WHEN is_called THEN last_value ELSE 0 END FROM public.asked;').stdout)


ROSTER = f'public.ca_club_roster_rows({CLUB})'
SUMMARY = f'public.ca_club_members_summary({CLUB})'


def check(name, got, want=True):
    assert got == want, f'{name}: got {got}, want {want}'
    print(f'ok - {name}')


try:
    run(owner + [PG / 'initdb', '-D', cluster / 'd', '-U', 'postgres',
                 '--auth-local=trust', '--auth-host=reject', '--no-locale', '-E', 'UTF8'])
    run(owner + [PG / 'pg_ctl', '-D', cluster / 'd', '-l', cluster / 'log', '-o',
                 f"-k {socket} -c listen_addresses=''", '-w', 'start'])
    started = True
    psql(f"""CREATE SCHEMA auth; CREATE SCHEMA smarter_private; CREATE SEQUENCE public.asked;
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('app.uid',true),'')::uuid $$;
CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$ SELECT current_setting('app.role',true) $$;
CREATE TABLE public.unlisted(id uuid PRIMARY KEY);
CREATE FUNCTION smarter_private.fn_ca_listed_player(p_id uuid) RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER AS $$
BEGIN PERFORM nextval('public.asked');
 RETURN p_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.unlisted u WHERE u.id=p_id); END $$;
CREATE FUNCTION public.fn_ca_listed_player(p_id uuid) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT smarter_private.fn_ca_listed_player(p_id) $$;
CREATE TABLE public.profiles(id uuid PRIMARY KEY, player_number text, alias text, username text, display_name text,
 first_name text, last_name text, full_name text, arena_avatar_url text, avatar_url text, status text,
 is_online boolean, is_admin boolean, last_seen timestamptz, last_login timestamptz);
CREATE TABLE public.clubs(id uuid PRIMARY KEY, name text);
CREATE TABLE public.club_members(club_id uuid, user_id uuid, role text, agent_id uuid, chip_balance numeric, promo_balance numeric,
 joined_at timestamptz, last_active_at timestamptz, nickname text, notes text, display_name text, status text, updated_at timestamptz);
CREATE TABLE public.agents(club_id uuid, user_id uuid, agent_wallet_balance numeric, promo_wallet_balance numeric, status text);
CREATE TABLE public.tables(id uuid PRIMARY KEY, club_id uuid, status text);
CREATE TABLE public.table_seats(table_id uuid, club_id uuid, user_id uuid, left_at timestamptz);
CREATE TABLE public.ca_stats_member_record_daily_facts(club_id uuid, user_id uuid, hands integer, accounting_cutoff timestamptz);
CREATE FUNCTION public.ca_viewer_sees_certification_identities() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false $$;
CREATE FUNCTION public.ca_is_reserved_certification_identity(uuid) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false $$;
CREATE FUNCTION public.fn_club_scope_ids(uuid) RETURNS uuid[] LANGUAGE sql STABLE AS $$ SELECT ARRAY[$1] $$;
CREATE FUNCTION public.fn_is_union_overseer(uuid,uuid) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false $$;
CREATE FUNCTION public.fn_club_cashier_scope(p_club uuid, p_user uuid DEFAULT auth.uid()) RETURNS text LANGUAGE sql STABLE AS $$
 SELECT CASE role WHEN 'owner' THEN 'all' WHEN 'agent' THEN 'downline' ELSE 'none' END FROM public.club_members WHERE club_id=p_club AND user_id=p_user $$;
CREATE FUNCTION public.fn_club_viewer_downline_member_ids(p_club uuid) RETURNS uuid[] LANGUAGE sql STABLE AS $$
 SELECT array_agg(user_id) FROM public.club_members WHERE club_id=p_club AND (user_id=auth.uid() OR agent_id=auth.uid()) $$;
CREATE FUNCTION public.fn_club_role_rank(text) RETURNS integer LANGUAGE sql IMMUTABLE AS $$ SELECT CASE $1 WHEN 'owner' THEN 100 WHEN 'agent' THEN 40 ELSE 0 END $$;
CREATE FUNCTION public.ca_club_member_fee_totals(uuid, date DEFAULT NULL, date DEFAULT NULL, uuid DEFAULT NULL)
 RETURNS TABLE(user_id uuid, cash_fees numeric, tournament_fees numeric, total_fees numeric) LANGUAGE sql STABLE AS $$
 SELECT cm.user_id, 1.0, 0.0, length(cm.nickname)::numeric FROM public.club_members cm WHERE cm.club_id=$1 $$;
CREATE FUNCTION public.fn_ca_launch_accounting_cutoff(text,uuid) RETURNS timestamptz LANGUAGE sql STABLE AS $$ SELECT NULL::timestamptz $$;
CREATE FUNCTION public.fn_arena_name(text,text,text,text,text,text) RETURNS text LANGUAGE sql IMMUTABLE AS $$ SELECT coalesce($1,$2,$3) $$;
INSERT INTO public.clubs VALUES ({CLUB},'Club'),(md5('other')::uuid,'Other');
INSERT INTO public.profiles SELECT md5('u'||n)::uuid, n::text, 'Player '||n, 'player'||n, 'Player '||n, NULL,NULL,NULL,NULL,NULL,
 CASE WHEN n=80 THEN 'deleted' ELSE 'active' END, n%4=0, false, CASE WHEN n%8=0 THEN now() ELSE '2026-12-01' END, '2026-12-01'
 FROM generate_series(1,{MEMBERS}) n;
INSERT INTO public.club_members SELECT {CLUB}, md5('u'||n)::uuid,
 CASE WHEN n=1 THEN 'owner' WHEN n<10 THEN 'agent' ELSE 'player' END,
 CASE WHEN n=1 THEN NULL WHEN n<6 THEN md5('u1')::uuid WHEN n<10 THEN md5('u'||(n-4))::uuid ELSE md5('u'||(2+n%8))::uuid END,
 n, n%5, '2026-11-01'::timestamptz+n*interval '1 hour', '2026-12-02', repeat('n',n), 'note '||n, NULL,
 CASE WHEN n=81 THEN 'pending' WHEN n%7=0 THEN NULL ELSE 'approved' END, '2026-12-03' FROM generate_series(1,{MEMBERS}) n;
INSERT INTO public.club_members(club_id,user_id,role,status) SELECT md5('other')::uuid, md5('u'||n)::uuid,'player','approved' FROM generate_series(1,20) n;
INSERT INTO public.agents SELECT {CLUB}, md5('u'||n)::uuid, n*10, n, 'active' FROM generate_series(2,9) n;
INSERT INTO public.tables VALUES (md5('t')::uuid,{CLUB},'running');
INSERT INTO public.table_seats SELECT md5('t')::uuid,{CLUB},md5('u'||n)::uuid,NULL FROM generate_series(10,16) n;
INSERT INTO public.ca_stats_member_record_daily_facts SELECT {CLUB},md5('u'||n)::uuid,n,NULL FROM generate_series(1,40) n;
INSERT INTO public.unlisted SELECT md5('u'||n)::uuid FROM unnest(ARRAY[4,5,12,20,33,55]) n;""")
    psql(BEFORE + ''.join(
        f'REVOKE ALL ON FUNCTION public.{f}(uuid) FROM PUBLIC; GRANT EXECUTE ON FUNCTION public.{f}(uuid) TO {to};'
        for f, to in (('ca_club_roster_rows', 'service_role'),
                      ('ca_club_members_summary', 'authenticated, service_role'))))
    grants = "SELECT proname, proacl, proowner, prosecdef, proconfig FROM pg_proc WHERE proname IN ('ca_club_roster_rows','ca_club_members_summary') ORDER BY 1;"
    access = psql(grants).stdout
    before = {v: seen(v) for v in VIEWERS}
    check('the roster it replaces asks more than twice per member', asked(ROSTER) > 2 * MEMBERS)
    check('viewers do see different rosters', len(set(before.values())) >= 5)

    psql(MIGRATION)
    for viewer in VIEWERS:
        check(f'{viewer}: the same rows and counts as before', seen(viewer) == before[viewer])
    check('the roster asks at most once per member', asked(ROSTER) <= MEMBERS)
    check('the summary asks at most once per member', asked(SUMMARY) <= MEMBERS)
    check('owner, grants and security settings are unchanged', psql(grants).stdout, access)
    psql("DELETE FROM public.unlisted WHERE id=md5('u20')::uuid;")
    check('a member who becomes listed appears', seen('owner') != before['owner'])
    again = psql(MIGRATION, check=False)
    check('a second run refuses', 'ROSTER_LISTING_PREIMAGE_MISMATCH' in again.stderr)
finally:
    if started:
        run(owner + [PG / 'pg_ctl', '-D', cluster / 'd', '-m', 'immediate', 'stop'], check=False)
    shutil.rmtree(cluster, ignore_errors=True)
