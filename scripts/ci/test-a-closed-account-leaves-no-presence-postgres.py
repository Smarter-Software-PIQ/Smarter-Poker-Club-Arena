#!/usr/bin/env python3
"""A closed account leaves no presence - native PostgreSQL proof.

Red before, green after, on a throwaway cluster on a unix socket. Never against
production. The pre-images are the two closure functions exactly as production
held them on 2027-01-01 (tests/fixtures/a-closed-account-leaves-no-presence/),
pinned by md5(pg_get_functiondef). Every table they touch is a minimal stand-in
with the columns the executed statements name.

It proves, for migration 20270101040658:
  * before it, each of the three closure paths leaves the presence rows;
  * it installs only on the pinned bodies and lands the pinned new bodies;
  * after it, each path removes the account's location row and trail, the
    certification path also clears is_online, and other accounts keep theirs;
  * the one-time settlement removes rows of closed and vanished accounts only;
  * a settlement above its ceiling refuses and changes nothing;
  * a second install is refused and changes nothing.
"""
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
FIXTURES = ROOT / 'tests/fixtures/a-closed-account-leaves-no-presence'
MIGRATION = next((ROOT / 'supabase/migrations').glob('20270101040658_a_closed_account_leaves_no_presence.sql')).read_text()
CLEANUP_PRE = (FIXTURES / 'cleanup-reserved-certification-account-preimage.sql').read_text()
CLOSE_PRE = (FIXTURES / 'close-account-preimage.sql').read_text()
CLEANUP = "'public.cleanup_reserved_certification_account(uuid)'::regprocedure"
CLOSE = "'public.fn_close_account(uuid)'::regprocedure"


def header(name):
    return re.search(r'^-- @replaces-md5: public\.' + name + r'\(uuid\)=([0-9a-f]{32})$', MIGRATION, re.M).group(1)


PRE = {'cleanup': header('cleanup_reserved_certification_account'), 'close': header('fn_close_account')}
POST = dict(zip(('cleanup', 'close'), re.search(
    r"^-- @live-proof: .*= '([0-9a-f]{32})' AND .*= '([0-9a-f]{32})'$", MIGRATION, re.M).groups()))


def pg_bin():
    cands = [os.environ.get('PG_BIN'), os.environ.get('PGBIN'), os.environ.get('PG17_BINDIR')]
    cands += [f'/usr/lib/postgresql/{v}/bin' for v in (17, 16, 15)]
    cands += ['/opt/homebrew/opt/postgresql@17/bin', '/opt/homebrew/opt/postgresql@16/bin']
    for cand in cands:
        if cand and (Path(cand) / 'initdb').exists():
            return Path(cand)
    sys.exit('PostgreSQL server tools are required. Set PG_BIN to their bin directory.')


PG = pg_bin()
env = {k: v for k, v in os.environ.items() if not k.startswith('PG')}
env.update(LC_ALL='C', LANG='C')
# A root shell uses /tmp so the postgres user can reach the cluster.
root = Path(tempfile.mkdtemp(prefix='ca-closed-presence.', dir='/tmp' if os.geteuid() == 0 else None))
sock = root / 's'
sock.mkdir()
port = str(44432 + os.getpid() % 10000)
# PostgreSQL refuses to run as root; a root shell hands the server to postgres.
AS_SERVER = []
if os.geteuid() == 0:
    if not shutil.which('runuser'):
        sys.exit('Run this as a user other than root.')
    shutil.chown(root, 'postgres')
    shutil.chown(sock, 'postgres')
    os.chmod(root, 0o755)
    AS_SERVER = ['runuser', '-u', 'postgres', '--']


def sql(db, text, expect_error=None):
    r = subprocess.run([str(PG / 'psql'), '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', str(sock), '-p', port,
                        '-U', 'postgres', '-d', db], input=text, text=True, capture_output=True, env=env, timeout=120)
    if expect_error:
        if r.returncode == 0 or expect_error not in r.stderr:
            raise SystemExit(f'PROOF FAILED: wanted error {expect_error!r}, got rc={r.returncode} {r.stdout} {r.stderr[-800:]}')
        return r.stderr
    if r.returncode:
        raise SystemExit(f'PROOF FAILED: {r.stderr[-2000:]}')
    return r.stdout.strip()


