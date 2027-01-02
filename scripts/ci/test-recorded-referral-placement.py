#!/usr/bin/env python3
"""EVERY CLUB JOIN READS THE RECORDED REFERRAL FIRST (2026-12-07).

Runs the real migration 20261207180824 against the real installed bodies of the
join, redeem, claim, referral and signup-chip functions in a throwaway
PostgreSQL. Production is never touched. Commerce admission, diamond settlement
and chip payment are boundary stand-ins. Notifications use the captured real
schema, notifier, ordinary push mirror and recipient/classification guards.
Installation also runs with the real money DDL guard and registry metadata.
No push provider or real device is contacted.

First it proves the defect on the functions as they were (John745: an agent's
invite on record, joined by the welcome chips code with no referral code, placed
under the club owner). Then it installs the migration and proves every door and
both orders of the race between the claim and the join.
"""
import json, os, pathlib, re, shutil, socket, subprocess, sys, tempfile, time

ROOT = pathlib.Path(__file__).resolve().parents[2]
MIG = ROOT / 'supabase/migrations'
SELF = MIG / '20261207180824_every_club_join_reads_the_recorded_referral_first.sql'
LABELS = MIG / '20261207193153_members_who_joined_from_an_invite_read_as_joined.sql'
NOTICES = MIG / '20261210191912_club_invite_join_notification_receipts.sql'
# A later migration that changes any of these bodies must join this executable
# chain (including its dependency fixtures), rather than passing on old code.
UPLINE = MIG / '20261211142400_a_join_notice_reaches_the_agent_and_super_agent_and_reads_du.sql'
RECOVERY_ALL = ROOT / 'scripts/ops/recover-missing-join-notices-20261211.sql'
# 20261218015640 stores a turned-off type's notice already read (never drops
# it); every join-notice receipt below must still hold with it installed.
TURNED_OFF = MIG / '20261218015640_turned_off_notification_types_stop_arriving.sql'
NOTIFICATION_SUCCESSORS = [UPLINE.name, TURNED_OFF.name,
                           '20261218044832_one_notification_switch_per_type.sql',
                           '20261218051241_notification_snooze_phone_switch_and_ops_alert_switches.sql',
                           '20261218140843_turned_off_and_phone_off_notifications_never_queue_a_phone_p.sql',
                           '20261221125043_cpu_wave2_messenger_unread_and_push_fk_indexes.sql',
                           '20261222002612_cpu_wave3_push_outbox_fillfactor.sql',
                           '20261224042900_primetime_phase7_push_outbox_indexes.sql',
                           '20261231084438_home_game_review_and_hosting_alerts_obey_their_switches.sql',
                           '20261231210611_the_bell_knows_the_invoice_payment_notices.sql',
                           '20261231222015_the_bell_knows_the_favorite_tournament_reminders.sql',
                           '20270101040852_the_bell_knows_the_member_attention_alerts.sql',
                           '20270101163044_the_bell_knows_the_empty_club_nudge.sql',
                           # Keeps a club's or a game's notice inside its club. A join notice is
                           # its recipient's own, so every notice and push below is unchanged.
                           '20270101041530_a_club_notification_stays_inside_its_club.sql',
                           # Writes the audience list again with one more kind; every join notice stays its
                           # recipient's own.
                           '20270101163046_an_owner_whose_club_is_still_empty_is_told_once.sql',
                           # Adds three bell titles to the operational alert list. A join notice has
                           # another type, so every notice and push below is unchanged.
                           '20270101213734_a_restart_is_named_for_what_happened.sql']
# The paid 1 USD VIP signup (Dan, 2026-12-14) gates the 25 chips inside both
# signup doors, after their KINGS placement and join notice. Applied last, on
# top of the whole chain, and proven below: placement and notice unchanged,
# chips only once the paid signup is on record.
VIP_SIGNUP_SUCCESSORS = [
    '20261214191500_vip_signup_promo_is_earned_by_the_dollar_signup.sql',
    '20261214191600_signup_chip_doors_wait_for_the_dollar_vip_signup.sql',
    '20261215160000_vip_signup_promo_open_to_all_players_no_expiry.sql',
    '20261218024339_a_paid_vip_signup_always_pays_its_25_promo_chips.sql',
    '20261218143127_beating_a_horse_never_costs_a_paid_vip_reward.sql',
    '20261221163822_bankroll_challenge_vip_promo_1500_and_bubbaflex.sql',
    '20261222170143_a_routine_promo_record_or_a_horse_pair_is_not_chip_dumping.sql',
    '20261223203314_december_free_25_signup_chips_plus_vip_25_chips.sql',
    # 2026-12-24: only the ledger note of the free December grant changes.
    '20261224162943_free_december_signup_chips_say_what_they_are.sql',
    # 2026-12-24: chips the owner sent by hand count once; a break's refusal is recorded.
    '20261224204212_hand_sent_signup_chips_count_once_and_a_break_never_eats_the.sql',
    '20261228150743_paid_vip_chips_independent_of_phone_welcome.sql',
    '20261229173000_free_signup_bonus_zero_human_auto_deny.sql',
    # 2026-12-31: a Facebook signup with no confirmed email proves it before the free 25.
    '20261231234220_facebook_signups_prove_their_email_before_free_chips.sql',
    # 2027-01-01: the free 25 window is read from one place and ends February 1.
    '20270101154551_the_free_signup_chips_window_has_one_source.sql',
]
# 2026-12-22: the join reads the referrer saved on the account at signup.
SIGNUP_RECORD = MIG / '20261222073807_a_join_reads_the_referrer_saved_at_signup.sql'
# 2026-12-22: a claim arriving after the join still records the invite.
LATE_CLAIM = MIG / '20261222150448_a_late_invite_claim_still_records_the_invite.sql'
# Reviewed migrations that NAME the joined event without producing it. Only the
# event-literal trigger is waived for them; a function, catalog or delivery DDL
# match still fails. Each names the harness that proves its own change.
REVIEWED_EVENT_READERS = {
    # The device-receipt mint allowlist and the outbox claim; proven by
    # scripts/ci/test-push-receipt.py. No notification or outbox row is written.
    '20261211142617_an_exhausted_push_is_finished_by_its_claimant_and_join_and_m.sql',
    # A player clears notices from their own list, join notices included; proven by
    # scripts/ci/test-a-kept-notice-can-be-cleared-postgres.py. It creates no notice,
    # queues no push and changes no delivery function.
    '20261226024620_a_kept_notice_can_still_be_cleared_from_the_list.sql',
}
# Reviewed migrations that CALL one of the functions below and read their own
# functions' privileges by name. Only the catalog-edit match is waived; defining,
# altering or dropping any of them, or delivery DDL, still fails.
REVIEWED_CALLERS = {
    # The app open asks fn_ca_signup_bonus again after an engine break; executed by
    # scripts/ci/test-signup-chips-survive-a-freeze.py.
    '20261224141647_signup_chips_survive_a_freeze_and_referral_funnel_hardening.sql',
    # Reconciles phone-verified signup bonuses via fn_ca_signup_bonus without changing
    # its body or any join-notification function; proven by
    # tests/signup-offer-truth-sync-digest-and-diagnostics.law.test.ts.
    '20270101010500_signup_offer_single_truth_sync_digest_and_diagnostics.sql',
    # Only names fn_join_club_atomic, inside a request path the member trigger already read: it
    # changes no function of this chain and writes no notice. A borrowed Horse writes none either;
    # proven by tests/unit/anOwnerBorrowsHorses.pg.test.ts.
    '20270101202711_an_owner_can_turn_on_horses_in_a_club_outside_every_union.sql',
    # Asks fn_ca_signup_bonus again when a standing automatic denial is cleared. It changes no
    # function of this chain, and the owner notice it carries is unchanged; proven by
    # tests/unit/ownPhoneOwnNumberIsNeverFlagged.pg.test.ts.
    '20270102155109_an_automatic_denial_is_judged_again_when_something_new_is_kn.sql',
}
NOTIFICATION_FUNCTIONS = (
    'club_invite_join_notification_recipient', 'club_invite_join_upline_recipients',
    'club_invite_join_deliver',
    'fn_club_invite_emit_joined', 'fn_club_invite_notify', 'fn_club_invite_claim',
    'fn_redeem_club_invite_code', 'fn_join_club_atomic', 'fn_join_club',
    'fn_join_club_membership_impl', 'fn_ca_signup_bonus',
    'fn_sp_grant_promo_signup_chips', 'tr_referral_recorded_settles_referral',
    'fn_mirror_notification_to_push_outbox', 'fn_notification_delivery_guard',
    'fn_platform_push_recipient_guard', 'fn_is_owner_operational_notification',
    'fn_is_platform_operational_alert', 'fn_is_platform_alert_recipient',
    'fn_ca_money_rpc_registry_guard', 'fn_ca_money_rpc_writes_balances',
    'fn_ca_money_rpc_balance_columns',
)
PG = pathlib.Path(os.environ.get('PG_BIN', '/usr/lib/postgresql/17/bin'))
cluster = pathlib.Path(tempfile.mkdtemp(prefix='refp-'))
sock = cluster / 's'
sock.mkdir()
# Some isolated runners do not expose Unix sockets. This opt-in still starts
# and destroys our own local database; it never uses a caller's PGURL.
use_tcp = os.environ.get('PGHOST') == '127.0.0.1'
host = '127.0.0.1' if use_tcp else str(sock)
if use_tcp:
    # TCP runners share a network namespace: the kernel assigns our port.
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as reservation:
        reservation.bind(('127.0.0.1', 0))
        PORT = str(reservation.getsockname()[1])
else:
    PORT = '5432'  # This socket lives only in our private cluster directory.
owner = ['runuser', '-u', 'postgres', '--'] if os.geteuid() == 0 else []
if owner:
    shutil.chown(cluster, 'postgres'); shutil.chown(sock, 'postgres')
env = dict(os.environ, LC_ALL='C', LANG='C')
PSQL = [str(PG / 'psql'), '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', host, '-p', PORT, '-U', 'postgres', '-d', 'postgres']
passed = 0


def run(args, sql=None):
    r = subprocess.run([str(a) for a in args], input=sql, text=True, capture_output=True, env=env, timeout=120)
    if r.returncode != 0:
        raise RuntimeError(r.stdout + r.stderr)
    return r.stdout.strip()


def q(sql):
    return run(PSQL, sql)


def check(name, ok, detail=''):
    global passed
    if not ok:
        raise AssertionError(f'FAIL: {name} {detail}')
    passed += 1
    print(f'PASS: {name}')


def body(file, name, schema='public'):
    """The CREATE FUNCTION statement for `name` exactly as the migration holds it."""
    sql = (MIG / file).read_text()
    start = re.search(r'CREATE OR REPLACE FUNCTION ' + schema + r'\.' + name + r'\(', sql)
    if not start:
        raise SystemExit(f'{file} no longer defines {name}')
    tag = re.compile(r'AS (\$\w*\$)').search(sql, start.start())
    end = sql.index(tag.group(1), tag.end()) + len(tag.group(1))
    return sql[start.start():end] + ';'


def uid(n):
    return f'00000000-0000-0000-0000-{n:012d}'


KINGS = 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4'
UNION = 'fade0000-0000-0000-0000-000000000001'
PRIVATE = '22222222-2222-2222-2222-222222222222'
OWNER, AGENT, AGENT2, FRIEND, LOOSE = uid(1), uid(2), uid(3), uid(4), uid(5)

SCHEMA = f'''
CREATE SCHEMA auth; CREATE SCHEMA extensions; CREATE SCHEMA smarter_private;
CREATE SCHEMA supabase_migrations;
CREATE TABLE supabase_migrations.schema_migrations(version text PRIMARY KEY,name text);
CREATE TABLE ca_declared_money_triggers(table_name text,trigger_name text,note text,PRIMARY KEY(table_name,trigger_name));
CREATE TABLE accounting_agreement_history(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,entity_type text,entity_key text,event_type text,observed_at timestamptz DEFAULT clock_timestamp(),transaction_id bigint,actor_id uuid,before_terms jsonb,after_terms jsonb);
CREATE ROLE authenticated; CREATE ROLE anon; CREATE ROLE service_role;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
CREATE TABLE auth.users(id uuid PRIMARY KEY, email text, created_at timestamptz DEFAULT clock_timestamp(), email_confirmed_at timestamptz DEFAULT now(), raw_app_meta_data jsonb DEFAULT '{{}}');
CREATE TABLE profiles(id uuid PRIMARY KEY, username text, alias text, player_number text, phone text, phone_verified boolean DEFAULT false, email_verified boolean DEFAULT false, is_horse boolean DEFAULT false, referred_by uuid, created_at timestamptz DEFAULT clock_timestamp());
CREATE TABLE clubs(id uuid PRIMARY KEY, club_id int, slug text, name text, owner_id uuid, requires_approval bool DEFAULT false, asset text DEFAULT 'chips', lifecycle_status text DEFAULT 'active', logo_url text, avatar_url text);
CREATE TABLE club_members(club_id uuid, user_id uuid, role text DEFAULT 'player', status text, tier text, rank_level int, orange_ball_status text, chip_balance numeric DEFAULT 0, promo_balance numeric DEFAULT 0, agent_id uuid, invited_by uuid, is_active bool DEFAULT true, is_bot bool DEFAULT false, membership_lifecycle_status text DEFAULT 'active', departed_at timestamptz, departed_by uuid, departure_reason text, joined_at timestamptz DEFAULT now(), created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now(), PRIMARY KEY(club_id,user_id));
CREATE TABLE club_assignment_operations(id uuid PRIMARY KEY, club_id uuid, actor_id uuid, destination_user_id uuid, source_user_id uuid, member_user_ids uuid[], created_at timestamptz DEFAULT now());
CREATE TABLE club_entry_feature_flags(key text, enabled bool, rollout_percent int);
CREATE TABLE club_join_idempotency(user_id uuid, request_id uuid, club_id uuid, result jsonb, created_at timestamptz DEFAULT now(), PRIMARY KEY(user_id,request_id));
CREATE TABLE rate_limits(user_id uuid, action text, created_at timestamptz DEFAULT now());
CREATE TABLE agents(id uuid DEFAULT gen_random_uuid(), user_id uuid, club_id uuid, status text, total_players int, active_player_count int, updated_at timestamptz);
CREATE TABLE club_invite_links(code text PRIMARY KEY, club_id uuid, inviter_id uuid, inviter_device_id text, created_at timestamptz DEFAULT now());
CREATE TABLE club_invite_attributions(id uuid DEFAULT gen_random_uuid(), code text, club_id uuid, inviter_id uuid, user_id uuid, status text DEFAULT 'signed_up', block_reason text, fresh_signup boolean DEFAULT false, first_clicked_at timestamptz, claimed_at timestamptz DEFAULT now(), verified_at timestamptz, joined_at timestamptz, device_id text, UNIQUE(user_id,club_id));
CREATE TABLE referrals(id uuid DEFAULT gen_random_uuid(), referrer_id uuid, referee_id uuid UNIQUE, referral_code_used varchar, status varchar DEFAULT 'pending', created_at timestamptz DEFAULT now(), completed_at timestamptz);
CREATE TABLE union_clubs(union_id uuid, club_id uuid);
CREATE TABLE sp_signup_welcome_back_awards(user_id uuid PRIMARY KEY, signed_up_at timestamptz, status text, amount numeric, union_id uuid, club_id uuid, op_id uuid, transaction_id uuid, awarded_at timestamptz, email text, phone text, last_error text, failed_at timestamptz, notification_at timestamptz, updated_at timestamptz);
CREATE TABLE ca_signup_bonus_reviews(user_id uuid, decision text);
CREATE TABLE chip_ledger(to_entity_id uuid, to_type text, from_type text, category text, amount numeric, correlation_id uuid, metadata jsonb);
CREATE TABLE ca_bankroll_challenge_entries(user_id uuid PRIMARY KEY, club_id uuid, started_at timestamptz, time_limit_days int, status text, ended_reason text, ended_detail text, ended_at timestamptz);
CREATE TABLE anti_cheat_device_sightings(user_id uuid, device_id text, ip text, user_agent text, first_seen timestamptz, last_seen timestamptz, hits int, PRIMARY KEY(user_id,device_id,ip));
CREATE VIEW smarter_private.sp_real_humans AS SELECT id, username, created_at, phone_verified FROM profiles;
CREATE FUNCTION smarter_private.bankroll_challenge_has_chip_dumping(uuid) RETURNS boolean LANGUAGE sql AS $$SELECT false$$;
CREATE FUNCTION smarter_private.bankroll_challenge_earned_credit(text,text) RETURNS boolean LANGUAGE sql AS $$SELECT false$$;
CREATE FUNCTION fn_caller_is_engine() RETURNS boolean LANGUAGE sql AS $$SELECT true$$;
CREATE FUNCTION fn_platform_frozen() RETURNS boolean LANGUAGE sql AS $$SELECT false$$;
CREATE FUNCTION fn_entry_purchases_frozen() RETURNS boolean LANGUAGE sql AS $$SELECT false$$;
CREATE FUNCTION fn_sp_setting(text,numeric) RETURNS numeric LANGUAGE sql AS $$SELECT $2$$;
CREATE FUNCTION fn_sp_player_has_played(uuid) RETURNS boolean LANGUAGE sql AS $$SELECT false$$;
CREATE FUNCTION fn_sp_player_has_received_chips(uuid) RETURNS boolean LANGUAGE sql AS $$SELECT false$$;
CREATE FUNCTION fn_ca_signup_bonus_existing_player(uuid) RETURNS text LANGUAGE sql AS $$SELECT NULL::text$$;
CREATE FUNCTION fn_ca_signup_promo_claim_identity(uuid,uuid) RETURNS jsonb LANGUAGE sql AS $$SELECT '{{"success":true}}'::jsonb$$;
CREATE FUNCTION fn_promo_disburse(text,uuid,text,uuid,numeric,text,uuid,uuid) RETURNS jsonb LANGUAGE sql AS $$SELECT jsonb_build_object('success',true,'amount',$5)$$;
CREATE FUNCTION fn_raise_notification(uuid,text,text,text,text,jsonb) RETURNS void LANGUAGE sql AS $$SELECT$$;
CREATE FUNCTION fn_settle_signup_referral(uuid) RETURNS jsonb LANGUAGE sql AS $$SELECT '{{}}'::jsonb$$;
CREATE FUNCTION fn_club_invite_is_exempt(uuid) RETURNS boolean LANGUAGE sql AS $$SELECT false$$;
CREATE FUNCTION fn_club_invite_join_path(uuid,uuid,text) RETURNS text LANGUAGE sql AS $$SELECT '/join'$$;
CREATE FUNCTION fn_club_membership_lock(uuid) RETURNS void LANGUAGE sql AS $$SELECT pg_advisory_xact_lock(hashtextextended($1::text,77431))$$;
CREATE FUNCTION fn_club_membership_count(uuid,uuid DEFAULT NULL) RETURNS int LANGUAGE sql AS $$SELECT count(*)::int FROM club_members WHERE user_id=$1 AND club_id IS DISTINCT FROM $2$$;
CREATE FUNCTION fn_club_membership_cap() RETURNS int LANGUAGE sql AS $$SELECT 10$$;
CREATE FUNCTION fn_ca_commerce_admit(text,uuid,text,text,uuid) RETURNS jsonb LANGUAGE sql AS $$SELECT '{{"allowed":true}}'::jsonb$$;
INSERT INTO profiles(id,username,player_number,created_at) VALUES
 ('{OWNER}','kingfish','1',now()-interval '1 year'),('{AGENT}','rubdznuts','1004114',now()-interval '1 year'),
 ('{AGENT2}','burls','1004115',now()-interval '1 year'),('{FRIEND}','friend','1004116',now()-interval '1 year'),('{LOOSE}','muff','1017563',now()-interval '1 year');
INSERT INTO auth.users(id,email) SELECT id,username || '@fixture.test' FROM profiles;
INSERT INTO clubs(id,club_id,slug,name,owner_id,requires_approval) VALUES ('{KINGS}',25450,'kings','KINGS CLUB','{OWNER}',false),('{PRIVATE}',77777,'private','Private Club','{OWNER}',true);
INSERT INTO union_clubs VALUES ('{UNION}','{KINGS}');
INSERT INTO club_members(club_id,user_id,role,status,agent_id,created_at)
 SELECT c, u::uuid, r, 'active', a::uuid, now()-interval '1 year' FROM (VALUES ('{KINGS}'::uuid),('{PRIVATE}'::uuid)) k(c),
 (VALUES ('{OWNER}','owner',NULL),('{AGENT}','super_agent','{OWNER}'),('{AGENT2}','super_agent','{OWNER}'),('{FRIEND}','player','{AGENT}'),('{LOOSE}','player','{OWNER}')) m(u,r,a);
INSERT INTO agents(user_id,club_id,status) SELECT u::uuid, c, 'active' FROM (VALUES ('{KINGS}'::uuid),('{PRIVATE}'::uuid)) k(c), (VALUES ('{OWNER}'),('{AGENT}'),('{AGENT2}')) m(u);
INSERT INTO club_invite_links(code,club_id,inviter_id,inviter_device_id,created_at) VALUES
 ('AGENTAA','{KINGS}','{AGENT}','dev-agent',now()-interval '20 days'),('BURLSBB','{KINGS}','{AGENT2}',NULL,now()-interval '20 days'),
 ('FRNDCCC','{KINGS}','{FRIEND}',NULL,now()-interval '20 days'),('MUFFDDD','{KINGS}','{LOOSE}',NULL,now()-interval '20 days'),
 ('PRVTEEE','{PRIVATE}','{AGENT}',NULL,now()-interval '20 days');
'''

