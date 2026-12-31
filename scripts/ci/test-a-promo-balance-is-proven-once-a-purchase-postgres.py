#!/usr/bin/env python3
"""A purchase proves an account's saved promo totals once, and never trusts a proof past its next read (2026-12-31).

Runs the three functions exactly as migration 20261231210010 writes them on a throwaway PostgreSQL. `world` stands for
everything the signature covers: anything that pays an unlock or moves custody changes it. The sequence counts signatures.
"""
from pathlib import Path
import argparse, os, shutil, subprocess, sys, tempfile
R = Path(__file__).resolve().parents[2]
SQL = next((R / 'supabase/migrations').glob('20261231210010_*.sql')).read_text()
REAL = SQL[SQL.index('CREATE OR REPLACE FUNCTION public.fn_ca_promo_fee_state_is_current('):SQL.index('-- @probe-for:')]
SEED = r"""
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE TABLE chip_ledger(id uuid PRIMARY KEY, from_type text, from_entity_id uuid, to_type text, to_entity_id uuid, amount numeric, club_id uuid, status text, category text);
CREATE TABLE ca_promo_funding_custody_receipts(ledger_id uuid, source_balance_before numeric, amount numeric, covered_amount numeric, destination_kind text, destination_id uuid, principal_before numeric, principal_moved numeric);
CREATE TABLE ca_promo_play_through_settings(id boolean, enforced_from timestamptz); INSERT INTO ca_promo_play_through_settings VALUES (true, now() - interval '1 day');
CREATE TABLE ca_promo_play_through_grants(id uuid, club_id uuid, user_id uuid, amount numeric, source_kind text, source_ref text, source_ledger_id uuid, closed_at timestamptz);
CREATE TABLE ca_promo_principal_custody(grant_id uuid, kind text, entity_id uuid, amount numeric);
CREATE TABLE chip_transactions(id uuid, transaction_type text, metadata jsonb, club_id uuid, to_user_id uuid, amount numeric);
CREATE TABLE club_members(club_id uuid, user_id uuid);
CREATE TABLE world(user_id uuid PRIMARY KEY, v int, due boolean);
CREATE TABLE ca_promo_fee_state_cache(club_id uuid, user_id uuid, computed_at timestamptz, valid_until timestamptz, signature text, due boolean);
CREATE SEQUENCE signed;
CREATE FUNCTION fn_ca_promo_fee_state_signature(c uuid, u uuid) RETURNS text LANGUAGE plpgsql AS 'BEGIN PERFORM nextval(''signed''); RETURN (SELECT v || ''/'' || due FROM world WHERE user_id = u); END';
CREATE FUNCTION fn_ca_promo_fee_state_refresh(c uuid, u uuid) RETURNS boolean LANGUAGE plpgsql AS 'BEGIN UPDATE ca_promo_fee_state_cache k SET computed_at = clock_timestamp(), signature = fn_ca_promo_fee_state_signature(c, u), due = w.due FROM world w WHERE w.user_id = u AND k.user_id = u; RETURN true; END';
"""
REST = r"""
CREATE FUNCTION fn_ca_promo_unlock_is_due(c uuid, u uuid, b boolean) RETURNS boolean LANGUAGE sql AS 'SELECT CASE WHEN fn_ca_promo_fee_state_is_current(c, u) THEN (SELECT due FROM ca_promo_fee_state_cache WHERE user_id = u) ELSE (SELECT due FROM world WHERE user_id = u) END';
CREATE FUNCTION fn_ca_promo_unlock_paid(c uuid, u uuid, b boolean) RETURNS jsonb LANGUAGE plpgsql AS 'BEGIN UPDATE world SET v = v + 1, due = false WHERE user_id = u; UPDATE ca_promo_play_through_grants SET closed_at = now() WHERE user_id = u AND amount = 1; RETURN ''{"closed":1}''; END';
CREATE FUNCTION fn_ca_promo_play_through_state(c uuid, u uuid) RETURNS TABLE(grant_id uuid, state text) LANGUAGE plpgsql AS 'BEGIN PERFORM fn_ca_promo_fee_state_is_current(c, u); RETURN QUERY SELECT g.id, ''locked''::text FROM ca_promo_play_through_grants g WHERE g.user_id = u AND g.closed_at IS NULL; END';
CREATE FUNCTION fn_ca_promo_profit_prelock_source(uuid, uuid, text, uuid) RETURNS void LANGUAGE sql AS '';
CREATE FUNCTION fn_ca_promo_move_selected_custody(c uuid, u uuid, a text, b uuid, k text, e uuid, r numeric, w text, ids uuid[]) RETURNS numeric LANGUAGE plpgsql AS 'BEGIN UPDATE world SET v = v + 1 WHERE user_id = u; UPDATE ca_promo_principal_custody SET amount = amount - r WHERE entity_id = u AND grant_id = ids[1]; RETURN r; END';
CREATE FUNCTION add(n text, due boolean) RETURNS void LANGUAGE sql AS $$
  INSERT INTO club_members VALUES (md5('c')::uuid, md5(n)::uuid); INSERT INTO world VALUES (md5(n)::uuid, 1, due);
  INSERT INTO ca_promo_play_through_grants SELECT md5(n||a)::uuid, md5('c')::uuid, md5(n)::uuid, a FROM (VALUES (1), (20)) v(a);
  INSERT INTO ca_promo_principal_custody SELECT md5(n||a)::uuid, 'player_wallet', md5(n)::uuid, a FROM (VALUES (1), (20)) v(a);
  INSERT INTO ca_promo_fee_state_cache VALUES (md5('c')::uuid, md5(n)::uuid, clock_timestamp(), 'infinity', '1/' || due, due);
  INSERT INTO chip_ledger SELECT md5(n||'l'||g)::uuid, 'player_wallet', md5(n)::uuid, 'prize_liability', md5('t')::uuid, 5, md5('c')::uuid, 'posted', 'addon' FROM generate_series(1, 3) g $$;
SELECT add('fresh', false), add('stale', false), add('due', true), add('other', false); UPDATE world SET v = 7 WHERE user_id = md5('stale')::uuid;
CREATE FUNCTION buy(n text, k int) RETURNS text LANGUAGE plpgsql AS $$ DECLARE a bigint := (SELECT last_value FROM signed); m numeric; BEGIN
  m := fn_ca_promo_fund_from_balance(md5(n||'l'||k)::uuid, 21, 'event', md5('t')::uuid, 0);
  RETURN format('%s signed %s, moved %s, proof [%s], saved copy still true: %s', n, (SELECT last_value FROM signed) - a, m, current_setting('ca.promo_fee_proven', true), fn_ca_promo_fee_state_is_current(md5('c')::uuid, md5(n)::uuid)); END $$;
SELECT nextval('signed') > 0;
SELECT buy('fresh', 1);
SELECT buy('stale', 1);
SELECT buy('due', 1);
SELECT 'other', fn_ca_promo_play_through_settle(md5('c')::uuid, md5('other')::uuid), '[' || current_setting('ca.promo_fee_proven', true) || ']';
-- A proof belongs to one transaction, one club and one player, and the saved copy's own expiry still counts.
UPDATE world SET v = 9 WHERE user_id IN (md5('other')::uuid);
BEGIN; SELECT 'for another', set_config('ca.promo_fee_proven', 'yes:' || txid_current() || ':' || md5('c')::uuid || ':' || md5('fresh')::uuid, true) <> '', fn_ca_promo_fee_state_is_current(md5('c')::uuid, md5('other')::uuid);
SELECT 'another transaction', set_config('ca.promo_fee_proven', 'yes:1:' || md5('c')::uuid || ':' || md5('other')::uuid, true) <> '', fn_ca_promo_fee_state_is_current(md5('c')::uuid, md5('other')::uuid);
SELECT 'expired', set_config('ca.promo_fee_proven', 'yes:' || txid_current() || ':' || md5('c')::uuid || ':' || md5('other')::uuid, true) <> '';
UPDATE ca_promo_fee_state_cache SET valid_until = now() - interval '1 second' WHERE user_id = md5('other')::uuid; SELECT 'expired', fn_ca_promo_fee_state_is_current(md5('c')::uuid, md5('other')::uuid); ROLLBACK;
"""
# due: signed for the settle, then again for the read after the unlock was paid. The proof never outlives the custody move.
WANT = ['t', 'fresh signed 1, moved 5, proof [], saved copy still true: f', 'stale signed 2, moved 5, proof [], saved copy still true: f',
        'due signed 2, moved 4, proof [], saved copy still true: f', 'other|0|[]', 'for another|t|f', 'another transaction|t|f', 'expired|t', 'expired|f']
