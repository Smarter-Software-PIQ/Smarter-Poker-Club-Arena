"""Execute the club attention alerts migrations on disposable PostgreSQL.

Proves, against the real function bodies (20270101040852 and 20270101040854,
with the bell's own silence trigger, type map, notification door and the
location switch taken from their migrations):

  a. off by default: the tick evaluates no club and sends nothing;
  b. only the owner of record reads or changes the switch; a threshold outside
     20 to 2000 big blinds is refused; nothing is granted on the tables and the
     tick and evaluator are not callable by any client role;
  c. turning it on replays nothing that is already true;
  d. one alert per member per cash session, and a new session alerts again;
  e. the owner's own account is never alerted about, nor a closed account, an
     unlisted player, a non-member, a tournament seat or a small loss;
  f. a horse is alerted about exactly as a person is;
  g. at the cashier with an empty wallet alerts once per visit, never for a
     club that turned member locations off, never for a seated member;
  h. an owner who turned the type off in the bell receives nothing: the row is
     stored already read and never queued for the phone;
  i. at most ten alerts a club a tick.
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


def text(prefix):
    return next(MIGRATIONS.glob(f'{prefix}_*.sql')).read_text()


def function(prefix, name):
    found = re.search(
        rf'CREATE OR REPLACE FUNCTION public\.{name}\(.*?AS (\$\w*\$).*?\1;', text(prefix), re.S)
    assert found, (prefix, name)
    return found.group(0)


MAP = text('20270101040852')
MIGRATION = text('20270101040854')
SILENCE = function('20261218140843', 'fn_notification_type_turned_off_silences')
ROW_KEY = function('20261218051241', 'fn_notification_row_pref_key')
PREF_OFF = function('20261218051241', 'fn_notification_pref_off')
RAISE = function('20261222081500', 'fn_raise_notification')
SHOW = function('20261231232220', 'fn_ca_club_show_locations')
OLD_MAP = function('20261231222015', 'fn_notification_type_pref_key')

cluster = Path(tempfile.mkdtemp(prefix='aa-'))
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


def call(who, sql):
    return json.loads(as_user(who, f'SELECT {sql};').stdout)


def tick():
    return json.loads(q('SELECT public.fn_ca_club_attention_alerts_tick()'))


def notices(who):
    out = q(f"""SELECT coalesce(json_agg(json_build_object('title', title, 'message', message,
      'link', link, 'read', read, 'kind', data ->> 'kind', 'member', data ->> 'member_id',
      'push', data ->> '_push') ORDER BY created_at, message), '[]')
      FROM public.notifications WHERE user_id = '{who}' AND type = 'member_attention'""")
    return json.loads(out)


def u(n):
    return f'00000000-0000-0000-0000-{n:012}'


OWNER, STUCK, WINNER, HORSE, GONE, HIDDEN, BROKE, SEATED_BROKE, OUTSIDER, STRANGER, SMALL, TOURNEY = \
    [u(n) for n in range(1, 13)]
CLUB, OTHER_CLUB = u(101), u(102)
T_CASH, T_LIGHT, T_MTT = u(201), u(202), u(203)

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
CREATE TABLE public.profiles(id uuid PRIMARY KEY, alias text, is_horse boolean, is_online boolean,
  last_seen timestamptz, status text, listed boolean DEFAULT true);
CREATE TABLE public.clubs(id uuid PRIMARY KEY, owner_id uuid, name text, member_count integer,
  retired_at timestamptz);
CREATE TABLE public.club_members(club_id uuid, user_id uuid, status text, chip_balance numeric,
  PRIMARY KEY (club_id, user_id));
CREATE TABLE public.tables(id uuid PRIMARY KEY, club_id uuid, name text, status text,
  is_deleted boolean, tournament_id uuid, big_blind numeric);
CREATE TABLE public.table_seats(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), table_id uuid, user_id uuid,
  club_id uuid, stack numeric, left_at timestamptz);
CREATE TABLE public.cash_player_session(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), player_id uuid,
  table_id uuid, scope_type text, scope_id uuid, baseline numeric, opened_at timestamptz DEFAULT now(),
  closed_at timestamptz);
CREATE TABLE public.lightning_pool_session(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  cash_player_session_id uuid, anchor_seat_id uuid, player_id uuid, exited_at timestamptz);
CREATE TABLE public.ca_presence_location(user_id uuid PRIMARY KEY, area text, page text,
  reported_at timestamptz, active_at timestamptz);
CREATE TABLE public.ca_club_presence_settings(club_id uuid PRIMARY KEY, show_locations boolean NOT NULL DEFAULT true);
CREATE TABLE public.notification_preferences(user_id uuid PRIMARY KEY, push_type_prefs jsonb);
CREATE TABLE public.notifications(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL,
  type text NOT NULL, title text NOT NULL, message text, data jsonb DEFAULT '{{}}', read boolean DEFAULT false,
  is_read boolean DEFAULT false, created_at timestamptz DEFAULT clock_timestamp(), action_url text, link text);
CREATE TABLE public.push_outbox(id bigint GENERATED ALWAYS AS IDENTITY, recipient_user_id uuid, title text,
  body text, event text, related_entity_id uuid);
CREATE FUNCTION public.fn_notify_display_name(p uuid) RETURNS text LANGUAGE sql STABLE AS $$
 SELECT coalesce((SELECT alias FROM public.profiles WHERE id = p), 'Someone') $$;
CREATE FUNCTION public.ca_is_reserved_certification_identity(uuid) RETURNS boolean
 LANGUAGE sql STABLE AS $$ SELECT false $$;
CREATE FUNCTION public.fn_ca_listed_player(p_id uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = p_id AND p.listed) $$;
GRANT USAGE ON SCHEMA public, auth TO anon, authenticated, service_role;
{SHOW}
{PREF_OFF}
{OLD_MAP}
{ROW_KEY}
{SILENCE}
{RAISE}
CREATE TRIGGER ab_notification_type_turned_off BEFORE INSERT ON public.notifications
 FOR EACH ROW EXECUTE FUNCTION public.fn_notification_type_turned_off_silences();
-- Stand-in for the phone bridge's ordinary branch: a row carrying data._push is never queued.
CREATE FUNCTION public.mirror_stub() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.data ->> '_push' IS NULL THEN
  INSERT INTO public.push_outbox(recipient_user_id, title, body, event, related_entity_id)
  VALUES (NEW.user_id, NEW.title, NEW.message, NEW.type, NEW.id);
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER trg_mirror_notification_to_push_outbox AFTER INSERT ON public.notifications
 FOR EACH ROW EXECUTE FUNCTION public.mirror_stub();

INSERT INTO public.clubs VALUES ('{CLUB}', '{OWNER}', 'Club JAQK', 12, NULL),
 ('{OTHER_CLUB}', '{OUTSIDER}', 'Other', 1, NULL);
INSERT INTO public.profiles(id, alias, is_horse, is_online, last_seen, status, listed) VALUES
 ('{OWNER}', 'Owner', false, true, now(), 'active', true),
 ('{STUCK}', 'RiverRita', false, true, now(), 'active', true),
 ('{WINNER}', 'Winner', false, true, now(), 'active', true),
 ('{HORSE}', 'Thunder', true, true, now(), 'active', true),
 ('{GONE}', 'Gone', false, true, now(), 'deleted', true),
 ('{HIDDEN}', 'Hidden', false, true, now(), 'active', false),
 ('{BROKE}', 'Busto', false, true, now(), 'active', true),
 ('{SEATED_BROKE}', 'SeatedBusto', false, true, now(), 'active', true),
 ('{OUTSIDER}', 'Outsider', false, true, now(), 'active', true),
 ('{STRANGER}', 'Stranger', false, true, now(), 'active', true),
 ('{SMALL}', 'Small', false, true, now(), 'active', true),
 ('{TOURNEY}', 'Tourney', false, true, now(), 'active', true);
INSERT INTO public.club_members(club_id, user_id, status, chip_balance) VALUES
 ('{CLUB}', '{OWNER}', 'active', 0), ('{CLUB}', '{STUCK}', 'active', 50),
 ('{CLUB}', '{WINNER}', 'active', 50), ('{CLUB}', '{HORSE}', 'active', 50),
 ('{CLUB}', '{GONE}', 'active', 0), ('{CLUB}', '{HIDDEN}', 'active', 0),
 ('{CLUB}', '{BROKE}', 'approved', 0.00), ('{CLUB}', '{SEATED_BROKE}', 'active', 0),
 ('{CLUB}', '{SMALL}', 'active', 50), ('{CLUB}', '{TOURNEY}', 'active', 50),
 ('{OTHER_CLUB}', '{OUTSIDER}', 'active', 0);
INSERT INTO public.tables VALUES
 ('{T_CASH}', '{CLUB}', 'NLH Classic 1/2', 'running', false, NULL, 2),
 ('{T_LIGHT}', '{CLUB}', 'Lightning 0.5/1', 'running', false, NULL, 1),
 ('{T_MTT}', '{CLUB}', 'Nightly', 'running', false, '{u(900)}', 100);
""")
    q(MAP)
    q(MIGRATION)
    assert q("SELECT public.fn_notification_type_pref_key('member_attention')") == 'member_attention'

    def seat(who, table, stack, baseline, lightning=False):
        seat_id = q(f"INSERT INTO public.table_seats(table_id, user_id, club_id, stack) "
                    f"VALUES ('{table}', '{who}', '{CLUB}', {stack}) RETURNING id")
        if baseline is None:
            return seat_id
        scope = u(999) if lightning else table
        session = q(f"INSERT INTO public.cash_player_session(player_id, table_id, scope_type, scope_id, baseline) "
                    f"VALUES ('{who}', '{scope}', 'table', '{scope}', {baseline}) RETURNING id")
        if lightning:
            q(f"INSERT INTO public.lightning_pool_session(cash_player_session_id, anchor_seat_id, player_id) "
              f"VALUES ('{session}', '{seat_id}', '{who}')")
        return seat_id

    def at_cashier(who, page='Cashier', age='0 minutes'):
        q(f"""INSERT INTO public.ca_presence_location VALUES ('{who}', 'Club Arena', '{page}',
          now() - interval '{age}', now()) ON CONFLICT (user_id) DO UPDATE
          SET page = excluded.page, reported_at = excluded.reported_at""")

    # Already true before anybody turns anything on.
    seat(STUCK, T_CASH, 126.40, 400)          # down 273.60 = 136.8 big blinds
    seat(OWNER, T_CASH, 0, 1000)              # the owner's own seat
    seat(GONE, T_CASH, 0, 1000)
    seat(HIDDEN, T_CASH, 0, 1000)
    seat(SMALL, T_CASH, 300, 400)             # down 50 big blinds
    seat(WINNER, T_CASH, 900, 400)
    seat(TOURNEY, T_MTT, 0, None)
    seat(STRANGER, T_CASH, 0, 1000)           # the club's stamp, not a member
    seat(SEATED_BROKE, T_MTT, 1500, None)
    for who in (BROKE, SEATED_BROKE, GONE, HIDDEN, OWNER):
        at_cashier(who)

    # a. Off by default.
    assert tick() == {'clubs': 0, 'sent': 0}
    assert q('SELECT count(*) FROM public.notifications') == '0'
    assert call(OWNER, f"public.fn_ca_club_attention_alerts('{CLUB}')") == \
        {'ok': True, 'enabled': False, 'stuck_threshold': 100}

    # b. Who may read and change it.
    for who in (STUCK, OUTSIDER):
        assert call(who, f"public.fn_ca_set_club_attention_alerts('{CLUB}', true, 100)") == \
            {'ok': False, 'reason': 'not_owner'}
        assert call(who, f"public.fn_ca_club_attention_alerts('{CLUB}')") == {'ok': False, 'reason': 'not_owner'}
    assert json.loads(q(f"SELECT public.fn_ca_set_club_attention_alerts('{CLUB}', true, 100)")) == \
        {'ok': False, 'reason': 'not_signed_in'}
    refused = psql(f"SET ROLE anon; SELECT public.fn_ca_set_club_attention_alerts('{CLUB}', true, 100);", False)
    assert refused.returncode != 0 and 'permission denied' in refused.stderr
    for bad in (19, 2001, 0, -100):
        assert call(OWNER, f"public.fn_ca_set_club_attention_alerts('{CLUB}', true, {bad})")['reason'] == 'bad_threshold'
    assert tick() == {'clubs': 0, 'sent': 0}
    for role in ('authenticated', 'service_role', 'anon'):
        for fn in ('fn_ca_club_attention_alerts_tick()', f"fn_ca_club_attention_evaluate('{CLUB}', true)"):
            refused = psql(f'SET ROLE {role}; SELECT public.{fn};', False)
            assert refused.returncode != 0 and 'permission denied' in refused.stderr, (role, fn)
        for table in ('ca_club_attention_alert_settings', 'ca_club_attention_alerts_sent'):
            refused = psql(f'SET ROLE {role}; SELECT 1 FROM public.{table};', False)
            assert refused.returncode != 0 and 'permission denied' in refused.stderr, (role, table)

    # c. Turning it on replays nothing.
    assert call(OWNER, f"public.fn_ca_set_club_attention_alerts('{CLUB}', true, NULL)") == \
        {'ok': True, 'enabled': True, 'stuck_threshold': 100}
    assert tick() == {'clubs': 1, 'sent': 0}
    assert notices(OWNER) == []
    assert q("SELECT count(*) FROM public.ca_club_attention_alerts_sent WHERE alerted_at IS NULL") != '0'

    # d. A new session that goes under alerts once. e. Nobody who must not be named.
    q(f"UPDATE public.table_seats SET left_at = now() WHERE user_id = '{STUCK}'; "
      f"UPDATE public.cash_player_session SET closed_at = now() WHERE player_id = '{STUCK}'")
    seat(STUCK, T_CASH, 126.40, 400)
    q(f"UPDATE public.table_seats SET left_at = now() WHERE user_id IN ('{GONE}', '{HIDDEN}', '{OWNER}', '{STRANGER}'); "
      f"UPDATE public.cash_player_session SET closed_at = now() WHERE player_id IN ('{GONE}', '{HIDDEN}', '{OWNER}', '{STRANGER}')")
    for who in (GONE, HIDDEN, OWNER, STRANGER):
        seat(who, T_CASH, 0, 1000)
    assert tick() == {'clubs': 1, 'sent': 1}
    got = notices(OWNER)
    assert got == [{'title': 'Member Stuck', 'message': 'RiverRita Is Down 273.60 At NLH Classic 1/2',
                    'link': f'/hub/club-arena/clubs/{CLUB}/members', 'read': False, 'kind': 'stuck',
                    'member': STUCK, 'push': None}], got
    assert q("SELECT count(*) FROM public.push_outbox") == '1'
    for _ in range(3):
        assert tick() == {'clubs': 1, 'sent': 0}
    # Deeper in the same session: still one.
    q(f"UPDATE public.table_seats SET stack = 1 WHERE user_id = '{STUCK}' AND left_at IS NULL")
    assert tick()['sent'] == 0
    # Nobody else is told, and nobody but the owner holds a row.
    assert q("SELECT count(DISTINCT user_id) FROM public.notifications") == '1'

    # f. A horse, through a Lightning seat whose session is scoped elsewhere.
    seat(HORSE, T_LIGHT, 20, 150, lightning=True)
    assert tick() == {'clubs': 1, 'sent': 1}
    assert notices(OWNER)[-1]['message'] == 'Thunder Is Down 130.00 At Lightning 0.5/1'

    # The owner's threshold: 50 big blinds now names Small, once; 200 names nobody new.
    assert call(OWNER, f"public.fn_ca_set_club_attention_alerts('{CLUB}', true, 200)")['stuck_threshold'] == 200
    assert tick()['sent'] == 0
    assert call(OWNER, f"public.fn_ca_set_club_attention_alerts('{CLUB}', true, 40)")['ok'] is True
    assert tick()['sent'] == 0  # true at the save: marked seen, not replayed
    assert q(f"SELECT alerted_at IS NULL FROM public.ca_club_attention_alerts_sent WHERE member_id = '{SMALL}'") == 't'

    # g. At the cashier with an empty wallet. Everything true at the saves above was marked seen.
    assert [n for n in notices(OWNER) if n['kind'] == 'cashier_empty'] == []
    q("UPDATE public.ca_club_attention_alerts_sent SET last_seen_at = now() - interval '31 minutes' WHERE kind = 'cashier_empty'")
    assert tick() == {'clubs': 1, 'sent': 1}
    cashier = [n for n in notices(OWNER) if n['kind'] == 'cashier_empty']
    assert cashier == [{'title': 'Member At Cashier', 'message': 'Busto Is At The Cashier With An Empty Wallet',
                        'link': f'/hub/club-arena/clubs/{CLUB}/members', 'read': False, 'kind': 'cashier_empty',
                        'member': BROKE, 'push': None}], cashier
    for _ in range(2):
        assert tick()['sent'] == 0
    # Still there ten minutes on: the same visit.
    q("UPDATE public.ca_club_attention_alerts_sent SET last_seen_at = now() - interval '10 minutes' WHERE kind = 'cashier_empty'")
    assert tick()['sent'] == 0
    # A stale report, a wallet that is not empty and another page are not the condition.
    q("UPDATE public.ca_club_attention_alerts_sent SET last_seen_at = now() - interval '31 minutes' WHERE kind = 'cashier_empty'")
    at_cashier(BROKE, 'Cashier', '6 minutes')
    assert tick()['sent'] == 0
    at_cashier(BROKE, 'Lobby')
    assert tick()['sent'] == 0
    at_cashier(BROKE, 'Wallet')
    q(f"UPDATE public.club_members SET chip_balance = 0.01 WHERE user_id = '{BROKE}'")
    assert tick()['sent'] == 0
    # Locations off: never told where a member is.
    q(f"UPDATE public.club_members SET chip_balance = 0 WHERE user_id = '{BROKE}'; "
      f"INSERT INTO public.ca_club_presence_settings VALUES ('{CLUB}', false)")
    assert tick()['sent'] == 0
    q("DELETE FROM public.ca_club_presence_settings")
    assert tick()['sent'] == 1
    assert [n['member'] for n in notices(OWNER) if n['kind'] == 'cashier_empty'] == [BROKE, BROKE]

    # f again. A horse has no browser: the page the live roster supplies for it is
    # the page the alert reads. One whose page is Cashier this ten-minute bucket
    # alerts; one whose page is anything else does not.
    PAGE = """(ARRAY['Lobby', 'Tournament Lobby', 'Cashier', 'Leaderboard', 'Promotions', 'Rewards',
      'Stats', 'Hand History'])[1 + abs(hashtext(g::text || floor(extract(epoch FROM now()) / 600)::text)) % 8]"""
    bucket = q("SELECT floor(extract(epoch FROM now()) / 600)")
    at_desk = q(f"SELECT g FROM (SELECT gen_random_uuid() g FROM generate_series(1, 400)) x WHERE {PAGE} = 'Cashier' LIMIT 1")
    elsewhere = q(f"SELECT g FROM (SELECT gen_random_uuid() g FROM generate_series(1, 400)) x WHERE {PAGE} = 'Stats' LIMIT 1")
    q(f"""INSERT INTO public.profiles(id, alias, is_horse, is_online, last_seen, status, listed) VALUES
      ('{at_desk}', 'Comet', true, true, now(), 'active', true), ('{elsewhere}', 'Dasher', true, true, now(), 'active', true);
      INSERT INTO public.club_members VALUES ('{CLUB}', '{at_desk}', 'active', 0), ('{CLUB}', '{elsewhere}', 'active', 0)""")
    sent = tick()['sent']
    if q("SELECT floor(extract(epoch FROM now()) / 600)") == bucket:
        assert sent == 1, sent
        assert notices(OWNER)[-1]['message'] == 'Comet Is At The Cashier With An Empty Wallet'
    q(f"DELETE FROM public.club_members WHERE user_id IN ('{at_desk}', '{elsewhere}')")

    # h. The owner turned the type off in the bell.
    q(f"""INSERT INTO public.notification_preferences VALUES ('{OWNER}', '{{"member_attention": false}}')""")
    before_push = q("SELECT count(*) FROM public.push_outbox")
    q(f"UPDATE public.table_seats SET left_at = now() WHERE user_id = '{WINNER}'; "
      f"UPDATE public.cash_player_session SET closed_at = now() WHERE player_id = '{WINNER}'")
    seat(WINNER, T_CASH, 10, 400)
    assert tick()['sent'] == 1
    muted = notices(OWNER)[-1]
    assert muted['member'] == WINNER and muted['read'] is True and muted['push'] == 'turned_off', muted
    assert q("SELECT count(*) FROM public.push_outbox") == before_push
    q("DELETE FROM public.notification_preferences")

    # i. At most ten a tick; the rest follow.
    q(f"""INSERT INTO public.profiles(id, alias, is_horse, is_online, last_seen, status, listed)
      SELECT ('00000000-0000-0000-0001-' || lpad(g::text, 12, '0'))::uuid, 'Crowd' || g, g % 2 = 0, true, now(), 'active', true
        FROM generate_series(1, 14) g;
      INSERT INTO public.club_members SELECT '{CLUB}', id, 'active', 5 FROM public.profiles WHERE alias LIKE 'Crowd%';
      INSERT INTO public.table_seats(table_id, user_id, club_id, stack)
        SELECT '{T_CASH}', id, '{CLUB}', 0 FROM public.profiles WHERE alias LIKE 'Crowd%';
      INSERT INTO public.cash_player_session(player_id, table_id, scope_type, scope_id, baseline)
        SELECT id, '{T_CASH}', 'table', '{T_CASH}', 500 FROM public.profiles WHERE alias LIKE 'Crowd%'""")
    assert tick() == {'clubs': 1, 'sent': 10}
    assert tick() == {'clubs': 1, 'sent': 4}
    assert tick() == {'clubs': 1, 'sent': 0}
    crowd = q("""SELECT count(*) FILTER (WHERE p.is_horse), count(*) FILTER (WHERE NOT p.is_horse)
      FROM public.notifications n JOIN public.profiles p ON p.id = (n.data ->> 'member_id')::uuid
      WHERE p.alias LIKE 'Crowd%'""")
    assert crowd == '7|7', crowd

    # Off again: silent, and on again replays nothing.
    assert call(OWNER, f"public.fn_ca_set_club_attention_alerts('{CLUB}', false, NULL)") == \
        {'ok': True, 'enabled': False, 'stuck_threshold': 40}
    total = q('SELECT count(*) FROM public.notifications')
    assert tick() == {'clubs': 0, 'sent': 0}
    assert call(OWNER, f"public.fn_ca_set_club_attention_alerts('{CLUB}', true, 100)")['ok'] is True
    assert tick() == {'clubs': 1, 'sent': 0}
    assert q('SELECT count(*) FROM public.notifications') == total
    # Nobody was ever named who must not be.
    named = q(f"""SELECT count(*) FROM public.notifications
      WHERE data ->> 'member_id' IN ('{OWNER}', '{GONE}', '{HIDDEN}', '{STRANGER}', '{TOURNEY}', '{SEATED_BROKE}')""")
    assert named == '0', named
    assert q("SELECT count(*) FROM public.notifications WHERE user_id <> '" + OWNER + "'") == '0'
    print('club attention alerts: all cases passed')
finally:
    if started:
        run(owner + [PG / 'pg_ctl', '-D', cluster / 'd', '-m', 'immediate', 'stop'], check=False)
    shutil.rmtree(cluster, ignore_errors=True)
