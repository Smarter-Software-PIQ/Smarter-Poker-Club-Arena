#!/usr/bin/env python3
"""An add-on batch returns what it bought before its time limit cancels it (2026-12-24).

Runs fn_process_tournament_horse_addons_batch, exactly as migration 20261224145557 writes it, on a throwaway
PostgreSQL with a stub purchase that takes 0.9 s. Twelve purchases need 10.8 s against the 8 s limit: the old body
is cancelled and keeps none of them.
"""
from pathlib import Path
import argparse, os, shutil, subprocess, sys, tempfile
R = Path(__file__).resolve().parents[2]
SQL = next((R / 'supabase/migrations').glob('20261224145557_*.sql')).read_text()
a = SQL.index('CREATE OR REPLACE FUNCTION public.fn_process_tournament_horse_addons_batch(')
FN = SQL[a:SQL.index('$fn_horse_addons_batch$;', a) + 24]
SEED = r"""
CREATE TABLE tournaments(id uuid PRIMARY KEY, club_id uuid); CREATE TABLE profiles(id uuid PRIMARY KEY, is_horse boolean);
CREATE TABLE tournament_players(tournament_id uuid, user_id uuid, club_id uuid); CREATE TABLE tables(id uuid, tournament_id uuid);
CREATE TABLE table_seats(table_id uuid, club_id uuid, user_id uuid, left_at timestamptz); CREATE TABLE bought(id uuid PRIMARY KEY);
CREATE FUNCTION fn_caller_is_engine() RETURNS boolean LANGUAGE sql AS 'SELECT true';
CREATE FUNCTION fn_seat_club_for_user(uuid,uuid,uuid) RETURNS uuid LANGUAGE sql AS 'SELECT $3';
CREATE FUNCTION process_tournament_rebuy(t uuid,h uuid,k text,a numeric,b numeric,l integer,x text) RETURNS jsonb LANGUAGE plpgsql AS $$
BEGIN PERFORM pg_sleep(0.9); INSERT INTO bought VALUES (h); RETURN '{"success":true}'; END $$;
INSERT INTO tournaments VALUES (md5('t')::uuid, md5('c')::uuid);
INSERT INTO profiles SELECT md5('h'||g)::uuid, true FROM generate_series(1,12) g;
SET statement_timeout='8s';
"""
CALL = "SELECT jsonb_array_length(fn_process_tournament_horse_addons_batch(md5('t')::uuid, ARRAY(SELECT id FROM profiles WHERE id NOT IN (SELECT id FROM bought)), 1)->'results');"
p = argparse.ArgumentParser(); p.add_argument('--pg-bin', default='/usr/lib/postgresql/17/bin'); p.add_argument('--port', default='55494')
o = p.parse_args(); d = tempfile.mkdtemp(prefix='addon-batch-'); env = {**os.environ, 'PGHOST': d, 'PGPORT': o.port, 'PGUSER': 'proof', 'PGDATABASE': 'postgres'}
def pg(n, *x, **k): return subprocess.run([f'{o.pg_bin}/{n}', *x], env=env, text=True, capture_output=True, **k)
try:
    r = pg('initdb', '-D', d + '/d', '-U', 'proof', '-A', 'trust')
    if r.returncode == 0: r = subprocess.run([f'{o.pg_bin}/pg_ctl', '-D', d + '/d', '-w', '-l', d + '/log', '-o', f"-k {d} -p {o.port} -c listen_addresses=''", 'start'], stdout=subprocess.DEVNULL)
    if r.returncode: sys.exit('COULD NOT TELL: PostgreSQL did not start')
    r = pg('psql', '-XqAtv', 'ON_ERROR_STOP=1', input=SEED + FN + CALL + CALL + CALL + 'SELECT count(*) FROM bought;')
    got = r.stdout.split()
    if r.returncode or got[-1:] != ['12'] or any(int(n) < 1 for n in got[:3]) or sum(map(int, got[:3])) != 12:
        sys.exit(f'FAIL  {got} {r.stderr[-600:]}')
    print(f'PASS  three calls served {got[:3]} of 12 and kept every purchase')
finally:
    pg('pg_ctl', '-D', d + '/d', '-m', 'immediate', 'stop'); shutil.rmtree(d, ignore_errors=True)
