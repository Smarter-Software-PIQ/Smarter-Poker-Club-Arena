#!/usr/bin/env python3
"""REFERRAL MILESTONES COUNT THE REFERRALS ON RECORD (2026-12-22).

Runs the real migration over the body read from production, in a throwaway
PostgreSQL. First it proves the defect (ten completed referrals, "milestone not
reached"), then every rule of the claim. The diamond journal is a stand-in that
keeps the real one's reference_id idempotence.
"""
import json, os, pathlib, shutil, subprocess, tempfile

ROOT = pathlib.Path(__file__).resolve().parents[2]
MIGRATION = ROOT / 'supabase/migrations/20261222143350_referral_milestones_count_recorded_referrals.sql'
BEFORE = ROOT / 'scripts/ci/fixtures/referral-milestones/live-before.sql'
PG = pathlib.Path(os.environ.get('PG_BIN', '/usr/lib/postgresql/17/bin'))
work = pathlib.Path(tempfile.mkdtemp(prefix='ref-ms-'))
owner = []
if os.geteuid() == 0:
    shutil.chown(work, 'postgres')
    owner = ['runuser', '-u', 'postgres', '--']
PSQL = [str(PG / 'psql'), '-X', '-v', 'ON_ERROR_STOP=1', '-h', str(work), '-p', '54329', '-U', 'postgres', '-tA']
passed = 0


def run(args, sql=None):
    return subprocess.run([str(a) for a in args], input=sql, text=True, capture_output=True)


def q(sql):
    r = run(PSQL + ['-q'], sql)
    if r.returncode:
        raise RuntimeError(r.stderr)
    return r.stdout.strip()


def check(name, ok, detail=''):
    global passed
    if not ok:
        raise SystemExit(f'FAILED: {name} {detail}')
    passed += 1
    print('ok', name)


def user(n):
    return f'00000000-0000-4000-8000-{n:012d}'


def claim(uid, milestone, session='true'):
    out = q(f"SET ROLE authenticated; SET test.uid='{uid}'; SET test.live='{session}'; "
            f"SELECT public.fn_claim_referral_milestone({milestone});")
    return json.loads(out)


def refer(referrer, first, count, status='completed', confirmed='now()'):
    q(f"INSERT INTO auth.users SELECT ('00000000-0000-4000-9000-'||lpad(g::text,12,'0'))::uuid, {confirmed} "
      f"FROM generate_series({first},{first + count - 1}) g")
    q(f"INSERT INTO referrals(referrer_id,referee_id,status) SELECT '{referrer}', "
      f"('00000000-0000-4000-9000-'||lpad(g::text,12,'0'))::uuid,'{status}' "
      f"FROM generate_series({first},{first + count - 1}) g")


SCHEMA = """
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE SCHEMA auth; GRANT USAGE ON SCHEMA auth TO PUBLIC;
CREATE TABLE auth.users(id uuid PRIMARY KEY, email_confirmed_at timestamptz);
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
  $$SELECT coalesce(nullif(current_setting('test.uid',true),''),
    nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'sub')::uuid$$;
CREATE FUNCTION fn_caller_session_is_live() RETURNS boolean LANGUAGE sql STABLE AS
  $$SELECT coalesce(current_setting('test.live',true),'')='true'
    OR coalesce(nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'role','')='service_role'$$;
CREATE TABLE referrals(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), referrer_id uuid NOT NULL,
  referee_id uuid NOT NULL UNIQUE, status text NOT NULL);
CREATE TABLE referral_redemptions(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), referrer_id uuid, referee_id uuid);
CREATE TABLE referral_milestone_claims(user_id uuid, milestone integer, diamonds_awarded numeric,
  created_at timestamptz DEFAULT now(), PRIMARY KEY(user_id,milestone));
CREATE TABLE diamond_transactions(user_id uuid, amount bigint, transaction_type text, reference_id text,
  UNIQUE(user_id,reference_id));
CREATE FUNCTION add_diamonds_to_balance(p_user uuid, p_amount integer, p_type text, p_description text, p_ref text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER AS $$
BEGIN
  IF current_setting('test.frozen',true)='true' THEN
    RETURN jsonb_build_object('success',false,'error','diamond_issuance_frozen'); END IF;
  INSERT INTO public.diamond_transactions VALUES(p_user,p_amount,p_type,p_ref);
  RETURN jsonb_build_object('success',true);
EXCEPTION WHEN unique_violation THEN
  RETURN jsonb_build_object('success',false,'error','duplicate_reference');
END $$;
"""

