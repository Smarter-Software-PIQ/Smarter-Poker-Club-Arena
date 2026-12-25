#!/usr/bin/env python3
"""A REFERRAL REWARD WAITS FOR THE FRIEND TO JOIN THE CLUB (2026-12-22).

Runs the real verdict, before and after the migration, in a throwaway
PostgreSQL. The verdict is the one answer the payment, the inviter's list and
the Claim button read; the payment pays only on 'earned'.
"""
import os, pathlib, re, shutil, subprocess, tempfile

ROOT = pathlib.Path(__file__).resolve().parents[2]
MIG = ROOT / 'supabase/migrations'
BEFORE = MIG / '20261222012853_referral_reward_pays_itself_on_verification.sql'
AFTER = MIG / '20261222164106_a_referral_reward_waits_for_the_friend_to_join_the_club.sql'
PLAYERS = MIG / '20261222204245_the_ten_chip_referral_reward_is_for_players_only.sql'
DOWNLINE = MIG / '20261224034514_an_agents_invite_never_pays_the_ten_chip_reward.sql'
PG = pathlib.Path(os.environ.get('PG_BIN', '/usr/lib/postgresql/17/bin'))
work = pathlib.Path(tempfile.mkdtemp(prefix='mw-ref-'))
owner = []
if os.geteuid() == 0:
    shutil.chown(work, 'postgres')
    owner = ['runuser', '-u', 'postgres', '--']
PSQL = [str(PG / 'psql'), '-X', '-v', 'ON_ERROR_STOP=1', '-h', str(work), '-p', '54331', '-U', 'postgres', '-tA', '-q']
MIDWAY = 'fade0000-0000-0000-0000-000000000001'
CLUB = 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4'
INVITER = '00000000-0000-4000-8000-000000000001'
passed = 0


def run(args, sql=None):
    return subprocess.run([str(a) for a in args], input=sql, text=True, capture_output=True)


def q(sql):
    r = run(PSQL, sql)
    if r.returncode:
        raise RuntimeError(r.stderr)
    return r.stdout.strip()


def check(name, ok, detail=''):
    global passed
    if not ok:
        raise SystemExit(f'FAILED: {name} {detail}')
    passed += 1
    print('ok', name)


def verdict_source(path):
    sql = path.read_text()
    start = re.search(r'CREATE (?:OR REPLACE )?FUNCTION smarter_private\.midway_referral_verdict\(', sql)
    tag = re.compile(r'AS (\$\w*\$)').search(sql, start.start())
    end = sql.index(tag.group(1), tag.end()) + len(tag.group(1))
    return sql[start.start():end].replace('CREATE FUNCTION', 'CREATE OR REPLACE FUNCTION') + ';'


_n = [10]


def friend(status='joined', member='active', phone=True, email=True, device=True, provider='email'):
    """A new signup from the inviter's link. Returns (attribution id, user id)."""
    _n[0] += 1
    u = f'00000000-0000-4000-9000-{_n[0]:012d}'
    a = f'00000000-0000-4000-a000-{_n[0]:012d}'
    q(f"INSERT INTO auth.users VALUES('{u}',now(),now(),'{{\"provider\":\"{provider}\"}}');"
      f"INSERT INTO profiles VALUES('{u}',{str(phone).lower()},{str(email).lower()});"
      f"INSERT INTO referrals VALUES('{INVITER}','{u}');"
      f"INSERT INTO club_invite_attributions VALUES('{a}','{CLUB}','{u}','{INVITER}',true,'{status}',NULL,now(),now());"
      + (f"INSERT INTO ca_signup_promo_verified_phones VALUES('{u}','phone-{_n[0]}');" if phone else '')
      + (f"INSERT INTO anti_cheat_device_sightings VALUES('{u}',gen_random_uuid()::text);" if device else '')
      + (f"INSERT INTO club_members VALUES('{CLUB}','{u}','{member}','player');" if member else ''))
    return a, u


def state(a):
    return q(f"SELECT state||coalesce(':'||reason,'') FROM smarter_private.midway_referral_verdict('{a}')")


