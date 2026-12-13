#!/usr/bin/env python3
"""Closing an account forgets its sign-in devices - PG17 proof.

Red before, green after, against a throwaway PostgreSQL 17 cluster on a unix
socket. Never against production. The pre-image is fn_close_account exactly as
supabase/bootstrap/pokeriq-20261203.sql captured it, pinned to md5(prosrc) read
from production (read-only) on 2026-12-11, and every table it reads or writes
is a minimal stand-in with the columns the body names.

  --before   show the defect on the pre-image (exit 0 when the device rows
             survive a closure, 1 otherwise)
"""
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
BOOTSTRAP = ROOT / 'supabase/bootstrap/pokeriq-20261203.sql'
MIGRATION = next((ROOT / 'supabase/migrations').glob('*_closing_an_account_forgets_its_sign_in_devices.sql'))
PRODUCTION_PROSRC_MD5 = '9074d13b81c1bb07c01826cd2155846e'
BEFORE = '--before' in sys.argv[1:]


def pg_bin():
    for cand in (os.environ.get('PG17_BINDIR'), os.environ.get('PGBIN'), os.environ.get('PG_BIN'),
                 '/opt/homebrew/opt/postgresql@17/bin', '/usr/lib/postgresql/17/bin'):
        if cand and (Path(cand) / 'initdb').exists():
            return Path(cand)
    sys.exit('PostgreSQL 17 tools are required. Set PG17_BINDIR to their bin directory.')


PG = pg_bin()
env = {k: v for k, v in os.environ.items() if not k.startswith('PG')}
env.update(LC_ALL='C', LANG='C')
root = Path(tempfile.mkdtemp(prefix='ca-close-devices-pg17.'))
sock = root / 's'
sock.mkdir()
port = str(44432 + os.getpid() % 10000)
PSQL = [str(PG / 'psql'), '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', str(sock), '-p', port, '-U', 'postgres', '-d', 'postgres']


def sql(text, expect_error=None):
    r = subprocess.run(PSQL, input=text, text=True, capture_output=True, env=env, timeout=60)
    if expect_error:
        if r.returncode == 0 or expect_error not in r.stderr:
            raise SystemExit(f'PROBE FAILED: wanted error {expect_error!r}, got rc={r.returncode} {r.stdout} {r.stderr}')
        return r.stderr
    if r.returncode:
        raise SystemExit(f'PROBE FAILED: {r.stderr[-2000:]}')
    return r.stdout.strip()


def ok(label, got, want):
    if got != want:
        raise SystemExit(f'PROBE FAILED: {label}: got {got!r}, wanted {want!r}')
    print(f'  ok  {label:<64} {got}')


def preimage():
    text = BOOTSTRAP.read_text()
    start = text.index('CREATE FUNCTION public.fn_close_account(p_user_id uuid)')
    end = text.index('\n$$;\n', start) + len('\n$$;\n')
    return text[start:end]


def fixture(body):
    m = re.search(r'UPDATE public\.profiles SET(.*?)WHERE id = p_user_id;', body, re.S)
    cols = sorted(set(re.findall(r'(\w+)\s*=', m.group(1))) - {'id', 'status'})
    def typ(c):
        if c.endswith('preferences') or c in ('settings', 'app_settings'):
            return 'jsonb'
        if c == 'player_tags':
            return 'text[]'
        if c == 'is_online':
            return 'boolean'
        if c == 'updated_at':
            return 'timestamptz'
        return 'text'
    profile_cols = ', '.join(f'{c} {typ(c)}' for c in cols)
    return f"""
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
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
CREATE TABLE public.push_subscriptions (user_id uuid);
CREATE TABLE public.user_notification_preferences (user_id uuid);
CREATE TABLE public.notifications (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid);
CREATE TABLE public.accounting_invoice_deliveries (notification_id uuid);
CREATE TABLE public.push_outbox (accounting_notification_id uuid);
CREATE TABLE public.user_avatars (user_id uuid);
CREATE TABLE public.user_media (user_id uuid);
CREATE TABLE public.user_albums (user_id uuid);
"""


DEVICES = """
-- The shape #13211 creates (20261211200557), reduced to what this proof reads.
CREATE TABLE public.account_sign_in_devices (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL,
  device_key text NOT NULL, device_label text, last_sign_in_at timestamptz DEFAULT now(), UNIQUE (user_id, device_key));
"""

A = '00000000-0000-4000-8000-00000000000a'
B = '00000000-0000-4000-8000-00000000000b'
KEEP = '00000000-0000-4000-8000-00000000000c'


def seed(uid):
    return f"""
INSERT INTO public.profiles (id, status, username) VALUES ('{uid}', 'active', 'player-{uid[-1]}');
INSERT INTO public.users (id, username) VALUES ('{uid}', 'player-{uid[-1]}');
INSERT INTO public.user_mfa_factors VALUES ('{uid}');
INSERT INTO public.account_sign_in_devices (user_id, device_key, device_label)
  VALUES ('{uid}', repeat('a', 64), 'Safari on iPhone'), ('{uid}', repeat('b', 64), 'Chrome on Mac');
"""


