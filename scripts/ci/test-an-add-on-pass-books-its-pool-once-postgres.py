#!/usr/bin/env python3
"""An add-on batch writes its prize pool once, and the promo lock asks for one account at a time (2026-12-31).

Runs the batch, the money core's own pool block and the promo lock, exactly as migration 20261231155841 writes them, on a
throwaway PostgreSQL with stub tables. The purchase stub books its row, runs the real pool block and then fails for one
Horse, so a refused purchase must leave no part of itself in the pool. The lock must hold every grant of the accounts it
names and no other, and still refuse at once when another session holds one.
"""
from pathlib import Path
import argparse, os, shutil, subprocess, sys, tempfile
R = Path(__file__).resolve().parents[2]
SQL = next((R / 'supabase/migrations').glob('20261231155841_*.sql')).read_text()
def cut(start, end):
    a = SQL.index(start); return SQL[a:SQL.index(end, a) + len(end)]
BATCH = cut('CREATE OR REPLACE FUNCTION public.fn_process_tournament_horse_addons_batch(', '$fn_horse_addons_batch$;')
LOCK = cut('CREATE OR REPLACE FUNCTION public.fn_ca_promo_profit_prelock_source(', 'END $function$')+';'
POOL = cut("  v_pass:=NULLIF(current_setting('ca.addon_pass_pool',true),'')::jsonb;", "      USING ERRCODE='55000';\n    END IF;\n  END IF;")
SEED = r"""
CREATE TABLE tournaments(id uuid PRIMARY KEY, club_id uuid, prize_pool numeric, bounty_pool numeric, writes integer DEFAULT 0);
CREATE FUNCTION count_write() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN NEW.writes := OLD.writes + 1; RETURN NEW; END';
CREATE TRIGGER t BEFORE UPDATE ON tournaments FOR EACH ROW EXECUTE FUNCTION count_write();
CREATE TABLE profiles(id uuid PRIMARY KEY, is_horse boolean);
CREATE TABLE tournament_players(tournament_id uuid, user_id uuid, club_id uuid, status text, chips int, add_on boolean);
CREATE TABLE tables(id uuid, tournament_id uuid); CREATE TABLE table_seats(table_id uuid, club_id uuid, user_id uuid, left_at timestamptz);
CREATE TABLE bought(id uuid PRIMARY KEY);
CREATE TABLE ca_promo_play_through_grants(id uuid, club_id uuid, user_id uuid, granted_at timestamptz DEFAULT now(), closed_at timestamptz);
CREATE TABLE ca_promo_profit_custody(grant_id uuid, club_id uuid, user_id uuid, kind text, entity_id uuid, amount numeric);
CREATE TABLE ca_promo_profit_gates(grant_id uuid, unlocked_at timestamptz); CREATE TABLE ca_promo_profit_overrides(grant_id uuid);
CREATE FUNCTION fn_caller_is_engine() RETURNS boolean LANGUAGE sql AS 'SELECT true';
CREATE FUNCTION fn_seat_club_for_user(uuid,uuid,uuid) RETURNS uuid LANGUAGE sql AS 'SELECT $3';
CREATE FUNCTION process_tournament_rebuy(p_tournament_id uuid,h uuid,p_rebuy_type text,a numeric,b numeric,l integer,x text) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE v_pass jsonb; v_rows integer; v_fee numeric := 0; v_base numeric := 30; v_bounty_head numeric := 5;
BEGIN INSERT INTO bought VALUES (h);
""" + POOL + r"""
  IF h = md5('h3')::uuid THEN RAISE EXCEPTION 'Insufficient club chips'; END IF;
  RETURN '{"success":true}'; END $$;
INSERT INTO tournaments VALUES (md5('t')::uuid, md5('c')::uuid, 1000, 100), (md5('o')::uuid, md5('c')::uuid, 0, 0);
INSERT INTO profiles SELECT md5('h'||g)::uuid, true FROM generate_series(1,12) g;
INSERT INTO tournament_players SELECT md5('t')::uuid, md5('h'||g)::uuid, md5('c')::uuid, CASE WHEN g=11 THEN 'eliminated' ELSE 'playing' END, 100, g=12 FROM generate_series(1,12) g;
-- One player with two clubs: three grants in the first, one of them closed, two in the second. Another player has one.
INSERT INTO ca_promo_play_through_grants(id, club_id, user_id, closed_at) VALUES
  (md5('a1')::uuid, md5('c')::uuid, md5('h1')::uuid, NULL), (md5('a2')::uuid, md5('c')::uuid, md5('h1')::uuid, now()), (md5('a3')::uuid, md5('c')::uuid, md5('h1')::uuid, NULL),
  (md5('b1')::uuid, md5('d')::uuid, md5('h1')::uuid, NULL), (md5('b2')::uuid, md5('d')::uuid, md5('h1')::uuid, NULL), (md5('z')::uuid, md5('c')::uuid, md5('h2')::uuid, NULL);
INSERT INTO ca_promo_profit_gates SELECT id FROM ca_promo_play_through_grants;
INSERT INTO ca_promo_profit_custody VALUES (md5('b1')::uuid, md5('d')::uuid, md5('h1')::uuid, 'table_stack', md5('seat')::uuid, 5);
"""
LOCKS = r"""
CREATE FUNCTION held() RETURNS text LANGUAGE sql AS $$ SELECT string_agg(n, ' ' ORDER BY n) FROM unnest(ARRAY['a1','a2','a3','b1','b2','z']) n
  JOIN ca_promo_play_through_grants g ON g.id = md5(n)::uuid WHERE g.xmax::text = txid_current()::text $$;
BEGIN; SELECT fn_ca_promo_profit_prelock_source(md5('c')::uuid, md5('h1')::uuid, 'player_wallet', md5('h1')::uuid); SELECT 'wallet', held(); ROLLBACK;
BEGIN; SELECT fn_ca_promo_profit_prelock_source(md5('c')::uuid, md5('h1')::uuid, 'table_stack', md5('seat')::uuid); SELECT 'table', held(); ROLLBACK;
"""
BUY = r"""
SELECT 'pass', r->>'taken', jsonb_array_length(r->'results') FROM fn_process_tournament_horse_addons_batch(md5('t')::uuid, ARRAY(SELECT id FROM profiles), 1) r;
SELECT 'pool', prize_pool, bounty_pool, writes FROM tournaments WHERE id = md5('t')::uuid;
DELETE FROM bought;
SELECT 'alone', process_tournament_rebuy(md5('t')::uuid, md5('h1')::uuid, 'addon', NULL, NULL, 1, NULL)->>'success';
SELECT 'pool', prize_pool, bounty_pool, writes FROM tournaments WHERE id = md5('t')::uuid;
BEGIN; SELECT 'other', set_config('ca.addon_pass_pool', jsonb_build_object('event', md5('t')::uuid, 'txid', txid_current()::text, 'prize', 0, 'bounty', 0, 'purchases', 0)::text, true) <> '';
SELECT 'other', process_tournament_rebuy(md5('o')::uuid, md5('h2')::uuid, 'addon', NULL, NULL, 1, NULL)->>'success'; COMMIT;
BEGIN; SELECT 'stale', set_config('ca.addon_pass_pool', jsonb_build_object('event', md5('o')::uuid, 'txid', '1', 'prize', 0, 'bounty', 0, 'purchases', 0)::text, true) <> '';
SELECT 'stale', process_tournament_rebuy(md5('o')::uuid, md5('h4')::uuid, 'addon', NULL, NULL, 1, NULL)->>'success'; COMMIT;
SELECT 'pool', prize_pool, bounty_pool, writes FROM tournaments WHERE id = md5('o')::uuid;
"""
WANT = ['wallet|a1 a2 a3', 'table|a1 a2 a3 b1 b2', 'pass|11|12', 'pool|1330|155|1', 'alone|true', 'pool|1360|160|2',
        'other|t', 'other|true', 'stale|t', 'stale|true', 'pool|60|10|2']