SCHEMA = f"""
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE SCHEMA auth; CREATE SCHEMA extensions; CREATE SCHEMA smarter_private;
CREATE FUNCTION extensions.digest(text,text) RETURNS bytea LANGUAGE sql IMMUTABLE AS $$SELECT sha256(convert_to($1,'UTF8'))$$;
CREATE FUNCTION fn_ca_is_fixture_account(uuid) RETURNS boolean LANGUAGE sql AS $$SELECT false$$;
CREATE TABLE auth.users(id uuid PRIMARY KEY, created_at timestamptz, email_confirmed_at timestamptz, raw_app_meta_data jsonb);
CREATE TABLE profiles(id uuid PRIMARY KEY, phone_verified boolean, email_verified boolean);
CREATE TABLE referrals(referrer_id uuid, referee_id uuid);
CREATE TABLE ca_signup_promo_verified_phones(user_id uuid, phone_hash text);
CREATE TABLE anti_cheat_device_sightings(user_id uuid, device_id text);
CREATE TABLE club_invite_attributions(id uuid PRIMARY KEY, club_id uuid, user_id uuid, inviter_id uuid,
  fresh_signup boolean, status text, block_reason text, claimed_at timestamptz, joined_at timestamptz);
CREATE TABLE accounting_agreement_history(id bigint GENERATED ALWAYS AS IDENTITY, entity_type text, entity_key text,
  observed_at timestamptz, before_terms jsonb, after_terms jsonb);
CREATE TABLE union_clubs(union_id uuid, club_id uuid);
CREATE TABLE unions(id uuid, owner_id uuid);
CREATE TABLE club_members(club_id uuid, user_id uuid, status text, role text);
CREATE TABLE smarter_private.midway_referral_campaign(singleton boolean PRIMARY KEY, launched_at timestamptz);
CREATE TABLE smarter_private.midway_referral_receipts(referee_id uuid PRIMARY KEY, attribution_id uuid, phone_hash text);
CREATE TABLE smarter_private.midway_referral_devices(device_hash text PRIMARY KEY, referee_id uuid);
INSERT INTO smarter_private.midway_referral_campaign VALUES(true, now()-interval '1 day');
INSERT INTO union_clubs VALUES('{MIDWAY}','{CLUB}');
INSERT INTO club_members VALUES('{CLUB}','{INVITER}','active','player');
"""

