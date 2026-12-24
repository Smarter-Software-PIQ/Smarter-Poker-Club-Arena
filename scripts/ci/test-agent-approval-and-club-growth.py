#!/usr/bin/env python3
"""APPROVE AT ANY PERCENTAGE, UNDO IT, AND SEE THE CLUB GROW (2026-12-24).

Runs the real bodies in a throwaway PostgreSQL, with the real move door
(fn_reassign_club_members, read from its own migration) and a role door that
keeps production's two refusals: players still reporting, and chips still held.
"""
import datetime, json, os, pathlib, re, shutil, subprocess, tempfile

ROOT = pathlib.Path(__file__).resolve().parents[2]
MIG = ROOT / 'supabase/migrations'
SELF = next(MIG.glob('*_approve_at_any_rate_undo_and_club_growth.sql'))
FUNNEL = next(MIG.glob('*_signup_chips_survive_a_freeze_and_referral_funnel_hardening.sql'))
PG = pathlib.Path(os.environ.get('PG_BIN', '/usr/lib/postgresql/17/bin'))
work = pathlib.Path(tempfile.mkdtemp(prefix='agr-', dir='/tmp'))
owner = []
if hasattr(os, 'geteuid') and os.geteuid() == 0:
    shutil.chown(work, 'postgres')
    owner = ['runuser', '-u', 'postgres', '--']
os.environ['LC_ALL'] = 'C'  # macOS refuses to start a server without a valid locale
PSQL = [str(PG / 'psql'), '-X', '-v', 'ON_ERROR_STOP=1', '-h', str(work), '-p', '54339', '-U', 'postgres', '-tA', '-q']
U = lambda n: f'00000000-0000-4000-8000-{n:012d}'
CLUB, BOSS, MEG, QUIET, OTHER = map(U, range(1, 6))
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


def latest(name):
    found = None
    for p in sorted(MIG.glob('20*.sql')):
        for m in () if name.split('.')[-1] not in p.read_text() else re.finditer(r'CREATE (?:OR REPLACE )?FUNCTION ' + re.escape(name) + r'\s*\([\s\S]*?AS (\$\w*\$)[\s\S]*?\1;', p.read_text()):
            found = m.group(0)
    assert found, name
    return found