p = argparse.ArgumentParser(); p.add_argument('--pg-bin', default='/usr/lib/postgresql/17/bin'); p.add_argument('--port', default='55495')
o = p.parse_args(); d = tempfile.mkdtemp(prefix='addon-pass-'); env = {**os.environ, 'PGHOST': d, 'PGPORT': o.port, 'PGUSER': 'proof', 'PGDATABASE': 'postgres'}
def pg(n, *x, **k): return subprocess.run([f'{o.pg_bin}/{n}', *x], env=env, text=True, capture_output=True, **k)
try:
    r = pg('initdb', '-D', d + '/d', '-U', 'proof', '-A', 'trust')
    if r.returncode == 0: r = subprocess.run([f'{o.pg_bin}/pg_ctl', '-D', d + '/d', '-w', '-l', d + '/log', '-o', f"-k {d} -p {o.port} -c listen_addresses=''", 'start'], stdout=subprocess.DEVNULL)
    if r.returncode: sys.exit('COULD NOT TELL: PostgreSQL did not start')
    r = pg('psql', '-XqAtv', 'ON_ERROR_STOP=1', input=SEED + LOCK + BATCH + LOCKS + BUY)
    got = [l for l in r.stdout.splitlines() if l]
    if r.returncode or got != WANT: sys.exit(f'FAIL  {got} {r.stderr[-600:]}')
    # Another session holds one grant: the lock refuses at once instead of waiting.
    holder = subprocess.Popen([f'{o.pg_bin}/psql', '-XqAt'], env=env, text=True, stdin=subprocess.PIPE, stdout=subprocess.PIPE)
    holder.stdin.write("BEGIN; SELECT 'holding' FROM ca_promo_play_through_grants WHERE id = md5('a3')::uuid FOR UPDATE;\n"); holder.stdin.flush(); holder.stdout.readline()
    r = pg('psql', '-XqAt', '-v', 'VERBOSITY=sqlstate', input="SET statement_timeout = '5s'; SELECT fn_ca_promo_profit_prelock_source(md5('c')::uuid, md5('h1')::uuid, 'player_wallet', md5('h1')::uuid);")
    holder.communicate('ROLLBACK;')
    if '55P03' not in r.stderr: sys.exit(f'FAIL  a held grant was not refused at once: {r.stderr[-300:]}')
    print('PASS  one pool write a batch, nothing left by a refused purchase, and the same grants locked')
finally:
    pg('pg_ctl', '-D', d + '/d', '-m', 'immediate', 'stop'); shutil.rmtree(d, ignore_errors=True)
