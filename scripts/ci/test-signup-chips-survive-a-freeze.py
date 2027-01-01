#!/usr/bin/env python3
"""SIGNUP CHIPS SURVIVE A FREEZE, AND THE REFERRAL FUNNEL HOLDS (2026-12-24).

Runs the real bodies the migration installs, in a throwaway PostgreSQL:
phone verified inside an engine break -> not paid -> paid by the next app open, once
-> 1 USD VIP -> referral reward -> the daily limit, through BOTH payment doors
-> the owner's four referral alert -> the same DM never sent twice.

Stand-ins, and only these: the promo wallet transfer (it records the call by op
id, as the real one does), the account's signup bonus door and the VIP chip
door (their own bodies are proven by test-recorded-referral-placement.py), the
verdict (test-midway-referral-verdict.py) and small helpers. Production is
never touched.
"""
import os, pathlib, re, shutil, subprocess, sys, tempfile

ROOT = pathlib.Path(__file__).resolve().parents[2]
MIG = ROOT / 'supabase/migrations'
SELF = next(MIG.glob('*_signup_chips_survive_a_freeze_and_referral_funnel_hardening.sql'))
PG = pathlib.Path(os.environ.get('PG_BIN', '/usr/lib/postgresql/17/bin'))
work = pathlib.Path(tempfile.mkdtemp(prefix='scf-'))
owner = []
if hasattr(os, 'geteuid') and os.geteuid() == 0:
    shutil.chown(work, 'postgres')
    owner = ['runuser', '-u', 'postgres', '--']
PSQL = [str(PG / 'psql'), '-X', '-v', 'ON_ERROR_STOP=1', '-h', str(work), '-p', '54337', '-U', 'postgres', '-tA', '-q']
MIDWAY = 'fade0000-0000-0000-0000-000000000001'
CLUB = 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4'
BOSS = '00000000-0000-4000-8000-000000000001'
INVITER = '00000000-0000-4000-8000-000000000002'
os.environ['LC_ALL'] = 'C'  # macOS refuses to start a server without a valid locale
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


def body(name, path=SELF):
    """The complete CREATE FUNCTION for `name`, from a migration's own text."""
    sql = path.read_text()
    m = list(re.finditer(r'CREATE OR REPLACE FUNCTION ' + re.escape(name) + r'\([\s\S]*?AS (\$\w*\$)[\s\S]*?\1;', sql))
    assert len(m) == 1, (name, len(m))
    return m[0].group(0)


def latest(name):
    found = None
    for p in sorted(MIG.glob('2026122*.sql')):
        if p.name >= SELF.name:
            continue
        for m in re.finditer(r'CREATE (?:OR REPLACE )?FUNCTION ' + re.escape(name) + r'\([\s\S]*?AS (\$\w*\$)[\s\S]*?\1;', p.read_text()):
            found = m.group(0)
    assert found, name
    return found.replace('CREATE FUNCTION', 'CREATE OR REPLACE FUNCTION', 1)


_n = [100]


def player(created='now()', phone=True, member='active', invited_by=None, verified_ago='10 minutes', human=True, email=True):
    _n[0] += 1
    u = f'00000000-0000-4000-9000-{_n[0]:012d}'
    q(f"INSERT INTO auth.users VALUES('{u}',{created});"
      f"INSERT INTO profiles VALUES('{u}','player{_n[0]}',{created},{str(phone).lower()},{str(email).lower()});"
      + (f"INSERT INTO smarter_private.sp_real_humans VALUES('{u}');" if human else '')
      + (f"INSERT INTO ca_signup_promo_verified_phones VALUES('{u}',now()-interval '{verified_ago}');" if phone else '')
      + (f"INSERT INTO club_members(club_id,user_id,status,role,is_active,invited_by) VALUES('{CLUB}','{u}','{member}','player',true,"
         + (f"'{invited_by}'" if invited_by else 'NULL') + ");" if member else ''))
    return u