SCHEMA = f"""
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; CREATE SCHEMA auth; CREATE SCHEMA smarter_private;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$SELECT nullif(current_setting('t.uid',true),'')::uuid$$;
CREATE TABLE auth.users(id uuid PRIMARY KEY, created_at timestamptz);
CREATE TABLE profiles(id uuid PRIMARY KEY, username text, created_at timestamptz, phone_verified boolean, email_verified boolean);
CREATE TABLE smarter_private.sp_real_humans(id uuid);
CREATE TABLE clubs(id uuid PRIMARY KEY, name text, owner_id uuid);
CREATE TABLE club_members(club_id uuid, user_id uuid, status text, role text, invited_by uuid, agent_id uuid, created_at timestamptz DEFAULT now(), updated_at timestamptz);
CREATE TABLE agents(id uuid DEFAULT gen_random_uuid(), club_id uuid, user_id uuid, role text, status text, parent_agent_id uuid, commission_rate numeric, wallet numeric DEFAULT 0, total_players int, updated_at timestamptz);
CREATE TABLE club_referral_agent_requests(id uuid DEFAULT gen_random_uuid() PRIMARY KEY, club_id uuid, user_id uuid, referral_count_at_request int CHECK (referral_count_at_request >= 4),
  requested_commission_rate numeric CHECK (requested_commission_rate = 0.4000), status text CHECK (status IN ('pending','approved','declined')), reviewed_by uuid, reviewed_at timestamptz, review_note text, created_at timestamptz DEFAULT now(), updated_at timestamptz);
CREATE UNIQUE INDEX one_pending ON club_referral_agent_requests(club_id,user_id) WHERE status='pending';
CREATE TABLE club_assignment_operations(id uuid PRIMARY KEY, club_id uuid, actor_id uuid, destination_user_id uuid, source_user_id uuid, member_user_ids uuid[], created_at timestamptz DEFAULT now());
CREATE TABLE referrals(referee_id uuid, referrer_id uuid, status text, created_at timestamptz);
CREATE TABLE smarter_private.referral_verification_reminders(referee_id uuid, step text, referrer_id uuid, UNIQUE(referee_id,step));
CREATE TABLE club_invite_attributions(user_id uuid, inviter_id uuid, status text);
CREATE FUNCTION smarter_private.referral_waiting_on(uuid) RETURNS text LANGUAGE sql AS $$SELECT 'phone'::text$$;
CREATE FUNCTION fn_ca_is_fixture_account(uuid) RETURNS boolean LANGUAGE sql AS $$SELECT false$$;
CREATE FUNCTION fn_player_display_name(uuid) RETURNS text LANGUAGE sql AS $$SELECT 'Friend'::text$$;
CREATE TABLE audit_trail(actor_id uuid, actor_role text, action text, target_type text, target_id uuid, club_id uuid, reason text);
CREATE TABLE notifications(id uuid DEFAULT gen_random_uuid(), user_id uuid, actor_id uuid, type text, title text, message text, action_url text, link text, data jsonb, read boolean, is_read boolean);
CREATE TABLE ca_club_rake_daily_user(club_id uuid, user_id uuid, day date, hands bigint, rake_cents bigint);
CREATE TABLE tournament_players(user_id uuid, status text);
CREATE TABLE ca_signup_promo_verified_phones(user_id uuid, verified_at timestamptz);
CREATE TABLE sp_signup_welcome_back_awards(user_id uuid, status text);
CREATE TABLE club_invite_ticket_queue(user_id uuid, offer_type text, auto_payout_status text, auto_payout_transaction_id uuid);
CREATE TABLE chip_transactions(to_user_id uuid, transaction_type text, amount numeric, is_reversed boolean);
CREATE FUNCTION fn_caller_session_is_live() RETURNS boolean LANGUAGE sql AS $$SELECT true$$;
CREATE FUNCTION fn_caller_is_engine() RETURNS boolean LANGUAGE sql AS $$SELECT current_setting('t.uid',true) IS NULL OR current_setting('t.uid',true)=''$$;
CREATE FUNCTION fn_can_manage_club_assignments(c uuid) RETURNS boolean LANGUAGE sql AS $$SELECT EXISTS(SELECT 1 FROM clubs WHERE id=c AND owner_id=auth.uid())$$;
CREATE FUNCTION fn_cashier_member_is_active(c uuid,u uuid) RETURNS boolean LANGUAGE sql AS $$SELECT EXISTS(SELECT 1 FROM club_members WHERE club_id=c AND user_id=u AND status='active')$$;
CREATE FUNCTION fn_club_role_rank(r text) RETURNS int LANGUAGE sql AS $$SELECT CASE r WHEN 'owner' THEN 9 WHEN 'agent' THEN 4 ELSE 1 END$$;
CREATE FUNCTION fn_club_is_in_downline(uuid,uuid,uuid) RETURNS boolean LANGUAGE sql AS $$SELECT false$$;
CREATE FUNCTION fn_club_bank_role(uuid) RETURNS text LANGUAGE sql AS $$SELECT 'owner'$$;
CREATE FUNCTION fn_raise_notification(u uuid,t text,ti text,m text,l text DEFAULT NULL,d jsonb DEFAULT '{{}}') RETURNS void LANGUAGE sql AS $$INSERT INTO notifications(user_id,type,title,message,link,data) VALUES(u,t,ti,m,l,d)$$;
CREATE FUNCTION smarter_private.settle_one_club_referrer_rake(uuid,uuid,text,uuid) RETURNS jsonb LANGUAGE sql AS $$SELECT '{{"success":true,"amount":0}}'::jsonb$$;
CREATE FUNCTION smarter_private.user_email_and_phone_verified(u uuid) RETURNS TABLE(phone_verified boolean,email_verified boolean,fully_verified boolean)
 LANGUAGE sql STABLE AS $$SELECT p.phone_verified,p.email_verified,p.phone_verified AND p.email_verified FROM profiles p WHERE p.id=u$$;
CREATE FUNCTION smarter_private.referral_quality(c uuid,u uuid) RETURNS jsonb LANGUAGE sql STABLE AS $$SELECT jsonb_build_object('verified',count(*)) FROM club_members m JOIN profiles p ON p.id=m.user_id WHERE m.club_id=c AND m.invited_by=u AND p.phone_verified AND p.email_verified$$;
CREATE FUNCTION fn_club_set_member_role(c uuid,u uuid,r text,x uuid DEFAULT NULL,cr numeric DEFAULT NULL,rb numeric DEFAULT NULL,pp boolean DEFAULT NULL,cl numeric DEFAULT NULL) RETURNS jsonb LANGUAGE plpgsql AS $$BEGIN
 IF r='player' AND EXISTS(SELECT 1 FROM club_members WHERE club_id=c AND agent_id=u) THEN RETURN '{{"success":false,"error":"this member still has players reporting to them"}}'; END IF;
 IF r='player' AND EXISTS(SELECT 1 FROM agents WHERE club_id=c AND user_id=u AND wallet>0) THEN RETURN '{{"success":false,"error":"their agent wallet still holds chips"}}'; END IF;
 UPDATE club_members SET role=r WHERE club_id=c AND user_id=u;
 UPDATE agents SET status=CASE WHEN r='player' THEN 'suspended' ELSE 'active' END, commission_rate=COALESCE(cr,commission_rate) WHERE club_id=c AND user_id=u; RETURN '{{"success":true}}'; END$$;
CREATE FUNCTION fn_create_agent(u uuid,c uuid,r text,p uuid,cr numeric,rb numeric,cl numeric,pp boolean) RETURNS jsonb LANGUAGE plpgsql AS $$BEGIN
 INSERT INTO agents(club_id,user_id,role,status,commission_rate) VALUES(c,u,r,'active',cr); UPDATE club_members SET role='agent' WHERE club_id=c AND user_id=u; RETURN '{{"success":true}}'; END$$;
INSERT INTO clubs VALUES('{CLUB}','THE CLUB','{BOSS}');
INSERT INTO profiles SELECT x::uuid,n,'2026-01-01',true,true FROM (VALUES('{BOSS}','boss'),('{MEG}','meg'),('{QUIET}','quiet'),('{OTHER}','other')) v(x,n);
INSERT INTO club_members(club_id,user_id,status,role) SELECT '{CLUB}',id,'active',CASE username WHEN 'boss' THEN 'owner' ELSE 'player' END FROM profiles;
INSERT INTO agents(club_id,user_id,role,status,commission_rate) VALUES('{CLUB}','{BOSS}','agent','active',0.5);
INSERT INTO profiles SELECT ('00000000-0000-4000-8000-0000000001'||lpad(g::text,2,'0'))::uuid,'friend'||g,'2026-02-01',true,true FROM generate_series(10,15) g;
INSERT INTO club_members(club_id,user_id,status,role,invited_by,agent_id) SELECT '{CLUB}',id,'active','player','{MEG}','{BOSS}' FROM profiles WHERE username LIKE 'friend%';
UPDATE club_members SET agent_id='{OTHER}' WHERE user_id=(SELECT id FROM profiles WHERE username='friend15');
INSERT INTO club_referral_agent_requests(club_id,user_id,referral_count_at_request,requested_commission_rate,status) VALUES('{CLUB}','{MEG}',6,0.4,'pending');
"""