def ok(label, got, want):
    if got != want:
        raise SystemExit(f'PROOF FAILED: {label}: got {got!r}, wanted {want!r}')
    print(f'  ok  {label:<68} {got}')


def md5s(db):
    return sql(db, f"SELECT md5(pg_get_functiondef({CLEANUP})) || ' ' || md5(pg_get_functiondef({CLOSE}));")


SHARED = """
CREATE SCHEMA auth; CREATE SCHEMA smarter_private;
CREATE TABLE auth.users (id uuid PRIMARY KEY, email text, deleted_at timestamptz);
CREATE TABLE public.ca_presence_location (user_id uuid PRIMARY KEY, area text NOT NULL DEFAULT 'Club Arena',
  page text NOT NULL DEFAULT 'Lobby', detail text, table_id uuid, reported_at timestamptz NOT NULL DEFAULT now(), active_at timestamptz);
CREATE TABLE public.ca_presence_location_history (id bigserial PRIMARY KEY, user_id uuid NOT NULL,
  area text NOT NULL DEFAULT 'Club Arena', page text NOT NULL DEFAULT 'Lobby', detail text, table_id uuid, at timestamptz NOT NULL DEFAULT now());
CREATE FUNCTION public.fn_club_membership_lock(uuid) RETURNS void LANGUAGE sql AS 'SELECT';
"""

