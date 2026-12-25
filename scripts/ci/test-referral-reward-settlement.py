#!/usr/bin/env python3
"""EVERY REFERRAL REWARD WAITS FOR A VERIFIED MEMBER, AND IS REALLY PAID (2026-12-22).

Runs the production settlement, award and balance guard in a throwaway
PostgreSQL, first unchanged (the player's own claim is refused, then the phone
marks the unpaid referral completed), then with the real migration.
"""
import json, os, pathlib, shutil, subprocess, tempfile

ROOT = pathlib.Path(__file__).resolve().parents[2]
MIGRATION = ROOT / 'supabase/migrations/20261222202526_every_referral_reward_waits_for_a_verified_member_and_is_rea.sql'
# A referrer saved on the account is recorded by every settling event.
SAVED = next((ROOT / 'supabase/migrations').glob('*_a_saved_signup_referral_is_recorded_by_every_settling_event.sql'))
# The friend and the referrer are told what the bonus waits for.
REMIND = next((ROOT / 'supabase/migrations').glob('*_an_unverified_friend_and_their_referrer_are_told_to_verify.sql'))
# Only a player is told about a bonus (owner, 2026-12-24).
PLAYERS = next((ROOT / 'supabase/migrations').glob('*_the_referral_bonus_waiting_notice_is_for_players_only.sql'))
BEFORE = ROOT / 'scripts/ci/fixtures/referral-reward/live-before.sql'
PG = pathlib.Path(os.environ.get('PG_BIN', '/usr/lib/postgresql/17/bin'))
work = pathlib.Path(tempfile.mkdtemp(prefix='ref-rw-'))
owner = []
if os.geteuid() == 0:
    shutil.chown(work, 'postgres')
    owner = ['runuser', '-u', 'postgres', '--']
PSQL = [str(PG / 'psql'), '-X', '-v', 'ON_ERROR_STOP=1', '-h', str(work), '-p', '54333', '-U', 'postgres', '-tA', '-q']
KINGS = 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4'
OTHER = 'a41434bb-8d0c-400a-8f0d-000000000000'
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


_n = [0]


def person(phone=False, email=False, provider='google', confirmed=True, club=KINGS, status='active'):
    _n[0] += 1
    u = f'00000000-0000-4000-8000-{_n[0]:012d}'
    q(f"INSERT INTO auth.users VALUES('{u}',{'now()' if confirmed else 'NULL'},'{{\"provider\":\"{provider}\"}}');"
      f"INSERT INTO profiles(id,username,phone,phone_verified,email_verified) VALUES('{u}','p{_n[0]}','555{_n[0]:07d}',{phone},{email});"
      + (f"INSERT INTO club_members VALUES('{club}','{u}','{status}',0,0);" if club else ''))
    return u


def as_player(u, sql):
    """The player's own session: what the invite claim and the app run under."""
    return (f"SET request.jwt.claims='{{\"sub\":\"{u}\",\"role\":\"authenticated\"}}'; "
            f"SET request.jwt.claim.sub='{u}'; SET request.jwt.claim.role='authenticated'; {sql}")


def claim(friend, by):
    q(f"INSERT INTO club_invite_attributions(user_id,inviter_id,club_id,status,fresh_signup,claimed_at) "
      f"VALUES('{friend}','{by}','{KINGS}','joined',true,now());")
    q(as_player(friend, f"INSERT INTO referrals(referrer_id,referee_id,referral_code_used) VALUES('{by}','{friend}','1');"))


def record(friend):
    return q(f"SELECT status FROM referrals WHERE referee_id='{friend}'")


def credits(friend, by):
    return q(f"SELECT coalesce(string_agg(transaction_type||':'||amount,',' ORDER BY transaction_type),'') FROM diamond_transactions "
             f"WHERE (user_id='{friend}' AND transaction_type='referral_referee') OR "
             f"(user_id='{by}' AND transaction_type='referral_qualified' AND reference_id LIKE '%{friend}')")