try:
    for cmd in ([PG / 'initdb', '-D', work / 'd', '-U', 'postgres', '-A', 'trust', '--locale=C', '-E', 'UTF8'],
                [PG / 'pg_ctl', '-D', work / 'd', '-l', work / 'log', '-w', 'start', '-o', f"-k {work} -p 54339 -c listen_addresses=''"]):
        r = run(owner + cmd)
        if r.returncode:
            raise RuntimeError(r.stdout + r.stderr)
    sql = SELF.read_text()
    alter = sql[sql.index('ALTER TABLE public.club_referral_agent_requests'):sql.index('-- One door for the owner')]
    bodies = [m.group(0) for m in re.finditer(r'CREATE OR REPLACE FUNCTION [\w.]+\([\s\S]*?AS (\$\w*\$)[\s\S]*?\1;', sql)]
    assert len(bodies) == 7, len(bodies)
    day = lambda n: (datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(days=n))
    text = latest('smarter_private.december_signup_chips_unclaimed') + latest('public.fn_reassign_club_members') + '\n'.join(bodies)
    for real, moved in (('2026-12-23 06:00:00+00', day(-5).strftime('%Y-%m-%d %H:%M:%S+00')), ('2027-01-01 06:00:00+00', day(5).strftime('%Y-%m-%d %H:%M:%S+00')), ("date '2026-12-22'", day(-6).strftime("date '%Y-%m-%d'"))):
        assert real in text, real
        text = text.replace(real, moved)
    q('SET check_function_bodies=off;' + SCHEMA + alter + text)
    act = lambda who, s: json.loads(q(f"SELECT set_config('t.uid','{who}',false); SELECT {s}").splitlines()[-1])
    approve = lambda who, u, rate=0.4: act(who, f"fn_approve_referral_agent('{CLUB}','{u}',{rate})")
    undo = lambda who, u: act(who, f"fn_undo_referral_agent('{CLUB}','{u}')")
    under = lambda u: int(q(f"SELECT count(*) FROM club_members WHERE agent_id='{u}'"))
    state = lambda u: q(f"SELECT m.role||':'||coalesce(a.status||':'||trim_scale(a.commission_rate),'none') FROM club_members m LEFT JOIN agents a USING(club_id,user_id) WHERE m.user_id='{u}'")
    growth = lambda who=BOSS: act(who, f"fn_club_growth_overview('{CLUB}')")

    # 1. The owner picks the percentage.
    check('a player cannot approve anyone', approve(OTHER, MEG)['code'] == 'not_authorized' and state(MEG) == 'player:none')
    for bad in ('0', '-0.1', '0.71', "'NaN'", 'NULL', '0.33333'):
        assert approve(BOSS, MEG, bad)['code'] == 'invalid_rate', bad
    check('a percentage outside 1 to 70 is refused and changes nothing', state(MEG) == 'player:none')
    r = approve(BOSS, MEG, 0.35)
    check('an approval at 35 makes a 35% agent, and the players follow', r['success'] and state(MEG) == 'agent:active:0.35' and under(MEG) == 5, r)
    check('a player who already has another agent stays with them', under(OTHER) == 1)
    note = q(f"SELECT message FROM notifications WHERE user_id='{MEG}' AND type='agent_upgrade_approved'")
    check('the new agent is told their percentage and what stops', 'At 35% Commission' in note and '10 Chip Referral Reward' in note, note)

    # 2. A mis-tap goes back, whole.
    g = growth()['new_agents']
    check('the new agent is followed and can be undone', len(g) == 1 and g[0]['can_undo'] and g[0]['players'] == 5 and g[0]['commission_rate'] == 0.35, g)
    check('a player cannot undo it', undo(OTHER, MEG)['code'] == 'not_authorized')
    q(f"UPDATE agents SET wallet=50 WHERE user_id='{MEG}'")
    r = undo(BOSS, MEG)
    check('chips in the agent wallet refuse the undo, and nobody moved', r['code'] == 'undo_refused' and 'wallet' in r['error'] and under(MEG) == 5 and state(MEG) == 'agent:active:0.35', r)
    q(f"UPDATE agents SET wallet=0 WHERE user_id='{MEG}'; UPDATE club_members SET agent_id='{MEG}' WHERE user_id='{QUIET}'")
    check('a player the agent gained since refuses it too', undo(BOSS, MEG)['code'] == 'undo_refused' and under(MEG) == 6)
    q(f"UPDATE club_members SET agent_id=NULL WHERE user_id='{QUIET}'")
    r = undo(BOSS, MEG)
    check('the undo returns every player to the owner and the role to player', r['success'] and r['moved_back'] == 5 and under(MEG) == 0 and under(BOSS) == 5 and state(MEG).startswith('player:suspended'), r)
    check('their request is waiting again, and they are told', q("SELECT string_agg(status,',' ORDER BY status) FROM club_referral_agent_requests") == 'declined,pending'
          and q(f"SELECT count(*) FROM notifications WHERE user_id='{MEG}' AND type='agent_upgrade_undone'") == '1')
    check('an undo cannot be repeated', undo(BOSS, MEG)['code'] == 'too_late')
    r = approve(BOSS, MEG, 0.5)
    check('approving again after an undo works, at the new percentage', r['success'] and state(MEG) == 'agent:active:0.5' and under(MEG) == 5, r)
    q("UPDATE club_referral_agent_requests SET reviewed_at=now()-interval '25 hours' WHERE status='approved'")
    check('after a day the undo is closed', undo(BOSS, MEG)['code'] == 'too_late' and not growth()['new_agents'][0]['can_undo'])

    # 3. Somebody who never asked.
    check('four verified referrals are still required', approve(BOSS, QUIET)['code'] == 'goal_not_reached'
          and q(f"SELECT count(*) FROM club_referral_agent_requests WHERE user_id='{QUIET}'") == '0')
    q(f"UPDATE club_members SET invited_by='{QUIET}' WHERE invited_by='{MEG}'")
    check('the owner approves a player who never asked', approve(BOSS, QUIET, 0.3)['success'] and state(QUIET) == 'agent:active:0.3')
    undo(BOSS, QUIET)
    check('undoing that leaves no request they never made', q(f"SELECT status FROM club_referral_agent_requests WHERE user_id='{QUIET}'") == 'declined')

    # 4. A role set on the player page is not taken away by an undo.
    q(f"UPDATE club_members SET invited_by='{OTHER}' WHERE invited_by='{QUIET}'; UPDATE club_members SET role='agent' WHERE user_id='{OTHER}'; INSERT INTO agents(club_id,user_id,role,status,commission_rate) VALUES('{CLUB}','{OTHER}','agent','active',0.25);"
      f"INSERT INTO club_referral_agent_requests(club_id,user_id,referral_count_at_request,requested_commission_rate,status) VALUES('{CLUB}','{OTHER}',6,0.4,'pending')")
    r = approve(BOSS, OTHER, 0.6)
    check('an existing agent keeps their percentage while players move', r['success'] and state(OTHER) == 'agent:active:0.25', r)
    r = undo(BOSS, OTHER)
    check('undoing that moves the players back and leaves the agent an agent', r['success'] and not r['was_made_agent'] and state(OTHER) == 'agent:active:0.25', r)

    # 5. The growth page. The December dates are moved to end around today, so
    # this proves the same thing on any day it runs.
    def signup(name, phone=True, email=True, inviter='NULL', verified_ago=None):
        u = q('SELECT gen_random_uuid()')
        q(f"INSERT INTO auth.users VALUES('{u}',now()-interval '4 days'); INSERT INTO profiles VALUES('{u}','{name}',now()-interval '4 days',{phone},{email}); INSERT INTO smarter_private.sp_real_humans VALUES('{u}');"
          f"INSERT INTO club_members(club_id,user_id,status,role,invited_by) VALUES('{CLUB}','{u}','active','player',{inviter});"
          + (f"INSERT INTO ca_signup_promo_verified_phones VALUES('{u}',now()-interval '{verified_ago}')" if verified_ago else ''))
        return u
    late = signup('nophone', phone=False, inviter=f"'{MEG}'")
    signup('noemail', email=False, verified_ago='1 hour')
    waits, fresh, paid = signup('waits', verified_ago='3 days'), signup('fresh', verified_ago='2 hours'), signup('paid', verified_ago='3 days')
    q(f"INSERT INTO sp_signup_welcome_back_awards VALUES('{paid}','awarded')")
    q(f"INSERT INTO ca_club_rake_daily_user VALUES('{CLUB}','{paid}',current_date-2,10,500),('{CLUB}','{paid}',current_date-1,10,500),('{CLUB}','{waits}',current_date-1,1,10)")
    g = growth()
    check('the unverified are named with who invited them and what is missing', g['unverified_count'] == 2 and len(g['unverified']) == 2
          and any(x['user_id'] == late and x['invited_by'] == 'meg' and not x['phone_verified'] for x in g['unverified']), g['unverified'])
    check('the owed are named, longest wait first, and the paid are not', [x['username'] for x in g['owed']] == ['waits', 'fresh', 'noemail'], g['owed'])
    check('the December path counts each step', g['funnel'] == {'signed_up': 5, 'verified': 4, 'paid': 1, 'played': 2, 'came_back': 1}, g['funnel'])
    q(f"UPDATE club_members SET role='player' WHERE user_id='{OTHER}'")
    check('a player cannot read the growth page', growth(OTHER)['code'] == 'not_authorized')
    q(f"UPDATE club_members SET agent_id='{MEG}' WHERE user_id='{paid}'")
    mine = [a for a in growth()['new_agents'] if a['user_id'] == MEG][0]
    check('a new agent is measured on active players, rake and new signups', mine['active_players'] == 1 and mine['rake'] == 5 and mine['new_signups'] == 1, mine)

    # 6. 48 hours owed reaches the owner once, by name.
    hourly = lambda: json.loads(q("SELECT set_config('t.uid','',false); SELECT fn_send_referral_verification_reminders(200, (current_date + time '12:00') AT TIME ZONE 'America/Chicago')").splitlines()[-1])
    q(f"INSERT INTO referrals VALUES('{late}','{MEG}','pending',now()-interval '2 days')")
    runs = [hourly() for _ in range(2)]
    told = [r['owners'] for r in runs]
    check('the hourly reminder still reminds the friend', [r['friends'] for r in runs] == [1, 0], runs)
    msg = q(f"SELECT title||'|'||message FROM notifications WHERE user_id='{BOSS}' AND type='referral_signup_chips_owed'")
    check('the owner hears once, by name, and not about a two hour wait', told == [1, 0] and msg.startswith('1 Player Is Still Owed 25 Chips|waits Verified'), (told, msg))
    q(f"UPDATE ca_signup_promo_verified_phones SET verified_at=now()-interval '49 hours' WHERE user_id='{fresh}'")
    check('the next player to wait that long is told too', int(q('SELECT fn_tell_owners_about_owed_signup_chips()')) == 1)
    q("ALTER FUNCTION fn_tell_owners_about_owed_signup_chips() RENAME TO gone; TRUNCATE smarter_private.referral_verification_reminders")
    r = hourly()
    check('a failed owner notice is reported and takes no reminder back', r['friends'] == 1 and str(r['owners']).startswith('failed: '), r)
    q('ALTER FUNCTION gone() RENAME TO fn_tell_owners_about_owed_signup_chips')
    try:
        act(BOSS, 'to_jsonb(fn_tell_owners_about_owed_signup_chips())')
        raise SystemExit('FAILED: a browser ran the owner notice')
    except RuntimeError as e:
        check('a browser cannot run the owner notice', 'service_role only' in str(e))
    print(f'agent approval and club growth: {passed} checks passed')
finally:
    run(owner + [PG / 'pg_ctl', '-D', work / 'd', '-m', 'immediate', 'stop'])
    shutil.rmtree(work, ignore_errors=True)
