"""Execute the location trail and drop-off report readers on disposable PostgreSQL.

Proves, against the real function bodies (20261231191743, 20261231232220, then
20270101040442 and 20270101154819, with public.ca_club_live_seats and public.fn_club_is_in_downline
taken from their own migration and production text):

  a. the owner of record reads a member's trail: newest first, the last 24
     hours, the time to the next page, a table named only for this club;
  b. an agent reads only their own downline; a plain member reads nothing,
     not even their own; a signed-out caller reads nothing;
  c. a closed account and an unlisted player have no trail for anyone;
  d. a horse has a trail like anyone else, its newest row is the page the
     live roster shows for it, and its rows carry the same keys as a person's;
  e. the drop-off report is refused to an agent and to a member, and its
     session arithmetic is exact on a fixed fixture, with days clamped;
  f. a trail is 50 rows at most;
  g. a club that turned locations off answers neither;
  h. an end is counted from the last report heard, once, on the page it was
     heard on: an hour at one table is not an end, and a closed account's
     counters leave with it.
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
PREDECESSOR = next(MIGRATIONS.glob('20261231191743_*.sql')).read_text()
MIGRATION = next(MIGRATIONS.glob('20261231232220_*.sql')).read_text()
READERS = next(MIGRATIONS.glob('20270101040442_*.sql')).read_text()
COUNTERS = next(MIGRATIONS.glob('20270101154819_*.sql')).read_text()
LIVE_SEATS = re.search(
    r'CREATE OR REPLACE FUNCTION public\.ca_club_live_seats\(.*?\$function\$;',
    next(MIGRATIONS.glob('20261121153607_*.sql')).read_text(), re.S).group(0)

cluster = Path(tempfile.mkdtemp(prefix='lt-'))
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
    done = run([PG / 'psql', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', socket,
                '-U', 'postgres', '-d', 'postgres'], sql, False)
    if check and done.returncode != 0:
        raise AssertionError(done.stderr)
    return done


def q(sql):
    return psql(sql).stdout.strip()


def as_user(who, sql, check=True):
    return psql(f"SET request.jwt.claim.sub = '{who}'; SET request.jwt.claim.role = 'authenticated'; "
                f"SET ROLE authenticated; {sql}", check)




def u(n):
    return f'00000000-0000-0000-0000-{n:012}'


OWNER, AGENT, P1, P2, P3, LONER, HORSE, GONE, STALE, HIDDEN, OUTSIDER, OFF_HORSE = [u(n) for n in range(1, 13)]
CLUB, OTHER_CLUB = u(101), u(102)
T_CASH, T_LIGHT, T_OTHER, T_HOST = u(201), u(202), u(203), u(204)
S1, S2 = u(301), u(302)
CPS1, CPS2 = u(401), u(402)

try:
    run(owner + [PG / 'initdb', '-D', cluster / 'd', '-U', 'postgres',
                 '--auth-local=trust', '--auth-host=reject', '--no-locale', '-E', 'UTF8'])
    run(owner + [PG / 'pg_ctl', '-D', cluster / 'd', '-l', cluster / 'log', '-o',
                 f"-k {socket} -c listen_addresses=''", '-w', 'start'])
    started = True
    q(f"""CREATE SCHEMA auth;
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
 SELECT coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''),
   nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid $$;
CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$
 SELECT coalesce(nullif(current_setting('request.jwt.claim.role', true), ''),
   nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role') $$;
CREATE TABLE public.profiles(id uuid PRIMARY KEY, alias text, username text, display_name text,
  first_name text, last_name text, full_name text, avatar_url text, arena_avatar_url text,
  is_horse boolean, is_online boolean, last_seen timestamptz, status text, listed boolean DEFAULT true);
CREATE TABLE public.clubs(id uuid PRIMARY KEY, owner_id uuid, name text);
CREATE TABLE public.club_members(club_id uuid, user_id uuid, agent_id uuid, status text, role text);
CREATE TABLE public.tables(id uuid PRIMARY KEY, club_id uuid, name text, stakes text, status text,
  is_deleted boolean, tournament_id uuid, big_blind numeric);
CREATE TABLE public.table_seats(id uuid PRIMARY KEY, table_id uuid, user_id uuid, club_id uuid,
  stack numeric, joined_at timestamptz, left_at timestamptz, is_sitting_out boolean);
CREATE TABLE public.cash_player_session(id uuid PRIMARY KEY, player_id uuid, table_id uuid,
  scope_type text, scope_id uuid, baseline numeric, opened_at timestamptz, closed_at timestamptz);
CREATE TABLE public.lightning_pool_session(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  cash_player_session_id uuid, anchor_seat_id uuid, player_id uuid, exited_at timestamptz, hands integer);
CREATE TABLE public.ca_hand_facts(hand_id uuid DEFAULT gen_random_uuid(), user_id uuid, table_id uuid,
  tournament_id uuid, played_at timestamptz);
CREATE FUNCTION public.fn_arena_name(text, text, text, text, text, text) RETURNS text
 LANGUAGE sql IMMUTABLE AS $$ SELECT coalesce($1, $2, $3) $$;
CREATE FUNCTION public.fn_cashier_member_is_active(uuid, uuid) RETURNS boolean
 LANGUAGE sql STABLE AS $$ SELECT true $$;
CREATE FUNCTION public.ca_viewer_sees_certification_identities() RETURNS boolean
 LANGUAGE sql STABLE AS $$ SELECT false $$;
CREATE FUNCTION public.ca_is_reserved_certification_identity(uuid) RETURNS boolean
 LANGUAGE sql STABLE AS $$ SELECT false $$;
CREATE FUNCTION public.fn_ca_listed_player(p_id uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$
 SELECT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = p_id AND p.listed) $$;
CREATE OR REPLACE FUNCTION public.fn_club_is_in_downline(p_club_id uuid, p_upline_user_id uuid, p_member_user_id uuid)
 RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $function$
 WITH RECURSIVE chain(parent,depth,path) AS (
  SELECT m.agent_id,1,ARRAY[m.user_id] FROM public.club_members m
  WHERE m.club_id=p_club_id AND m.user_id=p_member_user_id AND m.agent_id IS NOT NULL
   AND p_upline_user_id IS NOT NULL AND p_member_user_id IS NOT NULL AND p_upline_user_id<>p_member_user_id
   AND public.fn_cashier_member_is_active(m.club_id,m.user_id)
  UNION ALL
  SELECT m.agent_id,c.depth+1,c.path||m.user_id FROM chain c
  JOIN public.club_members m ON m.club_id=p_club_id AND m.user_id=c.parent
  WHERE c.depth<20 AND m.agent_id IS NOT NULL AND NOT m.user_id=ANY(c.path)
   AND public.fn_cashier_member_is_active(m.club_id,m.user_id)
 ) SELECT EXISTS(SELECT 1 FROM chain WHERE parent=p_upline_user_id)
$function$;
GRANT USAGE ON SCHEMA public, auth TO anon, authenticated, service_role;
{LIVE_SEATS}
REVOKE ALL ON FUNCTION public.ca_club_live_seats(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ca_club_live_seats(uuid) TO authenticated, service_role;

INSERT INTO public.clubs VALUES ('{CLUB}', '{OWNER}', 'Club'), ('{OTHER_CLUB}', '{OUTSIDER}', 'Other');
INSERT INTO public.profiles(id, alias, username, is_horse, is_online, last_seen, status, listed) VALUES
 ('{OWNER}', 'Owner', 'owner', false, true, now(), 'active', true),
 ('{AGENT}', 'Agent', 'agent', false, true, now(), 'active', true),
 ('{P1}', 'One', 'one', false, true, now(), 'active', true),
 ('{P2}', 'Two', 'two', false, true, now(), 'active', true),
 ('{P3}', 'Three', 'three', false, false, now() - interval '2 hours', 'active', true),
 ('{LONER}', 'Loner', 'loner', false, true, now(), 'active', true),
 ('{HORSE}', 'Horse', 'horse', true, true, now(), 'active', true),
 ('{OFF_HORSE}', 'Resting', 'resting', true, false, now() - interval '3 hours', 'active', true),
 ('{GONE}', 'Gone', 'gone', false, true, now(), 'deleted', true),
 ('{STALE}', 'Stale', 'stale', false, false, now() - interval '1 hour', 'active', true),
 ('{HIDDEN}', 'Hidden', 'hidden', false, true, now(), 'active', false),
 ('{OUTSIDER}', 'Outsider', 'outsider', false, true, now(), 'active', true);
INSERT INTO public.club_members(club_id, user_id, agent_id, status, role) VALUES
 ('{CLUB}', '{OWNER}', NULL, 'active', 'owner'), ('{CLUB}', '{AGENT}', NULL, 'active', 'agent'),
 ('{CLUB}', '{P1}', '{AGENT}', 'active', 'member'), ('{CLUB}', '{P2}', NULL, 'active', 'member'),
 ('{CLUB}', '{P3}', NULL, 'approved', 'member'), ('{CLUB}', '{LONER}', NULL, 'active', 'member'),
 ('{CLUB}', '{HORSE}', NULL, 'active', 'member'), ('{CLUB}', '{OFF_HORSE}', NULL, 'active', 'member'),
 ('{CLUB}', '{GONE}', NULL, 'active', 'member'),
 ('{CLUB}', '{STALE}', NULL, 'active', 'member'), ('{CLUB}', '{HIDDEN}', NULL, 'active', 'member'),
 ('{OTHER_CLUB}', '{OUTSIDER}', NULL, 'active', 'owner');
INSERT INTO public.tables VALUES
 ('{T_CASH}', '{CLUB}', 'Kings Cash', '1/2', 'running', false, NULL, 2),
 ('{T_LIGHT}', '{CLUB}', 'Lightning', '0.5/1', 'running', false, NULL, 1),
 ('{T_HOST}', '{CLUB}', 'Host', '0.5/1', 'running', false, NULL, 1),
 ('{T_OTHER}', '{OTHER_CLUB}', 'Elsewhere', '5/10', 'running', false, NULL, 10);
INSERT INTO public.table_seats VALUES
 ('{S1}', '{T_CASH}', '{P1}', '{CLUB}', 250, now() - interval '30 minutes', NULL, true),
 ('{S2}', '{T_LIGHT}', '{P2}', '{CLUB}', 90, now() - interval '20 minutes', NULL, false);
INSERT INTO public.cash_player_session VALUES
 ('{CPS1}', '{P1}', '{T_CASH}', 'table', '{T_CASH}', 200, now() - interval '30 minutes', NULL),
 ('{CPS2}', '{P2}', '{T_HOST}', 'table', '{T_HOST}', 100, now() - interval '20 minutes', NULL);
INSERT INTO public.lightning_pool_session(cash_player_session_id, anchor_seat_id, player_id, exited_at, hands) VALUES
 ('{CPS2}', '{S2}', '{P2}', NULL, 40), ('{CPS2}', NULL, '{P2}', now(), 2);
INSERT INTO public.ca_hand_facts(user_id, table_id, tournament_id, played_at) VALUES
 ('{P1}', '{T_CASH}', NULL, now() - interval '10 minutes'), ('{P1}', '{T_CASH}', NULL, now() - interval '5 minutes'),
 ('{P1}', '{T_CASH}', NULL, now() - interval '2 hours'), ('{P1}', '{T_OTHER}', NULL, now() - interval '5 minutes');
""")
    q(PREDECESSOR)
    q(MIGRATION)
    q(READERS)
    # Two moves the trail held before the counters existed, and one too old.
    q(f"""INSERT INTO public.ca_presence_location_history(user_id, area, page, at) VALUES
      ('{LONER}', 'Club Arena', 'Help', now() - interval '2 hours'),
      ('{LONER}', 'Club Arena', 'Help', now() - interval '2 hours'),
      ('{LONER}', 'Club Arena', 'Old', now() - interval '25 hours')""")
    q(COUNTERS)
    assert q("SELECT page, visits, ended FROM public.ca_presence_page_hours") == 'Help|2|0'
    q("DELETE FROM public.ca_presence_page_hours; DELETE FROM public.ca_presence_location_history;")
    q("GRANT SELECT ON public.profiles TO authenticated;")  # nothing else is granted

    def trail(who, member, club=CLUB):
        return json.loads(as_user(who, f"SELECT public.ca_member_location_trail('{club}', '{member}');").stdout)

    def report(who, days=None, club=CLUB):
        arg = '' if days is None else f', {days}'
        answer = json.loads(as_user(who, f"SELECT public.ca_club_dropoff_report('{club}'{arg});").stdout)
        assert answer.pop('since'), 'the report says when counting began'
        return answer

    EMPTY = {'show_locations': True, 'rows': []}
    REFUSED = {'show_locations': True, 'days': 7, 'history_hours': 720, 'sessions': 0, 'pages': []}
    KEYS = {'area', 'page', 'detail', 'table_id', 'table_name', 'at', 'seconds'}
    PAGES = {'Lobby', 'Tournament Lobby', 'Cashier', 'Leaderboard', 'Promotions', 'Rewards', 'Stats', 'Hand History'}

    # The fixed fixture. Rows exist for a closed account, an unlisted player
    # and another club's member, as production can hold them.
    q(f"""INSERT INTO public.ca_presence_location_history(user_id, area, page, detail, table_id, at) VALUES
      ('{P1}', 'Club Arena', 'Rewards', NULL, NULL, now() - interval '25 hours'),
      ('{P1}', 'Club Arena', 'Lobby', NULL, NULL, now() - interval '3 hours'),
      ('{P1}', 'Club Arena', 'Cashier', 'Deposit', '{T_OTHER}', now() - interval '170 minutes'),
      ('{P1}', 'Club Arena', 'Poker Table', NULL, '{T_CASH}', now() - interval '60 minutes'),
      ('{P1}', 'Club Arena', 'Lobby', NULL, NULL, now() - interval '58 minutes'),
      ('{P2}', 'World Hub', 'Stats', NULL, NULL, now() - interval '3 days'),
      ('{P2}', 'Club Arena', 'Lobby', NULL, NULL, now() - interval '10 minutes'),
      ('{P3}', 'Club Arena', 'Cashier', NULL, NULL, now() - interval '5 hours'),
      ('{GONE}', 'Club Arena', 'Lobby', NULL, NULL, now() - interval '2 hours'),
      ('{HIDDEN}', 'Club Arena', 'Promotions', NULL, NULL, now() - interval '20 minutes'),
      ('{OUTSIDER}', 'Club Arena', 'Lobby', NULL, NULL, now() - interval '2 hours')""")

    # a. The owner of record reads a member's trail.
    answer = trail(OWNER, P1)
    assert answer['show_locations'] is True
    rows = answer['rows']
    assert [(r['page'], r['seconds']) for r in rows] == [
        ('Lobby', None), ('Poker Table', 120), ('Cashier', 6600), ('Lobby', 600)], rows
    assert all(set(r) == KEYS for r in rows), rows
    assert (rows[1]['table_id'], rows[1]['table_name']) == (T_CASH, 'Kings Cash'), rows[1]
    # Another club's table is never named, whatever the client sent.
    assert (rows[2]['detail'], rows[2]['table_id'], rows[2]['table_name']) == ('Deposit', None, None), rows[2]
    assert [r['at'] for r in rows] == sorted((r['at'] for r in rows), reverse=True)
    # The service role reads what the owner reads.
    assert json.loads(q(f"SELECT public.ca_member_location_trail('{CLUB}', '{P1}')")) == answer

    # b. An agent reads only their own downline; a member reads nothing.
    assert trail(AGENT, P1) == answer
    assert trail(AGENT, P2) == EMPTY and trail(AGENT, AGENT) == EMPTY
    for who in (P1, LONER, OUTSIDER):
        for member in (P1, P2, who):
            assert trail(who, member) == EMPTY, (who, member)
    # A member of another club is not read through this one, and a null asks nothing.
    assert trail(OWNER, OUTSIDER) == EMPTY
    assert trail(OUTSIDER, P1, OTHER_CLUB) == EMPTY
    refused = psql(f"SET ROLE anon; SELECT public.ca_member_location_trail('{CLUB}', '{P1}');", False)
    assert refused.returncode != 0 and 'permission denied' in refused.stderr
    refused = psql(f"SET ROLE anon; SELECT public.ca_club_dropoff_report('{CLUB}');", False)
    assert refused.returncode != 0 and 'permission denied' in refused.stderr
    nobody = json.loads(q(f"SET request.jwt.claim.role = 'anon'; SELECT public.ca_member_location_trail('{CLUB}', '{P1}')"))
    assert nobody == {'show_locations': False, 'rows': []}, nobody
    nobody = json.loads(q(f"SET request.jwt.claim.role = 'anon'; SELECT public.ca_club_dropoff_report('{CLUB}') - 'since'"))
    assert nobody == {**REFUSED, 'show_locations': False}, nobody
    # Nothing is granted on the table itself.
    refused = as_user(OWNER, "SELECT 1 FROM public.ca_presence_location_history;", False)
    assert refused.returncode != 0 and 'permission denied' in refused.stderr

    # c. A closed account and an unlisted player have no trail for anyone.
    assert trail(OWNER, GONE) == EMPTY and trail(OWNER, HIDDEN) == EMPTY
    assert json.loads(q(f"SELECT public.ca_member_location_trail('{CLUB}', '{GONE}')")) == EMPTY

    # d. A horse has a trail, and its newest row is the page the roster shows.
    for horse in (HORSE, OFF_HORSE):
        both = json.loads(as_user(OWNER, f"""SELECT jsonb_build_object(
            't', public.ca_member_location_trail('{CLUB}', '{horse}'),
            'r', public.ca_club_roster_live('{CLUB}'));""").stdout)
        rows = both['t']['rows']
        shown = next(l for l in both['r']['locations'] if l['user_id'] == horse)
        assert 1 <= len(rows) <= 50, len(rows)
        assert all(set(r) == KEYS for r in rows), rows[0]
        assert all(r['area'] == 'Club Arena' and r['page'] in PAGES and r['detail'] is None
                   and r['table_id'] is None and r['table_name'] is None for r in rows), rows
        assert rows[0]['page'] == shown['page'] and rows[0]['seconds'] is None, (rows[0], shown)
        assert all(a['page'] != b['page'] for a, b in zip(rows, rows[1:])), 'a trail row is a move'
        assert all(r['seconds'] is not None and r['seconds'] >= 0 for r in rows[1:]), rows
    late = q(f"""SELECT (public.ca_member_location_trail('{CLUB}', '{OFF_HORSE}') -> 'rows' -> 0 ->> 'at')::timestamptz
                 <= (SELECT last_seen FROM public.profiles WHERE id = '{OFF_HORSE}')""")
    assert late == 't', 'an offline horse has no page after its last heartbeat'
    # An agent does not read a horse outside their downline either.
    assert trail(AGENT, HORSE) == EMPTY
    # A horse away for more than a day has no rows, like a person.
    q(f"UPDATE public.profiles SET last_seen = now() - interval '30 hours' WHERE id = '{OFF_HORSE}'")
    assert trail(OWNER, OFF_HORSE) == EMPTY
    q(f"UPDATE public.profiles SET last_seen = now() - interval '3 hours' WHERE id = '{OFF_HORSE}'")

    # e. The drop-off report: refused to an agent and to a member.
    for who in (AGENT, P1, LONER, OUTSIDER):
        assert report(who) == REFUSED, who
        assert report(who, 30) == {**REFUSED, 'days': 30}, who
    # The arithmetic on a fixed fixture, seven days. Counted hours: P1 began two
    # Lobby visits and a Cashier one and ended at the Cashier; P2 ended at Stats
    # three days ago. Gone now and not back: P3, last heard at the Cashier five
    # hours ago. Heard four minutes ago, so still here: P1 in the Lobby.
    # The closed account, the unlisted player and the other club's member are not counted.
    q(f"""INSERT INTO public.ca_presence_page_hours(user_id, hour, area, page, visits, ended) VALUES
      ('{P1}', date_trunc('hour', now() - interval '3 hours'), 'Club Arena', 'Lobby', 2, 0),
      ('{P1}', date_trunc('hour', now() - interval '3 hours'), 'Club Arena', 'Cashier', 1, 1),
      ('{P2}', date_trunc('hour', now() - interval '3 days'), 'World Hub', 'Stats', 1, 1),
      ('{P3}', date_trunc('hour', now() - interval '5 hours'), 'Club Arena', 'Cashier', 1, 0),
      ('{P2}', date_trunc('hour', now() - interval '20 days'), 'Club Arena', 'Help', 1, 1),
      ('{GONE}', date_trunc('hour', now() - interval '2 hours'), 'Club Arena', 'Lobby', 9, 9),
      ('{HIDDEN}', date_trunc('hour', now() - interval '2 hours'), 'Club Arena', 'Lobby', 9, 9),
      ('{OUTSIDER}', date_trunc('hour', now() - interval '2 hours'), 'Club Arena', 'Lobby', 9, 9);
    INSERT INTO public.ca_presence_location(user_id, area, page, reported_at, active_at) VALUES
      ('{P1}', 'Club Arena', 'Lobby', now() - interval '4 minutes', now() - interval '4 minutes'),
      ('{P3}', 'Club Arena', 'Cashier', now() - interval '5 hours', now() - interval '5 hours'),
      ('{GONE}', 'Club Arena', 'Lobby', now() - interval '5 hours', now() - interval '5 hours')""")
    answer = report(OWNER)
    assert (answer['show_locations'], answer['days'], answer['history_hours'], answer['sessions']) == (True, 7, 720, 3), answer
    assert answer['pages'] == [
        {'area': 'Club Arena', 'page': 'Cashier', 'visits': 2, 'ended_here': 2, 'share': 0.667},
        {'area': 'World Hub', 'page': 'Stats', 'visits': 1, 'ended_here': 1, 'share': 0.333},
        {'area': 'Club Arena', 'page': 'Lobby', 'visits': 2, 'ended_here': 0, 'share': 0},
    ], answer['pages']
    assert json.loads(q(f"SELECT public.ca_club_dropoff_report('{CLUB}') - 'since'")) == answer
    # One day leaves out Stats; thirty days brings in the twenty day old end.
    answer = report(OWNER, 1)
    assert (answer['days'], answer['sessions']) == (1, 2), answer
    assert [(p['page'], p['visits'], p['ended_here'], p['share']) for p in answer['pages']] == [
        ('Cashier', 2, 2, 1), ('Lobby', 2, 0, 0)], answer['pages']
    assert report(OWNER, 30)['sessions'] == 4
    assert report(OWNER, 0)['days'] == 1 and report(OWNER, 99)['days'] == 30
    assert report(OWNER, 'NULL')['days'] == 7
    # A club's owner does not read another club.
    assert report(OWNER, None, OTHER_CLUB) == REFUSED

    # f. A trail is 50 rows at most, the newest 50.
    q(f"""INSERT INTO public.ca_presence_location_history(user_id, area, page, at)
          SELECT '{P2}', 'Club Arena', 'Page ' || n, now() - make_interval(mins => 400 - n)
            FROM generate_series(1, 60) n""")
    rows = trail(OWNER, P2)['rows']
    assert len(rows) == 50 and rows[0]['page'] == 'Lobby' and rows[1]['page'] == 'Page 60' \
        and rows[-1]['page'] == 'Page 12', (len(rows), rows[0], rows[-1])
    assert rows[-1]['seconds'] == 60, rows[-1]

    # g. The switch: a club that turned locations off answers neither.
    as_user(OWNER, f"SELECT public.fn_ca_set_club_show_locations('{CLUB}', false);")
    for who in (OWNER, AGENT):
        assert trail(who, P1) == {'show_locations': False, 'rows': []}, who
        assert report(who) == {**REFUSED, 'show_locations': False}, who
    assert json.loads(q(f"SELECT public.ca_member_location_trail('{CLUB}', '{HORSE}')")) == {'show_locations': False, 'rows': []}
    as_user(OWNER, f"SELECT public.fn_ca_set_club_show_locations('{CLUB}', true);")
    assert len(trail(OWNER, P1)['rows']) == 4
    # h. The writer. LONER opens a table and is heard once a minute for an hour.
    q("DELETE FROM public.ca_presence_page_hours; DELETE FROM public.ca_presence_location;")

    def says(who, page):
        as_user(who, f"SELECT public.fn_report_presence_location('Club Arena', '{page}');")

    def ago(who, minutes):
        q(f"UPDATE public.ca_presence_location SET reported_at = now() - interval '{minutes} minutes' WHERE user_id = '{who}'")

    def counted(who):
        return q(f"""SELECT string_agg(page || ':' || v || ':' || e, ',' ORDER BY page) FROM (
                     SELECT page, sum(visits) v, sum(ended) e FROM public.ca_presence_page_hours
                      WHERE user_id = '{who}' GROUP BY page) x""")

    says(LONER, 'Poker Table')
    for _ in range(3):
        ago(LONER, 20)
        says(LONER, 'Poker Table')
    says(LONER, 'Lobby')
    assert counted(LONER) == 'Lobby:1:0,Poker Table:1:0', counted(LONER)
    assert report(OWNER, 1)['sessions'] == 0, 'an hour at one table is not a session that ended there'
    # Gone for forty minutes: the report has the end at once, before any return.
    ago(LONER, 40)
    gone = report(OWNER, 1)
    assert (gone['sessions'], gone['pages'][0]['page'], gone['pages'][0]['ended_here']) == (1, 'Lobby', 1), gone
    # Back on the same page: one end, a second visit, and nothing counted twice.
    says(LONER, 'Lobby')
    assert counted(LONER) == 'Lobby:2:1,Poker Table:1:0', counted(LONER)
    assert report(OWNER, 1)['sessions'] == 1
    says(LONER, 'Lobby')
    assert counted(LONER) == 'Lobby:2:1,Poker Table:1:0', 'the same place said again counts nothing'
    # Back on another page: the end stays on the page they were last heard on.
    ago(LONER, 90)
    says(LONER, 'Cashier')
    assert counted(LONER) == 'Cashier:1:0,Lobby:2:2,Poker Table:1:0', counted(LONER)
    # The account's own hours past 31 days leave in its own call; nobody else's do.
    q(f"""INSERT INTO public.ca_presence_page_hours(user_id, hour, area, page, visits) VALUES
          ('{LONER}', now() - interval '32 days', 'Club Arena', 'Help', 1), ('{P2}', now() - interval '32 days', 'Club Arena', 'Help', 1)""")
    says(LONER, 'Lobby')
    assert 'Help' not in counted(LONER) and counted(P2) == 'Help:1:0'
    # Nobody reads or writes the counters directly, and a closed account keeps none.
    refused = as_user(OWNER, "SELECT 1 FROM public.ca_presence_page_hours;", False)
    assert refused.returncode != 0 and 'permission denied' in refused.stderr
    q(f"DELETE FROM public.ca_presence_location WHERE user_id = '{LONER}'")
    assert counted(LONER) == '' and counted(P2) == 'Help:1:0'
    # The file's own probes pass again over a database that holds trails.
    q(COUNTERS)
    print('PASS: the location trail and the drop-off report keep the live roster audience')
finally:
    if started:
        run(owner + [PG / 'pg_ctl', '-D', cluster / 'd', '-m', 'immediate', 'stop'], check=False)
    shutil.rmtree(cluster, ignore_errors=True)
