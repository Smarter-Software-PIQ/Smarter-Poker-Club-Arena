#!/usr/bin/env python3
"""Settle whole leaderboard prize weeks on PG17 with the real payout owners.

A prize rule change runs here before it can reach a player: a tie, too few
players who can win, a winner with a richer wallet at an outside club, accounts
under review, a short promo wallet, a retry and a replay."""
import argparse, json, os, shutil, subprocess, tempfile
from pathlib import Path

ap = argparse.ArgumentParser()
ap.add_argument('--pg-bin', type=Path, required=True)
ap.add_argument('--scratch', type=Path, required=True)
a = ap.parse_args()
root = Path(__file__).resolve().parents[2]
fixture = root / 'scripts/ci/fixtures/leaderboard-prize-rules'
migration = next((root / 'supabase/migrations').glob('20261231034954_*.sql')).read_text()
a.scratch.mkdir(parents=True, exist_ok=True)
base = Path(tempfile.mkdtemp(prefix='lp-', dir=a.scratch))
started = False
UNION = 'fade0000-0000-0000-0000-000000000001'
SERVICE = '{"role":"service_role"}'


def run(args, text=None, error=None):
    r = subprocess.run([str(x) for x in args], input=text, text=True, capture_output=True, timeout=120,
                       env={**os.environ, 'TMPDIR': str(base), 'LC_ALL': 'C', 'PGOPTIONS': '-c timezone=UTC'})
    if error:
        assert r.returncode and error in r.stderr, (error, r.stdout + r.stderr)
    else:
        assert r.returncode == 0, r.stdout + r.stderr
    return r.stdout.strip()


