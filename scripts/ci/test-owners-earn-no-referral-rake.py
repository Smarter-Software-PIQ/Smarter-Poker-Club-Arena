#!/usr/bin/env python3
"""OWNERS EARN NO REFERRAL RAKE, AND REFERRAL NOTICES ARRIVE (2026-12-24).

Runs the real bodies the migration installs, in a throwaway PostgreSQL. The
Monday run pays a verified referrer to the cent, pays the owner nothing by any
door, tells people what happened, and is never silent when it fails.

fn_club_invite_notify is installed as production has it: it drops everything
but 'club_invite_joined'. A notice that goes back through it fails here.
"""
import json, os, pathlib, re, shutil, subprocess, tempfile

ROOT = pathlib.Path(__file__).resolve().parents[2]
SELF = next((ROOT / 'supabase/migrations').glob('*_owners_earn_no_referral_rake_and_notices_arrive.sql'))
# Referral notices reach player referrers only (owner, 2026-12-24).
ASKS = next((ROOT / 'supabase/migrations').glob('*_the_referral_bonus_waiting_notice_is_for_players_only.sql'))
PLAYERS = next((ROOT / 'supabase/migrations').glob('*_an_unverified_referral_notice_reaches_player_referrers_only.sql'))
# The later migration that stops a failed notice undoing a payment, run whole.
GUARD = next((ROOT / 'supabase/migrations').glob('*_a_referral_notice_never_stops_a_payout.sql'))
# And the one that keeps the hourly notices out of the night.
MORNING = next((ROOT / 'supabase/migrations').glob('*_referral_and_expiry_notices_wait_for_morning.sql'))
PG = pathlib.Path(os.environ.get('PG_BIN', '/usr/lib/postgresql/17/bin'))
work = pathlib.Path(tempfile.mkdtemp(prefix='oer-', dir='/tmp'))
owner = []
if hasattr(os, 'geteuid') and os.geteuid() == 0:
    shutil.chown(work, 'postgres')
    owner = ['runuser', '-u', 'postgres', '--']
os.environ['LC_ALL'] = 'C'  # macOS refuses to start a server without a valid locale
PSQL = [str(PG / 'psql'), '-X', '-v', 'ON_ERROR_STOP=1', '-h', str(work), '-p', '54338', '-U', 'postgres', '-tA', '-q']
U = lambda n: f'00000000-0000-4000-8000-{n:012d}'
CLUB, BOSS, MEG, GOAT, FRIEND, KID, HORSE, ROGUE = map(U, range(1, 9))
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