# The certification cleanup's stand-ins: the tables and columns its executed
# statements name. profiles leaves with its auth user, as in production.
STUBS = '''
CREATE TABLE public.club_members (id uuid DEFAULT gen_random_uuid(), club_id uuid, user_id uuid, role text, chip_balance numeric, promo_balance numeric, held_chips numeric, locked_chips numeric);
CREATE TABLE public.chip_ledger (id uuid DEFAULT gen_random_uuid(), performed_by uuid, hand_id uuid, table_id uuid, tournament_id uuid, status text, category text, amount numeric, from_type text, from_entity_id uuid, to_type text, to_entity_id uuid, club_id uuid, idempotency_key text);
CREATE TABLE public.accounting_tournament_fee_recognitions (id uuid DEFAULT gen_random_uuid(), bank_journal_id uuid);
CREATE TABLE public.ca_test_account_ledger_actor_archive (id uuid DEFAULT gen_random_uuid(), ledger_id uuid, actor_id uuid, actor_email text, ledger_row jsonb, UNIQUE (ledger_id));
CREATE TABLE public.user_daily_challenges (id uuid DEFAULT gen_random_uuid(), user_id uuid);
CREATE TABLE public.challenge_streak_state (id uuid DEFAULT gen_random_uuid(), user_id uuid);
CREATE TABLE public.clubs (id uuid DEFAULT gen_random_uuid(), lifecycle_status text);
CREATE TABLE public.push_outbox (id uuid DEFAULT gen_random_uuid(), recipient_user_id uuid);
CREATE TABLE public.chip_transactions (id uuid DEFAULT gen_random_uuid(), from_user_id uuid, to_user_id uuid);
CREATE TABLE public.daily_mission_operations (id uuid DEFAULT gen_random_uuid(), user_id uuid);
CREATE TABLE public.daily_challenge_event_outbox (id uuid DEFAULT gen_random_uuid(), user_id uuid);
CREATE TABLE public.daily_challenge_progress_events (id uuid DEFAULT gen_random_uuid(), user_id uuid);
CREATE TABLE public.daily_challenge_milestone_claims (id uuid DEFAULT gen_random_uuid(), user_id uuid);
CREATE TABLE public.daily_challenge_claim_batches (id uuid DEFAULT gen_random_uuid(), user_id uuid);
CREATE TABLE public.user_notification_preferences (id uuid DEFAULT gen_random_uuid(), user_id uuid);
CREATE TABLE public.accounting_invoice_deliveries (id uuid DEFAULT gen_random_uuid(), recipient_id uuid, user_id uuid, actor_id uuid, notification_id uuid);
CREATE TABLE public.notifications (id uuid DEFAULT gen_random_uuid(), user_id uuid, actor_id uuid);
CREATE TABLE public.accounting_conversations (id uuid DEFAULT gen_random_uuid(), recipient_id uuid, sender_id uuid, conversation_id uuid);
CREATE TABLE public.social_conversations (id uuid DEFAULT gen_random_uuid());
CREATE TABLE public.daily_challenge_dashboard_revisions (id uuid DEFAULT gen_random_uuid(), user_id uuid);
CREATE TABLE public.wallet_credit_idempotency (id uuid DEFAULT gen_random_uuid(), user_id uuid);
CREATE TABLE public.wallet_transactions (id uuid DEFAULT gen_random_uuid(), user_id uuid);
CREATE TABLE public.wallets (id uuid DEFAULT gen_random_uuid(), user_id uuid);
CREATE TABLE public.customization_operations (id uuid DEFAULT gen_random_uuid(), user_id uuid);
CREATE TABLE public.user_theme_settings (id uuid DEFAULT gen_random_uuid(), user_id uuid);
CREATE TABLE public.user_table_studio_preferences (id uuid DEFAULT gen_random_uuid(), user_id uuid);
CREATE TABLE public.theme_asset_unlocks (id uuid DEFAULT gen_random_uuid(), user_id uuid);
CREATE TABLE public.avatar_unlocks (id uuid DEFAULT gen_random_uuid(), user_id uuid);
CREATE TABLE public.feature_purchases (id uuid DEFAULT gen_random_uuid(), user_id uuid);
CREATE TABLE public.diamond_transactions (id uuid DEFAULT gen_random_uuid(), user_id uuid);
CREATE TABLE public.diamond_wallets (id uuid DEFAULT gen_random_uuid(), user_id uuid);
CREATE TABLE public.signup_errors (id uuid DEFAULT gen_random_uuid(), user_id uuid);
CREATE TABLE public.table_waitlist (id uuid DEFAULT gen_random_uuid(), user_id uuid);
CREATE TABLE public.rate_limits (id uuid DEFAULT gen_random_uuid(), user_id uuid);
CREATE TABLE public.audit_trail (id uuid DEFAULT gen_random_uuid(), actor_id uuid);
CREATE TABLE public.ca_test_account_audit_archive (id uuid DEFAULT gen_random_uuid(), audit_id uuid, actor_id uuid, actor_email text, audit_row jsonb, UNIQUE (audit_id));
'''

CLEANUP_FIXTURE = SHARED + """
CREATE TABLE public.profiles (id uuid PRIMARY KEY, status text,
  is_online boolean, updated_at timestamptz, email text, role text, is_admin boolean, is_horse boolean);
CREATE FUNCTION public.fn_profile_leaves_with_its_auth_user() RETURNS trigger LANGUAGE plpgsql AS
  $$ BEGIN DELETE FROM public.profiles WHERE id = OLD.id; RETURN OLD; END $$;
CREATE TRIGGER profile_leaves_with_its_auth_user AFTER DELETE ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.fn_profile_leaves_with_its_auth_user();
CREATE TABLE public.users (id uuid PRIMARY KEY);
CREATE FUNCTION public.fn_platform_frozen() RETURNS boolean LANGUAGE sql AS 'SELECT false';
CREATE FUNCTION public.fn_ca_certification_identity_retired(uuid) RETURNS boolean LANGUAGE sql AS
  $$ SELECT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = $1 AND u.deleted_at IS NOT NULL) $$;
CREATE FUNCTION smarter_private.cash_fixture_owner_of_record(uuid, uuid) RETURNS boolean LANGUAGE sql AS 'SELECT false';
""" + STUBS