def settle(friend):
    return json.loads(q(f"SELECT fn_settle_signup_referral('{friend}')"))


def phone(u):
    q(f"UPDATE profiles SET phone_verified=true WHERE id='{u}'")


BOTH = 'referral_qualified:500,referral_referee:100'
SCHEMA = """
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE SCHEMA auth; CREATE SCHEMA smarter_private;
CREATE TABLE auth.users(id uuid PRIMARY KEY, email_confirmed_at timestamptz, raw_app_meta_data jsonb, created_at timestamptz DEFAULT now(), saved_referrer uuid);
CREATE TABLE profiles(id uuid PRIMARY KEY, username text, alias text, phone text, email text, phone_verified boolean,
  email_verified boolean, referred_by uuid, diamonds integer DEFAULT 0, diamond_balance integer DEFAULT 0,
  diamond_multiplier numeric DEFAULT 1, is_vip boolean DEFAULT false, vip_tier text, vip_expires_at timestamptz, updated_at timestamptz, player_number text);
CREATE TABLE club_members(club_id uuid, user_id uuid, status text, chip_balance numeric, promo_balance numeric,
  role text DEFAULT 'player');
CREATE TABLE clubs(id uuid, owner_id uuid); CREATE TABLE unions(id uuid, owner_id uuid);
CREATE TABLE referrals(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), referrer_id uuid, referee_id uuid UNIQUE,
  referral_code_used varchar, status varchar DEFAULT 'pending', reward_claimed_referrer boolean DEFAULT false,
  reward_claimed_referee boolean DEFAULT false, created_at timestamptz DEFAULT now(), completed_at timestamptz);
GRANT ALL ON referrals TO anon, authenticated, service_role;
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
CREATE TABLE club_invite_attributions(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, inviter_id uuid,
  club_id uuid, status text, block_reason text, fresh_signup boolean, claimed_at timestamptz, verified_at timestamptz);
CREATE TABLE diamond_transactions(id bigserial, user_id uuid, amount integer, transaction_type text, type text, description text,
  balance_after integer, reference_id text, metadata jsonb, created_at timestamptz, counterparty text, issuance_class text);
CREATE UNIQUE INDEX diamond_transactions_user_reference_uidx ON diamond_transactions(user_id, reference_id);
CREATE TABLE diamond_reward_catalog(action_key text, diamonds integer, max_per_day integer, counts_toward_daily_cap boolean,
  lifetime boolean, category text, active boolean);
INSERT INTO diamond_reward_catalog VALUES('referral_qualified',500,NULL,false,false,'referral',true),('referral_referee',100,1,false,true,'referral',true);
CREATE TABLE ca_payout_freeze(scope text, cleared_at timestamptz);
CREATE TABLE smarter_private.daily_v1_days(user_id uuid, lane text, reward_date date, diamonds integer);
CREATE TABLE smarter_private.daily_v1_answers(user_id uuid, reward_date date, owner text);
CREATE FUNCTION smarter_private.daily_v1_uses_program(uuid,date) RETURNS boolean LANGUAGE sql AS 'SELECT false';
CREATE FUNCTION fn_signup_referrer(uuid) RETURNS TABLE(referrer_id uuid, player_number text) LANGUAGE sql AS 'SELECT NULL::uuid, NULL::text WHERE false';
CREATE FUNCTION smarter_private.signup_record_referrer(p uuid) RETURNS uuid LANGUAGE sql AS 'SELECT saved_referrer FROM auth.users WHERE id = p';
CREATE FUNCTION fn_club_membership_lock(uuid) RETURNS void LANGUAGE sql AS 'SELECT';
CREATE FUNCTION fn_club_invite_is_exempt(uuid) RETURNS boolean LANGUAGE sql AS 'SELECT false';
CREATE FUNCTION smarter_private.remove_blocked_invite_placement(uuid,uuid,uuid) RETURNS void LANGUAGE sql AS 'SELECT';
CREATE TABLE notifications(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, type text, title text, message text, data jsonb, action_url text,
  created_at timestamptz DEFAULT now());
CREATE FUNCTION fn_player_display_name(p uuid) RETURNS text LANGUAGE sql AS 'SELECT username FROM profiles WHERE id = p';
CREATE TABLE fixtures(id uuid);
CREATE FUNCTION fn_ca_is_fixture_account(p uuid) RETURNS boolean LANGUAGE sql AS 'SELECT EXISTS(SELECT 1 FROM fixtures WHERE id = p)';
CREATE TABLE smarter_private.midway_referral_receipts(attribution_id uuid, referee_id uuid);
CREATE TABLE smarter_private.midway_referral_campaign(singleton boolean, launched_at timestamptz);
CREATE FUNCTION smarter_private.midway_referral_verdict(uuid) RETURNS TABLE(state text) LANGUAGE sql AS 'SELECT NULL::text WHERE false';
CREATE FUNCTION smarter_private.midway_referral_try(uuid) RETURNS void LANGUAGE sql AS 'SELECT';
"""
TRIGGERS = """
CREATE TRIGGER guard BEFORE UPDATE ON profiles FOR EACH ROW EXECUTE FUNCTION fn_guard_profile_privileged_columns();
CREATE TRIGGER trg_club_invite_phone_verified AFTER UPDATE OF phone_verified ON profiles FOR EACH ROW
  WHEN (NEW.phone_verified IS TRUE AND OLD.phone_verified IS DISTINCT FROM true) EXECUTE FUNCTION trg_club_invite_phone_verified();
CREATE FUNCTION tr_referral_recorded_settles_referral() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$
BEGIN
  IF current_setting('ca.settling_referral', true) IS DISTINCT FROM NEW.referee_id::text THEN
    BEGIN PERFORM public.fn_settle_signup_referral(NEW.referee_id);
    EXCEPTION WHEN OTHERS THEN RAISE WARNING 'referral settlement for % failed: % (%)', NEW.referee_id, SQLERRM, SQLSTATE; END;
  END IF; RETURN NULL; END $$;
CREATE TRIGGER on_referral_recorded_settles_referral AFTER INSERT ON referrals FOR EACH ROW
  WHEN (NEW.status = 'pending') EXECUTE FUNCTION tr_referral_recorded_settles_referral();
"""