def paid(u):
    return int(q(f"SELECT coalesce(sum(amount),0)::int FROM payments WHERE user_id='{u}'"))


def open_app(*players):
    """What the app's own open calls, for each player, as that signed in player."""
    for u in players:
        q(f"SELECT set_config('request.jwt.claim.role','authenticated',false); SELECT smarter_private.settle_owed_signup_chips('{u}')")


DEC = "'2026-12-24 10:02:00+00'::timestamptz"
SCHEMA = f"""
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE SCHEMA auth; CREATE SCHEMA smarter_private;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$SELECT nullif(current_setting('t.uid',true),'')::uuid$$;
CREATE TABLE auth.users(id uuid PRIMARY KEY, created_at timestamptz);
CREATE TABLE profiles(id uuid PRIMARY KEY, username text, created_at timestamptz, phone_verified boolean, email_verified boolean);
CREATE TABLE smarter_private.sp_real_humans(id uuid);
CREATE TABLE ca_signup_promo_verified_phones(user_id uuid, verified_at timestamptz);
CREATE TABLE union_clubs(union_id uuid, club_id uuid);
CREATE TABLE clubs(id uuid PRIMARY KEY, name text, owner_id uuid);
CREATE TABLE club_members(club_id uuid, user_id uuid, status text, role text, is_active boolean, invited_by uuid,
  agent_id uuid REFERENCES profiles(id), updated_at timestamptz);
CREATE TABLE agents(id uuid DEFAULT gen_random_uuid(), club_id uuid, user_id uuid, status text, commission_rate numeric, updated_at timestamptz);
CREATE TABLE sp_signup_welcome_back_awards(user_id uuid PRIMARY KEY, status text, amount numeric);
CREATE TABLE club_invite_ticket_queue(user_id uuid, offer_type text, auto_payout_status text, auto_payout_transaction_id uuid);
CREATE TABLE chip_transactions(to_user_id uuid, transaction_type text, amount numeric, is_reversed boolean);
CREATE TABLE vip_signup_promo_awards(user_id uuid PRIMARY KEY, amount_paid_cents int, chips_status text, reversed_at timestamptz);
CREATE TABLE financial_alerts(severity text, source text, message text, context jsonb);
CREATE TABLE payments(op text PRIMARY KEY, user_id uuid, amount numeric);
CREATE TABLE knobs(k text PRIMARY KEY, v text); INSERT INTO knobs VALUES('frozen','no'),('refuse','no');
CREATE FUNCTION fn_platform_frozen() RETURNS boolean LANGUAGE sql AS $$SELECT v='yes' FROM knobs WHERE k='frozen'$$;
CREATE FUNCTION fn_entry_purchases_frozen() RETURNS boolean LANGUAGE sql AS $$SELECT false$$;
CREATE FUNCTION fn_ca_signup_bonus(u uuid) RETURNS jsonb LANGUAGE plpgsql AS $$BEGIN
 IF coalesce(current_setting('request.jwt.claim.role',true),'service_role') NOT IN ('service_role','') THEN RAISE EXCEPTION 'service_role only'; END IF;
 IF (SELECT v FROM knobs WHERE k='refuse')='crash' THEN RAISE EXCEPTION 'broken'; END IF;
 IF (SELECT v FROM knobs WHERE k='refuse')='busy' THEN RAISE EXCEPTION 'wallet lock' USING ERRCODE='55P03'; END IF;
 IF fn_platform_frozen() THEN RETURN '{{"success":false,"status":"frozen"}}'; END IF;
 IF (SELECT v FROM knobs WHERE k='refuse')='yes' THEN RETURN '{{"success":false,"status":"disburse_refused"}}'; END IF;
 IF EXISTS(SELECT 1 FROM sp_signup_welcome_back_awards WHERE user_id=u AND status='awarded') THEN RETURN '{{"success":false,"status":"already_claimed"}}'; END IF;
 INSERT INTO payments VALUES('signup:'||u,u,25);
 INSERT INTO sp_signup_welcome_back_awards VALUES(u,'awarded',25); RETURN '{{"success":true,"status":"granted"}}'; END$$;
CREATE FUNCTION fn_sp_vip_signup_promo_claim_chips(u uuid) RETURNS jsonb LANGUAGE plpgsql AS $$BEGIN
 PERFORM fn_ca_signup_bonus(u);
 INSERT INTO payments VALUES('vip:'||u,u,25) ON CONFLICT DO NOTHING;
 UPDATE vip_signup_promo_awards SET chips_status='granted' WHERE user_id=u; RETURN '{{"success":true,"status":"granted"}}'; END$$;
CREATE TABLE anti_cheat_device_sightings(user_id uuid, device_id text, ip text);
CREATE TABLE ca_club_rake_daily_user(club_id uuid, user_id uuid, hands bigint);
CREATE TABLE tournament_players(user_id uuid, status text);
CREATE TABLE club_referral_agent_requests(id uuid DEFAULT gen_random_uuid() PRIMARY KEY, club_id uuid, user_id uuid,
  referral_count_at_request int, requested_commission_rate numeric, status text,
  reviewed_by uuid, reviewed_at timestamptz, review_note text, created_at timestamptz DEFAULT now());
CREATE UNIQUE INDEX one_pending ON club_referral_agent_requests(club_id,user_id) WHERE status='pending';
CREATE TABLE club_referral_milestone_alerts(club_id uuid, referrer_id uuid, milestone_count int, owner_id uuid,
  verified_count_at_alert int, notification_id uuid, PRIMARY KEY(club_id,referrer_id,milestone_count));
CREATE TABLE notifications(id uuid DEFAULT gen_random_uuid(), user_id uuid, actor_id uuid, type text, title text, message text,
  action_url text, link text, data jsonb, read boolean, is_read boolean);
CREATE TABLE push_outbox(recipient_user_id uuid, title text, event text);
CREATE FUNCTION mirror() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN INSERT INTO push_outbox VALUES(NEW.user_id,NEW.title,NEW.type); RETURN NULL; END$$;
CREATE TRIGGER mirror AFTER INSERT ON notifications FOR EACH ROW EXECUTE FUNCTION mirror();
CREATE FUNCTION fn_ca_is_fixture_account(uuid) RETURNS boolean LANGUAGE sql AS $$SELECT false$$;
CREATE FUNCTION fn_caller_session_is_live() RETURNS boolean LANGUAGE sql AS $$SELECT true$$;
CREATE FUNCTION fn_player_display_name(u uuid) RETURNS text LANGUAGE sql AS $$SELECT username FROM profiles WHERE id=u$$;
CREATE FUNCTION smarter_private.settle_one_club_referrer_rake(uuid,uuid,text,uuid) RETURNS jsonb LANGUAGE sql AS $$SELECT '{{"success":true,"amount":0}}'::jsonb$$;
CREATE FUNCTION fn_create_agent(u uuid,c uuid,r text,p uuid,cr numeric,rb numeric,cl numeric,pp boolean) RETURNS jsonb LANGUAGE plpgsql AS $$BEGIN
 IF (SELECT v FROM knobs WHERE k='refuse')='yes' THEN RETURN '{{"success":false,"error":"Refused"}}'; END IF;
 INSERT INTO agents(club_id,user_id,status,commission_rate) VALUES(c,u,'active',cr); UPDATE club_members SET role='agent' WHERE club_id=c AND user_id=u; RETURN '{{"success":true}}'; END$$;
CREATE FUNCTION fn_club_set_member_role(c uuid,u uuid,r text,x uuid DEFAULT NULL,cr numeric DEFAULT NULL,rb numeric DEFAULT NULL,pp boolean DEFAULT NULL,cl numeric DEFAULT NULL) RETURNS jsonb LANGUAGE plpgsql AS $$BEGIN
 UPDATE club_members SET role=r WHERE club_id=c AND user_id=u; UPDATE agents SET status='active',commission_rate=cr WHERE club_id=c AND user_id=u; RETURN '{{"success":true}}'; END$$;
CREATE FUNCTION fn_cashier_member_is_active(c uuid,u uuid) RETURNS boolean LANGUAGE sql AS $$SELECT EXISTS(SELECT 1 FROM club_members WHERE club_id=c AND user_id=u AND status='active')$$;
CREATE TABLE moves(op uuid PRIMARY KEY, n int);
-- The audited door's own contract: agents only, a user id in agent_id, one operation once.
CREATE FUNCTION fn_reassign_club_members(c uuid,m uuid[],a uuid,op uuid,x uuid) RETURNS jsonb LANGUAGE plpgsql AS $$BEGIN
 IF NOT EXISTS(SELECT 1 FROM agents WHERE club_id=c AND user_id=a AND status='active') THEN RAISE EXCEPTION 'agent_not_active_in_club'; END IF;
 UPDATE club_members SET agent_id=a WHERE club_id=c AND user_id=ANY(m); INSERT INTO moves VALUES(op,cardinality(m));
 RETURN jsonb_build_object('success',true,'moved',cardinality(m)); END$$;
CREATE FUNCTION smarter_private.users_share_verified_phone(uuid,uuid) RETURNS boolean LANGUAGE sql AS $$SELECT false$$;
CREATE FUNCTION smarter_private.user_email_and_phone_verified(u uuid) RETURNS TABLE(phone_verified boolean,email_verified boolean,fully_verified boolean)
 LANGUAGE sql AS $$SELECT p.phone_verified,p.email_verified,p.phone_verified AND p.email_verified FROM profiles p WHERE p.id=u$$;
CREATE FUNCTION smarter_private.vip_signup_promo_qualified(u uuid) RETURNS boolean LANGUAGE sql AS $$SELECT EXISTS(SELECT 1 FROM vip_signup_promo_awards WHERE user_id=u)$$;
CREATE FUNCTION smarter_private.referral_settle_if_waiting(uuid) RETURNS void LANGUAGE sql AS $$SELECT$$;
CREATE TABLE union_wallets(union_id uuid, promo_wallet numeric);
CREATE TABLE ca_bankroll_challenge_entries(user_id uuid, status text, started_at timestamptz);
CREATE TABLE club_invite_attributions(id uuid PRIMARY KEY, club_id uuid, user_id uuid, inviter_id uuid, fresh_signup boolean, claimed_at timestamptz);
CREATE TABLE smarter_private.midway_referral_campaign(singleton boolean, enabled boolean, amount numeric, weekly_budget numeric, inviter_monthly_limit int, launched_at timestamptz);
CREATE TABLE smarter_private.midway_referral_receipts(referee_id uuid PRIMARY KEY, attribution_id uuid, inviter_id uuid, amount numeric, paid_at timestamptz DEFAULT now());
INSERT INTO smarter_private.midway_referral_campaign VALUES(true,true,10,100000,1000,now()-interval '9 days');
INSERT INTO union_wallets VALUES('{MIDWAY}',100000); INSERT INTO union_clubs VALUES('{MIDWAY}','{CLUB}');
INSERT INTO clubs VALUES('{CLUB}','KINGS CLUB','{BOSS}');
INSERT INTO auth.users VALUES('{BOSS}','2026-01-01'),('{INVITER}','2026-01-01');
INSERT INTO profiles VALUES('{BOSS}','boss','2026-01-01',true,true),('{INVITER}','recruiter','2026-01-01',true,true);
INSERT INTO club_members VALUES('{CLUB}','{BOSS}','active','owner',true),('{CLUB}','{INVITER}','active','player',true);
CREATE FUNCTION smarter_private.midway_referral_verdict(i uuid) RETURNS TABLE(state text) LANGUAGE sql AS
 $$SELECT CASE WHEN EXISTS(SELECT 1 FROM smarter_private.midway_referral_receipts r WHERE r.attribution_id=i) THEN 'paid' ELSE 'earned' END$$;
CREATE FUNCTION smarter_private.midway_referral_try(i uuid) RETURNS text LANGUAGE plpgsql AS $$DECLARE a record; c text; BEGIN
 -- The real payment's own order: closed is read, then the transfer, then the receipt.
 SELECT * INTO a FROM club_invite_attributions WHERE id=i; c:=smarter_private.midway_referral_closed(a.inviter_id);
 IF c IS NOT NULL THEN RETURN c; END IF;
 INSERT INTO smarter_private.midway_referral_receipts VALUES(a.user_id,i,a.inviter_id,10); RETURN 'paid'; END$$;
"""