def close_fixture():
    m = re.search(r'UPDATE public\.profiles SET(.*?)WHERE id = p_user_id;', CLOSE_PRE, re.S)
    cols = sorted(set(re.findall(r'(\w+)\s*=', m.group(1))) - {'id', 'status'})

    def typ(c):
        if c.endswith('preferences') or c in ('settings', 'app_settings'):
            return 'jsonb'
        return {'player_tags': 'text[]', 'is_online': 'boolean', 'updated_at': 'timestamptz'}.get(c, 'text')
    profile_cols = ', '.join(f'{c} {typ(c)}' for c in cols)
    return SHARED + f"""
CREATE TABLE public.profiles (id uuid PRIMARY KEY, status text, {profile_cols});
CREATE TABLE public.users (id uuid PRIMARY KEY, username text, email text, avatar_url text, updated_at timestamptz);
CREATE TABLE public.gdpr_deletion_requests (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, requested_by uuid, reason text,
  status text, anonymized_at timestamptz, summary jsonb, created_at timestamptz DEFAULT now());
CREATE TABLE public.clubs (id uuid PRIMARY KEY, owner_id uuid, lifecycle_status text, asset text);
CREATE TABLE public.club_members (club_id uuid, user_id uuid, role text, status text, chip_balance numeric, held_chips numeric,
  locked_chips numeric, promo_balance numeric, credit_used numeric, diamonds numeric, membership_lifecycle_status text,
  agent_id uuid, parent_agent_id uuid, is_active boolean, departed_at timestamptz, departed_by uuid, departure_reason text,
  display_name text, updated_at timestamptz);
CREATE TABLE public.table_seats (user_id uuid, left_at timestamptz);
CREATE TABLE public.tournaments (id uuid, status text);
CREATE TABLE public.tournament_players (user_id uuid, tournament_id uuid, status text);
CREATE TABLE public.cashout_requests (player_id uuid, agent_id uuid, status text, completed_at timestamptz);
CREATE TABLE public.chip_escrow (player_id uuid, released_at timestamptz);
CREATE TABLE public.chip_escrow_holds (user_id uuid, status text);
CREATE TABLE public.chip_requests (requester_id uuid, approver_id uuid, status text);
CREATE TABLE public.wallets (user_id uuid, balance numeric, locked_balance numeric);
CREATE TABLE public.tournament_tickets (holder_id uuid, status text);
CREATE TABLE public.agents (user_id uuid);
CREATE TABLE public.unions (owner_id uuid);
CREATE FUNCTION public.fn_ca_gdpr_financial_precheck(uuid) RETURNS jsonb LANGUAGE sql AS $$ SELECT '{{"clear": true}}'::jsonb $$;
CREATE TABLE public.audit_trail (actor_id uuid, actor_role text, action text, target_type text, target_id uuid, club_id uuid,
  before_state jsonb, after_state jsonb, reason text);
CREATE TABLE public.friendships (user_id uuid, friend_id uuid);
CREATE TABLE public.friend_requests (sender_id uuid, recipient_id uuid);
CREATE TABLE public.user_sessions (user_id uuid);
CREATE TABLE public.user_mfa_factors (user_id uuid);
CREATE TABLE public.account_sign_in_devices (user_id uuid);
CREATE TABLE public.push_subscriptions (user_id uuid);
CREATE TABLE public.user_notification_preferences (user_id uuid);
CREATE TABLE public.notifications (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid);
CREATE TABLE public.accounting_invoice_deliveries (notification_id uuid);
CREATE TABLE public.push_outbox (accounting_notification_id uuid);
CREATE TABLE public.user_avatars (user_id uuid);
CREATE TABLE public.user_media (user_id uuid);
CREATE TABLE public.user_albums (user_id uuid);
"""


