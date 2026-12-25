#!/usr/bin/env python3
"""A Horse without a seat or the chips is never charged an add-on (lead-20, 2026-12-14).

Owner, October 25, 2026: "EVERY HORSE, IF THEY ARE IN THE TOURNAMENT, AND HAVE
THE CHIPS AVAILABLE TO ADD ON, SHOULD 100% BE ADDING ON IN EVERY SINGLE
TOURNAMENT IF THEY ARE STILL HAVE THERE SEAT!" The engine now offers the add-on
to every seated Horse (server/src/services/FreeBuy.ts, rate 1 outside a Midway
Free Buy) and relies on the purchase money core to refuse the rest. This proves
that refusal on the exact production body of
fn_ca_process_tournament_chip_purchase_money_v1 (md5-pinned in
scripts/ci/fixtures/rebuy-off-tournament-row/preimages.json, read back from
production 2026-12-14) in a throwaway PostgreSQL cluster, never production:

  1. a seated Horse with the chips is charged exactly once (a repeat offer is
     refused), its wallet falls by the price and the pool rises by it;
  2. a seated Horse one chip short is refused, and nothing moves;
  3. a seated Horse with no club wallet row is refused, and nothing moves;
  4. a funded Horse whose seat is gone is refused, and nothing moves;
  5. a funded Horse that busted (no live seat) is refused, and nothing moves.

The function never reads is_horse: a Horse is refused for exactly what refuses
a person (CLAUDE.md 10.5). Listens on no TCP address (socket only).
"""
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
FIX = ROOT / 'scripts/ci/fixtures/rebuy-off-tournament-row/preimages.json'
SIGNATURE = 'public.fn_ca_process_tournament_chip_purchase_money_v1(uuid,uuid,text,numeric,numeric,integer,text)'
MD5 = '3f70346d08dab755b774459900f89795'
PG = Path(os.environ.get('PG_BIN', '/usr/lib/postgresql/17/bin'))
for candidate in (Path('/opt/homebrew/opt/postgresql@17/bin'), Path('/opt/homebrew/bin')):
    if not (PG / 'initdb').exists() and (candidate / 'initdb').exists():
        PG = candidate

T = '00000000-0000-4000-8000-0000000000a1'
CLUB = '00000000-0000-4000-8000-0000000000c1'
TABLE = '00000000-0000-4000-8000-0000000000b1'
FUNDED = '00000000-0000-4000-8000-000000000101'
BROKE = '00000000-0000-4000-8000-000000000102'
NO_WALLET = '00000000-0000-4000-8000-000000000103'
SEATLESS = '00000000-0000-4000-8000-000000000104'
BUSTED = '00000000-0000-4000-8000-000000000105'
PRICE = 110
ADDON_CHIPS = 10000
ENV = {k: v for k, v in os.environ.items() if not k.startswith('PG')}
ENV.update(LC_ALL='C', LANG='C')

