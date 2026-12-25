#!/usr/bin/env python3
"""The add-on field's promo fees are added up before the break, without the event's lane (2026-12-25).

Runs fn_ca_ready_tournament_addon_fees, exactly as migration 20261225055423 writes it, on a throwaway PostgreSQL with a
stub sum that takes 0.5 s. It must reach every player who holds promo chips exactly once across the parts and nobody
else, keep what it did when its time is up, survive one player's failure, and finish while another session holds the
event's purchase lane and the tournament's row.
"""
from pathlib import Path
import argparse, json, os, shutil, subprocess, sys, tempfile
R = Path(__file__).resolve().parents[2]
SQL = next((R / 'supabase/migrations').glob('20261225055423_*.sql')).read_text()
a = SQL.index('CREATE OR REPLACE FUNCTION public.fn_ca_ready_tournament_addon_fees(')
FN = SQL[a:SQL.index('$fn_ready_addon_fees$;', a) + 22]
SEED = r"""
CREATE TABLE tournaments(id uuid PRIMARY KEY);
CREATE TABLE tournament_players(tournament_id uuid, user_id uuid, club_id uuid, status text, chips integer, add_on boolean);
CREATE TABLE ca_promo_play_through_settings(id boolean, enforced_from timestamptz);
CREATE TABLE ca_promo_play_through_grants(id uuid, club_id uuid, user_id uuid, closed_at timestamptz);
CREATE TABLE ca_promo_principal_custody(grant_id uuid, kind text, entity_id uuid, amount numeric);
CREATE TABLE summed(user_id uuid); CREATE TABLE froze(yes boolean);
CREATE FUNCTION fn_caller_is_engine() RETURNS boolean LANGUAGE sql AS 'SELECT true';
CREATE FUNCTION fn_platform_frozen() RETURNS boolean LANGUAGE sql AS 'SELECT EXISTS(SELECT 1 FROM froze)';
CREATE FUNCTION fn_ca_promo_fee_state_ensure(c uuid, u uuid) RETURNS void LANGUAGE plpgsql AS $$
BEGIN IF u = md5('u3')::uuid THEN RAISE EXCEPTION 'this player fails'; END IF;
 PERFORM pg_sleep(0.5); INSERT INTO summed VALUES (u); END $$;
INSERT INTO tournaments VALUES (md5('t')::uuid);
INSERT INTO ca_promo_play_through_settings VALUES (true, now() - interval '1 day');
-- 1-24 hold promo chips. 25 holds none, 26 bought, 27 is out, 28's promo is closed, 29's chips are not in the wallet.
INSERT INTO tournament_players SELECT md5('t')::uuid, md5('u'||g)::uuid, md5('c')::uuid,
 CASE WHEN g=27 THEN 'eliminated' ELSE 'playing' END, CASE WHEN g=27 THEN 0 ELSE 100 END, g=26 FROM generate_series(1,29) g;
INSERT INTO ca_promo_play_through_grants SELECT md5('g'||g)::uuid, md5('c')::uuid, md5('u'||g)::uuid, CASE WHEN g=28 THEN now() END FROM generate_series(1,29) g;
INSERT INTO ca_promo_principal_custody SELECT md5('g'||g)::uuid, CASE WHEN g=29 THEN 'event' ELSE 'player_wallet' END, md5('u'||g)::uuid, CASE WHEN g=25 THEN 0 ELSE 5 END FROM generate_series(1,29) g;
"""
LANE = ("BEGIN; SELECT pg_advisory_xact_lock(hashtextextended('ca:tournament-rebuy-lane:v1:'||md5('t')::uuid::text,0));"
        "SELECT 1 FROM tournaments FOR UPDATE; SELECT pg_sleep(60);")
p = argparse.ArgumentParser(); p.add_argument('--pg-bin', default='/usr/lib/postgresql/17/bin'); p.add_argument('--port', default='55497')
o = p.parse_args(); d = tempfile.mkdtemp(prefix='addon-fees-', dir='/tmp'); env = {**os.environ, 'PGHOST': d, 'PGPORT': o.port, 'PGUSER': 'proof', 'PGDATABASE': 'postgres'}
def pg(n, *x, **k): return subprocess.run([f'{o.pg_bin}/{n}', *x], env=env, text=True, capture_output=True, **k)
def sql(q):
    r = pg('psql', '-XqAtv', 'ON_ERROR_STOP=1', input=q)
    if r.returncode: sys.exit(f'FAIL  {r.stderr[-600:]}')
    return r.stdout.strip()
def ask(part, parts, after):
    c = f"'{after}'" if after else 'NULL'
    return json.loads(sql(f"SET statement_timeout='8s'; SELECT fn_ca_ready_tournament_addon_fees(md5('t')::uuid,{part},{parts},{c});"))
def need(ok, what):
    if not ok: sys.exit(f'FAIL  {what}')
    print(f'PASS  {what}')
lane = None
try:
    r = pg('initdb', '-D', d + '/d', '-U', 'proof', '-A', 'trust')
    if r.returncode == 0: r = subprocess.run([f'{o.pg_bin}/pg_ctl', '-D', d + '/d', '-w', '-l', d + '/log', '-o', f"-k {d} -p {o.port} -c listen_addresses=''", 'start'], stdout=subprocess.DEVNULL)
    if r.returncode: sys.exit('COULD NOT TELL: PostgreSQL did not start')
    sql(SEED + FN)
    lane = subprocess.Popen([f'{o.pg_bin}/psql', '-XqAt', '-c', LANE], env=env, stdout=subprocess.DEVNULL)
    while sql("SELECT count(*) FROM pg_locks WHERE locktype='advisory' AND granted") == '0': pass
    calls = failed = 0; early = False
    for part in range(3):
        after = None
        while True:
            got = ask(part, 3, after); calls += 1; failed += got['failed']
            if got['done']: break
            early = True
            if got['cursor'] == after: sys.exit('FAIL  a call made no progress')
            after = got['cursor']
    need(sql("SELECT count(*)||' '||count(DISTINCT user_id) FROM summed") == '23 23', 'each player with promo chips once, nobody else, while the lane and the row are held')
    need(sql("SELECT count(*) FROM summed WHERE user_id IN (md5('u25')::uuid,md5('u26')::uuid,md5('u27')::uuid,md5('u28')::uuid,md5('u29')::uuid)") == '0', 'no promo chips, bought, out, closed and not in the wallet are left alone')
    need(failed == 1, "one player's failure does not stop the rest")
    need(early and calls > 3, 'a call that runs out of time keeps its work and says where it stopped')
    sql('INSERT INTO froze VALUES (true); TRUNCATE summed;')
    need(ask(0, 1, None)['done'] and sql('SELECT count(*) FROM summed') == '0', 'nothing is written while the platform is frozen')
finally:
    if lane: lane.kill()
    pg('pg_ctl', '-D', d + '/d', '-m', 'immediate', 'stop'); shutil.rmtree(d, ignore_errors=True)