GRANTS = """
REVOKE ALL ON FUNCTION public.fn_close_account(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.fn_close_account(uuid) TO service_role;
REVOKE ALL ON FUNCTION public.cleanup_reserved_certification_account(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.cleanup_reserved_certification_account(uuid) TO service_role;
"""
GRANT_STATE = ("SELECT string_agg(has_function_privilege(r, f, 'EXECUTE')::text, ',' ORDER BY f, r) FROM unnest(ARRAY['anon','authenticated','service_role']) r, "
               "unnest(ARRAY['public.fn_close_account(uuid)','public.cleanup_reserved_certification_account(uuid)']) f;")


def uid(n):
    return f'00000000-0000-4000-8000-{n:012x}'


RETIRED, REMOVED, KEEP, CLOSED, GONE, NO_AUTH, LATER = (uid(n) for n in range(1, 8))
CERT_EMAIL = 'ca-customization-cert-postdeploy-{}@example.invalid'


def presence(u, trail=3):
    return (f"INSERT INTO public.ca_presence_location (user_id) VALUES ('{u}');"
            f"INSERT INTO public.ca_presence_location_history (user_id) SELECT '{u}' FROM generate_series(1, {trail});")


def left(db, u):
    return sql(db, f"SELECT (SELECT count(*) FROM public.ca_presence_location WHERE user_id = '{u}') || ' location, ' || "
                   f"(SELECT count(*) FROM public.ca_presence_location_history WHERE user_id = '{u}') || ' trail';")


def cert_account(u, retired):
    """A certification identity: retired (it acted in the ledger, and its auth row is soft-deleted) or removable."""
    out = (f"INSERT INTO auth.users VALUES ('{u}', '{CERT_EMAIL.format(u[-4:])}', {'now()' if retired else 'NULL'});"
           f"INSERT INTO public.profiles (id, status, is_online) VALUES ('{u}', 'active', true);"
           f"INSERT INTO public.users VALUES ('{u}');")
    if retired:
        out += f"INSERT INTO public.chip_ledger (performed_by) VALUES ('{u}');"
    return out + presence(u)


def person(u):
    return (f"INSERT INTO public.profiles (id, status, username, is_online) VALUES ('{u}', 'active', 'player-{u[-1]}', true);"
            f"INSERT INTO public.users (id, username) VALUES ('{u}', 'player-{u[-1]}');"
            f"INSERT INTO auth.users VALUES ('{u}', 'player-{u[-1]}@example.test', NULL);") + presence(u)


