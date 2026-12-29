#!/usr/bin/env python3
"""Native proof for 20261225021708: a promo fee read starts with its interval.

On a real, disposable PostgreSQL it installs the reader production ran before
(from 20261224210848, checked by its md5), measures
it, installs the migration and measures again:
  1. every fee row is identical, for short and long intervals, on both routes
     (the member's own postings and the clock window);
  2. the old reader's cost follows the enforcement date, the new one's follows
     the interval;
  3. a fee with no clock still refuses inside the interval and in the day before
     it, and one older than that no longer stops an unrelated purchase.
No production endpoint or credentials are accepted.
"""
import argparse, json, os, re, shutil, subprocess, sys, tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
MIG = ROOT / 'supabase/migrations'
BEFORE_MD5 = 'c40f7e189402509a2f1c2b549245c24d'
CLUB = '00000000-0000-0000-0000-0000000000c1'
USER = '00000000-0000-0000-0000-0000000000a1'
OTHER = '00000000-0000-0000-0000-0000000000a2'

FIXTURE = f"""
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE TABLE ca_promo_play_through_settings(id boolean PRIMARY KEY, enforced_from timestamptz);
INSERT INTO ca_promo_play_through_settings VALUES(true, now() - interval '38 days');
CREATE TABLE rake_attributions(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), hand_id uuid, player_id uuid,
  club_id uuid, rake_amount numeric, created_at timestamptz, UNIQUE(hand_id, player_id));
CREATE INDEX postings ON rake_attributions(player_id, club_id, created_at) INCLUDE (hand_id, rake_amount);
CREATE INDEX ON rake_attributions(player_id, created_at DESC);
CREATE TABLE ca_promo_cash_hand_clocks(hand_id uuid PRIMARY KEY, accepted_at timestamptz);
CREATE INDEX ON ca_promo_cash_hand_clocks(accepted_at, hand_id);
CREATE TABLE hand_atomic_commits(hand_id uuid PRIMARY KEY, committed_at timestamptz);
CREATE INDEX ON hand_atomic_commits(committed_at, hand_id);
CREATE TABLE accounting_tournament_fee_sources(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), rake_record_id uuid,
  tournament_id uuid, club_id uuid, player_id uuid, charged_at timestamptz, rake_credit numeric, source_charge_ledger_id uuid);
CREATE TABLE tournaments(id uuid PRIMARY KEY, started_at timestamptz);
CREATE TABLE ca_promo_event_fee_consumption_receipts(charge_ledger_id uuid PRIMARY KEY);
CREATE TABLE tournament_unregistration_receipts(tournament_id uuid, user_id uuid, fees_reversed numeric,
  fee_reversal_ids uuid[], fee_source_rake_record_ids uuid[]);
CREATE TABLE tournament_cancellation_receipts(tournament_id uuid, fee_reversal_ids uuid[], total_rake_after numeric,
  total_rake_before numeric, fees_reversed numeric);
CREATE TABLE rake_records(id uuid PRIMARY KEY, tournament_id uuid, is_tournament boolean, rake_amount numeric, source text, metadata jsonb);
CREATE FUNCTION fn_ca_promo_original_entry_fee_events(p_club uuid, p_user uuid, p_from timestamptz, p_to timestamptz)
  RETURNS TABLE(earned_at timestamptz, fee_credit numeric) LANGUAGE sql STABLE AS $$ SELECT NULL::timestamptz, NULL::numeric WHERE false $$;
CREATE FUNCTION fn_ca_promo_cash_fee_clock_missing(p_hand uuid) RETURNS numeric LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'promo_cash_fee_original_hand_clock_missing: %', p_hand USING ERRCODE='23514'; END $$;
-- 38 days of play, one hand every 10 minutes, posted 0.3 s to 12 s after its hand
-- was accepted. Every seventh hand has only its original commit.
CREATE TABLE plays AS SELECT md5('h'||n)::uuid AS hand, now() - interval '38 days' + n * interval '10 minutes' AS at, n
  FROM generate_series(1, 38*144-1) n;
INSERT INTO ca_promo_cash_hand_clocks SELECT hand, at FROM plays WHERE n % 7 <> 0;
INSERT INTO hand_atomic_commits SELECT hand, at FROM plays;
INSERT INTO rake_attributions(hand_id, player_id, club_id, rake_amount, created_at)
  SELECT hand, '{USER}', '{CLUB}', round((0.01 + (n % 40) * 0.01)::numeric, 2), at + make_interval(secs => 0.3 + n % 12) FROM plays;
-- A light player on the same platform.
INSERT INTO rake_attributions(hand_id, player_id, club_id, rake_amount, created_at)
  SELECT hand, '{OTHER}', '{CLUB}', 0.05, at + interval '1 second' FROM plays WHERE n % 50 = 0;
INSERT INTO accounting_tournament_fee_sources(rake_record_id, tournament_id, club_id, player_id, charged_at, rake_credit)
  SELECT gen_random_uuid(), gen_random_uuid(), '{CLUB}', '{USER}', at, 1.25 FROM plays WHERE n % 200 = 0;
-- Every second event has started; an entry fee counts only from the start.
INSERT INTO tournaments SELECT tournament_id, CASE WHEN row_number() OVER (ORDER BY charged_at) % 2 = 0 THEN charged_at END
  FROM accounting_tournament_fee_sources;
VACUUM ANALYZE;
"""