p = argparse.ArgumentParser(); p.add_argument('--pg-bin', default='/usr/lib/postgresql/17/bin'); p.add_argument('--port', default='55497'); p.add_argument('--mutate', help='a=>b in the real functions: the proof must then fail')
o = p.parse_args(); d = tempfile.mkdtemp(prefix='promo-once-'); env = {**os.environ, 'PGHOST': d, 'PGPORT': o.port, 'PGUSER': 'proof', 'PGDATABASE': 'postgres'}
if o.mutate: a, b = o.mutate.split('=>'); assert a in REAL; REAL = REAL.replace(a, b)
def pg(n, *x, **k): return subprocess.run([f'{o.pg_bin}/{n}', *x], env=env, text=True, capture_output=True, **k)
try:
    r = pg('initdb', '-D', d + '/d', '-U', 'proof', '-A', 'trust')
    if r.returncode == 0: r = subprocess.run([f'{o.pg_bin}/pg_ctl', '-D', d + '/d', '-w', '-l', d + '/log', '-o', f"-k {d} -p {o.port} -c listen_addresses=''", 'start'], stdout=subprocess.DEVNULL)
    if r.returncode: sys.exit('COULD NOT TELL: PostgreSQL did not start')
    r = pg('psql', '-XqAtv', 'ON_ERROR_STOP=1', input=SEED + REAL + REST)
    got = [l for l in r.stdout.splitlines() if l.strip('|')]
    if r.returncode or got != WANT: sys.exit('FAIL\n' + '\n'.join(got) + r.stderr[-900:])
    print('PASS  one proof a purchase, taken again after anything is paid, and gone before custody moves')
finally:
    pg('pg_ctl', '-D', d + '/d', '-m', 'immediate', 'stop'); shutil.rmtree(d, ignore_errors=True)