def main():
    r = subprocess.run([str(PG / 'initdb'), '-D', str(root / 'd'), '-U', 'postgres', '-A', 'trust', '--no-locale', '-E', 'UTF8'],
                       capture_output=True, text=True, env=env)
    if r.returncode:
        raise SystemExit(r.stderr)
    r = subprocess.run([str(PG / 'pg_ctl'), '-D', str(root / 'd'), '-l', str(root / 'log'), '-o', f"-k {sock} -p {port} -c listen_addresses=''", '-w', 'start'],
                       capture_output=True, text=True, env=env)
    if r.returncode:
        raise SystemExit(r.stderr + (root / 'log').read_text())
    body = preimage()
    sql(fixture(body))
    sql(body + "\nREVOKE ALL ON FUNCTION public.fn_close_account(uuid) FROM PUBLIC;\nGRANT EXECUTE ON FUNCTION public.fn_close_account(uuid) TO service_role;")
    print('== pre-image ==')
    ok('fn_close_account md5(prosrc) equals production',
       sql("SELECT md5(prosrc) FROM pg_proc WHERE oid = 'public.fn_close_account(uuid)'::regprocedure;"), PRODUCTION_PROSRC_MD5)

    print('== the file refuses to install before #13211 creates the table ==')
    sql(MIGRATION.read_text(), expect_error='CLOSE_ACCOUNT_DEVICES_PRECONDITION')
    ok('pre-image untouched after the refusal',
       sql("SELECT md5(prosrc) FROM pg_proc WHERE oid = 'public.fn_close_account(uuid)'::regprocedure;"), PRODUCTION_PROSRC_MD5)

    sql(DEVICES + seed(A) + seed(B) + seed(KEEP))
    if BEFORE:
        print('== the pre-image (expected to leave the devices) ==')
        ok('closure succeeds', sql(f"SELECT fn_close_account('{A}')->>'ok';"), 'true')
        left = sql(f"SELECT count(*) FROM public.account_sign_in_devices WHERE user_id = '{A}';")
        print(f'  device rows left behind by a closed account: {left}')
        if left != '0':
            print('RED as expected: closing an account keeps its sign-in devices.')
            return 0
        raise SystemExit('PROBE FAILED: the pre-image already removed the devices; this probe shows nothing')

    print('== migration ==')
    sql(MIGRATION.read_text())
    ok('the body now deletes the devices',
       sql("SELECT strpos(pg_get_functiondef('public.fn_close_account(uuid)'::regprocedure), 'DELETE FROM public.account_sign_in_devices sd WHERE sd.user_id = p_user_id;') > 0;"), 't')
    ok('grants unchanged (service_role only)',
       sql("SELECT has_function_privilege('service_role','public.fn_close_account(uuid)','EXECUTE')::text || has_function_privilege('authenticated','public.fn_close_account(uuid)','EXECUTE')::text || has_function_privilege('anon','public.fn_close_account(uuid)','EXECUTE')::text;"),
       'truefalsefalse')

    print('== after ==')
    ok('closure succeeds', sql(f"SELECT fn_close_account('{A}')->>'ok';"), 'true')
    ok("closed account's device rows are gone", sql(f"SELECT count(*) FROM public.account_sign_in_devices WHERE user_id = '{A}';"), '0')
    ok('the closure summary counts them',
       sql(f"SELECT summary->'deleted'->>'account_sign_in_devices' FROM public.gdpr_deletion_requests WHERE user_id = '{A}';"), '2')
    ok('another account keeps its devices', sql(f"SELECT count(*) FROM public.account_sign_in_devices WHERE user_id = '{KEEP}';"), '2')
    ok('two-factor rows still go too', sql(f"SELECT count(*) FROM public.user_mfa_factors WHERE user_id = '{A}';"), '0')
    sql(f"INSERT INTO public.table_seats VALUES ('{B}', NULL);")
    ok('a refusal still changes nothing (seated)', sql(f"SELECT fn_close_account('{B}')->>'reason';"), 'seated')
    ok('the refused account keeps its devices', sql(f"SELECT count(*) FROM public.account_sign_in_devices WHERE user_id = '{B}';"), '2')
    ok('closing again is idempotent', sql(f"SELECT fn_close_account('{A}')->>'already_closed';"), 'true')

    print('== a second install is refused and changes nothing ==')
    sql(MIGRATION.read_text(), expect_error='CLOSE_ACCOUNT_DEVICES_PREIMAGE')
    print('  ok  second install refused by the pre-image check')
    print('PASS')
    return 0


try:
    code = main()
finally:
    subprocess.run([str(PG / 'pg_ctl'), '-D', str(root / 'd'), '-m', 'immediate', 'stop'], capture_output=True, env=env)
    shutil.rmtree(root, ignore_errors=True)
sys.exit(code)