SCHEMA = f"""
CREATE SCHEMA auth;
CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql AS $$ SELECT 'service_role'::text $$;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT NULL::uuid $$;
CREATE TABLE public.tournaments(
  id uuid PRIMARY KEY, name text, club_id uuid, status text, buy_in_amount numeric,
  buy_in_fee numeric, starting_chips integer, is_rebuy boolean, is_reentry boolean,
  add_on_available boolean, addon_period_triggered boolean, rebuy_cost numeric,
  rebuy_chips integer, rebuy_levels integer, late_reg_levels integer, max_rebuys integer,
  max_reentries integer, addon_cost numeric, addon_chips integer, addon_levels integer,
  current_level integer, prize_pool numeric, is_bounty boolean, is_pko boolean,
  is_mystery_bounty boolean, bounty_amount numeric, bounty_pool numeric, total_rake numeric);
CREATE TABLE public.profiles(id uuid PRIMARY KEY, is_horse boolean NOT NULL);
CREATE TABLE public.tournament_players(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tournament_id uuid, user_id uuid,
  chips integer, status text, prize numeric, rebuys integer, add_on boolean,
  table_id uuid, club_id uuid, current_bounty numeric, eliminated_at timestamptz,
  position integer);
CREATE TABLE public.tables(id uuid PRIMARY KEY, tournament_id uuid, status text);
CREATE TABLE public.table_seats(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), table_id uuid, user_id uuid,
  left_at timestamptz, stack numeric, joined_at timestamptz DEFAULT now());
CREATE TABLE public.wallet_credit_idempotency(key text PRIMARY KEY, user_id uuid, amount numeric);
CREATE TABLE public.club_members(
  user_id uuid, club_id uuid, chip_balance numeric NOT NULL, updated_at timestamptz,
  PRIMARY KEY(user_id, club_id));
CREATE TABLE public.wallet_transactions(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, wallet_type text, type text,
  amount numeric, category text, description text, related_entity_id uuid, balance_after numeric);
CREATE TABLE public.funding_records(entry uuid, kind text, key text, total numeric);
-- Stubs for helpers this add-on path calls; none moves money.
CREATE FUNCTION public.fn_ca_tournament_unit_cents(uuid) RETURNS integer LANGUAGE sql AS $$ SELECT 1 $$;
CREATE FUNCTION public.fn_ca_tournament_purchase_fee_ratio(numeric, numeric, integer)
  RETURNS numeric LANGUAGE sql AS $$ SELECT 0::numeric $$;
-- An add-on carries no fee and (outside a mystery Free Buy) no bounty head:
-- these two are planned but must never run here.
CREATE FUNCTION public.fn_ca_recovery_fee_cents(bigint, numeric, integer) RETURNS bigint
  LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'an add-on charged a fee'; END $$;
CREATE FUNCTION public.fn_ca_unit_floor_cents(bigint, integer) RETURNS bigint
  LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'an add-on funded a bounty head'; END $$;
CREATE FUNCTION public.fn_ca_midway_free_buy_format(uuid) RETURNS text LANGUAGE sql AS $$ SELECT NULL::text $$;
-- The real helper creates an empty (0.00) wallet row when none exists.
CREATE FUNCTION public.fn_ensure_club_wallet(uuid, uuid) RETURNS void LANGUAGE sql AS $$
  INSERT INTO public.club_members(user_id, club_id, chip_balance) VALUES($1, $2, 0)
  ON CONFLICT DO NOTHING $$;
CREATE FUNCTION public.fn_ca_assert_tournament_chip_grant(uuid, uuid, uuid, numeric, text)
  RETURNS void LANGUAGE sql AS $$ SELECT NULL::void $$;
CREATE FUNCTION public.fn_ca_record_tournament_participant_funding(
  uuid, text, text, numeric, text, uuid, uuid, jsonb) RETURNS void LANGUAGE sql AS $$
  INSERT INTO public.funding_records VALUES($1, $2, $3, $4) $$;

INSERT INTO public.tournaments VALUES('{T}', 'Nightly 35K (NLH)', '{CLUB}', 'RUNNING', 110, 10,
  10000, true, false, true, true, 110, 10000, 8, 8, NULL, NULL, {PRICE}, {ADDON_CHIPS}, 8, 9,
  35000, false, false, false, 0, 0, 0);
INSERT INTO public.tables VALUES('{TABLE}', '{T}', 'running');
INSERT INTO public.profiles VALUES('{FUNDED}', true), ('{BROKE}', true), ('{NO_WALLET}', true),
  ('{SEATLESS}', true), ('{BUSTED}', true);
INSERT INTO public.tournament_players(tournament_id, user_id, chips, status, rebuys, add_on, table_id, club_id)
  VALUES('{T}', '{FUNDED}', 12000, 'playing', 0, false, '{TABLE}', '{CLUB}'),
        ('{T}', '{BROKE}', 12000, 'playing', 0, false, '{TABLE}', '{CLUB}'),
        ('{T}', '{NO_WALLET}', 12000, 'playing', 0, false, '{TABLE}', '{CLUB}'),
        ('{T}', '{SEATLESS}', 12000, 'playing', 0, false, '{TABLE}', '{CLUB}'),
        ('{T}', '{BUSTED}', 0, 'eliminated', 0, false, NULL, '{CLUB}');
INSERT INTO public.table_seats(table_id, user_id, left_at, stack)
  VALUES('{TABLE}', '{FUNDED}', NULL, 12000), ('{TABLE}', '{BROKE}', NULL, 12000),
        ('{TABLE}', '{NO_WALLET}', NULL, 12000), ('{TABLE}', '{SEATLESS}', now(), 12000),
        ('{TABLE}', '{BUSTED}', now(), 0);
INSERT INTO public.club_members(user_id, club_id, chip_balance)
  VALUES('{FUNDED}', '{CLUB}', 1000), ('{BROKE}', '{CLUB}', {PRICE - 1}),
        ('{SEATLESS}', '{CLUB}', 1000), ('{BUSTED}', '{CLUB}', 1000);
"""