def main():
    for argv in ([str(PG / 'initdb'), '-D', str(root / 'd'), '-U', 'postgres', '-A', 'trust', '--no-locale', '-E', 'UTF8'],
                 [str(PG / 'pg_ctl'), '-D', str(root / 'd'), '-l', str(root / 'log'), '-o',
                  f"-k {sock} -p {port} -c listen_addresses=''", '-w', 'start']):
        r = subprocess.run(AS_SERVER + argv, capture_output=True, text=True, env=env)
        if r.returncode:
            raise SystemExit(r.stderr)
    sql('postgres', 'CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;'
                    'CREATE DATABASE cleanup; CREATE DATABASE closure;')
    sql('cleanup', CLEANUP_FIXTURE + CLEANUP_PRE + ';\n' + CLOSE_PRE + ';\n' + GRANTS)
    sql('closure', close_fixture() + CLEANUP_PRE + ';\n' + CLOSE_PRE + ';\n' + GRANTS)

    print('== pre-image ==')
    for db in ('cleanup', 'closure'):
        ok(f'{db}: both bodies equal production (md5 of the definition)', md5s(db), f"{PRE['cleanup']} {PRE['close']}")
    grants_before = sql('cleanup', GRANT_STATE)

    # Seeds. In "cleanup": a retired identity, a removable one, a bystander, and the rows the settlement must judge.
    sql('cleanup', cert_account(RETIRED, True) + cert_account(REMOVED, False) + cert_account(KEEP, False)
        + cert_account(LATER, True)
        + f"INSERT INTO auth.users VALUES ('{CLOSED}', NULL, now());"
        + f"INSERT INTO public.profiles (id, status, is_online) VALUES ('{CLOSED}', 'deleted', true);" + presence(CLOSED, 5)
        + presence(GONE, 4)
        # A profile with no auth row (the stand-in for any account shape that is not closed): kept.
        + f"INSERT INTO public.profiles (id, status, is_online) VALUES ('{NO_AUTH}', 'active', true);" + presence(NO_AUTH, 2))
    sql('closure', person(CLOSED) + person(KEEP) + person(LATER))

    print('== before: each closure path leaves the presence rows (red) ==')
    ok('retired certification identity: rows left behind',
       sql('cleanup', f"BEGIN; SELECT public.cleanup_reserved_certification_account('{RETIRED}')->>'disposition';"
                      f"SELECT (SELECT count(*) FROM public.ca_presence_location WHERE user_id = '{RETIRED}') || ' location, ' || "
                      f"(SELECT count(*) FROM public.ca_presence_location_history WHERE user_id = '{RETIRED}') || ' trail, online ' || "
                      f"(SELECT is_online FROM public.profiles WHERE id = '{RETIRED}'); ROLLBACK;"),
       'retained_ledger_actor\n1 location, 3 trail, online true')
    ok('removed certification identity: rows left with no account',
       sql('cleanup', f"BEGIN; SELECT public.cleanup_reserved_certification_account('{REMOVED}')->>'already_removed';"
                      f"SELECT (SELECT count(*) FROM public.ca_presence_location WHERE user_id = '{REMOVED}') || ' location, ' || "
                      f"(SELECT count(*) FROM public.ca_presence_location_history WHERE user_id = '{REMOVED}') || ' trail, auth rows ' || "
                      f"(SELECT count(*) FROM auth.users WHERE id = '{REMOVED}'); ROLLBACK;"),
       'false\n1 location, 3 trail, auth rows 0')
    ok('a person closing their account: rows left behind',
       sql('closure', f"BEGIN; SELECT public.fn_close_account('{CLOSED}')->>'ok';"
                      f"SELECT (SELECT count(*) FROM public.ca_presence_location WHERE user_id = '{CLOSED}') || ' location, ' || "
                      f"(SELECT count(*) FROM public.ca_presence_location_history WHERE user_id = '{CLOSED}') || ' trail'; ROLLBACK;"),
       'true\n1 location, 3 trail')

    print('== a settlement above its ceiling refuses and changes nothing ==')
    sql('postgres', 'CREATE DATABASE ceiling TEMPLATE cleanup;')
    sql('ceiling', "INSERT INTO public.ca_presence_location (user_id) SELECT gen_random_uuid() FROM generate_series(1, 2001);")
    sql('ceiling', MIGRATION, expect_error='CLOSED_ACCOUNT_PRESENCE_SETTLEMENT_TOO_LARGE')
    ok('bodies untouched after the refusal', md5s('ceiling'), f"{PRE['cleanup']} {PRE['close']}")
    ok('no row removed by the refusal', sql('ceiling', 'SELECT count(*) FROM public.ca_presence_location;'), '2008')

    print('== migration ==')
    for db in ('cleanup', 'closure'):
        sql(db, MIGRATION)
        ok(f'{db}: both bodies are the pinned new bodies', md5s(db), f"{POST['cleanup']} {POST['close']}")
    ok('grants unchanged', sql('cleanup', GRANT_STATE), grants_before)
    ok('service_role only', grants_before, 'false,false,true,false,false,true')

    print('== settled once ==')
    ok('closed account: location and trail gone', left('cleanup', CLOSED), '0 location, 0 trail')
    ok('vanished account (no profile, no auth user): gone', left('cleanup', GONE), '0 location, 0 trail')
    ok('an open account with no auth row keeps its rows', left('cleanup', NO_AUTH), '1 location, 2 trail')
    ok('an open certification identity keeps its rows', left('cleanup', KEEP), '1 location, 3 trail')
    ok('the settlement left closed profiles alone (is_online not rewritten)',
       sql('cleanup', f"SELECT is_online FROM public.profiles WHERE id = '{CLOSED}';"), 't')

    print('== after: certification cleanup ==')
    ok('retired identity answers as before',
       sql('cleanup', f"SELECT public.cleanup_reserved_certification_account('{RETIRED}')->>'disposition';"), 'retained_ledger_actor')
    ok('retired identity: location and trail gone', left('cleanup', RETIRED), '0 location, 0 trail')
    ok('retired identity: closed and no longer online',
       sql('cleanup', f"SELECT status || ' ' || is_online FROM public.profiles WHERE id = '{RETIRED}';"), 'deleted false')
    ok('replay is idempotent',
       sql('cleanup', f"SELECT public.cleanup_reserved_certification_account('{RETIRED}')->>'disposition';"), 'retained_ledger_actor')
    ok('removed identity answers as before',
       sql('cleanup', f"SELECT public.cleanup_reserved_certification_account('{REMOVED}')->>'already_removed';"), 'false')
    ok('removed identity: account gone',
       sql('cleanup', f"SELECT (SELECT count(*) FROM auth.users WHERE id = '{REMOVED}') + (SELECT count(*) FROM public.profiles WHERE id = '{REMOVED}');"), '0')
    ok('removed identity: location and trail gone', left('cleanup', REMOVED), '0 location, 0 trail')
    ok('another identity keeps its rows', left('cleanup', KEEP), '1 location, 3 trail')
    ok('another retired identity, not yet cleaned, keeps its rows', left('cleanup', LATER), '1 location, 3 trail')
    ok('a refusal changes nothing (not a certification identity)',
       sql('cleanup', f"INSERT INTO auth.users VALUES ('{uid(9)}', 'someone@example.test', NULL);" + presence(uid(9))
           + f"DO $$ BEGIN PERFORM public.cleanup_reserved_certification_account('{uid(9)}'); EXCEPTION WHEN insufficient_privilege THEN NULL; END $$;"
           + f"SELECT count(*) FROM public.ca_presence_location WHERE user_id = '{uid(9)}';"), '1')

    print('== after: close account ==')
    ok('closure succeeds', sql('closure', f"SELECT public.fn_close_account('{CLOSED}')->>'ok';"), 'true')
    ok('closed account: location and trail gone', left('closure', CLOSED), '0 location, 0 trail')
    ok('the closure summary counts them',
       sql('closure', f"SELECT (summary->'deleted'->>'ca_presence_location') || ' ' || (summary->'deleted'->>'ca_presence_location_history') "
                      f"FROM public.gdpr_deletion_requests WHERE user_id = '{CLOSED}';"), '1 3')
    ok('closed account is not online', sql('closure', f"SELECT is_online FROM public.profiles WHERE id = '{CLOSED}';"), 'f')
    ok('another account keeps its rows', left('closure', KEEP), '1 location, 3 trail')
    sql('closure', f"INSERT INTO public.table_seats VALUES ('{LATER}', NULL);")
    ok('a refusal still changes nothing (seated)', sql('closure', f"SELECT public.fn_close_account('{LATER}')->>'reason';"), 'seated')
    ok('the refused account keeps its rows', left('closure', LATER), '1 location, 3 trail')
    ok('closing again is idempotent', sql('closure', f"SELECT public.fn_close_account('{CLOSED}')->>'already_closed';"), 'true')

    print('== a second install is refused and changes nothing ==')
    sql('cleanup', MIGRATION, expect_error='CLOSED_ACCOUNT_PRESENCE_CLEANUP_PREIMAGE_MISMATCH')
    ok('bodies unchanged by the refused install', md5s('cleanup'), f"{POST['cleanup']} {POST['close']}")
    print('PASS')
    return 0


try:
    code = main()
finally:
    subprocess.run(AS_SERVER + [str(PG / 'pg_ctl'), '-D', str(root / 'd'), '-m', 'immediate', 'stop'], capture_output=True, env=env)
    shutil.rmtree(root, ignore_errors=True)
sys.exit(code)