_next = [100]


# The signup bonus for everyone ran from December 3, 2026 to 11:30 PM on January 1, 2027, Chicago, and is over by
# design. These proofs signed their players up on the day they ran, so every one of them failed from that minute on.
SIGNED_UP_IN_THE_OFFER = "'2026-12-20 18:00:00+00'::timestamptz"


def player(name, referred_by=None, verified=False, born=None):
    _next[0] += 1
    u = uid(_next[0])
    at = born or 'clock_timestamp()'
    q(f"INSERT INTO auth.users(id,email,created_at) VALUES('{u}','{name}@x.test',{at});"
      f"INSERT INTO profiles(id,username,player_number,phone_verified,referred_by,created_at) VALUES('{u}','{name}','{2000000 + _next[0]}',{str(verified).lower()},NULL,{at});")
    if referred_by:
        q(f"INSERT INTO referrals(referrer_id,referee_id,referral_code_used) VALUES('{referred_by}','{u}','x'); UPDATE profiles SET referred_by='{referred_by}' WHERE id='{u}';")
    return u


def as_user(u, sql):
    return q(f"SET request.jwt.claim.sub='{u}'; {sql}")


def join(u, club='25450', ref=None, request_id=None):
    r = f"'{ref}'" if ref else 'NULL'
    request = f"'{request_id}'" if request_id else 'gen_random_uuid()'
    return json.loads(as_user(u, f"SELECT fn_join_club_atomic('{club}',{request},{r});"))


def claim(u, code, clicked="now()-interval '2 minutes'", device='NULL'):
    return json.loads(as_user(u, f"SELECT fn_club_invite_claim('{code}',{device},{clicked});"))


def member(u, club=KINGS):
    return json.loads(q(f"SELECT to_jsonb(m) FROM club_members m WHERE club_id='{club}' AND user_id='{u}';"))


def invite(u, club=KINGS):
    return q(f"SELECT status FROM club_invite_attributions WHERE club_id='{club}' AND user_id='{u}';")


# The inviter's notice. Agent and super agent notices (Dec 11) carry
# data.recipient_role and are counted separately by upline_notices().
INVITER_NOTICE = "COALESCE(n.data->>'recipient_role','inviter')='inviter'"


def notices(u):
    return int(q(f"SELECT count(*) FROM notifications n WHERE data->>'referee_id'='{u}' AND {INVITER_NOTICE};"))


def pushes(u):
    return int(q(f"SELECT count(*) FROM push_outbox o JOIN notifications n ON n.id=o.related_entity_id "
                 f"WHERE n.data->>'referee_id'='{u}' AND o.event='club_invite_joined' AND {INVITER_NOTICE};"))


def upline_notices(u, recipient=None, role=None):
    extra = (f" AND n.user_id='{recipient}'" if recipient else '') + (f" AND n.data->>'recipient_role'='{role}'" if role else '')
    return int(q(f"SELECT count(*) FROM notifications n JOIN push_outbox o ON o.related_entity_id=n.id "
                 f"AND o.recipient_user_id=n.user_id AND o.event='club_invite_joined' "
                 f"WHERE n.data->>'referee_id'='{u}' AND n.type='club_invite_joined' "
                 f"AND n.data->>'recipient_role' IN ('agent','super_agent'){extra};"))


def all_join_notices(u):
    return int(q(f"SELECT count(*) FROM notifications WHERE data->>'referee_id'='{u}';"))


def upline_receipts(u, club=KINGS):
    rows = q(f"SELECT coalesce(json_agg(json_build_object('recipient',recipient_user_id,'role',recipient_role,"
             f"'state',state,'notification_id',notification_id,'attempts',attempts) ORDER BY recipient_role,recipient_user_id),'[]') "
             f"FROM smarter_private.club_invite_join_notifications WHERE club_id='{club}' AND member_user_id='{u}' "
             f"AND recipient_role<>'inviter';")
    return json.loads(rows)


def notification_receipt(u, club=KINGS):
    rows = q(f"SELECT to_jsonb(r) FROM smarter_private.club_invite_join_notifications r "
             f"WHERE club_id='{club}' AND member_user_id='{u}' AND recipient_role='inviter';")
    return json.loads(rows) if rows else None


def emit(u, club=KINGS):
    return q(f"SELECT public.fn_club_invite_emit_joined('{club}','{u}');")


def notification_writer_coverage():
    """Fail on an unreviewed newer delivery writer or schema mutation.

    This covers named bodies, their catalog edits, direct related DDL and the
    joined event literal. It is a finite guard, not a general SQL interpreter.
    """
    names = '|'.join(re.escape(n) for n in NOTIFICATION_FUNCTIONS)
    schema = r'(?:(?:"?public"?|"?smarter_private"?)\.)?'
    definition = re.compile(
        r'\b(?:CREATE\s+(?:OR\s+REPLACE\s+)?|ALTER\s+|DROP\s+)FUNCTION\s+'
        r'(?:IF\s+EXISTS\s+)?' + schema + r'"?(?:' + names + r')"?\s*\(', re.I)
    relations = schema + r'"?(?:notifications|push_outbox|club_invite_join_notifications|ca_money_rpc_registry)\b"?'
    table_ddl = re.compile(
        r'\b(?:CREATE\s+(?:(?:UNLOGGED|TEMPORARY|TEMP)\s+)?|ALTER\s+|DROP\s+)TABLE\s+'
        r'(?:IF\s+(?:NOT\s+)?EXISTS\s+)?(?:ONLY\s+)?' + relations, re.I)
    trigger_ddl = re.compile(
        r'\b(?:CREATE\s+(?:OR\s+REPLACE\s+)?|ALTER\s+|DROP\s+)(?:CONSTRAINT\s+)?TRIGGER\b[^;]*?\bON\s+'
        + relations, re.I)
    index_ddl = re.compile(
        r'\bCREATE\s+(?:UNIQUE\s+)?INDEX\b[^;]*?\bON\s+(?:ONLY\s+)?' + relations, re.I)
    covered = set(NOTIFICATION_SUCCESSORS) | set(VIP_SIGNUP_SUCCESSORS) | {LATE_CLAIM.name}
    missed = []
    for path in sorted(MIG.glob('*.sql')):
        if not re.match(r'^\d{14}_', path.name) or path.name <= NOTICES.name:
            continue
        source = re.sub(r'--[^\n]*', '', path.read_text())
        catalog_edit = re.search(r'\bEXECUTE\b', source, re.I) and re.search(
            r'pg_get_functiondef|regprocedure|to_regproc', source, re.I) and any(
            re.search(r'\b' + re.escape(name) + r'\b', source, re.I) for name in NOTIFICATION_FUNCTIONS) and path.name not in REVIEWED_CALLERS
        event_producer = re.search(r"['\"]club_invite_joined['\"]", source, re.I) and path.name not in REVIEWED_EVENT_READERS
        delivery_ddl = table_ddl.search(source) or trigger_ddl.search(source) or index_ddl.search(source)
        if (definition.search(source) or catalog_edit or event_producer or delivery_ddl) and path.name not in covered:
            missed.append(path.name)
    check('every later notification writer is in the executable migration chain', not missed,
          'update NOTIFICATION_SUCCESSORS and fixtures for: ' + ', '.join(missed))