def body(name: str, pattern: str) -> str:
    text = next(MIG.glob(name)).read_text()
    m = re.search(pattern, text, re.S)
    assert m, f'{name}: {pattern} not found'
    return m.group(0)


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('--pg-bin', type=Path, required=True)
    pg = ap.parse_args().pg_bin.resolve()
    if os.environ.get('DATABASE_URL'):
        raise SystemExit('remote database forbidden')
    scratch = Path(tempfile.mkdtemp(prefix='pfw-'))
    results = []

    def q(sql: str):
        return subprocess.run([str(pg / 'psql'), '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', str(scratch), '-p', '54461',
                               '-U', 'postgres', '-d', 'postgres'], input=sql, text=True, capture_output=True, timeout=60)

    def ok(sql: str) -> str:
        p = q(sql)
        if p.returncode:
            raise RuntimeError(p.stderr[:2000] + '\n' + sql[:300])
        return p.stdout.strip()

    def check(label: str, good) -> None:
        results.append(bool(good))
        print(('PASS ' if good else 'FAIL ') + label, flush=True)

    def rows(user: str, ago: str, end: str) -> str:
        return ok(f"SELECT count(*)||':'||md5(string_agg(earned_at::text||'/'||fee_credit, ',' ORDER BY earned_at, fee_credit))"
                  f" FROM fn_ca_promo_fee_events('{CLUB}','{user}', '{end}'::timestamptz - interval '{ago}', '{end}'::timestamptz)")

    def read(ago: str) -> int:
        """Index entries of rake_attributions one call returns."""
        return int(ok(f"""BEGIN;
SELECT count(*) FROM fn_ca_promo_fee_events('{CLUB}','{USER}', now() - interval '{ago}', now()) \\g /dev/null
SELECT sum(pg_stat_get_xact_tuples_returned(indexrelid)) + pg_stat_get_xact_tuples_returned('rake_attributions'::regclass)
  FROM pg_index WHERE indrelid = 'rake_attributions'::regclass;
ROLLBACK;"""))

    def missing(ago: str) -> str:
        return (f"BEGIN; INSERT INTO rake_attributions(hand_id, player_id, club_id, rake_amount, created_at)"
                f" VALUES (gen_random_uuid(), '{USER}', '{CLUB}', 5, now() - interval '{ago}');"
                f" SELECT count(*) FROM fn_ca_promo_fee_events('{CLUB}','{USER}', now() - interval '4 days', now()); ROLLBACK;")

    def refuses(sql: str) -> bool:
        p = q(sql)
        return p.returncode != 0 and 'promo_cash_fee_original_hand_clock_missing' in p.stderr

    env = dict(os.environ, LC_ALL='C')
    started = False
    try:
        subprocess.run([pg / 'initdb', '-D', scratch / 'data', '-U', 'postgres', '-A', 'trust'], check=True, capture_output=True, env=env)
        subprocess.run([pg / 'pg_ctl', '-D', scratch / 'data', '-w', '-o', f"-p 54461 -k {scratch} -c listen_addresses='' -c fsync=off",
                        '-l', scratch / 'server.log', 'start'], check=True, capture_output=True, env=env)
        started = True
        ok(FIXTURE)
        ok(body('20261224210848_*.sql', r'CREATE OR REPLACE FUNCTION public\.fn_ca_promo_fee_events\(.*?\$function\$.*?\$function\$;'))
        ok("REVOKE ALL ON FUNCTION fn_ca_promo_fee_events(uuid,uuid,timestamptz,timestamptz) FROM PUBLIC")
        check('starts from the body production ran', ok("SELECT md5(pg_get_functiondef('fn_ca_promo_fee_events'::regproc))") == BEFORE_MD5)

        # Each query starts its own transaction. Job 162312911609 crossed 07:00 UTC
        # between reads. Compare both adjacent hours without resampling the clock.
        ends = ok("SELECT t::text || '|' || (t - interval '1 hour')::text FROM (SELECT date_trunc('hour', now()) AS t) bounds").split('|')
        windows = [(u, w, end) for end in ends for u in (USER, OTHER) for w in ('1 hour', '4 days', '20 days', '37 days', '60 days')]
        before = {k: rows(*k) for k in windows}
        check('moving the cutoff one hour changes the fee rows',
              len(ends) == 2 and before[USER, '4 days', ends[0]] != before[USER, '4 days', ends[1]])
        old4 = read('4 days')
        check('before: four days of fees read 38 days of postings', old4 > 5000)
        check('before: a clockless fee from 30 days ago stops a four-day read', refuses(missing('30 days')))

        ok(next(MIG.glob('20261225021708_*.sql')).read_text())
        after = {k: rows(*k) for k in windows}
        check('every interval returns the identical fee rows', before == after and all(after[USER, w, end].split(':')[0].isdigit() and int(after[USER, w, end].split(':')[0]) > 0 for end in ends for w in ('4 days', '20 days', '37 days', '60 days')))
        fees = ok(f"SELECT count(*) FILTER (WHERE fee_credit = 1.25)||'/'||(SELECT count(*) FROM tournaments WHERE started_at IS NOT NULL)"
                  f" FROM fn_ca_promo_fee_events('{CLUB}','{USER}', now() - interval '60 days', now())").split('/')
        check('an entry fee still counts only once its event has started', fees[0] == fees[1] != '0')
        new4, new20 = read('4 days'), read('20 days')
        print(f'postings read for 4 days: {old4} before, {new4} after; for 20 days: {new20}', flush=True)
        check('after: four days of fees read about five days of postings', new4 < 3 * 5 * 144)
        check('after: the cost follows the interval', new20 > 2 * new4)
        cost = read('4 days')
        ok("UPDATE ca_promo_play_through_settings SET enforced_from = now() - interval '400 days'")
        check('after: an older enforcement date costs nothing', read('4 days') == cost)
        ok("UPDATE ca_promo_play_through_settings SET enforced_from = now() - interval '38 days'")

        check('a clockless fee inside the interval still refuses', refuses(missing('2 days')))
        check('a clockless fee in the day before the interval still refuses', refuses(missing('4 days 12 hours')))
        check('a clockless fee from 30 days ago no longer stops a four-day read', q(missing('30 days')).returncode == 0)
        check('no browser role can run it', ok("SELECT bool_or(has_function_privilege(r,'fn_ca_promo_fee_events(uuid,uuid,timestamptz,timestamptz)','EXECUTE')) FROM unnest(ARRAY['anon','authenticated','service_role']) r") == 'f')
        # The clock window route, forced: more postings than hands in the interval.
        ok(f"""INSERT INTO rake_attributions(hand_id, player_id, club_id, rake_amount, created_at)
  SELECT md5('x'||n)::uuid, '{OTHER}', '{CLUB}', 0, now() - interval '20 hours' FROM generate_series(1, 400) n;
INSERT INTO hand_atomic_commits SELECT md5('x'||n)::uuid, now() - interval '20 hours' FROM generate_series(1, 400) n;""")
        route = ok(f"SELECT count(*) FROM fn_ca_promo_fee_events('{CLUB}','{OTHER}', now() - interval '1 hour', now())")
        direct = ok(f"""SELECT count(*) FROM rake_attributions a JOIN hand_atomic_commits c USING (hand_id)
  WHERE a.player_id='{OTHER}' AND c.committed_at >= now() - interval '1 hour' AND c.committed_at < now()""")
        check('the clock window route returns the same fees as a direct join', route == direct)
        check('the clock window route still refuses a clockless fee in the day before', refuses(
            f"BEGIN; INSERT INTO rake_attributions(hand_id, player_id, club_id, rake_amount, created_at) VALUES (gen_random_uuid(), '{OTHER}', '{CLUB}', 5, now() - interval '10 hours');"
            f" SELECT count(*) FROM fn_ca_promo_fee_events('{CLUB}','{OTHER}', now() - interval '1 hour', now()); ROLLBACK;"))
    finally:
        if started:
            subprocess.run([pg / 'pg_ctl', '-D', scratch / 'data', '-m', 'immediate', 'stop'], capture_output=True, env=env)
        shutil.rmtree(scratch, ignore_errors=True)
    passed = all(results) and len(results) >= 15
    print(json.dumps({'status': 'passed' if passed else 'failed', 'checks': len(results)}))
    return 0 if passed else 1


if __name__ == '__main__':
    sys.exit(main())