try:
    for cmd in ([PG / 'initdb', '-D', work / 'd', '-U', 'postgres', '-A', 'trust'],
                [PG / 'pg_ctl', '-D', work / 'd', '-l', work / 'log', '-w', 'start',
                 '-o', f"-k {work} -p 54331 -c listen_addresses=''"]):
        r = run(owner + cmd)
        if r.returncode:
            raise RuntimeError(r.stdout + r.stderr)
    q(SCHEMA + verdict_source(BEFORE))
    not_joined, _ = friend(status='verified', member=None)
    check('BEFORE: a verified friend who never joined the club already reads as earned', state(not_joined) == 'earned')

    q(verdict_source(AFTER))
    q(re.search(r'^REVOKE ALL ON FUNCTION smarter_private\.midway_referral_verdict[^;]*;', AFTER.read_text(), re.M).group(0))
    check('a verified friend who has not joined is waiting on the join', state(not_joined) == 'waiting_join')
    a, _ = friend(status='signed_up', member=None)
    check('signed up only is waiting on the join', state(a) == 'waiting_join')
    a, u = friend(status='joined', member='pending')
    check('a membership the owner has not approved is still waiting', state(a) == 'waiting_join')
    q(f"UPDATE club_members SET status='active' WHERE user_id='{u}'")
    check('once the membership is active it is earned', state(a) == 'earned')
    a, _ = friend(status='joined', member=None)
    check('a joined invite whose member left the club is waiting', state(a) == 'waiting_join')
    a, _ = friend()
    check('phone, email, own device and joined is earned', state(a) == 'earned')
    a, _ = friend(phone=False)
    check('joined without a verified phone is waiting on the phone', state(a) == 'waiting_phone')
    a, _ = friend(email=False)
    check('joined without a verified email is waiting on the email', state(a) == 'waiting_email')
    a, _ = friend(email=False, provider='google')
    check('a Google account confirmed by Google counts as a verified email', state(a) == 'earned')
    a, _ = friend(device=False)
    check('joined without opening the app is waiting on the app', state(a) == 'waiting_app')
    a, u = friend()
    q(f"INSERT INTO smarter_private.midway_referral_receipts VALUES('{u}','{a}','x')")
    check('a paid reward stays paid', state(a) == 'paid')
    check('browser roles cannot read the verdict', q(
        "SELECT has_function_privilege('authenticated','smarter_private.midway_referral_verdict(uuid)','EXECUTE')") == 'f')

    # Owner rule, 2026-12-22: "a player only promo".
    ready, paid_before = friend()[0], a
    agent = "UPDATE club_members SET role='{}' WHERE user_id='" + INVITER + "'"
    q(agent.format('agent'))
    check('BEFORE: an agent earns the player reward', state(ready) == 'earned')
    helper = re.search(r'CREATE FUNCTION smarter_private\.midway_referral_is_player\([\s\S]*?\$fn\$;', PLAYERS.read_text()).group(0)
    q(helper + verdict_source(PLAYERS))
    for role in ('agent', 'super_agent', 'sub_agent', 'owner', 'co_owner'):
        q(agent.format(role))
        check(f'an invite from a {role} is players only', state(ready) == 'not_counted:players_only', state(ready))
    check('a reward already paid stays paid', state(paid_before) == 'paid')
    q(agent.format('player'))
    check('the same invite from a player is earned', state(ready) == 'earned')
    second = 'a41434bb-8d0c-400a-8f0d-000000000002'
    q(f"INSERT INTO union_clubs VALUES('{MIDWAY}','{second}'); INSERT INTO club_members VALUES('{second}','{INVITER}','active','agent')")
    check('an agent of another Midway club is not a player here', state(ready) == 'not_counted:players_only')
    q(f"UPDATE club_members SET status='left' WHERE club_id='{second}'")
    check('a role in a club they have left does not count', state(ready) == 'earned')
    q(f"INSERT INTO club_members VALUES(gen_random_uuid(),'{INVITER}','active','agent')")
    check('nor does a role in a club outside Midway', state(ready) == 'earned')
    q(f"INSERT INTO unions VALUES('{MIDWAY}','{INVITER}')")
    check('the union owner is not a player', state(ready) == 'not_counted:players_only')
    # Owner rule, 2026-12-23: never for a player an agent brought in as downline.
    q("DELETE FROM unions")

    def role_change(club, before, after, ago, status='active'):
        """One recorded change of the inviter's membership, `ago` in the past."""
        t = lambda r: 'NULL' if r is None else f"jsonb_build_object('role','{r}','status','{status}')"
        q(f"INSERT INTO accounting_agreement_history(entity_type,entity_key,observed_at,before_terms,after_terms)"
          f" VALUES('club_members','{club}:{INVITER}',now()-interval '{ago}',{t(before)},{t(after)})")

    def signed_up(ago, joined_ago=None):
        a = friend()[0]
        q(f"UPDATE club_invite_attributions SET claimed_at=now()-interval '{ago}',"
          f" joined_at=now()-interval '{joined_ago or ago}' WHERE id='{a}'")
        return a

    as_agent, as_player = signed_up('3 hours'), signed_up('1 hour')
    role_change(CLUB, 'agent', 'player', '2 hours')
    check('BEFORE: an agent made a player again earns on their old downline', state(as_agent) == 'earned')
    was = re.search(r'CREATE FUNCTION smarter_private\.midway_referral_was_player\([\s\S]*?\$fn\$;', DOWNLINE.read_text()).group(0)
    q(was + verdict_source(DOWNLINE))
    check('a friend signed up by an agent never pays, even once the agent is a player', state(as_agent) == 'not_counted:players_only')
    check('the same person is paid for a friend invited as a player', state(as_player) == 'earned')
    check('a friend invited as an agent who joined later does not pay either', state(signed_up('3 hours', '1 hour')) == 'not_counted:players_only')
    check('a reward already paid still stays paid', state(paid_before) == 'paid')
    q('DELETE FROM accounting_agreement_history')
    check('a player with no role change on record is paid', state(as_agent) == 'earned')
    role_change(CLUB, 'player', 'agent', '4 hours')
    role_change(CLUB, 'agent', 'player', '2 hours')
    check('the last change before the signup decides', state(as_agent) == 'not_counted:players_only')
    q('DELETE FROM accounting_agreement_history')
    role_change(CLUB, 'player', 'agent', '2 hours')
    role_change(CLUB, 'agent', 'player', '10 minutes')
    check('a friend invited as a player who joined under them as an agent does not pay', state(signed_up('3 hours', '1 hour')) == 'not_counted:players_only')
    check('a friend invited and joined before the agent role is paid', state(as_agent) == 'earned')
    q('DELETE FROM accounting_agreement_history')
    role_change(second, 'agent', 'player', '2 hours')
    check('an agent role held then in another Midway club counts', state(as_agent) == 'not_counted:players_only')
    q('DELETE FROM accounting_agreement_history')
    role_change(CLUB, 'agent', 'player', '2 hours', status='left')
    check('a role in a club they had left then does not count', state(as_agent) == 'earned')
    q('DELETE FROM accounting_agreement_history')
    role_change('00000000-0000-4000-b000-000000000009', 'agent', 'player', '2 hours')
    check('nor does a role held then outside Midway', state(as_agent) == 'earned')
    print(f'midway referral verdict: {passed} checks passed')
finally:
    run(owner + [PG / 'pg_ctl', '-D', work / 'd', '-m', 'immediate', 'stop'])
    shutil.rmtree(work, ignore_errors=True)