try:
    run(owner + [PG / 'initdb', '-D', cluster / 'd', '-U', 'postgres', '--auth-local=trust', '--auth-host=' + ('trust' if use_tcp else 'reject'), '--no-locale', '--encoding=UTF8'])
    server_options = f"-k '' -p {PORT} -c listen_addresses='127.0.0.1'" if use_tcp else f"-k {sock} -p {PORT} -c listen_addresses=''"
    try:
        run(owner + [PG / 'pg_ctl', '-D', cluster / 'd', '-l', cluster / 'log', '-o', server_options, '-w', 'start'])
    except RuntimeError as error:
        server_log = (cluster / 'log').read_text() if (cluster / 'log').exists() else 'PostgreSQL produced no server log.'
        raise RuntimeError(str(error) + '\n' + server_log) from error
    q(SCHEMA)
    q((ROOT / 'scripts/ci/fixtures/signup-notification/delivery.sql').read_text())
    fixtures = ROOT / 'scripts/ci/fixtures/replacement-boarding'
    pins = {
        'fn_join_club_membership_impl': 'b31effd0156fd162f2420bdf7b4560a7', 'fn_join_club': 'ca1bdbb859127e65be013b2946fca2f1',
        'fn_redeem_club_invite_code': '16f8badbcc4ebf359bbfe478ab3bca83', 'fn_join_club_atomic': '9aacdb3a9a2e083d30141d7d56f0373d',
        # Read from production 2026-12-07 before the migration was written.
        'fn_club_invite_claim': 'ab3abcbd96b403c22ac4b9be5598626e',
        'fn_club_invite_mark_verified': 'ebd22202ac5b86fb28fdfa368d2f2a8b',
        'fn_ca_signup_bonus': 'a5aa30de1c7b8b8675f333435bfea58a',
        'fn_sp_grant_promo_signup_chips': '66678bfe7ae6493329415454c4b39f40',
        # Notification delivery captured read-only from production 2026-12-10.
        'fn_club_invite_notify': '2c3c8d61c496bf284d9c5731e57ce311',
        'fn_mirror_notification_to_push_outbox': '84b7ebfb3d95d9bdfa21f18fe4732954',
        'fn_notification_delivery_guard': 'aa09aaa198ba86feba53cc17b423841a',
        'fn_platform_push_recipient_guard': '8171ef1d7e87f03eecc3ba2517ae6404',
    }
    for name in ['fn_join_club_membership_impl', 'fn_join_club', 'fn_redeem_club_invite_code', 'fn_join_club_atomic']:
        q((fixtures / (name + '.sql')).read_text())
    q(body('20261202221439_club_invite_notifies_the_inviter_only_on_join.sql', 'fn_club_invite_claim'))
    q(body('20261202221439_club_invite_notifies_the_inviter_only_on_join.sql', 'fn_club_invite_mark_verified'))
    q(body('20261202221439_club_invite_notifies_the_inviter_only_on_join.sql', 'fn_club_invite_notify'))
    q(body('20261206184148_bankroll_challenge_45_day_cap_and_chip_dumping_rules.sql', 'fn_ca_signup_bonus'))
    q(body('20261203223337_owner_reviews_a_refused_signup.sql', 'fn_sp_grant_promo_signup_chips'))
    q(body('20261019092248_every_confirmed_referral_is_paid_once_and_the_pending_one_co.sql', 'tr_referral_recorded_settles_referral'))
    q('REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC; GRANT EXECUTE ON FUNCTION fn_join_club_atomic(text,uuid,text), fn_club_invite_claim(text,text,timestamptz) TO authenticated;')
    for name, digest in pins.items():
        got = q(f"SELECT md5(pg_get_functiondef(oid)) FROM pg_proc WHERE proname='{name}'")
        check(f'{name} under test is the installed production body', got == digest, got)
    q("CREATE TRIGGER on_referral_recorded_settles_referral AFTER INSERT ON referrals FOR EACH ROW WHEN (new.status='pending' AND new.referee_id IS NOT NULL) EXECUTE FUNCTION tr_referral_recorded_settles_referral()")

    print('-- the defect, on the functions as they were')
    john = player('john745', AGENT)
    claim(john, 'AGENTAA')
    join(john)
    check('BEFORE: an invited player joined without a code lands under the owner', member(john)['agent_id'] == OWNER and invite(john) == 'signed_up')
    moved = player('art7274', AGENT2)
    claim(moved, 'BURLSBB')
    join(moved)
    q(f"INSERT INTO club_assignment_operations VALUES(gen_random_uuid(),'{KINGS}','{OWNER}','{OWNER}',NULL,ARRAY['{moved}']::uuid[])")
    nobody = player('walkin')
    join(nobody)
    muffs = player('slowblind', LOOSE)
    claim(muffs, 'MUFFDDD')
    join(muffs)

    print('-- the migration')
    q(SELF.read_text())
    check('the misplaced player is put under the agent on record', member(john)['agent_id'] == AGENT and member(john)['invited_by'] == AGENT and invite(john) == 'joined')
    check('a player staff assigned by hand is not moved', member(moved)['agent_id'] == OWNER)
    check('a player with no referral on record is not moved', member(nobody)['agent_id'] == OWNER and notices(nobody) == 0)
    check('a player invited by somebody who sits under the owner is not touched', member(muffs)['agent_id'] == OWNER and member(muffs)['invited_by'] is None)

    print('-- claim, then join with no code (John745)')
    p = player('claimfirst', AGENT)
    claim(p, 'AGENTAA')
    r = join(p)
    check('the player lands under the agent', member(p)['agent_id'] == AGENT and member(p)['invited_by'] == AGENT)
    check('the invite is marked joined and the inviter is told once', invite(p) == 'joined' and notices(p) == 1 and r['invitation_redeemed'] is True)

    print('-- join with no code, then claim (iTzLiNg0, Stacktheif1)')
    p = player('joinfirst')
    join(p)
    check('with no record yet the owner holds the player', member(p)['agent_id'] == OWNER)
    claim(p, 'AGENTAA')
    check('the claim that lands second places the player', member(p)['agent_id'] == AGENT and invite(p) == 'joined' and notices(p) == 1)

    print('-- the two at the same instant, each order')
    for first, second in (('claim', 'join'), ('join', 'claim')):
        p = player('race' + first)
        stmt = {'claim': "SELECT fn_club_invite_claim('AGENTAA',NULL,now()-interval '2 minutes');", 'join': "SELECT fn_join_club_atomic('25450',gen_random_uuid(),NULL);"}
        a = subprocess.Popen(PSQL, stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, text=True, env=env)
        a.stdin.write(f"SET request.jwt.claim.sub='{p}'; BEGIN; {stmt[first]} SELECT pg_sleep(1.5); COMMIT;"); a.stdin.close()
        time.sleep(0.6)
        as_user(p, stmt[second])
        if a.wait(30) != 0:
            raise RuntimeError(a.stderr.read())
        check(f'{second} overlapping an uncommitted {first} still lands under the agent', member(p)['agent_id'] == AGENT and invite(p) == 'joined', str(member(p)))

    print('-- a referral ID with no club link')
    p = player('refid', AGENT)
    join(p)
    check('a referral ID places the player under the agent', member(p)['agent_id'] == AGENT)
    p = player('refidlate')
    join(p)
    q(f"INSERT INTO referrals(referrer_id,referee_id,referral_code_used) VALUES('{AGENT}','{p}','1004114')")
    check('a referral recorded just after the join places the player', member(p)['agent_id'] == AGENT)

    print('-- the signup chip doors')
    p = player('bonusdoor', AGENT, verified=True, born=SIGNED_UP_IN_THE_OFFER)
    res = json.loads(q(f"SELECT fn_ca_signup_bonus('{p}')"))
    check('the signup bonus makes the player a member under the agent', res['success'] and member(p)['agent_id'] == AGENT, str(res))
    p = player('promodoor', AGENT, verified=True)
    res = json.loads(q(f"SELECT fn_sp_grant_promo_signup_chips('{p}',NULL)"))
    check('the promo signup makes the player a member under the agent', res['success'] and member(p)['agent_id'] == AGENT, str(res))
    p = player('bonusnobody', verified=True, born=SIGNED_UP_IN_THE_OFFER)
    q(f"SELECT fn_ca_signup_bonus('{p}')")
    check('the signup bonus with no referral still uses the owner', member(p)['agent_id'] == OWNER)

    print('-- what must not change')
    p = player('friendof', FRIEND)
    claim(p, 'FRNDCCC'); join(p)
    check("a friend's invite lands under the friend's own agent", member(p)['agent_id'] == AGENT and member(p)['invited_by'] == FRIEND)
    p = player('plain')
    join(p)
    check('no referral means the club owner', member(p)['agent_id'] == OWNER and member(p)['invited_by'] is None)
    p2 = player('settled')
    join(p2)
    q(f"UPDATE club_members SET created_at=now()-interval '2 hours' WHERE user_id='{p2}'")
    res = claim(p2, 'AGENTAA', clicked='now()')
    check('a settled member opening a link is not moved', res['status'] == 'already_member' and member(p2)['agent_id'] == OWNER)
    q(f"INSERT INTO referrals(referrer_id,referee_id,referral_code_used) VALUES('{AGENT}','{p2}','x')")
    check('a late referral does not move a settled member', member(p2)['agent_id'] == OWNER)
    p = player('staffed')
    join(p)
    q(f"INSERT INTO club_assignment_operations VALUES(gen_random_uuid(),'{KINGS}','{OWNER}','{OWNER}',NULL,ARRAY['{p}']::uuid[])")
    claim(p, 'AGENTAA')
    check('a player staff placed under the owner stays there', member(p)['agent_id'] == OWNER)
    p = player('firstwins', AGENT2)
    join(p)
    claim(p, 'AGENTAA')
    check('the first referrer keeps the player', member(p)['agent_id'] == AGENT2)
    p = player('explicit', AGENT2)
    join(p, ref='1004114')
    check('an explicit club link still decides over an older platform referral', member(p)['agent_id'] == AGENT and member(p)['invited_by'] == AGENT)
    p = player('selfdev')
    res = claim(p, 'AGENTAA', device="'dev-agent'")
    join(p)
    check('a blocked self-referral places nobody', res['status'] == 'blocked' and member(p)['agent_id'] == OWNER and invite(p) == 'blocked')
    p = player('selfdevlate')
    join(p)
    claim(p, 'AGENTAA', device="'dev-agent'")
    check('a blocked self-referral claimed after the join places nobody', member(p)['agent_id'] == OWNER and invite(p) == 'blocked')
    p = player('approval', AGENT)
    join(p, club='77777')
    check('a platform referral places but never admits past approval', member(p, PRIVATE)['status'] == 'pending' and member(p, PRIVATE)['agent_id'] == AGENT)
    p = player('approved')
    claim(p, 'PRVTEEE'); join(p, club='77777')
    check('a claimed club invite admits, as it always has', member(p, PRIVATE)['status'] == 'active' and member(p, PRIVATE)['agent_id'] == AGENT)
    print('-- join first, verify the phone afterwards (Luvtasuck, BarryWhite)')

    def verify(u, phone):
        q(f"UPDATE profiles SET phone='{phone}', phone_verified=true WHERE id='{u}'; SELECT fn_club_invite_mark_verified('{u}');")

    def verified_at(u):
        return q(f"SELECT verified_at IS NOT NULL FROM club_invite_attributions WHERE user_id='{u}'") == 't'

    q(f"UPDATE profiles SET phone='+1 312 555 0100', phone_verified=true WHERE id='{AGENT}'")
    early = player('jointhenverify', AGENT)
    claim(early, 'AGENTAA'); join(early); verify(early, '3125550111')
    check('BEFORE: verifying after the join is not counted', invite(early) == 'joined' and not verified_at(early))
    check('BEFORE: the label of a member who joined with no code is stale', invite(muffs) == 'signed_up')
    waiting = player('neverjoined')
    claim(waiting, 'AGENTAA')
    homes = "SELECT md5(string_agg(user_id||':'||coalesce(agent_id::text,'')||':'||coalesce(invited_by::text,''),',' ORDER BY club_id,user_id)) FROM club_members"
    before, told = q(homes), q('SELECT count(*) FROM notifications')
    q(LABELS.read_text())
    check('the member who joined reads joined, from when they joined', invite(muffs) == 'joined' and q(f"SELECT a.joined_at=m.joined_at FROM club_invite_attributions a JOIN club_members m USING(club_id,user_id) WHERE a.user_id='{muffs}'") == 't')
    check('the player who joined then verified is counted', invite(early) == 'joined' and verified_at(early))
    check('a player who never joined is not called joined', invite(waiting) == 'signed_up')
    check('the correction moves nobody and tells nobody', q(homes) == before and q('SELECT count(*) FROM notifications') == told)
    p = player('newjoinverify', AGENT)
    claim(p, 'AGENTAA'); join(p); verify(p, '3125550122')
    check('a new player who joins then verifies is counted', invite(p) == 'joined' and verified_at(p) and member(p)['agent_id'] == AGENT)
    p = player('verifythenjoin', AGENT)
    claim(p, 'AGENTAA'); verify(p, '3125550133')
    check('a player who verifies first still reads verified', invite(p) == 'verified' and verified_at(p))
    join(p)
    check('and then joined', invite(p) == 'joined' and verified_at(p) and member(p)['agent_id'] == AGENT)
    p = player('samephone', AGENT)
    claim(p, 'AGENTAA'); join(p); verify(p, '312-555-0100')
    check('the same-phone check reads a joined invite too', invite(p) == 'blocked' and not verified_at(p))

    check('BEFORE: a blocked late invite still has a commission upline', member(p)['agent_id'] == AGENT)
    legacy = player('legacy-proof')
    claim(legacy,'AGENTAA')
    as_user(legacy, f"BEGIN; SELECT fn_join_club_atomic('25450',gen_random_uuid(),NULL); "
            f"INSERT INTO accounting_agreement_history(entity_type,entity_key,event_type,transaction_id,actor_id,before_terms,after_terms) "
            f"VALUES('club_members','{KINGS}:{legacy}','UPDATE',txid_current(),'{legacy}',"
            f"jsonb_build_object('role','player','agent_id','{OWNER}'),jsonb_build_object('role','player','agent_id','{AGENT}')); COMMIT;")
    ambiguous = player('legacy-unproven'); claim(ambiguous, 'AGENTAA'); join(ambiguous)
    q((MIG / '20261207224828_prepare_automatic_referral_placement_receipts.sql').read_text())
    window_source = (MIG / '20261207224942_connect_blocked_invites_to_their_automatic_placements.sql').read_text()
    # The native production-schema rehearsal omits Supabase's private deploy history.
    q('CREATE DATABASE referral_snapshot TEMPLATE postgres')
    snapshot = PSQL[:-1] + ['referral_snapshot']
    run(snapshot, 'DROP SCHEMA supabase_migrations CASCADE')
    run(snapshot, window_source)
    check('the unmodified window migration installs without deployment history', run(snapshot, "SELECT convalidated FROM pg_constraint WHERE conname='club_referral_placements_membership_fkey'") == 't')
    q(window_source)
    check('the membership trigger has a purpose in the money-trigger register', q("SELECT count(*) FROM ca_declared_money_triggers WHERE table_name='club_members' AND trigger_name='forget_replaced_referral' AND length(note)>30") == '1')


    def receipt(u, club=KINGS):
        return q(f"SELECT referrer_id FROM smarter_private.club_referral_placements WHERE club_id='{club}' AND user_id='{u}'")

    def staff_assign(u, agent):
        q(f"UPDATE club_members SET agent_id='{agent}' WHERE user_id='{u}' AND club_id='{KINGS}';"
          f"INSERT INTO club_assignment_operations VALUES(gen_random_uuid(),'{KINGS}','{OWNER}','{agent}',NULL,ARRAY['{u}']::uuid[])")

    def invited(name, code='AGENTAA'):
        u = player(name)
        claim(u, code); join(u)
        return u

    check('a legacy join with matching transaction evidence is seeded', receipt(legacy) == AGENT)
    check('a legacy member without positive proof is never guessed', not receipt(ambiguous))
    verify(legacy, '3125550100')
    check('a proven historical placement is revoked if the phone is refused', member(legacy)['agent_id'] == OWNER)
    p = invited('changed-away-and-back')
    q(f"UPDATE club_members SET agent_id='{AGENT2}' WHERE club_id='{KINGS}' AND user_id='{p}'; UPDATE club_members SET agent_id='{AGENT}' WHERE club_id='{KINGS}' AND user_id='{p}'")
    verify(p,'3125550100')
    check('a superseded receipt cannot move an independently restored upline', not receipt(p) and member(p)['agent_id'] == AGENT)
    p = invited('late-refusal')
    check('automatic assignment records its source', receipt(p) == AGENT)
    before = member(p)
    verify(p, '3125550100')
    after = member(p)
    check('late refusal removes the refused automatic agent', invite(p) == 'blocked' and after['agent_id'] == OWNER and after['invited_by'] is None and not receipt(p))
    check('the membership and chip balances survive refusal', all(before[k] == after[k] for k in ('status', 'role', 'joined_at', 'chip_balance', 'promo_balance')))
    verify(p, '3125550100')
    check('a repeated verification makes no further change', member(p) == after)

    p = player('early-refusal')
    claim(p, 'AGENTAA'); verify(p, '3125550100'); join(p)
    check('a prejoin refusal produces the same upline', invite(p) == 'blocked' and member(p)['agent_id'] == OWNER and not receipt(p))
    for agent in (AGENT, AGENT2, OWNER):
        p = invited('staff-' + str(agent[-1]))
        staff_assign(p, agent); verify(p, '3125550100')
        check('explicit staff destination survives, including the same agent: ' + str(agent[-1]), member(p)['agent_id'] == agent)

    q(f"UPDATE profiles SET phone='3125550155' WHERE id='{FRIEND}'")
    p = invited('invited-by-player', 'FRNDCCC')
    check('ordinary inviter is recorded independently from their upline', member(p)['agent_id'] == AGENT and receipt(p) == FRIEND)
    verify(p, '3125550155')
    check('refusal also removes an ordinary inviter’s inherited upline', member(p)['agent_id'] == OWNER)

    p = player('independent-referral', AGENT2)
    join(p, ref='1004114'); verify(p, '3125550100')
    check('an independent referral supplies the replacement agent', member(p)['agent_id'] == AGENT2 and receipt(p) == AGENT2)
    p = player('independent-same-upline', FRIEND)
    join(p, ref='1004114'); verify(p, '3125550100')
    check('an independent referral to the same agent keeps that agent under its own source', member(p)['agent_id'] == AGENT and receipt(p) == FRIEND)

    p = invited('promoted')
    q(f"UPDATE club_members SET role='super_agent' WHERE club_id='{KINGS}' AND user_id='{p}'")
    verify(p, '3125550100')
    check('verification cannot restructure a promoted agent', member(p)['agent_id'] == AGENT)

    p = invited('exempt')
    q(f"CREATE OR REPLACE FUNCTION fn_club_invite_is_exempt(uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT $1='{p}'::uuid $$")
    verify(p, '3125550100')
    check('the existing exemption still counts a verified invitation', invite(p) == 'joined' and verified_at(p) and member(p)['agent_id'] == AGENT)
    p = invited('distinct-phone'); verify(p,'3125550177')
    check('a distinct phone keeps the original automatic assignment', invite(p) == 'joined' and receipt(p) == AGENT and member(p)['agent_id'] == AGENT)

    for name, door in [('signup', 'fn_ca_signup_bonus'), ('promo', 'fn_sp_grant_promo_signup_chips')]:
        p = player('placement-' + name, AGENT, verified=True, born=SIGNED_UP_IN_THE_OFFER)
        payout = q(f"UPDATE profiles SET phone_verified=true WHERE id='{p}'; SELECT {door}('{p}'" + (',NULL)' if name == 'promo' else ')'))
        check('an actual ' + name + ' membership insert records its source', receipt(p) == AGENT, payout)
        join(p, ref='1004114')
        verify(p, '3125550100')
        check('the ' + name + ' membership loses only the refused upline', member(p)['agent_id'] == OWNER)
    p = player('late-record'); join(p); claim(p,'AGENTAA')
    verify(p,'3125550100')
    check('a referral claim arriving after the join also releases its placement', member(p)['agent_id'] == OWNER)
    for first, second in (('join','verify'), ('verify','join'), ('claim','verify'), ('verify','claim')):
        p = player('overlap-' + first + second)
        if 'join' in (first,second):
            claim(p,'AGENTAA')
        ops = {'join': "SELECT fn_join_club_atomic('25450',gen_random_uuid(),NULL);",
               'claim': "SELECT fn_club_invite_claim('AGENTAA',NULL,now()-interval '2 minutes');",
               'verify': f"UPDATE profiles SET phone='3125550100',phone_verified=true WHERE id='{p}'; SELECT fn_club_invite_mark_verified('{p}');"}
        process = subprocess.Popen(PSQL,stdin=subprocess.PIPE,stdout=subprocess.DEVNULL,stderr=subprocess.PIPE,text=True,env=env)
        process.stdin.write(f"SET request.jwt.claim.sub='{p}'; BEGIN; {ops[first]} SELECT pg_sleep(1.5); COMMIT;")
        process.stdin.close(); time.sleep(0.6)
        as_user(p, ops[second])
        if process.wait(30) != 0:
            raise RuntimeError(process.stderr.read())
        if 'claim' in (first,second):
            join(p)
        check(f'{second} overlapping an uncommitted {first} preserves a same-phone block and owner fallback', invite(p)=='blocked' and member(p)['agent_id']==OWNER)
    check('browser roles cannot read or write automatic placement receipts', q("SELECT has_table_privilege('authenticated','smarter_private.club_referral_placements','SELECT,INSERT,UPDATE,DELETE') OR has_table_privilege('anon','smarter_private.club_referral_placements','SELECT,INSERT,UPDATE,DELETE')") == 'f')

    print('-- joined notification regression, with the actual notifier and push mirror')
    # This is the production failure shape: the automatic no-code join made
    # the membership, and the label correction recorded joined without a
    # notice. The current retry sees joined and never enters the notifier.
    check('BEFORE: an automatically joined attribution has no notification or push',
          invite(muffs) == 'joined' and notices(muffs) == 0 and pushes(muffs) == 0)
    join(muffs)
    check('BEFORE: another real join request cannot recover that missing notice',
          invite(muffs) == 'joined' and notices(muffs) == 0 and pushes(muffs) == 0)
    existing_notice = q(f"SELECT id FROM notifications WHERE data->>'referee_id'='{john}';")
    existing_push_count = pushes(john)
    before_missed_member = member(muffs)
    # Model the existing dispatcher having consumed earlier test intents.
    # This changes only rows in this throwaway database, not production.
    q("UPDATE push_outbox SET status='sent', sent_at=now() WHERE status='pending'")
    # The current bonus owner changed after the December 7 placement repair.
    # Load its exact maintained definition; today's migration verifies the
    # complete production preimage before it adds notification delivery.
    q(body('20261208223000_the_signup_bonus_is_earned_by_the_phone_not_the_email.sql', 'fn_ca_signup_bonus'))
    print('-- production money DDL admission remains enforced during installation')
    q((ROOT / 'scripts/ci/fixtures/signup-notification/money-ddl.sql').read_text())
    money_guard_pins = {
        'fn_ca_money_rpc_balance_columns': '53e86c9945bde2a5830232f59a365fdd',
        'fn_ca_money_rpc_writes_balances': '1b13d12e02c7f7b719fcfae4153dcb1f',
        'fn_ca_money_rpc_registry_guard': '03928ac3da782be33306c2e07b0b8977',
        'fn_ca_undeclared_money_paths': '86cf4170398c88a22f012c0748998fe7',
    }
    check('money admission guard and detectors are the exact production bodies', all(
        q(f"SELECT md5(pg_get_functiondef(p.oid)) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace "
          f"WHERE n.nspname='public' AND p.proname='{name}'") == expected
        for name, expected in money_guard_pins.items()))
    expected_balance_columns = [
        'agent_wallet_balance', 'backup_balance', 'backup_bbj_balance', 'balance', 'bbj_wallet',
        'bounty_winnings', 'chip_balance', 'chip_pool', 'chip_treasury', 'chips', 'credit_used',
        'held_chips', 'insurance_balance', 'insurance_wallet', 'locked_chips', 'main_balance',
        'main_bbj_balance', 'prize', 'promo_balance', 'promo_fund_balance', 'promo_wallet',
        'promo_wallet_balance', 'rake_wallet', 'spin_reserve_wallet', 'stack',
    ]
    check('money classifier sees all twenty-five production balance columns',
          json.loads(q("SELECT json_agg(c ORDER BY c) FROM unnest(fn_ca_money_rpc_balance_columns()) c")) == expected_balance_columns)
    existing_trigger = q("SELECT pg_get_functiondef('public.tr_referral_recorded_settles_referral()'::regprocedure)")
    corrected_trigger = body(NOTICES.name, 'tr_referral_recorded_settles_referral')
    prior_comment = corrected_trigger.replace('without changing placement or financial state', 'without moving chips or upline')
    check('the old comment reproduction differs only at the observed balance token', prior_comment != corrected_trigger)
    refused = False
    try:
        q(prior_comment)
    except RuntimeError as error:
        refused = 'REFUSED: tr_referral_recorded_settles_referral writes balance columns and is not in ca_money_rpc_registry' in str(error)
    check('BEFORE: the real DDL guard refuses the old comment token and rolls the replacement back',
          refused and q("SELECT pg_get_functiondef('public.tr_referral_recorded_settles_referral()'::regprocedure)") == existing_trigger)
    refused = False
    try:
        q("CREATE OR REPLACE FUNCTION public.tr_referral_recorded_settles_referral() RETURNS trigger LANGUAGE plpgsql AS $f$ "
          "BEGIN UPDATE public.club_members SET chip_balance=chip_balance+1 WHERE user_id=NEW.referee_id; RETURN NULL; END $f$")
    except RuntimeError as error:
        refused = 'REFUSED: tr_referral_recorded_settles_referral writes balance columns and is not in ca_money_rpc_registry' in str(error)
    check('an actual undeclared balance assignment is still refused without replacing the installed trigger',
          refused and q("SELECT pg_get_functiondef('public.tr_referral_recorded_settles_referral()'::regprocedure)") == existing_trigger)
    notification_writer_coverage()
    q(NOTICES.read_text())
    print('-- Dec 11: a recorded referral whose first emit never ran is lost after an hour')
    lost = player('referral-lost-first-emit', FRIEND)
    join(lost)
    q(f"DO $f$ DECLARE t timestamptz := now()-interval '5 hours'; BEGIN "
      f"UPDATE profiles SET created_at=t WHERE id='{lost}'; UPDATE auth.users SET created_at=t WHERE id='{lost}'; "
      f"UPDATE referrals SET created_at=t, status='completed' WHERE referee_id='{lost}'; "
      f"UPDATE club_members SET created_at=t+interval '1 minute', joined_at=t+interval '1 minute' "
      f"WHERE club_id='{KINGS}' AND user_id='{lost}'; END $f$;")
    # The production shape: placement recorded, no notice, no receipt
    # (joins on Dec 10 23:51Z and Dec 11 00:38Z, before the receipt install).
    q(f"DELETE FROM push_outbox o USING notifications n WHERE o.related_entity_id=n.id AND n.data->>'referee_id'='{lost}'; "
      f"DELETE FROM notifications WHERE data->>'referee_id'='{lost}'; "
      f"DELETE FROM smarter_private.club_invite_join_notifications WHERE member_user_id='{lost}'; "
      f"DELETE FROM smarter_private.club_referral_placements WHERE user_id='{lost}'; "
      f"INSERT INTO smarter_private.club_referral_placements(club_id,user_id,member_created_at,referrer_id,agent_id) "
      f"SELECT club_id,user_id,created_at,'{FRIEND}',agent_id FROM club_members WHERE club_id='{KINGS}' AND user_id='{lost}'")
    check('BEFORE: the one-hour referral window cannot see a recorded placement after an hour',
          q(f"SELECT smarter_private.club_invite_join_notification_recipient('{KINGS}','{lost}') IS NULL") == 't'
          and emit(lost) == '' and q(f"SELECT count(*) FROM notifications WHERE data->>'referee_id'='{lost}'") == '0')
    # TURNED_OFF pins production's set_push_type_pref and reads
    # notification_preferences: install the recorded preimage byte for byte.
    q("CREATE TABLE public.notification_preferences(user_id uuid PRIMARY KEY REFERENCES profiles(id) ON DELETE CASCADE,"
      " push_type_prefs jsonb DEFAULT '{}'::jsonb, updated_at timestamptz);")
    setter = (MIG / '20260819225624_set_push_type_pref_accept_server_user_id.sql').read_text()
    setter_start = setter.index('CREATE OR REPLACE FUNCTION public.set_push_type_pref(')
    q(setter[setter_start:setter.index('$fn$;', setter_start) + len('$fn$;')])
    q("""CREATE TABLE IF NOT EXISTS public.user_notification_preferences(user_id uuid PRIMARY KEY, tournament_reminders boolean DEFAULT true, social_mentions boolean DEFAULT true, friend_activity boolean DEFAULT false, venue_alerts boolean DEFAULT true, home_game_rsvp_confirmations boolean DEFAULT true, home_game_reminders boolean DEFAULT true, home_game_announcements boolean DEFAULT true, home_game_host_requests boolean DEFAULT true, home_game_new_game_posted boolean DEFAULT true, home_game_cancellations boolean DEFAULT true, home_game_post_likes boolean DEFAULT true, home_game_post_comments boolean DEFAULT true, live_notifications boolean DEFAULT true, messenger_alerts boolean DEFAULT true, daily_challenges boolean DEFAULT true, diamond_rewards boolean DEFAULT true, club_updates boolean DEFAULT true, daily_mission_reminders boolean DEFAULT false, updated_at timestamptz);""")
    q("""CREATE TABLE IF NOT EXISTS public.social_messages(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), conversation_id uuid, sender_id uuid, is_deleted boolean DEFAULT false, created_at timestamptz DEFAULT now()); ALTER TABLE public.social_messages ADD COLUMN IF NOT EXISTS conversation_id uuid; ALTER TABLE public.social_messages ADD COLUMN IF NOT EXISTS sender_id uuid; ALTER TABLE public.social_messages ADD COLUMN IF NOT EXISTS is_deleted boolean DEFAULT false; ALTER TABLE public.social_messages ADD COLUMN IF NOT EXISTS created_at timestamptz DEFAULT now();""")
    for successor in NOTIFICATION_SUCCESSORS:
        if successor == '20261223203314_december_free_25_signup_chips_plus_vip_25_chips.sql':
            q((ROOT / 'scripts/ci/fixtures/vip-signup-dec23-preimages.sql').read_text())
        if successor == '20261231084438_home_game_review_and_hosting_alerts_obey_their_switches.sql':
            # It replaces the switch map 20261223210607 left behind. That file is
            # otherwise outside this chain, so run its own map step, byte for byte.
            step = (MIG / '20261223210607_owner_push_alert_on_four_verified_referrals.sql').read_text()
            q('DO $edit_pref_key$' + step.split('DO $edit_pref_key$', 1)[1].split('END $edit_pref_key$;', 1)[0] + 'END $edit_pref_key$;')
        if successor == '20270101041530_a_club_notification_stays_inside_its_club.sql':
            # Production's guard has learnt the join receipts since, which this chain
            # does not write. So its helpers run byte for byte, and its question is put
            # in the guard this chain has: the same text, in front of the same row.
            q((ROOT / 'scripts/ci/fixtures/messenger-notification/club-notice.sql').read_text())
            sql = (MIG / successor).read_text()
            q(sql[sql.index('CREATE OR REPLACE FUNCTION smarter_private.notification_audience('):
                  sql.index('CREATE OR REPLACE FUNCTION public.fn_notification_delivery_guard()')])
            question = sql[sql.index('  IF NOT smarter_private.club_notice_may_reach(NEW.type'):]
            question = question[:question.index('END IF;') + len('END IF;')]
            guard = q("SELECT pg_get_functiondef('public.fn_notification_delivery_guard()'::regprocedure)")
            check('the guard of this chain takes the question once', guard.count('\nBEGIN\n') == 1)
            q(guard.replace('\nBEGIN\n', '\nBEGIN\n' + question + '\n') + ';')
            # A join notice reads no game; the later steps bring their own tables.
            q('DROP TABLE public.tournaments, public.tables, public.tournament_players, public.table_seats')
            continue
        if successor == '20270101213734_a_restart_is_named_for_what_happened.sql':
            q((ROOT / 'scripts/ci/fixtures/messenger-notification/restart-title.sql').read_text())
        if successor == '20270101163046_an_owner_whose_club_is_still_empty_is_told_once.sql':
            # Of this file a join notice meets only the audience list, run byte for byte. The
            # rest reads clubs nobody joined: tests/unit/anEmptyClubIsNudgedOnce.pg.test.ts.
            sql = (MIG / successor).read_text()
            begin = sql.index('CREATE OR REPLACE FUNCTION smarter_private.notification_audience(')
            q(sql[begin:sql.index('$function$;', begin) + len('$function$;')])
            check('a join notice is still its recipient\'s own',
                  q("SELECT bool_and(smarter_private.notification_audience(k)='person') FROM unnest(ARRAY['member_joined','club_invite_joined','club_join_request']) k") == 't')
            continue
        q((MIG / successor).read_text())
    check('AFTER: the recorded placement names its referrer for the attribution horizon',
          q(f"SELECT smarter_private.club_invite_join_notification_recipient('{KINGS}','{lost}')") == FRIEND)
    emitted = emit(lost)
    check('AFTER: the lost referral notice is queued once, marked delayed, with its agent told once',
          bool(emitted) and notices(lost) == 1 and pushes(lost) == 1
          and notification_receipt(lost)['recipient_user_id'] == FRIEND
          and q(f"SELECT data->>'recovered' FROM notifications WHERE id='{emitted}'") == 'true'
          and upline_notices(lost, AGENT, 'agent') == 1 and all_join_notices(lost) == 2)
    check('the corrected trigger installs with the production guard enabled and no registry exemption',
          q("SELECT evtenabled FROM pg_event_trigger WHERE evtname='ab_ca_money_rpc_registered'") == 'O'
          and q("SELECT count(*) FROM ca_money_rpc_registry WHERE proname='tr_referral_recorded_settles_referral'") == '0'
          and q("SELECT fn_ca_money_rpc_writes_balances(prosrc) FROM pg_proc WHERE oid='public.tr_referral_recorded_settles_referral()'::regprocedure") == 'f'
          and q("SELECT count(*) FROM fn_ca_undeclared_money_paths() WHERE proname='tr_referral_recorded_settles_referral'") == '0')
    emitted = emit(muffs)
    receipt_row = notification_receipt(muffs)
    check('AFTER: the same joined evidence creates one durable notice and one push',
          bool(emitted) and notices(muffs) == 1 and pushes(muffs) == 1
          and receipt_row['state'] == 'queued' and receipt_row['notification_id'] == emitted)
    check('notification-only recovery preserves the entire membership', member(muffs) == before_missed_member)
    emit(muffs); emit(muffs)
    check('repeated recovery retains the original notice and push identities',
          notification_receipt(muffs)['notification_id'] == emitted and notices(muffs) == 1 and pushes(muffs) == 1)
    adopted = emit(john)
    check('a historical delivered notice is adopted instead of sent again',
          adopted == existing_notice and notices(john) == 1 and pushes(john) == existing_push_count)
    check('browser roles cannot emit another player\'s notice', q(
        "SELECT has_function_privilege('authenticated','public.fn_club_invite_emit_joined(uuid,uuid)','EXECUTE') "
        "OR has_function_privilege('anon','public.fn_club_invite_emit_joined(uuid,uuid)','EXECUTE')") == 'f')
    check('browser roles cannot alter durable delivery receipts', q(
        "SELECT has_table_privilege('authenticated','smarter_private.club_invite_join_notifications','INSERT,UPDATE,DELETE') "
        "OR has_table_privilege('anon','smarter_private.club_invite_join_notifications','INSERT,UPDATE,DELETE')") == 'f')

    print('-- every current signup/referral order reaches one notice')
    for label, code, recipient in [('owner', 'KNGFSHH', OWNER), ('agent', 'AGENTAA', AGENT), ('friend', 'FRNDCCC', FRIEND)]:
        if code == 'KNGFSHH':
            q(f"INSERT INTO club_invite_links(code,club_id,inviter_id,created_at) VALUES('{code}','{KINGS}','{OWNER}',now()-interval '1 day')")
        for order in ('claim-first', 'join-first'):
            p = player('notification-' + label + '-' + order)
            request = uid(10000 + _next[0])
            if order == 'claim-first':
                claim(p, code); join(p, request_id=request)
            else:
                join(p, request_id=request); claim(p, code)
            before_member = member(p)
            join(p, request_id=request)
            notice = q(f"SELECT user_id::text || ':' || actor_id::text FROM notifications n WHERE data->>'referee_id'='{p}' AND {INVITER_NOTICE}")
            check(label + ' ' + order + ' and cached retry emit exactly once to the inviter',
                  invite(p) == 'joined' and notices(p) == 1 and pushes(p) == 1
                  and notice == recipient + ':' + p and member(p) == before_member)
    p = player('notification-platform-code', AGENT)
    join(p)
    check('a recorded platform referral needs no club-link code to notify its referrer',
          notices(p) == 1 and pushes(p) == 1 and notification_receipt(p)['recipient_user_id'] == AGENT)
    p = player('notification-platform-late')
    join(p)
    q(f"INSERT INTO referrals(referrer_id,referee_id,referral_code_used) VALUES('{AGENT}','{p}','1004114')")
    check('a referral arriving after the automatic join notifies its recorded referrer',
          notices(p) == 1 and pushes(p) == 1 and notification_receipt(p)['recipient_user_id'] == AGENT)
    p = player('notification-platform-delayed')
    join(p)
    q(f"DO $f$ DECLARE signup_at timestamptz := now()-interval '2 hours'; BEGIN "
      f"UPDATE profiles SET created_at=signup_at WHERE id='{p}'; "
      f"UPDATE auth.users SET created_at=signup_at WHERE id='{p}'; "
      f"UPDATE club_members SET created_at=signup_at+interval '1 minute',joined_at=signup_at+interval '1 minute' "
      f"WHERE club_id='{KINGS}' AND user_id='{p}'; END $f$;")
    before_member = member(p)
    q(f"INSERT INTO referrals(referrer_id,referee_id,referral_code_used) VALUES('{AGENT}','{p}','1004114')")
    check('an authentic delayed signup referral keeps its notice after the one-hour join window',
          notices(p) == 1 and pushes(p) == 1 and notification_receipt(p)['recipient_user_id'] == AGENT
          and member(p) == before_member
          and q(f"SELECT data->>'recovered' FROM notifications WHERE data->>'referee_id'='{p}'") == 'true')
    p = player('notification-old-member-late-referral')
    join(p)
    q(f"DO $f$ DECLARE signup_at timestamptz := now()-interval '90 days'; BEGIN "
      f"UPDATE profiles SET created_at=signup_at WHERE id='{p}'; "
      f"UPDATE auth.users SET created_at=signup_at WHERE id='{p}'; "
      f"UPDATE club_members SET created_at=signup_at+interval '1 minute',joined_at=signup_at+interval '1 minute' "
      f"WHERE club_id='{KINGS}' AND user_id='{p}'; END $f$;")
    before_member = member(p)
    q(f"INSERT INTO referrals(referrer_id,referee_id,referral_code_used) VALUES('{AGENT}','{p}','1004114')")
    check('a new referral cannot manufacture a fresh signup notice for an established member',
          not emit(p) and notices(p) == 0 and pushes(p) == 0 and member(p) == before_member)
    for label, function, suffix in [('bonus', 'fn_ca_signup_bonus', ''), ('promo', 'fn_sp_grant_promo_signup_chips', ',NULL')]:
        p = player('notification-' + label, AGENT, verified=True, born=SIGNED_UP_IN_THE_OFFER)
        q(f"SELECT {function}('{p}'{suffix})")
        check(label + ' membership door also records the notification', notices(p) == 1 and pushes(p) == 1)

    print('-- admission, abuse blocks and unrelated members remain unchanged')
    p = player('notification-only-claimed')
    claim(p, 'AGENTAA')
    check('claiming an invitation without membership emits no joined notice',
          invite(p) == 'signed_up' and q(f"SELECT count(*) FROM club_members WHERE user_id='{p}'") == '0'
          and not emit(p) and notices(p) == 0 and pushes(p) == 0)
    p = player('notification-requested', AGENT)
    join(p, club='77777')
    before_member = member(p, PRIVATE)
    emit(p, PRIVATE)
    check('notification of a pending join cannot approve or move the player',
          before_member['status'] == 'pending' and member(p, PRIVATE) == before_member
          and notices(p) == 1 and pushes(p) == 1
          and q(f"SELECT title FROM notifications WHERE data->>'referee_id'='{p}'") == 'Your Invite Requested To Join')
    p = player('notification-blocked')
    claim(p, 'AGENTAA', device="'dev-agent'"); join(p); emit(p)
    check('a blocked invitation never emits a joined notice', invite(p) == 'blocked' and notices(p) == 0 and pushes(p) == 0)
    p = player('notification-no-evidence')
    join(p)
    check('owner fallback alone is not an invitation or a notification', not emit(p) and notices(p) == 0 and pushes(p) == 0)
    p = player('notification-not-member')
    q(f"INSERT INTO club_invite_attributions(code,club_id,inviter_id,user_id,status,joined_at) VALUES('AGENTAA','{KINGS}','{AGENT}','{p}','joined',now())")
    check('an attribution without membership cannot invent a joined notification', not emit(p) and notices(p) == 0 and pushes(p) == 0)
    p = player('notification-forged-recipient')
    join(p)
    q(f"INSERT INTO club_invite_attributions(code,club_id,inviter_id,user_id,status,joined_at) VALUES('AGENTAA','{KINGS}','{AGENT}','{p}','joined',now())")
    q(f"SELECT fn_club_invite_notify('{AGENT2}','club_invite_joined','Forged','Forged','/forged',"
      f"jsonb_build_object('club_id','{KINGS}','referee_id','{p}'))")
    check('a legacy notifier caller cannot forge the invitation recipient', notices(p) == 0 and pushes(p) == 0)
    emit(p)
    check('canonical recorded evidence chooses the actual inviter after a refused forgery',
          notices(p) == 1 and pushes(p) == 1
          and notification_receipt(p)['recipient_user_id'] == AGENT)
    retired_before = q('SELECT count(*) FROM notifications')
    q(f"SELECT fn_club_invite_notify('{AGENT}','club_invite_signup','x','x','/x','{{}}'); "
      f"SELECT fn_club_invite_notify('{AGENT}','club_invite_verified','x','x','/x','{{}}');")
    check('signup and verification still produce no duplicate notices', q('SELECT count(*) FROM notifications') == retired_before)

    print('-- simultaneous delivery uses one durable event identity')
    p = player('notification-concurrent')
    join(p)
    q(f"INSERT INTO club_invite_attributions(code,club_id,inviter_id,user_id,status,joined_at) VALUES('AGENTAA','{KINGS}','{AGENT}','{p}','joined',now())")
    process = subprocess.Popen(PSQL, stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, text=True, env=env)
    process.stdin.write(f"BEGIN; SELECT fn_club_invite_emit_joined('{KINGS}','{p}'); SELECT pg_sleep(1.5); COMMIT;")
    process.stdin.close(); time.sleep(0.6)
    emitted = emit(p)
    if process.wait(30) != 0:
        raise RuntimeError(process.stderr.read())
    check('concurrent delivery requests commit one receipt, one notice and one push',
          bool(emitted) and notification_receipt(p)['notification_id'] == emitted and notices(p) == 1 and pushes(p) == 1)

    print('-- failed original intents remain visible and recover exactly once')
    for mode in ('raised', 'suppressed'):
        p = player('notification-receipt-' + mode, AGENT)
        request = uid(30000 + _next[0])
        fault = ("RAISE EXCEPTION 'injected receipt refusal' USING ERRCODE='P0001';"
                 if mode == 'raised' else 'RETURN NULL;')
        q(f"CREATE FUNCTION test_fail_invite_receipt() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN "
          f"IF NEW.member_user_id='{p}'::uuid THEN {fault} END IF; RETURN NEW; END $f$; "
          "CREATE TRIGGER zz_test_fail_invite_receipt BEFORE INSERT ON smarter_private.club_invite_join_notifications "
          "FOR EACH ROW EXECUTE FUNCTION test_fail_invite_receipt();")
        refused = False
        failure = ''
        try:
            result = join(p, request_id=request)
            refused = result.get('success') is False
        except RuntimeError as error:
            failure = str(error)
            expected_error = ('injected receipt refusal' if mode == 'raised'
                              else 'club_invite_join_notification_intent_not_stored')
            refused = expected_error in failure
        check(mode + ' receipt failure cannot report a successful original join',
              refused and not notification_receipt(p)
              and q(f"SELECT count(*) FROM club_members WHERE club_id='{KINGS}' AND user_id='{p}'") == '0'
              and q(f"SELECT count(*) FROM club_join_idempotency WHERE user_id='{p}' AND request_id='{request}' AND result->'success'='true'::jsonb") == '0'
              and notices(p) == 0 and pushes(p) == 0, failure)
        q("DROP TRIGGER zz_test_fail_invite_receipt ON smarter_private.club_invite_join_notifications; "
          "DROP FUNCTION test_fail_invite_receipt();")
        result = join(p, request_id=request)
        join(p, request_id=request)
        check(mode + ' receipt refusal leaves the same original request safe to retry',
              result['success'] and notification_receipt(p)['state'] == 'queued'
              and notices(p) == 1 and pushes(p) == 1)
    for surface in ('notification', 'push', 'notification-suppressed', 'push-suppressed', 'receipt-queued-suppressed'):
        p = player('notification-fail-' + surface, AGENT)
        request = uid(20000 + _next[0])
        is_push = surface.startswith('push')
        is_receipt = surface.startswith('receipt')
        predicate = (f"NEW.member_user_id='{p}'::uuid AND NEW.state='queued'" if is_receipt
                     else f"EXISTS(SELECT 1 FROM notifications n WHERE n.id=NEW.related_entity_id AND n.actor_id='{p}')" if is_push
                     else f"NEW.actor_id='{p}'::uuid")
        table = ('smarter_private.club_invite_join_notifications' if is_receipt
                 else 'push_outbox' if is_push else 'notifications')
        operation = 'UPDATE' if is_receipt else 'INSERT'
        fault = 'RETURN NULL;' if surface.endswith('-suppressed') else (
            f"RAISE EXCEPTION 'injected {surface} refusal' USING ERRCODE='P0001';")
        q(f"CREATE FUNCTION test_fail_invite_delivery() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN "
          f"IF {predicate} THEN {fault} END IF; RETURN NEW; END $f$; "
          f"CREATE TRIGGER zz_test_fail_invite_delivery BEFORE {operation} ON {table} FOR EACH ROW EXECUTE FUNCTION test_fail_invite_delivery();")
        alert_before = int(q('SELECT count(*) FROM operational_alert_events'))
        result = join(p, request_id=request)
        failed = notification_receipt(p)
        alert_key = 'club-invite-joined:' + failed['notification_id']
        failed_alert = json.loads(q(f"SELECT to_jsonb(e) FROM operational_alert_events e WHERE source='club-invite-notifications' AND event_key='{alert_key}'"))
        before_member = member(p)
        check(surface + ' failure retains the real join and a visible failed receipt',
              result['success'] and failed and failed['state'] == 'failed'
              and failed['last_error'] and failed['last_sqlstate']
              and notices(p) == 0 and pushes(p) == 0)
        check(surface + ' failure records an operational alert', int(q('SELECT count(*) FROM operational_alert_events')) > alert_before)
        q(f"DROP TRIGGER zz_test_fail_invite_delivery ON {table}; DROP FUNCTION test_fail_invite_delivery();")
        result = join(p, request_id=request)
        recovered = notification_receipt(p)
        check(surface + ' recovery uses the original request and event without repeating the join',
              result['success'] and recovered['state'] == 'queued'
              and recovered['notification_id'] == failed['notification_id']
              and recovered['attempts'] > failed['attempts']
              and member(p) == before_member and notices(p) == 1 and pushes(p) == 1)
        resolved_alert = json.loads(q(f"SELECT to_jsonb(e) FROM operational_alert_events e WHERE source='club-invite-notifications' AND event_key='{alert_key}'"))
        check(surface + ' recovery resolves its original alert without erasing the failure evidence',
              resolved_alert['id'] == failed_alert['id'] and resolved_alert['status'] == 'resolved'
              and resolved_alert['payload']['error'] == failed_alert['payload']['error']
              and q(f"SELECT count(*) FROM operational_alert_events WHERE source='club-invite-notifications' "
                    f"AND payload->>'notification_id'='{failed['notification_id']}' AND status='firing'") == '0')
        join(p, request_id=request); emit(p)
        check(surface + ' recovered event stays exactly once on further retries', notices(p) == 1 and pushes(p) == 1)

    print('-- a generic notification burst cannot erase a signup event')
    q("UPDATE push_outbox SET status='sent',sent_at=now() WHERE status='pending'")
    q(f"INSERT INTO push_outbox(recipient_user_id,title,body,event,status) SELECT '{AGENT}','Fixture Pending','Fixture Pending','fixture','pending' FROM generate_series(1,20)")
    p = player('notification-at-burst-cap', AGENT)
    join(p)
    check('signup notification retains one durable intent beyond the generic cap',
          notification_receipt(p)['state'] == 'queued' and notices(p) == 1 and pushes(p) == 1)
    q(f"INSERT INTO notifications(user_id,type,title,message) VALUES('{AGENT}','system','Fixture Generic At Cap','Fixture Generic At Cap')")
    check('the existing generic burst cap still applies to other notifications',
          q("SELECT count(*) FROM push_outbox WHERE title='Fixture Generic At Cap'") == '0')
    check('each joined notice and its outbox keep matching recipient, actor, URL and event', q(
        "SELECT count(*) FROM smarter_private.club_invite_join_notifications r "
        "LEFT JOIN notifications n ON n.id=r.notification_id LEFT JOIN push_outbox o ON o.related_entity_id=n.id "
        "WHERE r.state='queued' AND (n.id IS NULL OR o.id IS NULL OR n.user_id IS DISTINCT FROM r.recipient_user_id "
        "OR n.actor_id IS DISTINCT FROM r.member_user_id OR o.recipient_user_id IS DISTINCT FROM n.user_id "
        "OR o.event IS DISTINCT FROM 'club_invite_joined' OR o.url IS DISTINCT FROM n.action_url)") == '0')

    print('-- retained receipts cannot replay a historical join after delivery rows expire')
    p = player('notification-old-attribution')
    join(p)
    q(f"UPDATE club_members SET created_at=now()-interval '90 days',joined_at=now()-interval '90 days' WHERE user_id='{p}'; "
      f"INSERT INTO club_invite_attributions(code,club_id,inviter_id,user_id,status,claimed_at,joined_at) "
      f"VALUES('AGENTAA','{KINGS}','{AGENT}','{p}','joined',now()-interval '90 days',now()-interval '90 days')")
    check('old joined attribution without a receipt cannot invent a new historical delivery',
          not emit(p) and not notification_receipt(p) and notices(p) == 0 and pushes(p) == 0)
    p = player('notification-retained-receipt')
    claim(p, 'AGENTAA'); join(p)
    retained_id = notification_receipt(p)['notification_id']
    q(f"UPDATE club_members SET created_at=now()-interval '90 days',joined_at=now()-interval '90 days' WHERE user_id='{p}'; "
      f"UPDATE club_invite_attributions SET claimed_at=now()-interval '90 days',joined_at=now()-interval '90 days' WHERE user_id='{p}'; "
      f"DELETE FROM push_outbox WHERE related_entity_id='{retained_id}'; "
      f"DELETE FROM notifications WHERE id='{retained_id}'")
    check('an old retained receipt returns the same identity without recreating expired delivery rows',
          emit(p) == retained_id and notification_receipt(p)['state'] == 'queued'
          and notices(p) == 0 and pushes(p) == 0)

    print('-- finite historical recovery uses the installed source and changes no membership or award')
    recovery_sql = (ROOT / 'scripts/ops/recover-kingfish-join-notices-20261210.sql').read_text()
    refused = False
    try:
        q(recovery_sql)
    except RuntimeError as error:
        refused = 'club_invite_recovery_requires_verified_installed_source' in str(error)
    check('finite recovery refuses an unrecorded migration installation', refused)
    q("INSERT INTO supabase_migrations.schema_migrations(version,name) "
      "VALUES('20261210191912','club_invite_join_notification_receipts')")
    # Synthetic local recipient with the source's canonical owner identity;
    # there are no production data, subscriptions or provider calls here.
    recovery_owner = '47965354-0e56-43ef-931c-ddaab82af765'
    q(f"INSERT INTO auth.users(id,email) VALUES('{recovery_owner}','historical-recipient@fixture.test'); "
      f"INSERT INTO profiles(id,username,player_number) VALUES('{recovery_owner}','historical-recipient','9000000'); "
      f"INSERT INTO club_invite_links(code,club_id,inviter_id,created_at) VALUES('HSTRCFF','{KINGS}','{recovery_owner}','2026-12-01 00:00:00+00')")

    def historical_candidate(name, *, membership=True, joined_at='2026-12-04 12:01:00+00', fresh=True):
        candidate = player('recovery-' + name)
        if membership:
            join(candidate)
        q(f"UPDATE profiles SET created_at='2026-12-04 12:00:00+00' WHERE id='{candidate}'; "
          f"UPDATE auth.users SET created_at='2026-12-04 12:00:00+00' WHERE id='{candidate}'; "
          f"UPDATE club_members SET created_at='{joined_at}',joined_at='{joined_at}' WHERE user_id='{candidate}'; "
          f"INSERT INTO club_invite_attributions(code,club_id,inviter_id,user_id,status,fresh_signup,claimed_at,joined_at) "
          f"VALUES('HSTRCFF','{KINGS}','{recovery_owner}','{candidate}','joined',{str(fresh).lower()},'2026-12-04 12:00:00+00','{joined_at}')")
        return candidate

    historical = [historical_candidate(str(i)) for i in range(13)]
    refused = False
    try:
        q(recovery_sql)
    except RuntimeError as error:
        refused = 'club_invite_recovery_cohort_grew: 13' in str(error)
    check('finite recovery refuses a cohort larger than its twelve evidenced joins',
          refused and all(notices(p) == 0 and pushes(p) == 0 and not notification_receipt(p) for p in historical))
    blocked_historical = historical.pop()
    q(f"UPDATE club_invite_attributions SET status='blocked',block_reason='fixture-refusal' WHERE user_id='{blocked_historical}'")
    excluded = [blocked_historical,
                historical_candidate('out-of-window', joined_at='2026-12-08 12:01:00+00'),
                historical_candidate('not-fresh', fresh=False),
                historical_candidate('no-membership', membership=False)]
    q(f"INSERT INTO sp_signup_welcome_back_awards(user_id,status,amount,club_id,op_id) "
      f"VALUES('{historical[0]}','awarded',25,'{KINGS}',gen_random_uuid())")
    member_snapshot = q("SELECT jsonb_agg(to_jsonb(m) ORDER BY club_id,user_id) FROM club_members m")
    award_snapshot = q("SELECT jsonb_agg(to_jsonb(a) ORDER BY user_id) FROM sp_signup_welcome_back_awards a")
    q("CREATE FUNCTION test_refuse_historical_push() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN "
      f"IF EXISTS(SELECT 1 FROM notifications n WHERE n.id=NEW.related_entity_id AND n.actor_id='{historical[0]}') "
      "THEN RAISE EXCEPTION 'injected historical push refusal'; END IF; RETURN NEW; END $f$; "
      "CREATE TRIGGER zz_test_refuse_historical_push BEFORE INSERT ON push_outbox FOR EACH ROW EXECUTE FUNCTION test_refuse_historical_push();")
    q(recovery_sql)
    failed_historical = notification_receipt(historical[0])
    check('finite recovery retains a failed original intent while completing other proven events',
          failed_historical['state'] == 'failed' and failed_historical['last_error']
          and notices(historical[0]) == 0 and pushes(historical[0]) == 0
          and all(notices(p) == 1 and pushes(p) == 1 for p in historical[1:]))
    q("DROP TRIGGER zz_test_refuse_historical_push ON push_outbox; DROP FUNCTION test_refuse_historical_push();")
    q(recovery_sql)
    check('an explicit finite retry recovers the same failed event identity',
          notification_receipt(historical[0])['notification_id'] == failed_historical['notification_id']
          and notification_receipt(historical[0])['attempts'] > failed_historical['attempts'])
    check('finite recovery queues each evidenced missing historical notice once',
          all(notices(p) == 1 and pushes(p) == 1 and notification_receipt(p)['state'] == 'queued'
              and q(f"SELECT data->>'recovered' FROM notifications WHERE data->>'referee_id'='{p}'") == 'true'
              for p in historical))
    check('finite recovery excludes blocked, out-of-window, non-signup and absent-membership rows',
          all(notices(p) == 0 and pushes(p) == 0 and not notification_receipt(p) for p in excluded))
    check('finite recovery preserves every membership and financial award field',
          q("SELECT jsonb_agg(to_jsonb(m) ORDER BY club_id,user_id) FROM club_members m") == member_snapshot
          and q("SELECT jsonb_agg(to_jsonb(a) ORDER BY user_id) FROM sp_signup_welcome_back_awards a") == award_snapshot)
    notification_snapshot = q('SELECT count(*) FROM notifications')
    push_snapshot = q('SELECT count(*) FROM push_outbox')
    q(recovery_sql)
    check('a repeated finite recovery is a no-op on already queued historical events',
          q('SELECT count(*) FROM notifications') == notification_snapshot
          and q('SELECT count(*) FROM push_outbox') == push_snapshot)


    # ISOLATED BLOCK (lane L2, 2026-12-11): a failed join notice reaches the
    # Production Alerts intake AND its reader. The reader's own installed
    # intake objects are loaded verbatim from their migrations: the destination
    # stamp (a00), the native delivery outbox and its AFTER INSERT signal, and
    # the service-only read the native reader calls for each wake id.
    print('-- a failed join notice reaches the Production Alerts reader')
    FLEET = '01a09b86-5ba8-7290-8657-1041f13dd3ca'
    def statement(file, opener, terminator):
        source = (MIG / file).read_text()
        start = source.index(opener)
        return source[start:source.index(terminator, start) + len(terminator)]
    native = '20261027175950_native_alert_event_delivery.sql'
    stamp = '20261109184743_operational_alert_events_always_carry_a_destination.sql'
    q(statement(stamp, 'CREATE OR REPLACE FUNCTION public.fn_operational_alert_stamp_destination()', '$fn$;'))
    q(statement(stamp, 'CREATE TRIGGER a00_operational_alert_stamp_destination', 'fn_operational_alert_stamp_destination();'))
    q(statement(native, 'CREATE TABLE smarter_private.ca_native_alert_deliveries', '\n);'))
    q(statement(native, 'CREATE FUNCTION smarter_private.ca_native_alert_signal()', 'END $$;'))
    q(statement(native, 'CREATE TRIGGER ca_native_alert_committed', 'smarter_private.ca_native_alert_signal();'))
    q(statement(native, 'CREATE FUNCTION public.fn_ca_read_native_alert(', '\n$$;'))
    classify_when = statement('20261031191120_mirror_alert_receipts_and_resolved_twins_are_informational.sql',
                              'CREATE OR REPLACE TRIGGER a0_operational_alert_mirror_classify', 'EXECUTE FUNCTION')
    check('the mirror classifier never re-labels a join notice alert away from the fleet',
          'club-invite-notifications' not in classify_when and "NEW.source IN (" in classify_when)
    p = player('notification-fail-reader', AGENT)
    request = uid(29999)
    q(f"CREATE FUNCTION test_fail_reader_notice() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN "
      f"IF NEW.actor_id='{p}'::uuid THEN RAISE EXCEPTION 'injected reader-path refusal' USING ERRCODE='P0001'; END IF; "
      f"RETURN NEW; END $f$; CREATE TRIGGER zz_test_fail_reader_notice BEFORE INSERT ON notifications "
      f"FOR EACH ROW EXECUTE FUNCTION test_fail_reader_notice();")
    result = join(p, request_id=request)
    failed = notification_receipt(p)
    key = 'club-invite-joined:' + failed['notification_id']
    alert = json.loads(q(f"SELECT to_jsonb(e) FROM operational_alert_events e WHERE source='club-invite-notifications' AND event_key='{key}'"))
    wake = q(f"SELECT wake_id FROM smarter_private.ca_native_alert_deliveries WHERE inbox_event_id={alert['id']} AND read_at IS NULL")
    read = json.loads(q(f"SELECT public.fn_ca_read_native_alert('{wake}')")) if wake else {}
    check('a failed join notice lands in the intake as a new firing alert addressed to the fleet',
          result['success'] and failed['state'] == 'failed'
          and alert['status'] == 'firing' and alert['investigation_status'] == 'new'
          and alert['alertname'] == 'ClubInviteJoinNotificationFailed'
          and alert['payload']['target_task_id'] == FLEET
          and alert['payload']['notification_id'] == failed['notification_id'])
    check('the committed alert has a pending native delivery the reader can read in full',
          bool(wake) and read.get('inbox', {}).get('id') == alert['id']
          and read['inbox']['alertname'] == 'ClubInviteJoinNotificationFailed'
          and read['inbox']['payload']['member_user_id'] == p
          and read['inbox']['payload']['error'] == failed['last_error'][:1000])
    q("DROP TRIGGER zz_test_fail_reader_notice ON notifications; DROP FUNCTION test_fail_reader_notice();")
    join(p, request_id=request)
    resolved = json.loads(q(f"SELECT to_jsonb(e) FROM operational_alert_events e WHERE id={alert['id']}"))
    check('recovery resolves that same alert row the reader holds, once',
          notification_receipt(p)['state'] == 'queued' and resolved['status'] == 'resolved'
          and q(f"SELECT count(*) FROM smarter_private.ca_native_alert_deliveries WHERE inbox_event_id={alert['id']}") == '1')
    q("DROP TRIGGER ca_native_alert_committed ON operational_alert_events; "
      "DROP TRIGGER a00_operational_alert_stamp_destination ON operational_alert_events;")

    print('-- Dec 11: the agent and super agent responsible for the new member are told once each')
    SUBAG, PLAYERX, SUBAG2 = uid(6), uid(7), uid(8)
    q(f"INSERT INTO profiles(id,username,player_number,created_at) VALUES ('{SUBAG}','subagent','1004117',now()-interval '1 year'),"
      f"('{PLAYERX}','playerx','1004118',now()-interval '1 year'),('{SUBAG2}','subagent2','1004119',now()-interval '1 year'); "
      f"INSERT INTO auth.users(id,email) VALUES ('{SUBAG}','subagent@fixture.test'),('{PLAYERX}','playerx@fixture.test'),('{SUBAG2}','subagent2@fixture.test'); "
      f"INSERT INTO club_members(club_id,user_id,role,status,agent_id,created_at) SELECT c,u::uuid,r,'active',a::uuid,now()-interval '1 year' "
      f"FROM (VALUES ('{KINGS}'::uuid),('{PRIVATE}'::uuid)) k(c), (VALUES ('{SUBAG}','agent','{AGENT}'),('{PLAYERX}','player','{SUBAG}'),('{SUBAG2}','agent','{AGENT2}')) m(u,r,a); "
      f"INSERT INTO agents(user_id,club_id,status) SELECT u::uuid,c,'active' FROM (VALUES ('{KINGS}'::uuid),('{PRIVATE}'::uuid)) k(c), (VALUES ('{SUBAG}'),('{SUBAG2}')) m(u); "
      f"INSERT INTO club_invite_links(code,club_id,inviter_id,created_at) VALUES ('SUBAGTT','{KINGS}','{SUBAG}',now()-interval '20 days'),"
      f"('PLYRXUU','{KINGS}','{PLAYERX}',now()-interval '20 days'),('PLYRXPV','{PRIVATE}','{PLAYERX}',now()-interval '20 days')")

    def roles(u, club=KINGS):
        return sorted((r['role'], r['recipient'], r['state']) for r in upline_receipts(u, club))

    for order in ('claim-first', 'join-first'):
        p = player('upline-player-invite-' + order)
        request = uid(40000 + _next[0])
        if order == 'claim-first':
            claim(p, 'PLYRXUU'); join(p, request_id=request)
        else:
            join(p, request_id=request); claim(p, 'PLYRXUU')
        check('a player invite places the member under the inviter\'s agent (' + order + ')',
              member(p)['agent_id'] == SUBAG and member(p)['invited_by'] == PLAYERX)
        check('inviter, agent and super agent each get exactly one notice and push (' + order + ')',
              notices(p) == 1 and pushes(p) == 1 and notification_receipt(p)['recipient_user_id'] == PLAYERX
              and upline_notices(p, SUBAG, 'agent') == 1 and upline_notices(p, AGENT, 'super_agent') == 1
              and all_join_notices(p) == 3
              and roles(p) == sorted([('agent', SUBAG, 'queued'), ('super_agent', AGENT, 'queued')]))
        check('each upline notice has its own stable identity (' + order + ')', all(
            r['notification_id'] == q(f"SELECT md5('club-invite-joined:{KINGS}:{p}:{r['recipient']}')::uuid")
            for r in upline_receipts(p)))
        before = (q('SELECT count(*) FROM notifications'), q('SELECT count(*) FROM push_outbox'))
        join(p, request_id=request); emit(p); claim(p, 'PLYRXUU')
        check('replays, cached retries and later claims send nothing again (' + order + ')',
              (q('SELECT count(*) FROM notifications'), q('SELECT count(*) FROM push_outbox')) == before)
        upline_titles = q(f"SELECT string_agg(DISTINCT title, '|') FROM notifications WHERE data->>'referee_id'='{p}' AND data->>'recipient_role'<>'inviter'")
        check('the upline notice names the downline join and its inviter (' + order + ')',
              upline_titles == 'A Player In Your Downline Joined The Club'
              and q(f"SELECT count(*) FROM notifications WHERE data->>'referee_id'='{p}' AND data->>'recipient_role'<>'inviter' "
                    f"AND message LIKE '%From playerx''s Invite.' AND data->>'inviter_id'='{PLAYERX}'") == '2')
        before = (q('SELECT count(*) FROM notifications'), q('SELECT count(*) FROM push_outbox'))
        q(f"UPDATE club_members SET agent_id='{SUBAG2}' WHERE club_id='{KINGS}' AND user_id='{p}'")
        join(p, request_id=request); emit(p)
        check('a later reassignment never tells the new upline about an old join (' + order + ')',
              (q('SELECT count(*) FROM notifications'), q('SELECT count(*) FROM push_outbox')) == before
              and upline_notices(p, SUBAG2) == 0)

    p = player('upline-agent-invite')
    claim(p, 'SUBAGTT'); join(p)
    check('an agent who invites gets one inviter notice, never a second agent notice; the super agent is told',
          member(p)['agent_id'] == SUBAG and notices(p) == 1
          and upline_notices(p, SUBAG) == 0 and upline_notices(p, AGENT, 'super_agent') == 1
          and all_join_notices(p) == 2 and roles(p) == [('super_agent', AGENT, 'queued')])
    p = player('upline-under-owner-agent')
    claim(p, 'AGENTAA'); join(p)
    check('the club owner is the top of the tree and never an upline notice',
          member(p)['agent_id'] == AGENT and notices(p) == 1 and all_join_notices(p) == 1 and roles(p) == []
          and q(f"SELECT count(*) FROM notifications WHERE user_id='{OWNER}' AND data->>'referee_id'='{p}'") == '0')
    p = player('upline-friend-invite')
    claim(p, 'FRNDCCC'); join(p)
    check("a friend's invite tells the friend and the friend's agent once each",
          notices(p) == 1 and upline_notices(p, AGENT, 'agent') == 1 and all_join_notices(p) == 2)
    p = player('upline-no-invite')
    join(p)
    check('a join with no recorded invitation tells no upline either', all_join_notices(p) == 0 and roles(p) == [])
    p = player('upline-blocked')
    claim(p, 'PLYRXUU', device="'dev-agent'")
    q(f"UPDATE club_invite_attributions SET status='blocked',block_reason='fixture' WHERE user_id='{p}'")
    join(p)
    check('a blocked invitation tells nobody', all_join_notices(p) == 0 and roles(p) == [])

    q(f"UPDATE agents SET status='suspended' WHERE user_id='{SUBAG}' AND club_id='{KINGS}'")
    p = player('upline-suspended-agent')
    claim(p, 'PLYRXUU'); join(p)
    check('a suspended agent is not told; the super agent above still is',
          notices(p) == 1 and upline_notices(p, SUBAG) == 0 and upline_notices(p, AGENT, 'super_agent') == 1)
    q(f"UPDATE agents SET status='active' WHERE user_id='{SUBAG}' AND club_id='{KINGS}'")

    p = player('upline-requested', PLAYERX)
    join(p, club='77777')
    check('a pending request tells the upline it was requested, without admitting the player',
          member(p, PRIVATE)['status'] == 'pending' and member(p, PRIVATE)['agent_id'] == SUBAG
          and upline_notices(p, SUBAG, 'agent') == 1
          and upline_notices(p, AGENT, 'super_agent') == 1
          and q(f"SELECT string_agg(DISTINCT title,'|') FROM notifications WHERE data->>'referee_id'='{p}' AND data->>'recipient_role'<>'inviter'")
          == 'A Player In Your Downline Requested To Join')

    p = player('upline-delivery-failure')
    request = uid(50000 + _next[0])
    q(f"CREATE FUNCTION test_fail_upline() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN "
      f"IF NEW.actor_id='{p}'::uuid AND NEW.user_id='{SUBAG}'::uuid THEN RAISE EXCEPTION 'injected upline refusal'; END IF; RETURN NEW; END $f$; "
      "CREATE TRIGGER zz_test_fail_upline BEFORE INSERT ON notifications FOR EACH ROW EXECUTE FUNCTION test_fail_upline();")
    claim(p, 'PLYRXUU')
    result = join(p, request_id=request)
    failed = {r['recipient']: r for r in upline_receipts(p)}
    alert = q(f"SELECT status FROM operational_alert_events WHERE source='club-invite-notifications' "
              f"AND event_key='club-invite-joined:{failed[SUBAG]['notification_id']}'")
    check('an upline delivery failure keeps the join, the inviter and the other upline, and is visible',
          result['success'] and notices(p) == 1 and notification_receipt(p)['state'] == 'queued'
          and failed[SUBAG]['state'] == 'failed' and failed[AGENT]['state'] == 'queued'
          and upline_notices(p, SUBAG) == 0 and upline_notices(p, AGENT) == 1 and alert == 'firing')
    q("DROP TRIGGER zz_test_fail_upline ON notifications; DROP FUNCTION test_fail_upline();")
    join(p, request_id=request)
    recovered = {r['recipient']: r for r in upline_receipts(p)}
    check('the original request retries the failed upline receipt with the same identity and resolves its alert',
          recovered[SUBAG]['state'] == 'queued' and recovered[SUBAG]['role'] == 'agent'
          and recovered[SUBAG]['notification_id'] == failed[SUBAG]['notification_id']
          and recovered[SUBAG]['attempts'] > failed[SUBAG]['attempts']
          and upline_notices(p, SUBAG, 'agent') == 1 and upline_notices(p, AGENT) == 1 and notices(p) == 1
          and q(f"SELECT status FROM operational_alert_events WHERE source='club-invite-notifications' "
                f"AND event_key='club-invite-joined:{failed[SUBAG]['notification_id']}'") == 'resolved')
    join(p, request_id=request); emit(p)
    check('the recovered upline event stays exactly once', upline_notices(p, SUBAG) == 1 and all_join_notices(p) == 3)

    p = player('upline-concurrent')
    claim(p, 'PLYRXUU')
    process = subprocess.Popen(PSQL, stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, text=True, env=env)
    process.stdin.write(f"SET request.jwt.claim.sub='{p}'; BEGIN; SELECT fn_join_club_atomic('25450',gen_random_uuid(),NULL); SELECT pg_sleep(1.5); COMMIT;")
    process.stdin.close(); time.sleep(0.6)
    emit(p)
    if process.wait(30) != 0:
        raise RuntimeError(process.stderr.read())
    emit(p)
    check('a concurrent emit during the join still yields one notice per recipient', all_join_notices(p) == 3)

    check('every upline receipt and notice agree on recipient, role, actor, URL and push event', q(
        "SELECT count(*) FROM smarter_private.club_invite_join_notifications r "
        "LEFT JOIN notifications n ON n.id=r.notification_id LEFT JOIN push_outbox o ON o.related_entity_id=n.id "
        "WHERE r.state='queued' AND r.recipient_role<>'inviter' AND (n.id IS NULL OR o.id IS NULL "
        "OR n.user_id IS DISTINCT FROM r.recipient_user_id OR n.data->>'recipient_role' IS DISTINCT FROM r.recipient_role "
        "OR n.actor_id IS DISTINCT FROM r.member_user_id OR o.recipient_user_id IS DISTINCT FROM n.user_id "
        "OR o.event IS DISTINCT FROM 'club_invite_joined' OR o.url IS DISTINCT FROM n.action_url)") == '0')
    check('nobody is ever their own notice recipient and no receipt names the club owner as an upline', q(
        f"SELECT count(*) FROM smarter_private.club_invite_join_notifications r JOIN clubs c ON c.id=r.club_id "
        f"WHERE r.recipient_user_id=r.member_user_id OR (r.recipient_role<>'inviter' AND r.recipient_user_id=c.owner_id)") == '0')
    check('browser roles cannot run the upline reader or the per-recipient deliverer', q(
        "SELECT has_function_privilege('authenticated','smarter_private.club_invite_join_upline_recipients(uuid,uuid,uuid)','EXECUTE') "
        "OR has_function_privilege('anon','smarter_private.club_invite_join_deliver(uuid,uuid,uuid,text,uuid)','EXECUTE') "
        "OR has_function_privilege('authenticated','smarter_private.club_invite_join_deliver(uuid,uuid,uuid,text,uuid)','EXECUTE')") == 'f')

    print('-- Dec 11 finite recovery of every missing inviter notice since Dec 3')
    # Move every membership this harness made out of the recovery window so
    # the cohort is exactly the rows built below. Test database only.
    q("UPDATE club_members SET created_at='2025-01-01' WHERE created_at>='2026-12-03 13:15:35+00'")
    refused = False
    try:
        q(RECOVERY_ALL.read_text())
    except RuntimeError as error:
        refused = 'club_invite_recovery_requires_verified_installed_source' in str(error)
    check('the all-recipient recovery refuses an unrecorded installation', refused)
    q(f"INSERT INTO supabase_migrations.schema_migrations(version,name) VALUES('20261211142400','{UPLINE.stem[15:]}')")

    def aged(name, created, *, attribution=None, placement=None, referral=None, owner_club=False):
        u = player('recover-' + name)
        club = KINGS
        if owner_club:
            club = uid(90000 + _next[0])
            q(f"INSERT INTO clubs(id,club_id,slug,name,owner_id) VALUES('{club}',{90000 + _next[0]},'own{_next[0]}','Own Club','{u}'); "
              f"INSERT INTO club_members(club_id,user_id,role,status) VALUES('{club}','{u}','owner','active')")
        else:
            join(u)
        q(f"DELETE FROM push_outbox o USING notifications n WHERE o.related_entity_id=n.id AND n.data->>'referee_id'='{u}'; "
          f"DELETE FROM notifications WHERE data->>'referee_id'='{u}'; "
          f"DELETE FROM smarter_private.club_invite_join_notifications WHERE member_user_id='{u}'; "
          f"DELETE FROM smarter_private.club_referral_placements WHERE user_id='{u}'; "
          f"UPDATE profiles SET created_at='{created}'::timestamptz-interval '1 minute' WHERE id='{u}'; "
          f"UPDATE club_members SET created_at='{created}',joined_at='{created}',invited_by=NULL WHERE user_id='{u}'")
        if attribution:
            q(f"UPDATE club_members SET agent_id='{AGENT}' WHERE club_id='{KINGS}' AND user_id='{u}'; "
              f"INSERT INTO club_invite_attributions(code,club_id,inviter_id,user_id,status,fresh_signup,claimed_at,joined_at) "
              f"VALUES('FRNDCCC','{KINGS}','{attribution}','{u}','joined',true,'{created}','{created}')")
        if referral:
            q(f"INSERT INTO referrals(referrer_id,referee_id,referral_code_used,status,created_at) "
              f"VALUES('{referral}','{u}','1025139','completed','{created}'::timestamptz-interval '1 minute')")
        if placement:
            q(f"INSERT INTO smarter_private.club_referral_placements(club_id,user_id,member_created_at,referrer_id,agent_id) "
              f"SELECT club_id,user_id,created_at,'{placement}',agent_id FROM club_members WHERE club_id='{KINGS}' AND user_id='{u}'")
        return u

    cohort = [aged('friend-' + str(i), f'2026-12-0{4 + i % 4} 15:35:00+00', attribution=FRIEND) for i in range(5)]
    cohort += [aged('placement', '2026-12-10 23:51:47+00', placement=FRIEND, referral=FRIEND),
               aged('placement-2', '2026-12-11 00:38:09+00', placement=FRIEND, referral=FRIEND)]
    own_club = aged('own-club', '2026-12-11 01:47:19+00', referral=AGENT, owner_club=True)
    check('a referred player who creates a club is never an invite join', q(
        f"SELECT count(*) FROM club_members m WHERE m.user_id='{own_club}' "
        f"AND smarter_private.club_invite_join_notification_recipient(m.club_id,m.user_id) IS NOT NULL") == '0')
    noticed = aged('already-noticed', '2026-12-06 12:00:00+00', attribution=FRIEND)
    emit(noticed)
    outside = aged('outside-window', '2026-12-02 12:00:00+00', attribution=FRIEND)
    refused = False
    try:
        q(RECOVERY_ALL.read_text())
    except RuntimeError as error:
        refused = 'club_invite_recovery_cohort_grew: 7' in str(error)
    check('the recovery refuses a cohort larger than its six counted production joins',
          refused and all(all_join_notices(u) == 0 for u in cohort))
    q(f"UPDATE club_invite_attributions SET status='blocked',block_reason='fixture' WHERE user_id='{cohort[0]}'")
    blocked_member = cohort.pop(0)
    member_snapshot = q("SELECT jsonb_agg(to_jsonb(m) ORDER BY club_id,user_id) FROM club_members m")
    placement_snapshot = q("SELECT jsonb_agg(to_jsonb(pl) ORDER BY club_id,user_id) FROM smarter_private.club_referral_placements pl")
    noticed_before = all_join_notices(noticed)
    q(RECOVERY_ALL.read_text())
    check('the recovery queues exactly one delayed inviter notice for each counted join',
          all(notices(u) == 1 and pushes(u) == 1 and notification_receipt(u)['state'] == 'queued'
              and q(f"SELECT data->>'recovered' FROM notifications WHERE data->>'referee_id'='{u}' AND data->>'recipient_role'='inviter'") == 'true'
              for u in cohort))
    check('the recovered referral notices go to the recorded referrer',
          all(notification_receipt(u)['recipient_user_id'] == FRIEND for u in cohort[-2:]))
    check('the recovery never sends a retroactive agent or super agent notice',
          all(upline_notices(u) == 0 and upline_receipts(u) == [] for u in cohort))
    check('the recovery leaves blocked, owner, already noticed and out-of-window rows alone',
          all_join_notices(blocked_member) == 0 and all_join_notices(own_club) == 0
          and all_join_notices(outside) == 0 and all_join_notices(noticed) == noticed_before)
    check('the recovery changes no membership or placement',
          q("SELECT jsonb_agg(to_jsonb(m) ORDER BY club_id,user_id) FROM club_members m") == member_snapshot
          and q("SELECT jsonb_agg(to_jsonb(pl) ORDER BY club_id,user_id) FROM smarter_private.club_referral_placements pl") == placement_snapshot)
    before = (q('SELECT count(*) FROM notifications'), q('SELECT count(*) FROM push_outbox'))
    q(RECOVERY_ALL.read_text())
    for u in cohort:
        emit(u)
    check('a repeated recovery and later emits of those old joins send nothing more',
          (q('SELECT count(*) FROM notifications'), q('SELECT count(*) FROM push_outbox')) == before)

    print('-- Dec 14: the 25 signup chips wait for the paid 1 USD VIP signup')
    q("CREATE FUNCTION fn_ca_mint(text,text,uuid,numeric,text,text,text) RETURNS jsonb LANGUAGE sql "
      "AS $$SELECT jsonb_build_object('ok',true,'amount',$4)$$")
    # 20261218024339 pins the production play-through trigger body; install it first.
    q("ALTER TABLE chip_ledger ADD COLUMN IF NOT EXISTS id uuid DEFAULT gen_random_uuid(), "
      "ADD COLUMN IF NOT EXISTS created_at timestamptz DEFAULT now()")
    q("CREATE TABLE IF NOT EXISTS public.financial_alerts (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), "
      "severity text NOT NULL CHECK (severity IN ('critical','warning','info')), source text NOT NULL, "
      "message text NOT NULL, context jsonb DEFAULT '{}'::jsonb, resolved boolean NOT NULL DEFAULT false, "
      "resolved_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(), resolved_by uuid, resolution text)")
    q(body('20261203051228_bankroll_challenge_25_to_1k_stand_alone_tracker.sql', 'fn_ca_promo_play_through_on_ledger'))
    # 20261218143127 edits the production chip-dumping check; install that body and
    # the evidence tables it reads in place of the stub.
    q("CREATE TABLE collusion_tracking(player_a uuid, player_b uuid, pattern_type text, status text); "
      "CREATE TABLE anti_cheat_flags(player_id uuid, flag_type text, status text); "
      "CREATE TABLE ca_promo_integrity_cases(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), source_user_id uuid, recipient_id uuid); "
      "CREATE TABLE ca_promo_integrity_releases(case_id uuid)")
    dumping_sql = (MIG / '20261206184148_bankroll_challenge_45_day_cap_and_chip_dumping_rules.sql').read_text()
    at = dumping_sql.index('CREATE OR REPLACE FUNCTION smarter_private.bankroll_challenge_has_chip_dumping(')
    q("DROP FUNCTION smarter_private.bankroll_challenge_has_chip_dumping(uuid)")
    q(dumping_sql[at:dumping_sql.index('$dumping$;', at) + len('$dumping$;')])
    # 20261221163822 expands ca_bankroll_challenge_entries target_amount (1000 -> 1500)
    # on paid $1 VIP signup and probes board/status/payout functions.
    q("ALTER TABLE ca_bankroll_challenge_entries "
      "ADD COLUMN IF NOT EXISTS start_amount numeric NOT NULL DEFAULT 25, "
      "ADD COLUMN IF NOT EXISTS target_amount numeric NOT NULL DEFAULT 1000, "
      "ADD COLUMN IF NOT EXISTS bonus_amount numeric NOT NULL DEFAULT 2500, "
      "ADD COLUMN IF NOT EXISTS peak_balance numeric NOT NULL DEFAULT 25, "
      "ADD COLUMN IF NOT EXISTS completed_at timestamptz, "
      "ADD COLUMN IF NOT EXISTS qualifying_ledger_id uuid, "
      "ADD COLUMN IF NOT EXISTS bonus_transaction_id uuid, "
      "ADD COLUMN IF NOT EXISTS last_error text, "
      "ADD COLUMN IF NOT EXISTS updated_at timestamptz DEFAULT now(); "
      "ALTER TABLE ca_signup_bonus_reviews ADD COLUMN IF NOT EXISTS decided_at timestamptz DEFAULT now(); "
      "ALTER TABLE chip_ledger "
      "ADD COLUMN IF NOT EXISTS chain_seq bigint GENERATED BY DEFAULT AS IDENTITY, "
      "ADD COLUMN IF NOT EXISTS club_id uuid, "
      "ADD COLUMN IF NOT EXISTS from_entity_id uuid, "
      "ADD COLUMN IF NOT EXISTS from_label text, "
      "ADD COLUMN IF NOT EXISTS pre_to_balance numeric, "
      "ADD COLUMN IF NOT EXISTS post_to_balance numeric, "
      "ADD COLUMN IF NOT EXISTS status text DEFAULT 'posted', "
      "ADD COLUMN IF NOT EXISTS transaction_id uuid, "
      "ADD COLUMN IF NOT EXISTS notes text; "
      "CREATE TABLE IF NOT EXISTS chip_transactions(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), "
      "club_id uuid, to_user_id uuid, amount numeric NOT NULL, transaction_type text NOT NULL, "
      "metadata jsonb DEFAULT '{}'::jsonb, is_reversed boolean DEFAULT false, clawed_back boolean DEFAULT false, created_at timestamptz DEFAULT now()); "
      "CREATE TABLE IF NOT EXISTS diamond_transactions(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), "
      "user_id uuid, amount integer, transaction_type text, reference_id text, description text, metadata jsonb DEFAULT '{}'::jsonb, created_at timestamptz DEFAULT now()); "
      "CREATE TABLE IF NOT EXISTS club_invite_promo_offers(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), "
      "user_id uuid UNIQUE, club_id uuid, union_id uuid, offer_type text, amount numeric DEFAULT 25, "
      "status text, op_id uuid DEFAULT gen_random_uuid(), transaction_id uuid, claimed_at timestamptz DEFAULT now()); "
      "CREATE TABLE IF NOT EXISTS tables(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), club_id uuid); "
      "CREATE TABLE IF NOT EXISTS table_seats(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), table_id uuid, club_id uuid, user_id uuid, stack numeric DEFAULT 0, joined_at timestamptz DEFAULT now(), left_at timestamptz, terminal_closed_at timestamptz); "
      "CREATE TABLE IF NOT EXISTS tournaments(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), club_id uuid, status text, ended_at timestamptz); "
      "CREATE TABLE IF NOT EXISTS tournament_players(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tournament_id uuid, club_id uuid, user_id uuid, status text, registered_at timestamptz DEFAULT now(), eliminated_at timestamptz, terminal_closed_at timestamptz); "
      "CREATE TABLE IF NOT EXISTS tournament_registrations(user_id uuid, tournament_id uuid, status text); "
      "CREATE TABLE IF NOT EXISTS chip_escrow(entity_id uuid, entity_type text, status text, amount numeric); "
      "CREATE TABLE IF NOT EXISTS union_wallets(union_id uuid PRIMARY KEY, promo_wallet numeric DEFAULT 0); "
      "CREATE TABLE IF NOT EXISTS unions(id uuid PRIMARY KEY, owner_id uuid); "
      "CREATE OR REPLACE FUNCTION smarter_private.bankroll_challenge_earned_diamond(text) RETURNS boolean LANGUAGE sql AS $$SELECT false$$; "
      "CREATE OR REPLACE FUNCTION smarter_private.bankroll_challenge_player_has_stakes(uuid) RETURNS boolean LANGUAGE sql AS $$SELECT false$$; "
      "CREATE OR REPLACE FUNCTION smarter_private.vip_resolve_paid_invoice_alert(text) RETURNS void LANGUAGE sql AS $$SELECT$$; "
      "CREATE OR REPLACE FUNCTION fn_ca_signup_bonus_same_network(uuid) RETURNS boolean LANGUAGE sql AS $$SELECT false$$;")
    for successor in VIP_SIGNUP_SUCCESSORS:
        if successor == '20261221163822_bankroll_challenge_vip_promo_1500_and_bubbaflex.sql':
            # World Hub added reversed_at to vip_signup_promo_awards on the shared DB.
            q("ALTER TABLE public.vip_signup_promo_awards ADD COLUMN IF NOT EXISTS reversed_at timestamptz")
        if successor == '20261222170143_a_routine_promo_record_or_a_horse_pair_is_not_chip_dumping.sql':
            q("ALTER TABLE public.ca_promo_integrity_cases "
              "ADD COLUMN IF NOT EXISTS hand_id uuid, "
              "ADD COLUMN IF NOT EXISTS source_club_id uuid, "
              "ADD COLUMN IF NOT EXISTS club_id uuid, "
              "ADD COLUMN IF NOT EXISTS amount numeric DEFAULT 0, "
              "ADD COLUMN IF NOT EXISTS evidence jsonb DEFAULT '{}'::jsonb; "
              "ALTER TABLE public.collusion_tracking "
              "ADD COLUMN IF NOT EXISTS id uuid DEFAULT gen_random_uuid(), "
              "ADD COLUMN IF NOT EXISTS suspicion_score numeric, "
              "ADD COLUMN IF NOT EXISTS window_start timestamptz, "
              "ADD COLUMN IF NOT EXISTS window_end timestamptz, "
              "ADD COLUMN IF NOT EXISTS notes text, "
              "ADD COLUMN IF NOT EXISTS updated_at timestamptz; "
              "ALTER TABLE public.anti_cheat_flags "
              "ADD COLUMN IF NOT EXISTS id uuid DEFAULT gen_random_uuid(), "
              "ADD COLUMN IF NOT EXISTS reason text, "
              "ADD COLUMN IF NOT EXISTS severity text, "
              "ADD COLUMN IF NOT EXISTS review_notes text, "
              "ADD COLUMN IF NOT EXISTS reviewed_at timestamptz; "
              "CREATE TABLE IF NOT EXISTS public.club_invite_ticket_queue(id uuid PRIMARY KEY, user_id uuid, offer_type text, status text, auto_payout_status text, auto_payout_transaction_id uuid, awarded_at timestamptz)")
        if successor == '20261223203314_december_free_25_signup_chips_plus_vip_25_chips.sql':
            q((ROOT / 'scripts/ci/fixtures/vip-signup-dec23-preimages.sql').read_text())
        if successor == '20261224204212_hand_sent_signup_chips_count_once_and_a_break_never_eats_the.sql':
            # The signup receipt trigger and the send columns as production has them.
            doors = (ROOT / 'tests/fixtures/signup-chips-20261224/before.sql').read_text()
            q("ALTER TABLE public.chip_transactions "
              "ADD COLUMN IF NOT EXISTS from_user_id uuid, ADD COLUMN IF NOT EXISTS to_user_id uuid;"
              + doors[doors.index('CREATE OR REPLACE FUNCTION smarter_private.vip_note_welcome_chips()'):]
              + "CREATE TRIGGER vip_note_welcome_chips AFTER INSERT OR UPDATE OF status ON public.sp_signup_welcome_back_awards "
              "FOR EACH ROW WHEN ((new.status = 'awarded'::text)) EXECUTE FUNCTION smarter_private.vip_note_welcome_chips();")
        if successor == '20261228150743_paid_vip_chips_independent_of_phone_welcome.sql':
            # Include the other pinned catalog bodies from the shared database.
            q("CREATE TABLE IF NOT EXISTS public.ca_signup_promo_verified_phones(user_id uuid PRIMARY KEY, verified_at timestamptz)")
            q("ALTER TABLE public.vip_signup_promo_awards ADD COLUMN IF NOT EXISTS paid_at timestamptz")
            q((ROOT / 'tests/fixtures/signup-chips-20261224/before-extension.sql').read_text())
        if successor == '20261229173000_free_signup_bonus_zero_human_auto_deny.sql':
            q("""
            CREATE SCHEMA IF NOT EXISTS extensions;
            CREATE EXTENSION IF NOT EXISTS pgcrypto SCHEMA extensions;
            ALTER TABLE public.profiles
              ADD COLUMN IF NOT EXISTS full_name text,
              ADD COLUMN IF NOT EXISTS email text,
              ADD COLUMN IF NOT EXISTS player_number integer,
              ADD COLUMN IF NOT EXISTS is_horse boolean DEFAULT false;
            ALTER TABLE auth.users
              ADD COLUMN IF NOT EXISTS raw_user_meta_data jsonb DEFAULT '{}'::jsonb,
              ADD COLUMN IF NOT EXISTS raw_app_meta_data jsonb DEFAULT '{}'::jsonb,
              ADD COLUMN IF NOT EXISTS is_anonymous boolean DEFAULT false;
            CREATE TABLE IF NOT EXISTS public.anti_cheat_device_sightings(
              user_id uuid NOT NULL, device_id text NOT NULL, ip text, first_seen timestamptz DEFAULT now(), last_seen timestamptz DEFAULT now()
            );
            ALTER TABLE public.anti_cheat_device_sightings
              ADD COLUMN IF NOT EXISTS ip text,
              ADD COLUMN IF NOT EXISTS first_seen timestamptz DEFAULT now(),
              ADD COLUMN IF NOT EXISTS last_seen timestamptz DEFAULT now();
            CREATE TABLE IF NOT EXISTS public.anti_cheat_shared_ip_ranges(cidr cidr PRIMARY KEY);
            CREATE TABLE IF NOT EXISTS public.ca_signup_promo_identity_claims(
              identity_kind text NOT NULL, identity_hash text NOT NULL, user_id uuid NOT NULL, operation_id uuid NOT NULL, claimed_at timestamptz DEFAULT now(),
              PRIMARY KEY (identity_kind, identity_hash)
            );
            CREATE TABLE IF NOT EXISTS public.club_invite_promo_offers(
              id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, carrier_type text
            );
            ALTER TABLE public.club_invite_promo_offers
              ADD COLUMN IF NOT EXISTS carrier_type text;
            ALTER TABLE public.ca_signup_bonus_reviews
              ADD COLUMN IF NOT EXISTS reason_at_review text,
              ADD COLUMN IF NOT EXISTS decided_by uuid,
              ADD COLUMN IF NOT EXISTS decided_at timestamptz,
              ADD COLUMN IF NOT EXISTS note text;
            CREATE UNIQUE INDEX IF NOT EXISTS ca_signup_bonus_reviews_user_id_uidx
              ON public.ca_signup_bonus_reviews(user_id);
            CREATE TABLE IF NOT EXISTS public.wheel_midway_prize_claims(
              prize_key text PRIMARY KEY, player_id uuid, club_id uuid, category text, amount numeric, decision jsonb, paid_at timestamptz
            );
            CREATE OR REPLACE FUNCTION public.fn_caller_session_is_live() RETURNS boolean LANGUAGE sql AS $$SELECT true$$;
            CREATE OR REPLACE FUNCTION public.fn_wheel_spin_core(uuid, uuid, text, boolean, uuid) RETURNS jsonb LANGUAGE sql AS $$SELECT '{"ok":false}'::jsonb$$;
            CREATE OR REPLACE FUNCTION public.fn_crash_settle(uuid, boolean) RETURNS jsonb LANGUAGE sql AS $$SELECT '{"ok":false}'::jsonb$$;
            CREATE OR REPLACE FUNCTION public.fn_wheel_plinko_release(uuid, uuid, boolean) RETURNS jsonb LANGUAGE sql AS $$SELECT '{"ok":false}'::jsonb$$;
            CREATE OR REPLACE FUNCTION public.fn_choice_act(uuid, text, integer, integer) RETURNS jsonb LANGUAGE sql AS $$SELECT '{"ok":false}'::jsonb$$;
            CREATE OR REPLACE FUNCTION public.fn_diamond_game_pay_chips(text, uuid, text, uuid, uuid, numeric, text, text, jsonb) RETURNS jsonb LANGUAGE sql AS $$SELECT '{"ok":false}'::jsonb$$;
            CREATE TABLE IF NOT EXISTS public.wheel_pools(host_id uuid PRIMARY KEY, chips_paid numeric DEFAULT 0, welcome_chips_paid numeric DEFAULT 0);
            CREATE TABLE IF NOT EXISTS public.messenger_send_requests(request_id uuid PRIMARY KEY);
            CREATE OR REPLACE FUNCTION public.fn_ca_is_cert_account(uuid) RETURNS boolean LANGUAGE sql AS $$SELECT false$$;
            CREATE OR REPLACE FUNCTION public.fn_ca_is_fixture_account(uuid) RETURNS boolean LANGUAGE sql AS $$SELECT false$$;
            CREATE OR REPLACE FUNCTION smarter_private.daily_v1_uses_program(uuid, date) RETURNS boolean LANGUAGE sql AS $$SELECT false$$;
            CREATE OR REPLACE FUNCTION public.fn_get_or_create_conversation(uuid, uuid) RETURNS jsonb LANGUAGE sql AS $$SELECT jsonb_build_object('conversation_id', gen_random_uuid())$$;
            CREATE OR REPLACE FUNCTION public.fn_send_message_once(uuid, uuid, uuid, text, text, jsonb) RETURNS jsonb LANGUAGE sql AS $$SELECT '{"ok":true}'::jsonb$$;
            """)
        if successor == '20261231234220_facebook_signups_prove_their_email_before_free_chips.sql':
            # It replaces the owed list 20261231183500 left behind; that file is
            # otherwise outside this chain.
            q("CREATE TABLE IF NOT EXISTS smarter_private.sp_real_humans(id uuid PRIMARY KEY); "
              "ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS email_verified boolean; "
              "CREATE TABLE IF NOT EXISTS public.low_chip_notices(user_id uuid, stage text);")
            q(body('20261231183500_owed_signup_chips_excludes_ticket35_and_signup_reliability.sql', 'owed_signup_chips', 'smarter_private'))
        if successor == '20270101154551_the_free_signup_chips_window_has_one_source.sql':
            # It pins seventeen live bodies. This chain wrote the signup doors itself;
            # the boards, messages and reconcilers it never built come from production.
            live = (ROOT / 'tests/fixtures/free-signup-window-20261226/before.sql').read_text()
            q("CREATE TABLE IF NOT EXISTS public.arena_onboarding_deliveries(user_id uuid, kind text, variant text, status text, reason text, message_id uuid, "
              "created_at timestamptz, due_at timestamptz, decided_at timestamptz, attempts integer DEFAULT 0); "
              "CREATE TABLE IF NOT EXISTS public.arena_onboarding_preferences(user_id uuid, reminders_enabled boolean, timezone text); "
              "ALTER TABLE public.notification_preferences ADD COLUMN IF NOT EXISTS mute_all boolean, ADD COLUMN IF NOT EXISTS social_alerts boolean, "
              "ADD COLUMN IF NOT EXISTS marketing_enabled boolean, ADD COLUMN IF NOT EXISTS push_enabled boolean, ADD COLUMN IF NOT EXISTS quiet_hours_tz text, "
              "ADD COLUMN IF NOT EXISTS quiet_hours_start integer, ADD COLUMN IF NOT EXISTS quiet_hours_end integer; "
              "ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS display_name text, ADD COLUMN IF NOT EXISTS alias text, ADD COLUMN IF NOT EXISTS last_seen timestamptz; "
              "ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS deleted_at timestamptz, ADD COLUMN IF NOT EXISTS banned_until timestamptz, ADD COLUMN IF NOT EXISTS last_sign_in_at timestamptz;")
            pins_now = dict(re.findall(r'^-- @replaces-md5: ([\w.]+)\(.*\)=([0-9a-f]{32})$', (MIG / successor).read_text(), re.M))
            for text, name in re.findall(r'(CREATE OR REPLACE FUNCTION ([\w.]+)\(.*?\n\$function\$;)', live, re.S):
                installed = q(f"SELECT md5(pg_get_functiondef(to_regproc('{name}')))")
                # A pinned body is production's; any other is only added where missing.
                if installed != pins_now.get(name, installed or 'missing'):
                    q('SET check_function_bodies = off;' + text)
        q((MIG / successor).read_text())

    def awarded(u):
        return q(f"SELECT count(*) FROM sp_signup_welcome_back_awards WHERE user_id='{u}' AND status='awarded'")

    gated = {}
    for label, function, suffix in [('bonus', 'fn_ca_signup_bonus', ''), ('promo', 'fn_sp_grant_promo_signup_chips', ',NULL')]:
        p = player('vip-gate-' + label, AGENT, verified=True)
        # Pre-window signup (before Dec 23 2026 06:00 UTC) still requires 1 USD VIP.
        q(f"UPDATE profiles SET created_at='2026-12-20 12:00:00+00' WHERE id='{p}'")
        res = json.loads(q(f"SELECT {function}('{p}'{suffix})"))
        check('a verified phone alone is refused the ' + label + ' chips until the 1 USD VIP signup',
              res.get('status') == 'vip_signup_required' and not res.get('success') and awarded(p) == '0', res)
        check('the ' + label + ' door still places the phone-only player and tells the inviter once',
              member(p)['status'] == 'active' and notices(p) == 1 and pushes(p) == 1)
        gated[label] = p
    # Dec 23-31 2026 window: phone-verified signup receives 25 free chips without VIP
    # automatically on first Club Arena device sighting (zz_signup_bonus_on_device_sighting),
    # and another 25 chips if they also purchase 1 USD VIP.
    dec_p = player('dec-free-plus-vip', AGENT, verified=True)
    q(f"UPDATE profiles SET created_at='2026-12-23 18:00:00+00' WHERE id='{dec_p}'")
    q(f"INSERT INTO public.anti_cheat_device_sightings(user_id, device_id, ip) VALUES ('{dec_p}', '11111111-1111-4111-8111-111111111111', '203.0.113.10')")
    check('a Dec 23-31 phone-verified signup receives 25 free chips automatically on first device sighting',
          awarded(dec_p) == '1', awarded(dec_p))
    dec_free = json.loads(q(f"SELECT fn_ca_signup_bonus('{dec_p}')"))
    check('a second call after automatic device-sighting grant replays as already_claimed',
          not dec_free.get('success') and dec_free.get('status') == 'already_claimed' and awarded(dec_p) == '1', dec_free)
    # Multi-account alt sharing the same device is automatically denied on device sighting with zero human review.
    dec_alt = player('dec-free-alt-device', AGENT, verified=True)
    q(f"UPDATE profiles SET created_at='2026-12-23 19:00:00+00' WHERE id='{dec_alt}'")
    q(f"INSERT INTO public.anti_cheat_device_sightings(user_id, device_id, ip) VALUES ('{dec_alt}', '11111111-1111-4111-8111-111111111111', '203.0.113.99')")
    alt_reason = q(f"SELECT reason_code FROM smarter_private.ca_bonus_auto_denials WHERE user_id='{dec_alt}' LIMIT 1")
    dec_alt_res = json.loads(q(f"SELECT fn_ca_signup_bonus('{dec_alt}')"))
    check('a Dec 23-31 multi-account alt on the same device is auto-denied on arrival',
          alt_reason == 'same_device_as_existing_account'
          and not dec_alt_res.get('success')
          and dec_alt_res.get('status') == 'review_denied'
          and awarded(dec_alt) == '0', (alt_reason, dec_alt_res))
    # 2026-12-31 (Dan): a Facebook signup that skipped its email proves phone AND email first.
    fb = player('dec-facebook-no-email', AGENT, verified=True)
    q(f"UPDATE profiles SET created_at='2026-12-31 18:00:00+00', email_verified=false WHERE id='{fb}'; "
      f"UPDATE auth.users SET email=NULL, email_confirmed_at=NULL, raw_app_meta_data='{{\"provider\":\"facebook\"}}' WHERE id='{fb}'; "
      f"INSERT INTO public.anti_cheat_device_sightings(user_id, device_id, ip) VALUES ('{fb}', '22222222-2222-4222-8222-222222222222', '203.0.113.20')")
    held = json.loads(q(f"SELECT fn_ca_signup_bonus('{fb}')"))
    check('a Facebook signup with a verified phone and no confirmed email is not paid the free 25',
          not held.get('success') and held.get('status') == 'email_not_verified' and awarded(fb) == '0', held)
    q(f"UPDATE auth.users SET email='fb-proven@x.test', email_confirmed_at=now() WHERE id='{fb}'; "
      f"UPDATE profiles SET email_verified=true WHERE id='{fb}'")
    proven = json.loads(q(f"SELECT fn_ca_signup_bonus('{fb}')"))
    check('the same Facebook signup is paid once its email is confirmed', proven.get('success') and awarded(fb) == '1', proven)
    dec_vip = json.loads(q(f"SELECT fn_sp_vip_signup_promo_award('{dec_p}','sub_decvip1','in_decvip1',100,now())"))
    check('a Dec 23-31 signup who also buys 1 USD VIP receives another 25 chips',
          dec_vip.get('status') == 'qualified' and dec_vip.get('chips_status') == 'granted'
          and float(dec_vip.get('chips', 0)) == 25, dec_vip)
    p = gated['bonus']
    paid = json.loads(q(f"SELECT fn_sp_vip_signup_promo_award('{p}','sub_vipgate1','in_vipgate1',100,now())"))
    check('the paid 1 USD signup mints 500 Diamonds and pays the 25 chips through the same door',
          paid.get('status') == 'qualified' and paid.get('diamonds_status') == 'granted'
          and paid.get('chips_status') == 'granted' and float(paid.get('chips', 0)) == 25 and awarded(p) == '1', paid)
    again = json.loads(q(f"SELECT fn_sp_vip_signup_promo_award('{p}','sub_vipgate1','in_vipgate1',100,now())"))
    claim_again = json.loads(q(f"SELECT fn_sp_vip_signup_promo_claim_chips('{p}')"))
    check('a replayed paid signup pays nothing twice and sends no second join notice',
          again.get('chips_status') == 'granted' and claim_again.get('status') == 'already_granted'
          and awarded(p) == '1' and notices(p) == 1 and pushes(p) == 1, (again, claim_again))
    other = json.loads(q(f"SELECT fn_sp_vip_signup_promo_award('{gated['promo']}','sub_vipgate1','in_vipgate9',100,now())"))
    check('one paid subscription qualifies one account', other.get('status') == 'invoice_already_used', other)
    # Capalot, 2026-12-18: a paying player was refused his chips because an older
    # account shared his verified phone or device. A paid signup always pays.
    newer = player('vip-newer-household', AGENT, verified=True)
    # The old rule's answer for Capalot: an older account on this household's phone/device.
    q("CREATE OR REPLACE FUNCTION fn_ca_signup_bonus_existing_player(uuid) RETURNS text LANGUAGE sql "
      "AS $$SELECT 'older_account_on_this_device'::text$$")
    household = json.loads(q(f"SELECT fn_sp_vip_signup_promo_award('{newer}','sub_vipgate7','in_vipgate7',100,now())"))
    check('a paid signup on a device an older account used still pays its 25 chips',
          household.get('chips_status') == 'granted' and float(household.get('chips', 0)) == 25
          and awarded(newer) == '1', household)
    q("CREATE OR REPLACE FUNCTION fn_ca_signup_bonus_existing_player(uuid) RETURNS text LANGUAGE sql AS $$SELECT NULL::text$$")
    check('a paid signup that pays raises no chips alert',
          q("SELECT count(*) FROM financial_alerts WHERE source='vip_signup_promo_chips'") == '0')
    renewal = json.loads(q(f"SELECT fn_sp_vip_renewal_promo_award('{p}','sub_vipgate1','in_vipgate2',2000,now())"))
    renewal_again = json.loads(q(f"SELECT fn_sp_vip_renewal_promo_award('{p}','sub_vipgate1','in_vipgate2',2000,now())"))
    unpaid = json.loads(q(f"SELECT fn_sp_vip_renewal_promo_award('{p}','sub_vipgate1','in_vipgate3',0,now())"))
    check('a paid renewal pays 20 promo chips once per invoice and an unpaid one pays nothing',
          renewal.get('status') == 'awarded' and float(renewal.get('amount', 0)) == 20
          and renewal_again.get('status') == 'already_awarded' and unpaid.get('status') == 'invalid_request'
          and q("SELECT count(*) FROM vip_renewal_promo_awards WHERE stripe_invoice_id LIKE 'in_vipgate%'") == '1',
          (renewal, renewal_again, unpaid))
    # 2026-12-18: 63 of 272 real players were refused paid rewards because the
    # chip-dumping check counted rows whose other player is a horse.
    horse = player('vip-horse')
    q(f"UPDATE profiles SET is_horse=true WHERE id='{horse}'")
    def renew(u, invoice):
        return json.loads(q(f"SELECT fn_sp_vip_renewal_promo_award('{u}','sub_{invoice}','in_{invoice}',2000,now())"))
    def open_alerts(source):
        return int(q(f"SELECT count(*) FROM financial_alerts WHERE source='{source}' AND NOT resolved"))
    beat, lost = player('vip-beat-a-horse', AGENT, verified=True), player('vip-lost-to-a-horse', AGENT, verified=True)
    q(f"INSERT INTO collusion_tracking VALUES('{horse}','{beat}','CHIP_DUMP','open'),('{lost}','{horse}','CHIP_DUMP','open'); "
      f"INSERT INTO ca_promo_integrity_cases(source_user_id,recipient_id) VALUES('{lost}','{horse}')")
    for label, u in (('beat', beat), ('lost to', lost)):
        paid = json.loads(q(f"SELECT fn_sp_vip_signup_promo_award('{u}','sub_h{u[-4:]}','in_h{u[-4:]}',100,now())"))
        renewed = renew(u, 'hr' + u[-4:])
        check(f'a player who {label} a horse still gets the 25 signup and 20 renewal chips',
              paid.get('chips_status') == 'granted' and renewed.get('status') == 'awarded', (paid, renewed))
    cheat, partner = player('vip-dumper', AGENT, verified=True), player('vip-dump-partner', AGENT, verified=True)
    q(f"INSERT INTO collusion_tracking VALUES('{cheat}','{partner}','CHIP_DUMP','open')")
    for side in (cheat, partner):
        check('chip dumping between two people still disqualifies both',
              q(f"SELECT smarter_private.bankroll_challenge_has_chip_dumping('{side}')") == 't')
    refused = [json.loads(q(f"SELECT fn_sp_vip_signup_promo_award('{cheat}','sub_cheat1','in_cheat1',100,now())")) for _ in range(2)]
    renewals = [renew(cheat, 'cheat2') for _ in range(2)]
    check('a refused paid signup and a refused paid renewal each raise exactly one open alert',
          refused[1].get('chips_status') == 'chip_dumping_disqualified'
          and renewals[1].get('status') == 'chip_dumping_disqualified'
          and open_alerts('vip_signup_promo_chips') == 1 and open_alerts('vip_renewal_promo_chips') == 1,
          (refused, renewals))
    q("UPDATE collusion_tracking SET status='cleared'")
    paid = json.loads(q(f"SELECT fn_sp_vip_signup_promo_award('{cheat}','sub_cheat1','in_cheat1',100,now())"))
    renewed = renew(cheat, 'cheat2')
    check('once the player is cleared the same invoices pay and both alerts close themselves',
          paid.get('chips_status') == 'granted' and renewed.get('status') == 'awarded'
          and open_alerts('vip_signup_promo_chips') == 0 and open_alerts('vip_renewal_promo_chips') == 0,
          (paid, renewed))
    unverified = player('vip-unverified', AGENT)
    q(f"UPDATE profiles SET created_at='2026-12-28 14:00Z' WHERE id='{unverified}'")
    paid_unverified = json.loads(q(f"SELECT fn_sp_vip_signup_promo_award('{unverified}','sub_unver1','in_unver1',100,now())"))
    check('a new paid signup gets both rewards before phone verification without an alert',
          paid_unverified.get('chips_status') == 'granted' and paid_unverified.get('chips') == 25
          and paid_unverified.get('diamonds') == 500 and open_alerts('vip_signup_promo_chips') == 0,
          paid_unverified)
    check('browser roles cannot reach a VIP promo award', q(
        "SELECT has_function_privilege('authenticated','public.fn_sp_vip_signup_promo_award(uuid,text,text,integer,timestamptz)','EXECUTE') "
        "OR has_function_privilege('authenticated','public.fn_sp_vip_renewal_promo_award(uuid,text,text,integer,timestamptz)','EXECUTE') "
        "OR has_function_privilege('authenticated','public.fn_sp_vip_signup_promo_claim_chips(uuid)','EXECUTE')") == 'f')
    # 2026-12-21: an active 25-to-1,000 Bankroll Challenge starter who later pays
    # for the $1 VIP month stays active, gets 25 chips into their challenge club,
    # and steps up to a 1,500 target instead of disqualifying.
    challenger = player('vip-active-challenge', AGENT, verified=True)
    join(challenger)
    q(f"INSERT INTO ca_bankroll_challenge_entries(user_id,club_id,started_at,time_limit_days,status,target_amount,peak_balance) "
      f"VALUES('{challenger}','{KINGS}',now()-interval '2 days',45,'active',1000,58)")
    ch_paid = json.loads(q(f"SELECT fn_sp_vip_signup_promo_award('{challenger}','sub_bcvip1','in_bcvip1',100,now())"))
    check('an active Bankroll Challenge player paying 1 USD VIP keeps the challenge active at a 1,500 target',
          ch_paid.get('chips_status') == 'granted' and float(ch_paid.get('chips', 0)) == 25
          and q(f"SELECT status || ':' || target_amount::int FROM ca_bankroll_challenge_entries WHERE user_id='{challenger}'") == 'active:1500',
          ch_paid)

    print('-- 2026-12-22: the referrer is on the account, and nothing else recorded it')
    q("ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS raw_user_meta_data jsonb; "
      "ALTER TABLE profiles ADD COLUMN IF NOT EXISTS referral_code text; "
      f"UPDATE profiles SET referral_code='SP-7452FD' WHERE id='{AGENT}'")
    q(body('20261019092248_every_confirmed_referral_is_paid_once_and_the_pending_one_co.sql', 'fn_signup_referrer'))

    def signed_up(name, meta, verified=False):
        u = player(name, verified=verified)
        q(f"UPDATE auth.users SET raw_user_meta_data='{json.dumps(meta)}'::jsonb WHERE id='{u}'")
        return u

    shared = '/hub/club-arena/tournaments/0c77d793-d785-4dc6-8f25-8ad79c69509e?i=AGENTAA'
    before_a = signed_up('mighty-before', {'club_join_path': shared})
    before_b = signed_up('archi-before', {'referral_player_number': '1004114'})
    for u in (before_a, before_b):
        join(u)
        check('BEFORE: a referrer saved only on the account is ignored by the join', member(u)['agent_id'] == OWNER)
    homes_now = q(homes)
    q(SIGNUP_RECORD.read_text())
    check('installing the fix moves no existing member', q(homes) == homes_now)
    for label, meta in {
        'a shared tournament link': {'club_join_path': shared},
        'a shared link with more after the code': {'club_join_path': shared + '&utm_source=x'},
        'a short invite link': {'club_join_path': '/hub/club-arena/i/agentaa'},
        'a saved invite code': {'club_invite_code': 'AGENTAA'},
        'a referral number': {'referral_player_number': '1004114'},
        'a referral number in the club link': {'club_join_path': '/hub/club-arena/invite/25450?ref=1004114'},
        'a legacy referral code': {'referral_code': 'sp-7452fd'},
    }.items():
        p = signed_up('record-' + str(_next[0]), meta)
        join(p)
        check(f'{label} saved at signup places the player under the agent',
              member(p)['agent_id'] == AGENT and receipt(p) == AGENT, str(member(p)))
    p = signed_up('record-bonus', {'club_join_path': shared}, verified=True)
    q(f"SELECT fn_sp_grant_promo_signup_chips('{p}',NULL)")
    check('the automatic signup chip join reads the account too', member(p)['agent_id'] == AGENT, str(member(p)))
    p = signed_up('record-first-recorded', {'club_join_path': shared})
    q(f"INSERT INTO referrals(referrer_id,referee_id,referral_code_used) VALUES('{AGENT2}','{p}','x')")
    join(p)
    check('a referral already on record still decides over the account', member(p)['agent_id'] == AGENT2)
    p = signed_up('record-blocked', {'club_invite_code': 'AGENTAA'})
    res = claim(p, 'AGENTAA', device="'dev-agent'")
    join(p)
    check('a blocked self referral is not let back in by the account', res['status'] == 'blocked' and member(p)['agent_id'] == OWNER)
    for label, meta in {
        'an unknown code': {'club_join_path': '/hub/club-arena/tournaments/x?i=ZZZZZZZ'},
        'a seat invite token': {'club_join_path': '/hub/club-arena/tables/x?invite=AGENTAA'},
        'an ordinary page': {'club_join_path': '/hub/club-arena/'},
        'no record at all': {},
    }.items():
        p = signed_up('record-none-' + str(_next[0]), meta)
        join(p)
        check(f'{label} keeps the club owner', member(p)['agent_id'] == OWNER)
    check('browser roles cannot ask who referred an account', q(
        "SELECT has_function_privilege('authenticated','smarter_private.signup_record_referrer(uuid)','EXECUTE') "
        "OR has_function_privilege('anon','smarter_private.signup_record_referrer(uuid)','EXECUTE')") == 'f')

    print('-- 2026-12-22: the claim arrives after the join placed the player (J3TheGoat and Ciara223)')
    q("CREATE OR REPLACE FUNCTION fn_club_invite_my_stats_for(p uuid) RETURNS text LANGUAGE sql AS "
      f"$$SELECT count(*) FILTER (WHERE fresh_signup AND status<>'blocked')||':'||count(*) FILTER (WHERE status='joined') "
      f"FROM club_invite_attributions WHERE club_id='{KINGS}' AND inviter_id=p$$")

    def late_signup(name, inviter, code, verified=True):
        u = signed_up(name, {'club_invite_code': code}, verified=verified)
        q(f"INSERT INTO referrals(referrer_id,referee_id,referral_code_used,status) VALUES('{inviter}','{u}','x','completed')")
        q(f"SELECT fn_sp_grant_promo_signup_chips('{u}',NULL)")
        return u

    counted = q(f"SELECT fn_club_invite_my_stats_for('{FRIEND}')")
    stuck = late_signup('ciara-before', FRIEND, 'FRNDCCC')
    check('BEFORE: the join placed her under her inviter\'s agent', member(stuck)['agent_id'] == AGENT and receipt(stuck) == FRIEND)
    res = claim(stuck, 'FRNDCCC')
    check('BEFORE: the late claim answers already_member and records nothing',
          res.get('status') == 'already_member' and invite(stuck) == '' and member(stuck)['invited_by'] is None
          and q(f"SELECT fn_club_invite_my_stats_for('{FRIEND}')") == counted, str(res))
    money = q("SELECT sum(chip_balance+promo_balance) FROM club_members")
    agents_of = "SELECT md5(string_agg(user_id||':'||coalesce(agent_id::text,''),',' ORDER BY club_id,user_id)) FROM club_members"
    homes_now = q(agents_of)
    q(LATE_CLAIM.read_text())
    check('installing it records the invite the old claim dropped',
          invite(stuck) == 'joined' and member(stuck)['invited_by'] == FRIEND and member(stuck)['agent_id'] == AGENT)
    check('installing it moves no member and no chips',
          q(agents_of) == homes_now and q("SELECT sum(chip_balance+promo_balance) FROM club_members") == money)
    before = q(f"SELECT fn_club_invite_my_stats_for('{FRIEND}')")
    p = late_signup('ciara-after', FRIEND, 'FRNDCCC')
    res = claim(p, 'FRNDCCC')
    m = member(p)
    check('a late claim from a member\'s link records the invite and keeps the agent',
          invite(p) == 'joined' and m['invited_by'] == FRIEND and m['agent_id'] == AGENT and receipt(p) == FRIEND, str(res) + str(m))
    signed, joined = (int(x) for x in q(f"SELECT fn_club_invite_my_stats_for('{FRIEND}')").split(':'))
    b_signed, b_joined = (int(x) for x in before.split(':'))
    check('the inviter\'s invite count includes the player', (signed, joined) == (b_signed + 1, b_joined + 1))
    check('claiming again changes nothing', claim(p, 'FRNDCCC').get('status') == 'already_member'
          and q(f"SELECT count(*) FROM club_invite_attributions WHERE user_id='{p}'") == '1')
    p = late_signup('late-agent-link', AGENT, 'AGENTAA')
    claim(p, 'AGENTAA')
    check('the same holds for an agent\'s link', invite(p) == 'joined' and member(p)['invited_by'] == AGENT and member(p)['agent_id'] == AGENT)
    p = late_signup('late-other-link', FRIEND, 'FRNDCCC')
    res = claim(p, 'BURLSBB')
    check('another inviter\'s link is still refused for a member someone else referred',
          res.get('status') == 'already_member' and invite(p) == '' and member(p)['agent_id'] == AGENT, str(res))
    p = late_signup('late-staff-moved', FRIEND, 'FRNDCCC')
    staff_assign(p, AGENT2)
    claim(p, 'FRNDCCC')
    check('a member staff already moved keeps the staff decision', member(p)['agent_id'] == AGENT2 and invite(p) == '')
    p = late_signup('late-same-device', AGENT, 'AGENTAA')
    res = claim(p, 'AGENTAA', device="'dev-agent'")
    check('a late self referral is refused and loses the placement it named',
          res.get('status') == 'blocked' and member(p)['agent_id'] == OWNER and member(p)['invited_by'] is None and not receipt(p), str(res) + str(member(p)))
    p = player('settled-member'); join(p)
    q(f"UPDATE club_members SET created_at=now()-interval '40 days' WHERE user_id='{p}' AND club_id='{KINGS}'")
    check('a long-standing member opening a link is still only a member',
          claim(p, 'FRNDCCC', clicked='now()').get('status') == 'already_member' and invite(p) == '')

    bad = run(PSQL + ['-c', "SELECT count(*) FROM club_members m JOIN clubs c ON c.id=m.club_id WHERE m.agent_id=m.user_id"])
    check('nobody is their own upline', bad == '0')
    metadata_tables = q("SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace "
                        "WHERE n.nspname='signup_notification_money_metadata' AND c.relkind='r'").splitlines()
    check('journal metadata tables remain empty throughout notification qualification',
          len(metadata_tables) == 8 and all(q('SELECT count(*) FROM signup_notification_money_metadata.' + table) == '0'
                                           for table in metadata_tables))
    print(f'recorded referral placement: {passed} checks passed')