SCHEMA = f"""
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; CREATE SCHEMA auth; CREATE SCHEMA smarter_private;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$SELECT nullif(current_setting('t.uid',true),'')::uuid$$;
CREATE TABLE knobs(frozen boolean); INSERT INTO knobs VALUES(false);
CREATE FUNCTION fn_platform_frozen() RETURNS boolean LANGUAGE sql AS $$SELECT frozen FROM knobs$$;
CREATE FUNCTION fn_caller_session_is_live() RETURNS boolean LANGUAGE sql AS $$SELECT true$$;
CREATE FUNCTION fn_ca_fee_counting_start() RETURNS date LANGUAGE sql AS $$SELECT date '2026-01-01'$$;
CREATE TABLE profiles(id uuid PRIMARY KEY, username text, phone_ok boolean, email_ok boolean);
CREATE TABLE clubs(id uuid PRIMARY KEY, name text, owner_id uuid, union_id uuid, asset text, chip_treasury numeric, updated_at timestamptz);
CREATE TABLE club_members(club_id uuid, user_id uuid, status text, role text, invited_by uuid, chip_balance numeric DEFAULT 0 CHECK (chip_balance < 9999),
  joined_at timestamptz, created_at timestamptz DEFAULT now(), updated_at timestamptz);
CREATE TABLE unions(id uuid, owner_id uuid);
CREATE TABLE agents(club_id uuid, user_id uuid, status text);
CREATE TABLE ca_club_rake_daily_user(club_id uuid, user_id uuid, day date, rake_cents bigint);
CREATE TABLE accounting_tournament_fee_sources(club_id uuid, player_id uuid, rake_credit numeric);
CREATE TABLE club_referral_default_splits(club_id uuid, referrer_id uuid, default_share_pct numeric);
CREATE TABLE club_referral_rakeback_splits(club_id uuid, referrer_id uuid, referee_id uuid, rakeback_share_pct numeric, updated_at timestamptz, PRIMARY KEY(club_id,referrer_id,referee_id));
CREATE TABLE club_referral_rake_claims(id uuid, club_id uuid, referrer_id uuid, rate_bps int, total_referral_rake_at_claim numeric, total_earned_at_claim numeric,
  previously_claimed numeric, amount numeric, ledger_id uuid, wallet_transaction_id uuid, created_at timestamptz DEFAULT now());
CREATE TABLE club_referral_rake_payouts(id uuid DEFAULT gen_random_uuid(), claim_id uuid, club_id uuid, referrer_id uuid, referee_id uuid, payout_mode text, settled_rake_amount numeric,
  gross_20pct_amount numeric, downline_share_pct numeric, referrer_amount numeric, referee_amount numeric, referrer_ledger_id uuid, referee_ledger_id uuid, created_at timestamptz DEFAULT now());
CREATE TABLE club_referral_agent_requests(id uuid, club_id uuid, user_id uuid, status text, requested_commission_rate numeric, referral_count_at_request int, created_at timestamptz, reviewed_at timestamptz, review_note text);
CREATE TABLE club_referral_verification_notices(club_id uuid, upline_id uuid, downline_id uuid, notice_kind text, source text, notified_at timestamptz, PRIMARY KEY(club_id,upline_id,downline_id,notice_kind));
CREATE TABLE club_invite_attributions(club_id uuid, inviter_id uuid, user_id uuid);
CREATE TABLE chip_ledger(id uuid DEFAULT gen_random_uuid(), performed_by uuid, from_type text, from_entity_id uuid, to_type text, to_entity_id uuid, amount numeric, category text, club_id uuid,
  union_id uuid, description text, idempotency_key text UNIQUE, metadata jsonb, pre_from_balance numeric, post_from_balance numeric, pre_to_balance numeric, post_to_balance numeric);
CREATE TABLE wallet_transactions(id uuid DEFAULT gen_random_uuid(), user_id uuid, wallet_type text, type text, amount numeric, category text, description text, related_entity_id uuid, balance_after numeric);
CREATE TABLE financial_alerts(severity text, source text, message text, context jsonb, resolved boolean DEFAULT false, resolved_at timestamptz, resolution text);
CREATE TABLE notifications(user_id uuid REFERENCES profiles(id), type text, title text, message text, link text, data jsonb);
CREATE FUNCTION fn_raise_notification(u uuid,t text,ti text,m text,l text DEFAULT NULL,d jsonb DEFAULT '{{}}') RETURNS void LANGUAGE sql AS $$INSERT INTO notifications VALUES(u,t,ti,m,l,d)$$;
CREATE FUNCTION fn_club_invite_notify(u uuid,t text,ti text,m text,l text,d jsonb) RETURNS void LANGUAGE plpgsql AS $$BEGIN IF t IS DISTINCT FROM 'club_invite_joined' THEN RETURN; END IF; END$$;
CREATE FUNCTION smarter_private.user_email_and_phone_verified(u uuid) RETURNS TABLE(phone_verified boolean,email_verified boolean,fully_verified boolean)
 LANGUAGE sql STABLE AS $$SELECT p.phone_ok,p.email_ok,p.phone_ok AND p.email_ok FROM profiles p WHERE p.id=u$$;
CREATE FUNCTION smarter_private.users_share_verified_phone(uuid,uuid) RETURNS boolean LANGUAGE sql STABLE AS $$SELECT false$$;
CREATE FUNCTION smarter_private.referral_four_plus_players(uuid) RETURNS jsonb LANGUAGE sql STABLE AS $$SELECT '[]'::jsonb$$;
CREATE FUNCTION smarter_private.signup_promo_summary(uuid) RETURNS jsonb LANGUAGE sql STABLE AS $$SELECT '{{}}'::jsonb$$;
INSERT INTO clubs VALUES('{CLUB}','THE CLUB','{BOSS}',NULL,'chips',1000);
INSERT INTO profiles VALUES('{BOSS}','boss',true,true),('{MEG}','meg',true,true),('{GOAT}','goat',false,true),('{FRIEND}','friend',true,true),('{KID}','kid',true,true),('{HORSE}','horse',true,true),('{ROGUE}','rogue',true,true);
INSERT INTO club_members(club_id,user_id,status,role,invited_by) VALUES('{CLUB}','{BOSS}','active','owner',NULL),('{CLUB}','{MEG}','active','player',NULL),('{CLUB}','{GOAT}','active','player',NULL),
 ('{CLUB}','{FRIEND}','active','player','{MEG}'),('{CLUB}','{KID}','active','player','{GOAT}'),('{CLUB}','{HORSE}','active','player','{BOSS}'),('{CLUB}','{ROGUE}','active','player','{BOSS}');
UPDATE profiles SET phone_ok=false WHERE id='{ROGUE}';
INSERT INTO ca_club_rake_daily_user VALUES('{CLUB}','{FRIEND}','2026-12-20',5000),('{CLUB}','{KID}','2026-12-20',2000),('{CLUB}','{HORSE}','2026-12-20',9000000),('{CLUB}','{ROGUE}','2026-12-20',9000000);
"""