try:
    for cmd in ([PG / 'initdb', '-D', work / 'd', '-U', 'postgres', '-A', 'trust'],
                [PG / 'pg_ctl', '-D', work / 'd', '-l', work / 'log', '-w', 'start',
                 '-o', f"-k {work} -p 54329 -c listen_addresses=''"]):
        r = run(owner + cmd)
        if r.returncode:
            raise RuntimeError(r.stdout + r.stderr)
    q(SCHEMA + BEFORE.read_text())
    q('GRANT EXECUTE ON FUNCTION fn_claim_referral_milestone(integer) TO authenticated')
    ten, four, waiting, all_of_them = user(1), user(2), user(3), user(4)
    refer(ten, 1, 10)
    refer(four, 101, 4)
    refer(waiting, 201, 4)
    refer(waiting, 205, 1, 'pending')
    refer(all_of_them, 301, 140)
    before = claim(ten, 5)
    check('BEFORE: ten completed referrals are answered milestone not reached',
          before == {'success': False, 'error': 'milestone not reached', 'referrals': 0}, str(before))

    q(MIGRATION.read_text())
    check('installing the fix pays nobody', q('SELECT count(*) FROM diamond_transactions') == '0')
    check('five referrals pay 250', claim(ten, 5).get('awarded') == 250)
    check('ten referrals pay 500', claim(ten, 10).get('awarded') == 500)
    check('a second claim is refused', claim(ten, 5).get('error') == 'milestone already claimed')
    check('twenty five is not reached and says the true count',
          claim(ten, 25) == {'success': False, 'error': 'milestone not reached', 'referrals': 10})
    check('exactly one credit per milestone', q(
        f"SELECT count(*)||':'||sum(amount) FROM diamond_transactions WHERE user_id='{ten}'") == '2:750')
    check('four referrals pay nothing', claim(four, 5).get('referrals') == 4)
    check('a pending referral does not count yet', claim(waiting, 5).get('referrals') == 4)
    q(f"UPDATE referrals SET status='completed' WHERE referrer_id='{waiting}'")
    check('it counts once completed', claim(waiting, 5).get('awarded') == 250)
    paid = [claim(all_of_them, m).get('awarded') for m in (5, 10, 25, 50)]
    check('every milestone pays its own amount', paid == [250, 500, 1500, 5000], str(paid))
    check('an unknown milestone pays nothing', claim(all_of_them, 6).get('error') == 'unknown milestone')

    forged = user(6)
    refer(forged, 601, 4)
    refer(forged, 605, 1, confirmed='NULL')
    q(f"INSERT INTO referrals(referrer_id,referee_id,status) VALUES('{forged}',gen_random_uuid(),'completed')")
    check('a row from an unconfirmed or unknown account does not count', claim(forged, 5).get('referrals') == 4)
    refer(four, 111, 1)
    for label, sql, needle in (
        ('a dead session is refused', f"SET ROLE authenticated; SET test.uid='{four}'; SET test.live='false'; ", 'SESSION_REVOKED'),
        ('a refused credit is an error', f"SET ROLE authenticated; SET test.uid='{four}'; SET test.live='true'; SET test.frozen='true'; ", 'could not be credited'),
        ('a visitor cannot call it', 'SET ROLE anon; ', 'permission denied'),
    ):
        r = run(PSQL + ['-q'], sql + 'SELECT public.fn_claim_referral_milestone(5);')
        check(label, r.returncode != 0 and needle in r.stderr, r.stderr)
    check('a refused credit leaves no claim, so the player can still be paid', claim(four, 5).get('awarded') == 250)

    race = user(5)
    refer(race, 501, 5)
    sql = (f"SET ROLE authenticated; SET test.uid='{race}'; SET test.live='true'; "
           "SELECT public.fn_claim_referral_milestone(5);")
    procs = [subprocess.Popen(PSQL + ['-q', '-c', sql], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
             for _ in range(6)]
    for p in procs:
        p.communicate()
    check('six claims at once pay once', q(
        f"SELECT count(*) FROM diamond_transactions WHERE user_id='{race}'") == '1')
    r = run(PSQL + ['-q'], MIGRATION.read_text())
    check('the file refuses a body it was not written against', 're-read it first' in r.stderr, r.stderr)
    print(f'referral milestones: {passed} checks passed')
finally:
    run(owner + [PG / 'pg_ctl', '-D', work / 'd', '-m', 'immediate', 'stop'])
    shutil.rmtree(work, ignore_errors=True)
