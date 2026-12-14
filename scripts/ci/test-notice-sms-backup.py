#!/usr/bin/env python3
"""Native proof for 20261211142733_notice_sms_backup_and_push_receipt_gap.

Applies the exact migration to a throwaway PostgreSQL cluster (never
production) over minimal copies of the columns it reads, and proves:

  * SMS backup candidates: a notice qualifies only when no device could be
    reached (skipped no_subscription / failed), or when it was sent WITH a
    minted per-device receipt and no device displayed it, after the wait and
    inside the maximum age; a sent row without any receipt, a displayed one, a
    read one, an unverified phone, an event outside the rules, an amount under
    the rule's minimum and a recipient with an FCM device never qualify;
  * claim: exactly one decision per notice (a second claim is already_decided),
    the daily cap is exact, a displayed/read notice is declined at claim time,
    a declined reason is recorded, and a decided notice is no longer a candidate;
  * finish: only from 'sending', once;
  * receipt gap: accepted sends count up since the last receipt, a receipt
    resets the window, retirement needs both the threshold and the span,
    only a webpush subscription is counted or retired, and the retirement
    reason is no_receipt_<n>_sends;
  * anon/authenticated execute nothing and read nothing; service_role
    executes all four functions and reads neither table;
  * the @live-proof expression evaluates true.
"""
import json
import os
import shutil
import subprocess
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
MIGRATION = ROOT / 'supabase/migrations/20261211142733_notice_sms_backup_and_push_receipt_gap.sql'

OP = '10000000-0000-4000-8000-000000000001'        # verified phone, webpush only
UNVERIFIED = '10000000-0000-4000-8000-000000000002'
FCM_USER = '10000000-0000-4000-8000-000000000003'  # verified, has an FCM app device
NOPHONE = '10000000-0000-4000-8000-000000000004'


def u(n):
    return f'aaaaaaaa-0000-4000-8000-{n:012d}'


def nid(n):
    return f'cccccccc-0000-4000-8000-{n:012d}'


SUB_OP = 'bbbbbbbb-0000-4000-8000-000000000001'
SUB_FCM_WEB = 'bbbbbbbb-0000-4000-8000-000000000002'
SUB_FCM_APP = 'bbbbbbbb-0000-4000-8000-000000000003'
SUB_GAP = 'bbbbbbbb-0000-4000-8000-000000000004'
SUB_GAP_FCM = 'bbbbbbbb-0000-4000-8000-000000000005'
SUB_GAP_RESET = 'bbbbbbbb-0000-4000-8000-000000000006'

RULES = json.dumps({'club_invite_joined': {}, 'tournament_cash': {'min_amount': 25},
                    'chip_transfer_received': {'min_amount': 500}})

FIXTURE = f"""
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN;
CREATE SCHEMA smarter_private;
GRANT USAGE ON SCHEMA smarter_private TO anon, authenticated, service_role;
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
CREATE TABLE public.profiles (id uuid PRIMARY KEY, phone text, phone_verified boolean);
CREATE TABLE public.notifications (
  id uuid PRIMARY KEY, user_id uuid, type text, data jsonb, read boolean DEFAULT false, read_at timestamptz);
CREATE TABLE public.push_outbox (
  id uuid PRIMARY KEY, recipient_user_id uuid, event text, status text NOT NULL DEFAULT 'pending',
  failure_reason text, title text, body text, url text, related_entity_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(), sent_at timestamptz);
CREATE TABLE public.push_subscriptions (
  id uuid PRIMARY KEY, user_id uuid NOT NULL, is_active boolean NOT NULL DEFAULT true, transport text,
  last_receipt_at timestamptz, last_failure_reason text, updated_at timestamptz);
CREATE TABLE smarter_private.push_device_receipts (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, push_outbox_id uuid NOT NULL, subscription_id uuid NOT NULL,
  received_at timestamptz, displayed_at timestamptz);
INSERT INTO public.profiles VALUES
  ('{OP}', '+15550000001', true), ('{UNVERIFIED}', '+15550000002', false),
  ('{FCM_USER}', '+15550000003', true), ('{NOPHONE}', '  ', true);
INSERT INTO public.push_subscriptions (id, user_id, is_active, transport) VALUES
  ('{SUB_OP}', '{OP}', true, 'webpush'),
  ('{SUB_FCM_WEB}', '{FCM_USER}', true, NULL),
  ('{SUB_FCM_APP}', '{FCM_USER}', true, 'fcm');
"""