finally:
    subprocess.run(owner + [str(PG / 'pg_ctl'), '-D', str(cluster / 'd'), '-m', 'immediate', 'stop'], capture_output=True)
    shutil.rmtree(cluster, ignore_errors=True)

# 2026-12-22: the milestone claim counts the same referrals; its proof runs in
# this CI step too.
subprocess.run([sys.executable, '-B', str(ROOT / 'scripts/ci/test-referral-milestones.py')], check=True)
# 2026-12-22: the Midway referral reward waits for the friend to join.
subprocess.run([sys.executable, '-B', str(ROOT / 'scripts/ci/test-midway-referral-verdict.py')], check=True)
# 2026-12-22: the Diamond referral reward waits for a verified member and is paid.
subprocess.run([sys.executable, '-B', str(ROOT / 'scripts/ci/test-referral-reward-settlement.py')], check=True)
# 2026-12-24: signup chips an engine break refused are paid afterwards, once.
subprocess.run([sys.executable, '-B', str(ROOT / 'scripts/ci/test-signup-chips-survive-a-freeze.py')], check=True)
# 2026-12-24: a club owner earns no referral rake, and referral notices arrive.
subprocess.run([sys.executable, '-B', str(ROOT / 'scripts/ci/test-owners-earn-no-referral-rake.py')], check=True)
# 2026-12-24: an owner approves at any percentage, can undo it, and sees growth.
subprocess.run([sys.executable, '-B', str(ROOT / 'scripts/ci/test-agent-approval-and-club-growth.py')], check=True)
# 2026-12-24: the owner's list measures each referrer once, not once per player.
subprocess.run([sys.executable, '-B', str(ROOT / 'scripts/ci/test-ready-for-agent-measures-once.py')], check=True)