try:
    for cmd in ([PG / 'initdb', '-D', work / 'd', '-U', 'postgres', '-A', 'trust'],
                [PG / 'pg_ctl', '-D', work / 'd', '-l', work / 'log', '-w', 'start',
                 '-o', f"-k {work} -p 54333 -c listen_addresses=''"]):
        r = run(owner + cmd)
        if r.returncode:
            raise RuntimeError(r.stdout + r.stderr)
    q('CREATE SCHEMA extensions;' + SCHEMA + BEFORE.read_text() + TRIGGERS)

    boss = person(phone=True)
    lost, facebook = person(), person(provider='facebook')
    claim(lost, boss); claim(facebook, boss)
    check('BEFORE: a claim in the player\'s own session pays nobody', credits(lost, boss) == '' and record(lost) == 'pending')
    phone(lost); phone(facebook)
    check('BEFORE: the phone then calls the unpaid referral completed', record(lost) == 'completed' and credits(lost, boss) == '')
    early = person()
    q(f"INSERT INTO referrals(referrer_id,referee_id) VALUES('{boss}','{early}')")
    check('BEFORE: a confirmed email alone released the reward', credits(early, boss) == BOTH)

    q(MIGRATION.read_text())
    check('installing pays the referral nobody was credited for', credits(lost, boss) == BOTH and record(lost) == 'completed')
    check('a friend with no verified email waits, and no longer reads as completed',
          credits(facebook, boss) == '' and record(facebook) == 'pending')
    check('a referral already paid is untouched', credits(early, boss) == BOTH and record(early) == 'completed')
    q(f"UPDATE profiles SET email_verified=true WHERE id='{facebook}'; SELECT smarter_private.midway_referral_settle_friend('{facebook}')")
    check('it pays when that email is verified', credits(facebook, boss) == BOTH)

    f = person(); claim(f, boss)
    check('a new referral is recorded at once and waits for the phone',
          record(f) == 'pending' and q(f"SELECT referred_by FROM profiles WHERE id='{f}'") == boss and settle(f)['reason'] == 'waiting_phone')
    phone(f)
    check('the phone releases both rewards', credits(f, boss) == BOTH and record(f) == 'completed')

    f = person(phone=True); claim(f, boss)
    check('a claim in the player\'s own session now pays', credits(f, boss) == BOTH)
    balance = q(f"SELECT diamonds FROM profiles WHERE id='{boss}'")
    again = settle(f)
    q(f"SELECT smarter_private.midway_referral_settle_friend('{f}')")
    check('a repeat pays nothing and stays completed', again['ok'] and again['reason'] == 'paid' and again['referrer']['awarded'] == 0
          and q(f"SELECT diamonds FROM profiles WHERE id='{boss}'") == balance and record(f) == 'completed')
    who = q(as_player(f, f"BEGIN; SELECT fn_settle_signup_referral('{f}')->>'reason'; SELECT current_setting('request.jwt.claims'); COMMIT;"))
    check('the caller\'s own identity is unchanged', f in who and 'authenticated' in who)

    f = person(phone=True); by = person()
    out = q(as_player(f, f"BEGIN; INSERT INTO referrals(referrer_id,referee_id) VALUES('{by}','{f}'); "
                         "SELECT current_setting('request.jwt.claims')||current_setting('request.jwt.claim.role'); COMMIT;"))
    check('the server identity does not outlive the award', credits(f, by) == BOTH and 'service_role' not in out, out)
    r = run(PSQL, as_player(f, f"UPDATE profiles SET diamonds=999999 WHERE id='{f}'"))
    check('a player still cannot write a balance', 'server-managed' in r.stderr)

    for label, kw, want in (
            ('an email account whose address was never proved waits', dict(phone=True, provider='email'), 'waiting_email'),
            ('a friend outside the KINGS CLUB waits', dict(phone=True, club=None), 'waiting_join'),
            ('membership of another club is not enough', dict(phone=True, club=OTHER), 'waiting_join'),
            ('a pending application is not a join', dict(phone=True, status='pending'), 'waiting_join')):
        f = person(**kw); claim(f, boss)
        check(label, settle(f)['reason'] == want and credits(f, boss) == '' and record(f) == 'pending', str(settle(f)))
    q(f"UPDATE club_members SET status='active' WHERE user_id='{f}'; SELECT smarter_private.midway_referral_settle_friend('{f}')")
    check('it pays once they join', credits(f, boss) == BOTH)

    f = person(confirmed=False)
    q(f"INSERT INTO referrals(referrer_id,referee_id) VALUES('{boss}','{f}')")
    check('an unconfirmed account still answers email_not_verified', settle(f)['reason'] == 'email_not_verified')

    f = person(); claim(f, boss)
    q(f"UPDATE profiles SET phone=(SELECT phone FROM profiles WHERE id='{boss}') WHERE id='{f}'"); phone(f)
    check('a self referral on the same phone is dropped', record(f) == '')
    q(f"INSERT INTO referrals(referrer_id,referee_id) VALUES('{boss}','{f}')")
    check('and recording it again still pays nothing', settle(f)['reason'] == 'blocked' and credits(f, boss) == '')

    f = person(phone=True)
    for role in ('authenticated', 'anon'):
        for verb in (f"INSERT INTO referrals(referrer_id,referee_id,status) VALUES('{boss}','{f}','completed')",
                     "UPDATE referrals SET status='completed'", 'DELETE FROM referrals'):
            r = run(PSQL, f'SET ROLE {role}; {verb}')
            check(f'{role} cannot {verb.split()[0].lower()} a referral', 'permission denied' in r.stderr, r.stderr)
    q('SET ROLE authenticated; SELECT count(*) FROM referrals')
    for fn in ("fn_settle_signup_referral", 'smarter_private.referral_settle_if_waiting', 'smarter_private.referral_waiting_on'):
        r = run(PSQL, f"SET ROLE authenticated; SELECT {fn}('{f}')")
        check(f'a browser cannot call {fn}', 'permission denied' in r.stderr)

    f = person(phone=True)
    q("INSERT INTO ca_payout_freeze VALUES('diamond_issuance',NULL)")
    claim(f, boss)
    check('a refused award is not completed', record(f) == 'pending' and credits(f, boss) == '')
    q("UPDATE ca_payout_freeze SET cleared_at=now(); SELECT smarter_private.midway_referral_settle_friend('" + f + "')")
    check('and pays the next time the friend opens the app', credits(f, boss) == BOTH and record(f) == 'completed')
    f = person(); claim(f, boss); q(f"UPDATE profiles SET phone_verified=true WHERE id='{f}' AND false")
    q("SET session_replication_role=replica; UPDATE profiles SET phone_verified=true WHERE id='" + f + "'")
    procs = [subprocess.Popen(PSQL + ['-c', f"SELECT smarter_private.referral_settle_if_waiting('{f}')"]) for _ in range(6)]
    [p.wait() for p in procs]
    check('six events at once pay once', credits(f, boss) == BOTH)

    # 2026-12-22: a Google or Facebook account has no referrer until just after it
    # is created, and one that never finished signing up was never recorded.
    def saved(by, bound=True, days=0, **kw):
        u = person(**kw)
        q(f"UPDATE auth.users SET saved_referrer='{by}', created_at=now()-interval '{days} days'"
          + (", raw_app_meta_data=raw_app_meta_data||'{\"signup_referral\":{}}'" if bound else '') + f" WHERE id='{u}'")
        return u

    boss = person(phone=True)
    lost, waiting = saved(boss), saved(boss)
    phone(lost)
    check('BEFORE: the phone ignores a saved referrer who was never recorded', record(lost) == '' and credits(lost, boss) == '')
    q(SAVED.read_text())
    check('installing records and settles the accounts already in that state',
          credits(lost, boss) == BOTH and record(lost) == 'completed' and record(waiting) == 'pending' and credits(waiting, boss) == '')
    phone(waiting)
    check('and a waiting one pays on its phone', credits(waiting, boss) == BOTH)
    f = saved(boss, days=200); phone(f)
    check('a saved referrer is recorded and paid by the phone alone, however old the account', credits(f, boss) == BOTH
          and q(f"SELECT referred_by FROM profiles WHERE id='{f}'") == boss)
    f = saved(boss, club=None); phone(f)
    check('it is recorded while the club is missing', record(f) == 'pending' and credits(f, boss) == '')
    q(f"INSERT INTO club_members VALUES('{KINGS}','{f}','active',0,0); SELECT smarter_private.midway_referral_settle_friend('{f}')")
    check('and paid by the join or the next app open', credits(f, boss) == BOTH)
    f = saved(boss, bound=False, days=3); phone(f)
    check('a new account needs no server binding', credits(f, boss) == BOTH)
    f = saved(boss, bound=False, days=31); phone(f)
    check('an old account cannot name a referrer later', record(f) == '' and credits(f, boss) == '')
    f = person(); phone(f)
    check('no referrer records nothing', record(f) == '')
    f = saved(boss); q(f"UPDATE auth.users SET saved_referrer=id WHERE id='{f}'"); phone(f)
    check('nobody refers himself', record(f) == '')
    f = saved(boss); claim(f, boss)
    q(f"UPDATE profiles SET phone=(SELECT phone FROM profiles WHERE id='{boss}') WHERE id='{f}'"); phone(f)
    q(f"SELECT smarter_private.midway_referral_settle_friend('{f}')")
    check('a blocked self referral is not recorded again', record(f) == '' and credits(f, boss) == '')
    f, other = saved(boss), person(phone=True)
    q(f"INSERT INTO referrals(referrer_id,referee_id) VALUES('{other}','{f}')"); phone(f)
    check('a referral on record keeps its referrer', credits(f, other) == BOTH and 'qualified' not in credits(f, boss))
    f = saved(boss)
    q(f"SET session_replication_role=replica; UPDATE profiles SET phone_verified=true WHERE id='{f}'")
    procs = [subprocess.Popen(PSQL + ['-c', f"SELECT smarter_private.referral_settle_if_waiting('{f}')"]) for _ in range(6)]
    [p.wait() for p in procs]
    check('six events at once record and pay once', credits(f, boss) == BOTH and q(f"SELECT count(*) FROM referrals WHERE referee_id='{f}'") == '1')
    r = run(PSQL, f"SET ROLE authenticated; SELECT smarter_private.referral_settle_if_waiting('{f}')")
    check('a browser still cannot call it', 'permission denied' in r.stderr)
    # 2026-12-22: the friend and the referrer are told what the bonus waits for.
    NOON, NIGHT = "'2030-06-03 12:00-05'", "'2030-06-03 03:00-05'"

    def remind(at=NOON, limit=100):
        return json.loads(q(f"SELECT fn_send_referral_verification_reminders({limit},{at})"))

    def told(u):
        return q(f"SELECT coalesce(string_agg(message,'|' ORDER BY message),'') FROM notifications WHERE user_id='{u}'")

    def name(u):
        return q(f"SELECT username FROM profiles WHERE id='{u}'")

    PHONE = 'Complete Your Verification By Verifying Your Phone Number.'
    q("DELETE FROM referrals WHERE status='pending'")
    solo, busy, asked, fake = person(phone=True), person(phone=True), person(phone=True), person(phone=True)
    one = person(); claim(one, solo)
    two = sorted([person(), person()], key=name)
    for f in two:
        claim(f, busy)
    mail, mailed = person(phone=True, provider='email'), person(phone=True, provider='email')
    claim(mail, asked); claim(mailed, asked)
    q(f"INSERT INTO notifications(user_id,type,data) VALUES('{mailed}','bonus','{{\"source\":\"midway_referral_email\"}}')")
    paid = person(phone=True); claim(paid, solo)
    test = person(); claim(test, fake); q(f"INSERT INTO fixtures VALUES('{test}')")
    outside = person(phone=True, club=None); claim(outside, fake)
    q(REMIND.read_text())
    check('installing tells nobody: its own trial is undone',
          q("SELECT count(*) FROM notifications WHERE data->>'source' LIKE 'referral_verification%'") == '0'
          and q('SELECT count(*) FROM smarter_private.referral_verification_reminders') == '0')
    check('nobody is woken at night', remind(NIGHT) == {'waiting': 'daytime'} and told(one) == '')
    q(f"UPDATE referrals SET created_at={NOON}::timestamptz - interval '14 minutes' WHERE referee_id='{one}'")
    remind()
    check('a friend still signing up is left alone', told(one) == '' and told(two[0]) == PHONE)
    q("DELETE FROM notifications WHERE data->>'source' LIKE 'referral_verification%'; "
      f"DELETE FROM smarter_private.referral_verification_reminders; UPDATE referrals SET created_at=now() WHERE referee_id='{one}'")
    check('the first run tells every friend and referrer', remind() == {'friends': 5, 'referrers': 3})
    check('the friend is asked for the phone', told(one) == PHONE and all(told(f) == PHONE for f in two))
    check('the referrer is told who the bonus waits for',
          told(solo) == f'{name(one)} Needs To Verify Their Phone Number Before You Get Your Bonus.', told(solo))
    check('two friends make one notice',
          told(busy) == f'{name(two[0])}, {name(two[1])} Need To Verify Their Phone Numbers Before You Get Your Bonuses.', told(busy))
    check('a friend missing only the email is asked for the email, and never twice',
          told(mail) == 'Complete Your Verification By Verifying Your Email.' and told(mailed) == ''
          and 'Need To Verify Their Emails' in told(asked))
    check('a paid friend, a test account and one who only has to join are not asked',
          told(paid) == told(test) == told(outside) == told(fake) == '')
    check('nothing repeats', remind() == {'friends': 0, 'referrers': 0} and told(one) == PHONE)
    check('a reminder pays nothing', record(one) == 'pending' and credits(one, solo) == '')
    phone(one)
    check('verifying then pays both, and nobody is asked again', credits(one, solo) == BOTH and remind() == {'friends': 0, 'referrers': 0})
    late = [person() for _ in range(14)]
    for f in late:
        claim(f, busy)
    q("DELETE FROM notifications WHERE user_id='" + busy + "'")
    procs = [subprocess.Popen(PSQL + ['-c', f"SELECT fn_send_referral_verification_reminders(100,{NOON})"], stdout=subprocess.DEVNULL) for _ in range(6)]
    [p.wait() for p in procs]
    check('six runs at once tell each person once', all(told(f) == PHONE for f in late)
          and q(f"SELECT count(*) FROM notifications WHERE user_id='{busy}'") == '1' and ' And 2 More Need To' in told(busy), told(busy))
    for role in ('anon', 'authenticated'):
        r = run(PSQL, f'SET ROLE {role}; SELECT fn_send_referral_verification_reminders()')
        check(f'{role} cannot send them', 'permission denied' in r.stderr)
    q('SET ROLE service_role; SELECT fn_send_referral_verification_reminders()')
    # 2026-12-24: the bonus notice is for player referrers only.
    def waits_on(by):
        u = person(); claim(u, by)
        return u

    chief = person(phone=True); q(f"UPDATE club_members SET role='super_agent' WHERE user_id='{chief}'")
    f = waits_on(chief); remind()
    check('BEFORE: a super agent is told about a bonus', 'Before You Get Your Bonus' in told(chief) and told(f) == PHONE)
    q(PLAYERS.read_text())
    staff = {}
    for role in ('owner', 'co_owner', 'admin', 'super_agent', 'agent', 'sub_agent'):
        staff[role] = person(phone=True)
        q(f"UPDATE club_members SET role='{role}' WHERE user_id='{staff[role]}'")
    staff['agent of another club'] = person(phone=True)
    q(f"INSERT INTO club_members VALUES('{OTHER}','{staff['agent of another club']}','active',0,0,'agent')")
    staff['club owner on record'] = person(phone=True)
    q(f"INSERT INTO clubs VALUES('{OTHER}','{staff['club owner on record']}')")
    staff['union owner on record'] = person(phone=True)
    q(f"INSERT INTO unions VALUES('{OTHER}','{staff['union owner on record']}')")
    friends = {k: waits_on(u) for k, u in staff.items()}
    player, former = person(phone=True), person(phone=True)
    q(f"INSERT INTO club_members VALUES('{OTHER}','{former}','suspended',0,0,'agent')")
    mine, theirs = waits_on(player), waits_on(former)
    check('only the two player referrers are counted', remind() == {'friends': 11, 'referrers': 2})
    for k, u in staff.items():
        check(f'no bonus notice for: {k}; their friend is still asked', told(u) == '' and told(friends[k]) == PHONE, told(u))
    check('a player referrer is still told', told(player) == f'{name(mine)} Needs To Verify Their Phone Number Before You Get Your Bonus.')
    check('someone who left an agent role is a player', name(theirs) in told(former))
    q(f"UPDATE club_members SET role='player' WHERE user_id='{staff['agent']}'")
    check('nobody is told late when a role changes', remind() == {'friends': 0, 'referrers': 0} and told(staff['agent']) == '')
    for role in ('anon', 'authenticated'):
        r = run(PSQL, f"SET ROLE {role}; SELECT fn_send_referral_verification_reminders()")
        check(f'{role} still cannot send them', 'permission denied' in r.stderr)
    print(f'referral reward settlement: {passed} checks passed')
finally:
    subprocess.run(owner + [str(PG / 'pg_ctl'), '-D', str(work / 'd'), '-m', 'immediate', 'stop'], capture_output=True)
    shutil.rmtree(work, ignore_errors=True)