def outbox(n, user, event, status, *, age_min=10, sent_age_min=None, reason=None, amount=None, read=False):
    """One notice + its outbox row. age in minutes before now."""
    data = 'NULL' if amount is None else f"'{json.dumps({'amount': amount})}'::jsonb"
    sent = 'NULL' if sent_age_min is None else f"now() - interval '{sent_age_min} minutes'"
    r = 'NULL' if reason is None else f"'{reason}'"
    return (f"INSERT INTO public.notifications (id, user_id, type, data, read) VALUES ('{nid(n)}', '{user}', '{event}', {data}, {str(read).lower()});\n"
            f"INSERT INTO public.push_outbox (id, recipient_user_id, event, status, failure_reason, title, body, url, related_entity_id, created_at, sent_at) "
            f"VALUES ('{u(n)}', '{user}', '{event}', '{status}', {r}, 'T{n}', 'B{n}', '/x', '{nid(n)}', now() - interval '{age_min} minutes', {sent});\n")


CASES = ''.join([
    outbox(1, OP, 'club_invite_joined', 'skipped', reason='no_subscription'),            # yes: no device
    outbox(2, OP, 'club_invite_joined', 'failed', reason='http_500'),                     # yes: all failed
    outbox(3, OP, 'club_invite_joined', 'sent', sent_age_min=8),                          # yes: receipt minted, not displayed
    outbox(4, OP, 'club_invite_joined', 'sent', sent_age_min=8),                          # no: displayed
    outbox(5, OP, 'club_invite_joined', 'sent', sent_age_min=8),                          # no: no receipt minted (no proof)
    outbox(6, OP, 'club_invite_joined', 'skipped', reason='no_subscription', age_min=2),  # no: inside the wait
    outbox(7, OP, 'club_invite_joined', 'skipped', reason='no_subscription', age_min=90), # no: older than max age
    outbox(8, OP, 'club_invite_joined', 'skipped', reason='quiet_hours'),                 # no: the person's own gate
    outbox(9, OP, 'club_invite_joined', 'skipped', reason='no_subscription', read=True),  # no: read in the bell
    outbox(10, UNVERIFIED, 'club_invite_joined', 'skipped', reason='no_subscription'),    # no: unverified phone
    outbox(11, NOPHONE, 'club_invite_joined', 'skipped', reason='no_subscription'),       # no: blank phone
    outbox(12, OP, 'promo_play_through', 'skipped', reason='no_subscription'),            # no: not in the rules
    outbox(13, OP, 'tournament_cash', 'skipped', reason='no_subscription', amount=7.11),  # no: under min
    outbox(14, OP, 'tournament_cash', 'skipped', reason='no_subscription', amount=40),    # yes
    outbox(15, OP, 'chip_transfer_received', 'skipped', reason='no_subscription'),        # no: min set, no amount
    outbox(16, FCM_USER, 'club_invite_joined', 'sent', sent_age_min=8),                  # no: FCM device cannot receipt
    outbox(17, FCM_USER, 'club_invite_joined', 'skipped', reason='no_subscription'),      # yes
    outbox(18, OP, 'club_invite_joined', 'sent', sent_age_min=8),                         # yes: received but not displayed
    outbox(19, OP, 'club_invite_joined', 'pending'),                                      # no: still being delivered
]) + f"""
INSERT INTO smarter_private.push_device_receipts (push_outbox_id, subscription_id) VALUES ('{u(3)}', '{SUB_OP}');
INSERT INTO smarter_private.push_device_receipts (push_outbox_id, subscription_id, received_at, displayed_at)
  VALUES ('{u(4)}', '{SUB_OP}', now(), now());
INSERT INTO smarter_private.push_device_receipts (push_outbox_id, subscription_id) VALUES ('{u(16)}', '{SUB_FCM_WEB}');
INSERT INTO smarter_private.push_device_receipts (push_outbox_id, subscription_id, received_at)
  VALUES ('{u(18)}', '{SUB_OP}', now());
"""