try:
    for cmd in ([PG / 'initdb', '-D', work / 'd', '-U', 'postgres', '-A', 'trust', '--locale=C', '-E', 'UTF8'],
                [PG / 'pg_ctl', '-D', work / 'd', '-l', work / 'log', '-w', 'start', '-o', f"-k {work} -p 54338 -c listen_addresses=''"]):
        r = run(owner + cmd)
        if r.returncode:
            raise RuntimeError(r.stdout + r.stderr)
    sql = SELF.read_text()
    bodies = [m.group(0) for m in re.finditer(r'CREATE OR REPLACE FUNCTION [\w.]+\([\s\S]*?AS (\$\w*\$)[\s\S]*?\1;', sql)]
    assert len(bodies) == 8, len(bodies)
    q('SET check_function_bodies=off;' + SCHEMA + '\n'.join(bodies))
    monday = lambda: json.loads(q('SELECT smarter_private.settle_club_referral_rake_monday()'))
    bal = lambda u: float(q(f"SELECT chip_balance FROM club_members WHERE user_id='{u}'"))
    treasury = lambda: float(q('SELECT chip_treasury FROM clubs'))
    notes = lambda u, t: int(q(f"SELECT count(*) FROM notifications WHERE user_id='{u}' AND type='{t}'"))
    alerts = lambda extra='': int(q("SELECT count(*) FROM financial_alerts WHERE source='club_referral_rake_monday' AND NOT resolved" + extra))
    as_user = lambda u, s: json.loads(q(f"SELECT set_config('t.uid','{u}',false); {s}").splitlines()[-1])

    # 1. An engine break: nothing moves, one alert, however often it is asked.
    q('UPDATE knobs SET frozen=true')
    check('a frozen platform pays nobody and says so', monday()['code'] == 'platform_frozen' and treasury() == 1000 and alerts() == 1)
    monday()
    check('a second frozen run raises no second alert', alerts() == 1)
    q("UPDATE financial_alerts SET context=context||'{\"run_date\":\"2026-01-05\"}'")
    monday()
    check('an old open alert does not silence a new Monday', alerts() == 2)
    q('UPDATE knobs SET frozen=false')

    # 2. The first real Monday.
    r = monday()
    check('the verified referrer is paid 20% to the cent', bal(MEG) == 10 and r['settled'] == 1 and r['failed'] == 0, r)
    check('the treasury falls by exactly that', treasury() == 990)
    check('the ledger row carries both balances', q("SELECT count(*)||':'||sum(amount)||':'||min(post_from_balance) FROM chip_ledger") == '1:10.00:990.00')
    check('the owner is paid nothing on 90,000 of rake', bal(BOSS) == 0)
    check('the payout reaches the referrer', notes(MEG, 'referral_rakeback_paid') == 1)
    check('a clean run closes the open alert', alerts() == 0)
    check('an unverified referrer is told what to verify', notes(GOAT, 'referral_verify_to_be_paid') == 1 and bal(GOAT) == 0
          and 'Phone Number To' in q(f"SELECT message FROM notifications WHERE user_id='{GOAT}'"))
    monday()
    check('the next run pays nothing twice and repeats no message', bal(MEG) == 10 and treasury() == 990
          and notes(GOAT, 'referral_verify_to_be_paid') == 1 and notes(MEG, 'referral_rakeback_paid') == 1)

    # 3. The owner, by every other door.
    check('the owner cannot claim it by hand', json.loads(q(f"SELECT smarter_private.settle_one_club_referrer_rake('{CLUB}','{BOSS}','manual_claim','{BOSS}')"))['code'] == 'owner_earns_no_referral_rake'
          and bal(BOSS) == 0 and treasury() == 990)
    s = as_user(BOSS, f"SELECT fn_club_referral_rake_summary('{CLUB}')")
    check('the owner page shows no share earned, held or claimable', s['is_club_owner'] and not s['eligible'] and s['total_earned'] == 0
          and s['pending_unverified_amount'] == 0 and s['claimable_amount'] == 0 and s['rate_pct'] == 0, s)
    check('the owner has no share to split', as_user(BOSS, f"SELECT fn_set_club_referral_downline_rakeback('{CLUB}','{HORSE}',10)")['code'] == 'owner_earns_no_referral_rake')
    o = as_user(BOSS, f"SELECT fn_club_referral_owner_overview('{CLUB}')")
    check('the club page counts only what players are owed', o['unverified_held_total'] == 4 and o['upcoming_monday_liability'] == 0
          and [p['referrer_id'] for p in o['upcoming_payouts']] == [GOAT], o)
    check('the owner is not messaged about their own signups', int(q(f"SELECT count(*) FROM notifications WHERE user_id='{BOSS}'")) == 0
          and int(q(f"SELECT count(*) FROM club_referral_verification_notices WHERE upline_id='{BOSS}'")) == 0)

    # 4. A player is unchanged, and the notices arrive.
    s = as_user(MEG, f"SELECT fn_club_referral_rake_summary('{CLUB}')")
    check('a player still earns 20%', s['eligible'] and s['rate_pct'] == 20 and s['total_earned'] == 10 and not s['is_club_owner'], s)
    q(f"INSERT INTO club_members(club_id,user_id,status,role,invited_by) SELECT '{CLUB}',gen_random_uuid(),'active','player','{MEG}'; INSERT INTO profiles SELECT user_id,'newbie',false,false FROM club_members WHERE user_id NOT IN (SELECT id FROM profiles)")
    q('SELECT smarter_private.notify_unverified_referrals_batch(250)')
    q('SELECT smarter_private.notify_unverified_referrals_batch(250)')
    check('the upline hears once that a friend must verify', notes(MEG, 'referral_phone_unverified') == 1)
    newbie = q("SELECT id FROM profiles WHERE username='newbie'")
    check('a reminder the upline sends is delivered', as_user(MEG, f"SELECT fn_nudge_club_referral_verification('{CLUB}','{newbie}')")['success'] and notes(newbie, 'referral_verify_reminder') == 1)
    check('a split is saved and the friend is told', as_user(MEG, f"SELECT fn_set_club_referral_downline_rakeback('{CLUB}','{FRIEND}',50)")['success'] and notes(FRIEND, 'referral_rakeback_split_updated') == 1)

    # 5. One referrer's failure: the others are paid, and somebody hears.
    q(f"INSERT INTO ca_club_rake_daily_user VALUES('{CLUB}','{FRIEND}','2026-12-27',1000),('{CLUB}','{KID}','2026-12-27',0); UPDATE profiles SET phone_ok=true WHERE id='{GOAT}'; UPDATE club_members SET chip_balance=9998 WHERE user_id='{GOAT}'")
    before = treasury()
    r = monday()
    check('one failure stops nobody else', r['failed'] == 1 and r['settled'] == 1 and bal(MEG) == 11 and bal(FRIEND) == 1 and treasury() == before - 2, r)
    check('the failure raises one alert naming who is still owed', alerts(f" AND severity='critical' AND context::text LIKE '%{GOAT}%'") == 1)
    q(f"UPDATE club_members SET chip_balance=0 WHERE user_id='{GOAT}'")
    r = monday()
    check('the next run pays what the failure left owed, and closes the alert', bal(GOAT) == 4 and alerts() == 0, r)
    check('every chip that left the treasury is in a wallet', treasury() + float(q('SELECT sum(chip_balance) FROM club_members')) == 1000)

    # 6. 2026-12-24: only a player referrer is told a friend must verify.
    def friend_of(up, n):
        q(f"INSERT INTO profiles VALUES('{U(n)}','new{n}',false,false); INSERT INTO club_members(club_id,user_id,status,role,invited_by) VALUES('{CLUB}','{U(n)}','active','player','{up}')")
    batch = lambda limit=250: int(q(f'SELECT smarter_private.notify_unverified_referrals_batch({limit})'))
    batch()
    q(f"UPDATE club_members SET role='super_agent' WHERE user_id='{ROGUE}'")
    friend_of(ROGUE, 100)
    check('BEFORE: a super agent is told', batch() == 1 and notes(ROGUE, 'referral_phone_unverified') == 1)
    asks = re.search(r'CREATE FUNCTION smarter_private\.referral_notice_is_for_player[\s\S]*?\$fn\$[\s\S]*?\$fn\$;', ASKS.read_text()).group(0)
    q(asks + PLAYERS.read_text())
    staff = {}
    for i, role in enumerate(('co_owner', 'admin', 'super_agent', 'agent', 'sub_agent')):
        staff[role] = U(200 + i)
        q(f"INSERT INTO profiles VALUES('{U(200 + i)}','{role}',true,true); INSERT INTO club_members(club_id,user_id,status,role) VALUES('{CLUB}','{U(200 + i)}','active','{role}')")
        friend_of(staff[role], 300 + i)
    friend_of(BOSS, 400); friend_of(MEG, 401)
    heard = notes(MEG, 'referral_phone_unverified')
    check('people who are never told do not use up the limit', batch(1) == 1 and notes(MEG, 'referral_phone_unverified') == heard + 1)
    check('nothing is left to send', batch() == 0)
    for role, u in staff.items():
        check(f'no notice for: {role}, by the hourly run or any other door', int(q(f"SELECT count(*) FROM notifications WHERE user_id='{u}'")) == 0
              and q(f"SELECT smarter_private.notify_upline_verification_status('{CLUB}','{u}','{KID}','verified_unlock')") == 'f')
    check('nor for the owner', q(f"SELECT smarter_private.notify_upline_verification_status('{CLUB}','{BOSS}','{KID}','phone_unverified')") == 'f')

    q(GUARD.read_text())
    # 7. A notice never decides a payment. invited_by has no foreign key and
    # notifications.user_id does: one deleted upline used to undo the whole run.
    ghost, orphan = U(99), U(98)
    q(f"INSERT INTO profiles VALUES('{orphan}','orphan',false,false); INSERT INTO club_members(club_id,user_id,status,role,invited_by) VALUES('{CLUB}','{orphan}','active','player','{ghost}'); INSERT INTO ca_club_rake_daily_user VALUES('{CLUB}','{FRIEND}','2026-12-28',1000)")
    before = bal(MEG) + bal(FRIEND)
    r = monday()
    check('a deleted upline stops nobody being paid', r['settled'] == 1 and r['failed'] == 0 and bal(MEG) + bal(FRIEND) == before + 2, r)
    check('a notice that cannot be delivered is not recorded as sent', q(f"SELECT smarter_private.notify_upline_verification_status('{CLUB}','{ghost}','{orphan}','phone_unverified')") == 'f'
          and q(f"SELECT count(*) FROM club_referral_verification_notices WHERE upline_id='{ghost}'") == '0')
    q(f"ALTER TABLE notifications ADD CONSTRAINT broken CHECK (type <> 'referral_rakeback_paid') NOT VALID; INSERT INTO ca_club_rake_daily_user VALUES('{CLUB}','{FRIEND}','2026-12-29',1000)")
    before = bal(MEG) + bal(FRIEND)
    r = monday()
    check('a payout whose notice fails is still paid', r['settled'] == 1 and r['failed'] == 0 and bal(MEG) + bal(FRIEND) == before + 2, r)

    # 8. 2026-12-26: the hourly run is quiet outside 9 AM to 8 PM Chicago.
    q('ALTER TABLE notifications DROP CONSTRAINT broken')
    batch()
    friend_of(MEG, 500)
    # The other notice the file moves; its own law plays it.
    said = next((ROOT / 'supabase/migrations').glob('*_promo_notices_say_what_the_cashier_will_do.sql')).read_text()
    q(re.search(r'CREATE OR REPLACE FUNCTION public\.fn_ca_promo_send_expiry_reminders\([\s\S]*?\$function\$[\s\S]*?\$function\$;', said).group(0))
    q(MORNING.read_text())
    body = re.search(r'CREATE OR REPLACE FUNCTION [\s\S]*?\$function\$[\s\S]*?\$function\$;', MORNING.read_text()).group(0)
    zone = "AT TIME ZONE 'America/Chicago'"
    assert body.count(zone) == 1
    # The same body on a clock that reads the given hour: only the zone differs.
    utc = int(q("SELECT extract(hour FROM now() AT TIME ZONE 'UTC')::int"))
    at = lambda hour: q(body.replace(zone, f"AT TIME ZONE interval '{hour - utc} hours'"))
    heard = notes(MEG, 'referral_phone_unverified')
    for hour in (0, 3, 8, 20, 23):
        at(hour)
        check(f'at {hour}:00 nobody is rung and nobody is marked', batch() == 0 and notes(MEG, 'referral_phone_unverified') == heard
              and q(f"SELECT count(*) FROM club_referral_verification_notices WHERE downline_id='{U(500)}'") == '0')
    at(9)
    check('the first run after 9 tells them, once', batch() == 1 and batch() == 0 and notes(MEG, 'referral_phone_unverified') == heard + 1)
    friend_of(MEG, 501); at(19)
    check('7 PM is still the day', batch() == 1)
    print(f'owners earn no referral rake: {passed} checks passed')
finally:
    run(owner + [PG / 'pg_ctl', '-D', work / 'd', '-m', 'immediate', 'stop'])
    shutil.rmtree(work, ignore_errors=True)