def main():
    if not (PG / 'initdb').exists():
        sys.exit(f'PostgreSQL binaries not found at {PG}; set PG_BIN')
    fns = [f for f in json.loads(FIX.read_text())['functions'] if f['signature'] == SIGNATURE]
    if len(fns) != 1 or fns[0]['md5'] != MD5 or hashlib.md5(fns[0]['definition'].encode()).hexdigest() != MD5:
        sys.exit('money core pre-image is not the md5-pinned production body')
    tmp = Path(tempfile.mkdtemp(prefix='addon-refusal-'))
    data, sock = tmp / 'data', tmp / 'sock'
    sock.mkdir()
    as_user = []
    if os.geteuid() == 0:
        as_user = ['runuser', '-u', 'postgres', '--']
        subprocess.run(['chown', '-R', 'postgres', str(tmp)], check=True)

    def run(*args):
        return subprocess.run(as_user + [str(a) for a in args], check=True, capture_output=True, text=True, env=ENV)

    def psql(sql, ok=True):
        r = subprocess.run(as_user + [str(PG / 'psql'), '-h', str(sock), '-p', '55461', '-U', 'postgres',
                                      '-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1', '-c', sql],
                           capture_output=True, text=True, env=ENV)
        if ok and r.returncode != 0:
            raise AssertionError(f'psql failed: {r.stderr}\n{sql:.400}')
        return r

    checks = []

    def check(label, cond):
        if not cond:
            raise AssertionError(f'FAILED: {label}')
        checks.append(label)
        print(f'PASS [{len(checks)}] {label}', flush=True)

    def buy(user):
        return psql(f"SELECT public.fn_ca_process_tournament_chip_purchase_money_v1("
                    f"'{T}', '{user}', 'addon', NULL, NULL, 9, 'engine-addon');", ok=False)

    def state():
        return json.loads(psql(f"""SELECT json_build_object(
          'pool', (SELECT prize_pool FROM public.tournaments WHERE id = '{T}'),
          'wallets', (SELECT json_object_agg(user_id, chip_balance) FROM public.club_members),
          'addons', (SELECT json_object_agg(user_id, add_on) FROM public.tournament_players),
          'stacks', (SELECT json_object_agg(user_id, stack) FROM public.table_seats),
          'keys', (SELECT count(*) FROM public.wallet_credit_idempotency),
          'debits', (SELECT count(*) FROM public.wallet_transactions),
          'funding', (SELECT count(*) FROM public.funding_records));""").stdout)

    try:
        run(PG / 'initdb', '-D', data, '-U', 'postgres', '--auth=trust', '--no-locale')
        with open(data / 'postgresql.conf', 'a') as f:
            f.write(f"\nlisten_addresses=''\nunix_socket_directories='{sock}'\nport=55461\n")
        try:
            run(PG / 'pg_ctl', '-D', data, '-l', tmp / 'log', '-w', 'start')
        except subprocess.CalledProcessError:
            print((tmp / 'log').read_text() if (tmp / 'log').exists() else 'no server log', file=sys.stderr)
            raise
        psql(SCHEMA)
        psql(fns[0]['definition'])
        start = state()

        for label, user, reason in (
            ('one chip short', BROKE, f'Insufficient club chips: need {PRICE}, have {PRICE - 1}'),
            ('no club wallet row', NO_WALLET, f'Insufficient club chips: need {PRICE}, have 0'),
            ('seat gone', SEATLESS, 'No Live Seat For This addon - Aborting So No Charge Is Made'),
            ('busted', BUSTED, 'No Live Seat For This addon - Aborting So No Charge Is Made'),
        ):
            r = buy(user)
            check(f'a Horse with {label} is refused: {reason}', r.returncode != 0 and reason in r.stderr)
            check(f'a Horse with {label} moves nothing', state() == start)

        r = buy(FUNDED)
        check('a seated Horse with the chips is charged', r.returncode == 0 and json.loads(r.stdout)['success'] is True)
        after = state()
        check('its wallet falls by the add-on price', float(after['wallets'][FUNDED]) == 1000 - PRICE)
        check('the pool rises by the same amount', float(after['pool']) == float(start['pool']) + PRICE)
        check('its seat gains the add-on chips', float(after['stacks'][FUNDED]) == 12000 + ADDON_CHIPS)
        check('one debit receipt and one funding record', after['debits'] == 1 and after['funding'] == 1)
        r = buy(FUNDED)
        check('a repeat offer is refused: Add-on already taken', r.returncode != 0 and 'Add-on already taken' in r.stderr)
        check('and charges nothing twice', state() == after)
        print(json.dumps({'checks': len(checks), 'production_mutations': False, 'money_core': MD5}))
    finally:
        subprocess.run(as_user + [str(PG / 'pg_ctl'), '-D', str(data), '-m', 'immediate', '-w', 'stop'],
                       capture_output=True, env=ENV)
        shutil.rmtree(tmp, ignore_errors=True)


if __name__ == '__main__':
    main()