def pg_bin(name):
    for candidate in (os.environ.get('PG_BIN'), '/usr/lib/postgresql/17/bin', '/usr/lib/postgresql/16/bin'):
        if candidate and Path(candidate, name).exists():
            return str(Path(candidate, name))
    found = shutil.which(name)
    if not found:
        raise SystemExit(f'{name} (PostgreSQL) is required')
    return found


def main():
    os.environ.setdefault('LC_ALL', 'C')
    os.environ.setdefault('LANG', 'C')
    scratch = Path(tempfile.mkdtemp(prefix='notice-sms-', dir=os.environ.get('RUNNER_TEMP') or os.environ.get('TMPDIR')))
    data = scratch / 'data'
    sock = Path(tempfile.mkdtemp(prefix='pgs', dir='/tmp'))
    subprocess.run([pg_bin('initdb'), '-D', str(data), '-U', 'postgres', '-A', 'trust', '--no-locale', '-E', 'UTF8'],
                   check=True, capture_output=True)
    port = str(45000 + os.getpid() % 5000)
    subprocess.run([pg_bin('pg_ctl'), '-D', str(data), '-o', f"-k {sock} -p {port} -c listen_addresses=''",
                    '-l', str(scratch / 'log'), '-w', 'start'], check=True, capture_output=True)
    passed = []
    try:
        def psql(args, text=None):
            return subprocess.run([pg_bin('psql'), '-h', str(sock), '-p', port, '-U', 'postgres', '-d', 'postgres',
                                   '-X', '-q', '-t', '-A', '-v', 'ON_ERROR_STOP=1', *args],
                                  input=text, capture_output=True, text=True)

        def sql(text):
            r = psql(['-c', text])
            assert r.returncode == 0, f'{text}\n{r.stderr}'
            return r.stdout.strip()

        def as_role(role, text):
            return psql(['-c', f'SET ROLE {role}; {text}'])

        def ok(name):
            passed.append(name)

        def candidates(wait=5, max_age=60, limit=200, rules=RULES):
            out = sql(f"SELECT coalesce(string_agg(push_outbox_id::text || '|' || phone || '|' || push_status, ',' ORDER BY push_outbox_id), '') "
                      f"FROM public.fn_notice_sms_backup_candidates('{rules}'::jsonb, {wait}, {max_age}, {limit})")
            return [] if not out else out.split(',')

        def ids(rows):
            return sorted(int(r.split('|')[0][-12:]) for r in rows)

        def claim(n, cap=3, decline=None):
            d = 'NULL' if decline is None else f"'{decline}'"
            return json.loads(sql(f"SELECT public.fn_claim_notice_sms_backup('{u(n)}', {cap}, {d})::text"))

        r = psql(['-f', '-'], FIXTURE)
        assert r.returncode == 0, r.stderr
        r = psql(['-f', str(MIGRATION)])
        assert r.returncode == 0, r.stderr
        ok('migration installs over the production shape')
        r = psql(['-f', str(MIGRATION)])
        assert r.returncode != 0 and 'already installed' in r.stderr, r.stderr
        ok('a second install refuses at the preimage and changes nothing')

        r = psql(['-f', '-'], CASES)
        assert r.returncode == 0, r.stderr

        rows = candidates()
        assert ids(rows) == [1, 2, 3, 14, 17, 18], ids(rows)
        assert all(x.split('|')[1].startswith('+1555') for x in rows)
        ok('candidates: undeliverable or receipted-but-not-displayed only; no proof, displayed, read, unverified, '
           'outside rules, under minimum, FCM device, inside wait and too old are excluded')

        assert ids(candidates(limit=2)) == [1, 2] or len(candidates(limit=2)) == 2
        for bad in ("'[]'::jsonb, 5, 60, 10", f"'{RULES}'::jsonb, 0, 60, 10", f"'{RULES}'::jsonb, 5, 5, 10",
                    f"'{RULES}'::jsonb, 5, 60, 0", f"'{RULES}'::jsonb, 5, 500, 10"):
            r = psql(['-c', f'SELECT * FROM public.fn_notice_sms_backup_candidates({bad})'])
            assert r.returncode != 0 and 'notice_sms_invalid_arguments' in r.stderr, (bad, r.stderr)
        ok('candidate arguments are bounded; out-of-range calls refuse')

        # ---- claim
        c1 = claim(1)
        assert c1['ok'] and c1['result'] == 'sending' and c1['backup_id'], c1
        assert claim(1) == {'ok': False, 'result': 'already_decided'}
        ok('one claim per notice; a second claim is already_decided')

        c2 = claim(2, decline='quiet_hours')
        assert c2['result'] == 'declined' and c2['reason'] == 'quiet_hours', c2
        assert ids(candidates()) == [3, 14, 17, 18]
        ok('a declined decision is recorded with its reason and the notice is no longer a candidate')

        # displayed between candidate read and claim
        sql(f"UPDATE smarter_private.push_device_receipts SET received_at = now(), displayed_at = now() WHERE push_outbox_id = '{u(3)}'")
        c3 = claim(3)
        assert c3['result'] == 'declined' and c3['reason'] == 'displayed_before_claim', c3
        sql(f"UPDATE public.notifications SET read = true WHERE id = '{nid(18)}'")
        c18 = claim(18)
        assert c18['result'] == 'declined' and c18['reason'] == 'read_before_claim', c18
        ok('a notice displayed or read after the candidate read is declined at claim time')

        # daily cap: OP already has 1 sending (n1). cap 2 -> n14 sends, a third sending is capped.
        c14 = claim(14, cap=2)
        assert c14['result'] == 'sending', c14
        sql(outbox(20, OP, 'club_invite_joined', 'skipped', reason='no_subscription'))
        c20 = claim(20, cap=2)
        assert c20['result'] == 'declined' and c20['reason'] == 'daily_cap_2', c20
        c17 = claim(17, cap=2)
        assert c17['result'] == 'sending', 'another recipient has their own cap'
        ok('the daily cap is per recipient and exact; declined rows do not count toward it')

        assert claim(99) == {'ok': False, 'result': 'not_found'}
        r = psql(['-c', f"SELECT public.fn_claim_notice_sms_backup('{u(5)}', 0, NULL)"])
        assert r.returncode != 0 and 'notice_sms_invalid_arguments' in r.stderr
        ok('unknown outbox rows and out-of-range caps refuse')

        # ---- finish
        b1 = c1['backup_id']
        assert sql(f"SELECT public.fn_finish_notice_sms_backup('{b1}', 'sent', NULL, 'SM123')") == 't'
        assert sql(f"SELECT public.fn_finish_notice_sms_backup('{b1}', 'failed', 'x', NULL)") == 'f'
        assert sql(f"SELECT status || ' ' || provider_message_id FROM smarter_private.notice_sms_backups WHERE id = '{b1}'") == 'sent SM123'
        assert sql(f"SELECT public.fn_finish_notice_sms_backup('{c2['backup_id']}', 'sent', NULL, NULL)") == 'f'
        r = psql(['-c', f"SELECT public.fn_finish_notice_sms_backup('{c14['backup_id']}', 'declined', NULL, NULL)"])
        assert r.returncode != 0
        assert sql(f"SELECT public.fn_finish_notice_sms_backup('{c14['backup_id']}', 'unconfirmed', 'timeout', NULL)") == 't'
        ok('finish moves only a sending row, once, to sent/failed/unconfirmed')

        assert sql('SELECT count(*) FROM smarter_private.notice_sms_backups') == '7'
        assert sql("SELECT count(*) FROM smarter_private.notice_sms_backups GROUP BY push_outbox_id HAVING count(*) > 1") == ''
        ok('the record holds exactly one row per decided notice')

        # ---- receipt gap
        sql(f"""INSERT INTO public.push_subscriptions (id, user_id, is_active, transport, last_receipt_at) VALUES
              ('{SUB_GAP}', '{OP}', true, 'webpush', now() - interval '10 days'),
              ('{SUB_GAP_FCM}', '{OP}', true, 'fcm', NULL),
              ('{SUB_GAP_RESET}', '{OP}', true, NULL, NULL)""")

        def note(sub, threshold=3, span=12):
            return json.loads(sql(f"SELECT public.fn_note_push_accepted('{sub}', {threshold}, {span})::text"))

        for i in range(1, 4):
            g = note(SUB_GAP)
            assert g == {'retired': False, 'counted': True, 'accepted_since_receipt': i}, g
        ok('accepted sends count up while no receipt arrives; the threshold alone does not retire')

        sql(f"UPDATE smarter_private.push_subscription_receipt_gaps SET window_started_at = now() - interval '13 hours' WHERE subscription_id = '{SUB_GAP}'")
        g = note(SUB_GAP)
        assert g == {'retired': True, 'counted': True, 'accepted_since_receipt': 4}, g
        assert sql(f"SELECT is_active::text || ' ' || last_failure_reason FROM public.push_subscriptions WHERE id = '{SUB_GAP}'") == 'false no_receipt_4_sends'
        assert note(SUB_GAP) == {'retired': False, 'counted': False}
        ok('threshold plus span retires the webpush subscription as no_receipt_<n>_sends, once')

        assert note(SUB_GAP_FCM) == {'retired': False, 'counted': False}
        ok('an FCM subscription is never counted or retired (it cannot send receipts)')

        note(SUB_GAP_RESET); note(SUB_GAP_RESET)
        sql(f"UPDATE smarter_private.push_subscription_receipt_gaps SET window_started_at = now() - interval '20 hours' WHERE subscription_id = '{SUB_GAP_RESET}'")
        sql(f"UPDATE public.push_subscriptions SET last_receipt_at = now() - interval '1 hour' WHERE id = '{SUB_GAP_RESET}'")
        g = note(SUB_GAP_RESET)
        assert g == {'retired': False, 'counted': True, 'accepted_since_receipt': 1}, g
        assert sql(f"SELECT is_active FROM public.push_subscriptions WHERE id = '{SUB_GAP_RESET}'") == 't'
        ok('a receipt inside the window resets the count and the window')

        r = psql(['-c', f"SELECT public.fn_note_push_accepted('{SUB_GAP_RESET}', 1, 12)"])
        assert r.returncode != 0 and 'push_gap_invalid_arguments' in r.stderr
        ok('receipt-gap arguments are bounded')

        # ---- grants
        calls = (f"SELECT * FROM public.fn_notice_sms_backup_candidates('{RULES}'::jsonb, 5, 60, 10)",
                 f"SELECT public.fn_claim_notice_sms_backup('{u(5)}', 3, NULL)",
                 f"SELECT public.fn_finish_notice_sms_backup('{b1}', 'sent', NULL, NULL)",
                 f"SELECT public.fn_note_push_accepted('{SUB_GAP_RESET}', 3, 12)",
                 'SELECT count(*) FROM smarter_private.notice_sms_backups',
                 'SELECT count(*) FROM smarter_private.push_subscription_receipt_gaps')
        for role in ('anon', 'authenticated'):
            for call in calls:
                r = as_role(role, call)
                assert r.returncode != 0 and 'permission denied' in r.stderr, (role, call, r.stderr)
        for call in calls[:4]:
            r = as_role('service_role', call)
            assert r.returncode == 0, (call, r.stderr)
        for call in calls[4:]:
            r = as_role('service_role', call)
            assert r.returncode != 0 and 'permission denied' in r.stderr
        ok('anon and authenticated execute and read nothing; service_role executes the four functions only')

        proof = next(l for l in MIGRATION.read_text().splitlines() if l.startswith('-- @live-proof: '))[len('-- @live-proof: '):].rstrip(';')
        assert sql(proof) == 't'
        ok('@live-proof evaluates true')
    finally:
        subprocess.run([pg_bin('pg_ctl'), '-D', str(data), '-m', 'immediate', 'stop'], capture_output=True)
        shutil.rmtree(scratch, ignore_errors=True)
        shutil.rmtree(sock, ignore_errors=True)
    for name in passed:
        print(f'PASS {name}')
    print(f'{len(passed)} checks passed')


if __name__ == '__main__':
    main()