def q(sql, now=None, claims=SERVICE, error=None):
    head = f"SET request.jwt.claims='{claims}';" + (f"SET t.now='{now}';" if now else '')
    return run([a.pg_bin / 'psql', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', base, '-U', 'postgres', '-d', 'postgres'], head + sql, error)


def player(n):
    return f'00000000-0000-4000-8000-{n:012d}'


def paid(where="start_date>='2027-01-03'"):
    rows = q(f"SELECT right(user_id::text,2)||':'||rank||'='||payout_amount FROM leaderboard_payouts WHERE {where} ORDER BY rank,user_id")
    return rows.split('\n') if rows else []


def wallet():
    return float(q('SELECT promo_wallet FROM union_wallets'))


try:
    run([a.pg_bin / 'initdb', '-D', base / 'd', '-U', 'postgres', '-A', 'trust', '--no-locale', '--encoding=UTF8'])
    run([a.pg_bin / 'pg_ctl', '-D', base / 'd', '-l', base / 'log', '-o', f"-h '' -k {base}", '-w', 'start'])
    started = True
    q((fixture / 'schema.sql').read_text())
    q((fixture / 'seed.sql').read_text())
    q(migration)
    # Only the clock moves; every function body is the installed one.
    q("""DO $c$ DECLARE r record; d text; BEGIN
      FOR r IN SELECT p.oid FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace JOIN pg_language l ON l.oid=p.prolang
        WHERE n.nspname IN ('public','smarter_private') AND l.lanname IN ('plpgsql','sql') AND p.proname<>'tnow' LOOP
        d:=pg_get_functiondef(r.oid);
        IF d ~ '(now\\(\\)|CURRENT_TIMESTAMP)' THEN EXECUTE replace(replace(d,'CURRENT_TIMESTAMP','public.tnow()'),' now()',' public.tnow()'); END IF;
      END LOOP; END $c$;
      ALTER TABLE leaderboard_prize_holds ALTER held_at SET DEFAULT public.tnow();""")

    # The live places: Horses and staff outrank everybody and hold none of them.
    me = '{"role":"authenticated","sub":"%s"}'
    live = json.loads(q(f"SELECT fn_leaderboard_prize_standings('{UNION}')", '2027-01-06 18:00Z', me % player(20)))
    assert [(p['place'], p['user_id'][-2:], p['amount']) for p in live['places']] == [
        (1, '10', 120), (2, '11', 90), (3, '12', 62.5), (3, '13', 62.5), (5, '14', 45), (6, '15', 35),
        (7, '16', 30), (8, '17', 25), (9, '18', 18), (10, '19', 12)], live
    assert live['me']['place'] == 11 and live['me']['next_value'] - live['me']['value'] == 10, live['me']
    outsider = json.loads(q(f"SELECT fn_leaderboard_prize_standings('{UNION}')", '2027-01-06 18:00Z', me % player(31)))
    assert outsider['me']['eligible'] is False

    # One reminder on the last day, never earlier and never twice.
    assert 'Not The Last Day' in q('SELECT fn_ca_leaderboard_last_day_reminder()', '2027-01-06 18:00Z')
    assert json.loads(q('SELECT fn_ca_leaderboard_last_day_reminder()', '2027-01-09 17:10Z'))['sent'] == 14
    assert json.loads(q('SELECT fn_ca_leaderboard_last_day_reminder()', '2027-01-09 17:10Z'))['sent'] == 0

    # The round promised before the rule still pays exactly as promised.
    q('SELECT fn_settle_due_leaderboards()', '2027-01-04 08:00Z')
    assert paid("start_date<'2027-01-03'") == ['01:1=250.00', '02:2=150.00', '03:3=100.00']

    # A short wallet pays nobody, raises one alert, and the next hour pays.
    q('UPDATE union_wallets SET promo_wallet=100')
    assert json.loads(q('SELECT fn_settle_due_leaderboards()', '2027-01-11 08:00Z'))['failed'] == 1
    q('SELECT fn_ca_leaderboard_payout_watch()', '2027-01-11 08:25Z')
    assert paid() == [] and wallet() == 100
    assert q("SELECT count(*) FROM financial_alerts WHERE severity='critical' AND NOT resolved AND message LIKE '%payout failed%'") == '1'
    q('UPDATE union_wallets SET promo_wallet=550')
    q('SELECT fn_ca_leaderboard_payout_watch()', '2027-01-11 09:25Z')
    assert paid() == ['10:1=120.00', '11:2=90.00', '12:3=62.50', '13:3=62.50', '16:7=30.00', '17:8=25.00']
    assert wallet() == 160 and q('SELECT count(*) FROM financial_alerts WHERE NOT resolved') == '0'
    assert q("SELECT string_agg(right(user_id::text,2)||'='||amount,' ' ORDER BY place) FROM leaderboard_prize_holds WHERE status='held'") == '14=45.00 15=35.00 18=18.00 19=12.00'
    # The richest wallet is at an outside club; the prize lands in Midway.
    assert q(f"SELECT string_agg(c.name||'='||m.chip_balance,' ' ORDER BY c.name) FROM club_members m JOIN clubs c ON c.id=m.club_id WHERE m.user_id='{player(10)}'") == 'Kings=130.00 Outside=99999'
    q('SELECT fn_ca_leaderboard_payout_watch()', '2027-01-11 10:25Z')
    assert wallet() == 160

    # Reviews: one clears, one is found against, one lapses, one is linked to a winner.
    q(f"UPDATE anti_cheat_flags SET status='dismissed',reviewed_at='2027-01-12' WHERE player_id='{player(18)}'")
    q(f"UPDATE anti_cheat_flags SET status='actioned',reviewed_at='2027-01-12' WHERE player_id='{player(19)}'")
    q('SELECT fn_ca_leaderboard_payout_watch()', '2027-01-12 08:25Z')
    for _ in range(2):
        q('SELECT fn_ca_leaderboard_payout_watch()', '2027-01-14 10:25Z')
    assert q("SELECT string_agg(right(user_id::text,2)||'='||status,' ' ORDER BY place) FROM leaderboard_prize_holds") == '14=released 15=held 18=released 19=withheld'
    assert wallet() == 550 - 390 - 18 - 45
    assert q("SELECT count(*) FROM financial_alerts WHERE NOT resolved AND message LIKE 'Two linked accounts%'") == '1'

    # Everybody was told once, and no notice failed.
    assert q("SELECT count(*) FROM notifications WHERE type='leaderboard_prize' AND data->>'held'='true'") == '4'
    assert q("SELECT count(*) FROM notifications WHERE type='leaderboard_prize' AND data->>'held'='false'") == '11'
    assert q('SELECT count(*) FROM npf') == '0'
    winners = json.loads(q(f"SELECT fn_leaderboard_last_winners('{UNION}')", '2027-01-14 10:25Z', me % player(20)))
    assert len(winners['winners']) == 8

    # Fewer players than prizes: the rest stays in the wallet.
    q(f"DELETE FROM stub WHERE wk='2027-01-10'; INSERT INTO stub VALUES ('{UNION}','2027-01-10','{player(20)}',50),('{UNION}','2027-01-10','{player(1)}',9000); UPDATE union_wallets SET promo_wallet=500")
    q('SELECT fn_settle_due_leaderboards()', '2027-01-18 08:00Z')
    assert paid("start_date='2027-01-10'") == ['20:1=120.00'] and wallet() == 380
    print(json.dumps({'qualification': 'passed', 'real_payout_owners': True, 'weeks_settled': 3, 'production_money': False}))
finally:
    if started:
        run([a.pg_bin / 'pg_ctl', '-D', base / 'd', '-m', 'immediate', '-w', 'stop'])
    shutil.rmtree(base)
