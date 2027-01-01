"""Execute the Player Management live-roster migration on disposable PostgreSQL.

Proves, against the real function bodies (20261231191743 then 20261231232220,
with public.ca_club_live_seats and public.fn_club_is_in_downline taken from
their own migration and production text):

  a. a signed-out caller gets nothing;
  b. a member with no downline gets no seats and no locations;
  c. an agent gets only their own downline;
  d. the owner of record gets the whole club, never a deleted profile, never a
     report older than seven days, never an unlisted player;
  e. a club that turned locations off answers none, through both doors;
  f. the writer writes only the caller's row, refuses a bad area or page,
     drops a bad detail, says nothing for a deleted profile, appends to the
     trail only on a move and prunes the caller's own old rows.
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
LIVE_SEATS = re.search(
    r'CREATE OR REPLACE FUNCTION public\.ca_club_live_seats\(.*?\$function\$;',
    next(MIGRATIONS.glob('20261121153607_*.sql')).read_text(), re.S).group(0)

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


def live(who, club):
    return json.loads(as_user(who, f"SELECT public.ca_club_roster_live('{club}');").stdout)


def say(who, *args):
    as_user(who, f"SELECT public.fn_report_presence_location({', '.join(args)});")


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
    assert q("SELECT count(*) FROM pg_proc WHERE proname = 'fn_report_presence_location'") == '1'
    q(MIGRATION)
    q("GRANT SELECT ON public.profiles TO authenticated;")  # nothing else is granted

    # One writer, and a two-argument call still reaches it.
    assert q("SELECT pronargs FROM pg_proc WHERE proname = 'fn_report_presence_location'") == '5'
    say(P1, "p_area => 'Club Arena'", "p_page => 'Lobby'")
    assert q(f"SELECT page || '|' || (active_at = reported_at) FROM public.ca_presence_location WHERE user_id = '{P1}'") == 'Lobby|true'

    # f. The writer.
    q("UPDATE public.ca_presence_location_history SET at = at - interval '5 seconds'")
    say(P1, "'Club Arena'", "'Poker Table'", "'<b>bold</b>'", f"'{T_CASH}'", 'false')
    row = q(f"SELECT page, coalesce(detail, 'NULL'), table_id FROM public.ca_presence_location WHERE user_id = '{P1}'")
    assert row == f'Poker Table|NULL|{T_CASH}', row
    say(P1, "'Somewhere Else'", "'Lobby'")
    say(P1, "'Club Arena'", "'Lobby<script>'")
    say(P1, "'Club Arena'", "''")
    assert q(f"SELECT page FROM public.ca_presence_location WHERE user_id = '{P1}'") == 'Poker Table'
    assert q(f"SELECT count(*) FROM public.ca_presence_location_history WHERE user_id = '{P1}'") == '2'
    # Idle is a report, not a move: the row says idle, the trail does not grow.
    say(P1, "'Club Arena'", "'Poker Table'", 'NULL', f"'{T_CASH}'", 'true')
    assert q(f"SELECT active_at < reported_at FROM public.ca_presence_location WHERE user_id = '{P1}'") == 't'
    assert q(f"SELECT count(*) FROM public.ca_presence_location_history WHERE user_id = '{P1}'") == '2'
    # Only the caller's own row exists to be written; nothing is granted on the tables.
    assert q("SELECT count(*) FROM public.ca_presence_location") == '1'
    for table in ('ca_presence_location', 'ca_presence_location_history', 'ca_club_presence_settings'):
        refused = as_user(P1, f"SELECT 1 FROM public.{table};", False)
        assert refused.returncode != 0 and 'permission denied' in refused.stderr, table
        refused = as_user(P1, f"DELETE FROM public.{table};", False)
        assert refused.returncode != 0 and 'permission denied' in refused.stderr, table
        refused = psql(f"SET ROLE service_role; SELECT 1 FROM public.{table};", False)
        assert refused.returncode != 0 and 'permission denied' in refused.stderr, table
    # A closed account says nothing and leaves no trail.
    say(GONE, "'Club Arena'", "'Cashier'")
    assert q(f"SELECT count(*) FROM public.ca_presence_location WHERE user_id = '{GONE}'") == '0'
    assert q(f"SELECT count(*) FROM public.ca_presence_location_history WHERE user_id = '{GONE}'") == '0'
    # The caller's own rows older than a day leave with its next move.
    q(f"""INSERT INTO public.ca_presence_location_history(user_id, area, page, at) VALUES
      ('{P1}', 'Club Arena', 'Old', now() - interval '25 hours'),
      ('{P2}', 'Club Arena', 'Old', now() - interval '25 hours');
      UPDATE public.ca_presence_location_history SET at = at - interval '5 seconds' WHERE at > now() - interval '1 hour'""")
    say(P1, "'Club Arena'", "'Watching A Table'", 'NULL', f"'{T_CASH}'", 'false')
    assert q(f"SELECT string_agg(page, ',' ORDER BY id) FROM public.ca_presence_location_history WHERE user_id = '{P1}'") \
        == 'Lobby,Poker Table,Watching A Table'
    assert q(f"SELECT count(*) FROM public.ca_presence_location_history WHERE user_id = '{P2}'") == '1'
    q(f"DELETE FROM public.ca_presence_location_history WHERE user_id = '{P2}'")

    # Fixtures the readers are asked about. A stored row for a closed account
    # and a report older than seven days exist, as production holds them.
    say(P1, "'Club Arena'", "'Poker Table'", 'NULL', f"'{T_CASH}'", 'true')
    q(f"UPDATE public.ca_presence_location SET active_at = now() - interval '10 minutes' WHERE user_id = '{P1}'")
    say(P2, "'World Hub'", "'Trivia'", "'Daily Game'", f"'{T_OTHER}'")
    say(HIDDEN, "'Club Arena'", "'Lobby'")
    q(f"""INSERT INTO public.ca_presence_location(user_id, area, page, reported_at, active_at) VALUES
      ('{P3}', 'Club Arena', 'Cashier', now() - interval '2 hours', now() - interval '2 hours'),
      ('{GONE}', 'Club Arena', 'Cashier', now(), now()),
      ('{STALE}', 'Club Arena', 'Cashier', now() - interval '8 days', now() - interval '8 days')""")

    # a. Signed out.
    refused = psql(f"SET ROLE anon; SELECT public.ca_club_roster_live('{CLUB}');", False)
    assert refused.returncode != 0 and 'permission denied' in refused.stderr
    nobody = json.loads(q(f"SET request.jwt.claim.role = 'anon'; SELECT public.ca_club_roster_live('{CLUB}')"))
    assert nobody == {'seats': [], 'locations': [], 'show_locations': False}, nobody

    # b. A member with no downline.
    for who in (LONER, P1, OUTSIDER):
        answer = live(who, CLUB)
        assert answer['seats'] == [] and answer['locations'] == [], (who, answer)

    # c. An agent reads only their own downline.
    answer = live(AGENT, CLUB)
    assert [s['user_id'] for s in answer['seats']] == [P1], answer['seats']
    assert [l['user_id'] for l in answer['locations']] == [P1], answer['locations']

    # d. The owner of record reads the whole club.
    answer = live(OWNER, CLUB)
    seats = {s['user_id']: s for s in answer['seats']}
    assert set(seats) == {P1, P2}, seats
    one = seats[P1]
    assert (one['stack'], one['buy_in_total'], one['big_blind'], one['is_sitting_out'], one['hands_played']) \
        == (250, 200, 2, True, 2), one
    two = seats[P2]  # its cash session is scoped to another table of the pool
    assert (two['stack'], two['buy_in_total'], two['is_sitting_out'], two['hands_played']) == (90, 100, False, 42), two
    assert set(one) == {'user_id', 'table_id', 'tournament_id', 'name', 'stakes', 'is_tournament', 'alias',
                        'username', 'avatar_url', 'joined_at', 'stack', 'buy_in_total', 'seated_at',
                        'big_blind', 'is_sitting_out', 'hands_played'}, sorted(one)
    where = {l['user_id']: l for l in answer['locations']}
    assert set(where) == {P1, P2, P3, HORSE, OFF_HORSE}, sorted(where)
    assert GONE not in where and STALE not in where and HIDDEN not in where
    assert set(where[P1]) == {'user_id', 'area', 'page', 'detail', 'table_id', 'table_name', 'table_stakes',
                              'idle_seconds', 'online', 'seen_at'}, sorted(where[P1])
    assert (where[P1]['page'], where[P1]['table_id'], where[P1]['table_name'], where[P1]['table_stakes'],
            where[P1]['online']) == ('Poker Table', T_CASH, 'Kings Cash', '1/2', True), where[P1]
    assert 590 <= where[P1]['idle_seconds'] <= 700, where[P1]
    # Another club's table is never named, whatever the client sent.
    assert (where[P2]['area'], where[P2]['page'], where[P2]['detail'], where[P2]['table_id'],
            where[P2]['table_name'], where[P2]['idle_seconds']) == ('World Hub', 'Trivia', 'Daily Game', None, None, 0)
    assert (where[P3]['online'], where[P3]['page']) == (False, 'Cashier') and where[P3]['seen_at']
    # A horse has no browser: the reader says what one would have, online or last seen.
    pages = {'Lobby', 'Tournament Lobby', 'Cashier', 'Leaderboard', 'Promotions', 'Rewards', 'Stats', 'Hand History'}
    assert where[HORSE]['area'] == 'Club Arena' and where[HORSE]['page'] in pages and where[HORSE]['online'] is True
    assert where[OFF_HORSE]['page'] in pages and where[OFF_HORSE]['online'] is False and where[OFF_HORSE]['seen_at']
    assert answer['show_locations'] is True
    # The service role reads what the owner reads.
    service = json.loads(q(f"SELECT public.ca_club_roster_live('{CLUB}')"))
    assert {l['user_id'] for l in service['locations']} == set(where)
    # The older door still answers for tabs on the old client.
    old = as_user(OWNER, f"SELECT user_id FROM public.ca_club_online_locations('{CLUB}');").stdout.split()
    assert set(old) == {P1, P2, HORSE}, old

    # e. The switch. Only the owner of record moves it.
    for who in (AGENT, P1, OUTSIDER):
        said = json.loads(as_user(who, f"SELECT public.fn_ca_set_club_show_locations('{CLUB}', false);").stdout)
        assert said == {'ok': False, 'reason': 'not_owner'}, said
    assert as_user(P1, f"SELECT public.fn_ca_club_show_locations('{CLUB}');").stdout.strip() == 't'
    said = json.loads(as_user(OWNER, f"SELECT public.fn_ca_set_club_show_locations('{CLUB}', false);").stdout)
    assert said == {'ok': True, 'show_locations': False}, said
    for who in (OWNER, AGENT):
        answer = live(who, CLUB)
        assert answer['locations'] == [] and answer['show_locations'] is False, answer
        assert as_user(who, f"SELECT count(*) FROM public.ca_club_online_locations('{CLUB}');").stdout.strip() == '0'
    assert {s['user_id'] for s in live(OWNER, CLUB)['seats']} == {P1, P2}  # seats are not locations
    assert json.loads(q(f"SELECT public.ca_club_roster_live('{CLUB}')"))['locations'] == []
    as_user(OWNER, f"SELECT public.fn_ca_set_club_show_locations('{CLUB}', true);")
    assert len(live(OWNER, CLUB)['locations']) == 5
    print('PASS: the live roster answer keeps its audience, the switch and the writer keep their rules')
finally:
    if started:
        run(owner + [PG / 'pg_ctl', '-D', cluster / 'd', '-m', 'immediate', 'stop'], check=False)
    shutil.rmtree(cluster, ignore_errors=True)