try:
    for cmd in ([PG / 'initdb', '-D', work / 'd', '-U', 'postgres', '-A', 'trust', '--locale=C', '-E', 'UTF8'],
                [PG / 'pg_ctl', '-D', work / 'd', '-l', work / 'log', '-w', 'start',
                 '-o', f"-k {work} -p 54337 -c listen_addresses=''"]):
        r = run(owner + cmd)
        if r.returncode:
            raise RuntimeError(r.stdout + r.stderr + ((work / 'log').read_text() if (work / 'log').exists() else ''))
    text = SELF.read_text()
    tables = text[text.index('CREATE TABLE IF NOT EXISTS public.phone_line_type_cache'):
                  text.index('-- A Dec 23 to 31 signup')]
    q(SCHEMA + tables + ''.join(body(n) for n in (
        'smarter_private.december_signup_chips_unclaimed', 'smarter_private.settle_owed_signup_chips',
        'smarter_private.referral_quality', 'smarter_private.referral_four_plus_players',
        'smarter_private.signup_promo_summary', 'smarter_private.notify_owner_referral_rewards_held',
        'smarter_private.midway_referral_closed', 'smarter_private.midway_referral_settle_friend',
        'smarter_private.notify_owner_on_referral_milestone', 'public.fn_promote_referrer_to_agent',
        'public.fn_review_club_referral_agent_request'))
      + latest('smarter_private.midway_referral_settle_inviter'))

    q(body('smarter_private.midway_referral_closed', next(MIG.glob('*_remove_the_monthly_verified_referral_limit.sql'))))

    # 1. The break. drahma86, 2026-12-24 04:04:31.
    q("UPDATE knobs SET v='yes' WHERE k='frozen'")
    u = player(DEC)
    q(f"SELECT fn_ca_signup_bonus('{u}')")
    check('BEFORE: a phone verified inside a break is not paid, and nothing asks again', paid(u) == 0)
    open_app(u)
    check('opening the app inside the break pays nothing', paid(u) == 0)
    q("UPDATE knobs SET v='no' WHERE k='frozen'")
    open_app(u)
    check('the next open after the break pays 25', paid(u) == 25)
    open_app(u, u)
    check('and never again', paid(u) == 25)

    # 2. Who it must not touch.
    skip = {
        'a signup from before Dec 23': player("'2026-12-23 05:59:59+00'::timestamptz"),
        'a signup from Jan 1 on': player("'2027-01-01 06:00:00+00'::timestamptz"),
        'an unverified phone': player(DEC, phone=False),
        'someone who left the club': player(DEC, member='left'),
        'a member the club has not approved': player(DEC, member='pending'),
        'a horse': player(DEC, human=False),
        'a player the ad offer paid': player(DEC),
        'a player the owner paid by hand': player(DEC),
    }
    q(f"INSERT INTO club_invite_ticket_queue VALUES('{skip['a player the ad offer paid']}','chips25','auto_issued',NULL);"
      f"INSERT INTO chip_transactions VALUES('{skip['a player the owner paid by hand']}','promo_wallet_send',25,false)")
    open_app(*skip.values())
    for name, who in skip.items():
        check(f'never pays {name}', paid(who) == 0)
    early = player(DEC, member=None)
    open_app(early)
    check('someone who verified before any club is asked for too, as the live event does', paid(early) == 25)
    edge = player("'2027-01-01 05:59:59+00'::timestamptz")
    open_app(edge)
    check('the last second of Dec 31 in Chicago still counts', paid(edge) == 25)

    # 3. The dollar.
    v = player(DEC)
    q(f"INSERT INTO vip_signup_promo_awards VALUES('{v}',100,'waiting',NULL)")
    open_app(v, v)
    check('a paid 1 USD VIP signup gets both 25s, once each', paid(v) == 50)
    old = player("'2026-06-01'::timestamptz")
    q(f"INSERT INTO vip_signup_promo_awards VALUES('{old}',100,'waiting',now())")
    open_app(old)
    check('a reversed payment gets nothing', paid(old) == 0)

    # 4. A door that fails must not fail the app open.
    q("UPDATE knobs SET v='crash' WHERE k='refuse'")
    s = player(DEC)
    open_app(s)
    check('a payment that fails never breaks the app open', paid(s) == 0)
    q("UPDATE knobs SET v='busy' WHERE k='refuse'")
    r = run(PSQL, f"SELECT smarter_private.settle_owed_signup_chips('{s}')")
    check('a passing lock conflict goes back to the app to try again', r.returncode != 0 and 'wallet lock' in r.stderr)
    q("UPDATE knobs SET v='no' WHERE k='refuse'")
    open_app(s)
    check('and the next open pays it', paid(s) == 25)
    check('the caller stays the signed in player afterwards', q(
        f"SELECT set_config('request.jwt.claim.role','authenticated',false); SELECT smarter_private.settle_owed_signup_chips('{player(DEC)}');"
        " SELECT current_setting('request.jwt.claim.role')").splitlines()[-1] == 'authenticated')

    # 5. The daily limit, through every door.
    def friend():
        u = player(DEC, invited_by=INVITER)
        q(f"INSERT INTO club_invite_attributions VALUES(gen_random_uuid(),'{CLUB}','{u}','{INVITER}',true,now())")
        q(f"SELECT smarter_private.midway_referral_settle_friend('{u}')")
        return u
    friends = [friend() for _ in range(13)]
    receipts = lambda: int(q('SELECT count(*) FROM smarter_private.midway_referral_receipts'))
    check('ten rewards in a day pay at once', receipts() == 10)
    q(f"SELECT smarter_private.midway_referral_settle_inviter('{INVITER}')")
    check('opening the app does not pay past the limit', receipts() == 10)
    check('the owner hears once that rewards wait', q(
        "SELECT count(*) FROM push_outbox WHERE title LIKE 'Referral Rewards On Hold%' AND recipient_user_id='" + BOSS + "'") == '1')
    q("UPDATE smarter_private.midway_referral_receipts SET paid_at=now()-interval '25 hours'")
    q(f"SELECT smarter_private.midway_referral_settle_inviter('{INVITER}')")
    check('the held rewards pay once a day has passed', receipts() == 13)

    # Use a legacy cap of one to exercise the boundary even on the first day of a month.
    check('the old monthly setting cannot hold a reward', q(f"""
      BEGIN;
      UPDATE smarter_private.midway_referral_campaign SET inviter_monthly_limit=1;
      DELETE FROM smarter_private.midway_referral_receipts;
      INSERT INTO smarter_private.midway_referral_receipts
        VALUES(gen_random_uuid(),gen_random_uuid(),'{INVITER}',10,now());
      SELECT smarter_private.midway_referral_closed('{INVITER}') IS NULL;
      ROLLBACK;
    """) == 't')

    # 6. Play is play.
    quality = lambda k: int(q(f"SELECT smarter_private.referral_quality('{CLUB}','{INVITER}')->>'{k}'"))
    check('a referral who was only sent chips has not played', quality('total') == 13 and quality('played') == 0)
    q(f"INSERT INTO ca_club_rake_daily_user VALUES('{CLUB}','{friends[0]}',12);"
      f"INSERT INTO tournament_players VALUES('{friends[1]}','eliminated'),('{friends[2]}','registered');"
      f"INSERT INTO anti_cheat_device_sightings VALUES('{friends[3]}','D1','1.1.1.1'),('{friends[4]}','d1','2.2.2.2'),('{friends[5]}','d5','2.2.2.2'),('{friends[6]}','','')")
    check('a cash hand and a played tournament count, a registration does not', quality('played') == 2)
    check('a shared device and a shared IP are each counted', quality('shared_device') == 2 and quality('shared_ip') == 2)

    # 7. Four verified.
    q(f"SELECT smarter_private.notify_owner_on_referral_milestone('{CLUB}','{INVITER}')")
    q(f"SELECT smarter_private.notify_owner_on_referral_milestone('{CLUB}','{INVITER}')")
    check('four verified referrals push to the owner once, saying who played', q(
        "SELECT count(*)||':'||bool_and(message LIKE '%2 of 13 have played%') FROM notifications WHERE title LIKE '4 Verified%'") == '1:true')
    check('the owner list has the player who never asked', q(
        f"SELECT jsonb_array_length(x)||':'||(x->0->>'has_pending_request') FROM smarter_private.referral_four_plus_players('{CLUB}') x") == '1:false')
    promote = lambda by, who: q(f"SELECT set_config('t.uid','{by}',false); SELECT fn_promote_referrer_to_agent('{CLUB}','{who}')->>'success'").splitlines()[-1]
    check('another player cannot promote', promote(friends[0], INVITER) == 'false')
    check('nobody promotes a player short of four', promote(BOSS, friends[0]) == 'false')
    q("UPDATE knobs SET v='yes' WHERE k='refuse'")
    check('a refused promotion leaves no request behind', promote(BOSS, INVITER) == 'false'
          and q('SELECT count(*) FROM club_referral_agent_requests') == '0')
    q("UPDATE knobs SET v='no' WHERE k='refuse'")
    # A signup is placed under the owner. One friend already has another agent.
    other = player(DEC)
    q(f"UPDATE club_members SET agent_id='{BOSS}' WHERE invited_by='{INVITER}';"
      f"UPDATE club_members SET agent_id='{other}' WHERE user_id='{friends[12]}'")
    check('the owner promotes in one step', promote(BOSS, INVITER) == 'true')
    check('every referred player still under the owner moves to the new agent', q(
        f"SELECT count(*) FROM club_members WHERE agent_id='{INVITER}'") == '12')
    check('a player who already has another agent is left alone', q(
        f"SELECT agent_id FROM club_members WHERE user_id='{friends[12]}'") == other)
    check('and the player leaves the list', q(f"SELECT smarter_private.referral_four_plus_players('{CLUB}')") == '[]')
    # The player page decides the role and the rate; an approval never overwrites either.
    def ask(who):
        return q(f"INSERT INTO club_referral_agent_requests(club_id,user_id,referral_count_at_request,requested_commission_rate,status) VALUES('{CLUB}','{who}',5,0.4,'pending') RETURNING id").splitlines()[0]
    def review(req):
        return q(f"SELECT set_config('t.uid','{BOSS}',false); SELECT x->>'success'||':'||coalesce(x->>'code',x->>'attached_players') FROM fn_review_club_referral_agent_request('{req}','approved',NULL) x").splitlines()[-1]
    rate = lambda who: q(f"SELECT a.status||':'||a.commission_rate||':'||m.role FROM agents a JOIN club_members m USING(club_id,user_id) WHERE a.user_id='{who}'")
    kept, back, paused, staff = player(DEC), player(DEC), player(DEC), player(DEC)
    q(f"INSERT INTO agents(club_id,user_id,status,commission_rate) VALUES('{CLUB}','{kept}','active',0.3),('{CLUB}','{back}','suspended',0.6),('{CLUB}','{paused}','suspended',0.3);"
      f"UPDATE club_members SET role='agent' WHERE user_id IN ('{kept}','{paused}'); UPDATE club_members SET role='admin' WHERE user_id='{staff}'")
    mine = player(DEC, invited_by=kept)
    q(f"UPDATE club_members SET agent_id='{BOSS}' WHERE user_id='{mine}'")
    check('a rate set on the player page survives the approval, and the players move',
          review(ask(kept)) == 'true:1' and rate(kept) == 'active:0.3:agent')
    check('a former agent gets the role back with fresh terms, not the old rate',
          review(ask(back)) == 'true:0' and rate(back) == 'active:0.4:agent')
    check('a suspended agent is not quietly reactivated',
          review(ask(paused)) == 'false:agent_suspended' and rate(paused) == 'suspended:0.3:agent')
    check('an admin is not turned into an agent', review(ask(staff)) == 'false:is_staff'
          and q(f"SELECT role FROM club_members WHERE user_id='{staff}'") == 'admin')
    owed = q(f"SELECT x->>'free_chips_owed' FROM smarter_private.signup_promo_summary('{CLUB}') x")
    open_app(*q('SELECT id FROM profiles').splitlines())
    check('the summary counts what is owed, and reaches zero', int(owed) > 0 and int(q(
        f"SELECT x->>'free_chips_owed' FROM smarter_private.signup_promo_summary('{CLUB}') x")) == 0, owed)

    # 8. The same words, once.
    q("""CREATE TABLE social_conversations(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), is_group boolean, is_request boolean, context_entity_id uuid, created_at timestamptz DEFAULT now());
      CREATE TABLE social_conversation_participants(conversation_id uuid, user_id uuid, context_entity_id uuid);
      CREATE TABLE social_messages(id uuid PRIMARY KEY, conversation_id uuid, sender_id uuid, content text, message_type text, media_metadata jsonb, is_deleted boolean, created_at timestamptz DEFAULT now());
      CREATE TABLE messenger_blocked(blocker_id uuid, blocked_id uuid);
      ALTER TABLE club_members ADD membership_lifecycle_status text DEFAULT 'active';
      CREATE FUNCTION fn_club_messenger_staff_role(uuid,uuid) RETURNS text LANGUAGE sql AS $$SELECT 'owner'$$;
      CREATE FUNCTION fn_ca_assert_player_action(uuid,text,text) RETURNS void LANGUAGE sql AS $$SELECT$$;""" + body('public.fn_send_club_welcome_text'))
    send = lambda t: q(f"SELECT fn_send_club_welcome_text('{CLUB}','{friends[0]}','{BOSS}','{t}',1,'welcome')->>'message_id'")
    first = send('Welcome To KINGS CLUB')
    check('a club welcome is not sent twice in the same words', send(' Welcome To KINGS CLUB ') == first
          and q('SELECT count(*) FROM social_messages') == '1')
    check('different words are sent', send('See You Tonight') != first and q('SELECT count(*) FROM social_messages') == '2')
    check('a browser cannot read the number cache', q(
        "SELECT has_table_privilege('authenticated','phone_line_type_cache','SELECT') OR has_table_privilege('anon','phone_line_type_cache','SELECT')") == 'f')
    print(f'signup chips survive a freeze: {passed} checks passed')
finally:
    run(owner + [PG / 'pg_ctl', '-D', work / 'd', '-m', 'immediate', 'stop'])
    shutil.rmtree(work, ignore_errors=True)
